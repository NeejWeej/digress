// Unit tests for server/xclip.mjs and web/js/share-target.js URL helpers.
import assert from 'node:assert/strict';
import {
  parseXStatusUrl,
  fetchXThread,
  detectImageType,
  XClipError,
} from '../server/xclip.mjs';

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log('ok  ', name);
    passed++;
  } catch (e) {
    console.log('FAIL', name, e && e.message ? e.message : e);
    failed++;
  }
}

await check('parseXStatusUrl handles standard, mobile, proxy, and /i/web URLs', () => {
  assert.deepEqual(
    parseXStatusUrl('https://x.com/karpathy/status/1899999999999999999?s=20&t=abc'),
    { user: 'karpathy', id: '1899999999999999999', canonicalUrl: 'https://x.com/karpathy/status/1899999999999999999' },
  );
  assert.deepEqual(
    parseXStatusUrl('https://mobile.twitter.com/alice_1/status/123456789/photo/1'),
    { user: 'alice_1', id: '123456789', canonicalUrl: 'https://x.com/alice_1/status/123456789' },
  );
  assert.deepEqual(
    parseXStatusUrl('https://x.com/i/web/status/987654321'),
    { user: 'i', id: '987654321', canonicalUrl: 'https://x.com/i/status/987654321' },
  );
  assert.equal(parseXStatusUrl('https://x.com/karpathy'), null);
  assert.equal(parseXStatusUrl('https://example.com/karpathy/status/123456789'), null);
});

await check('fetchXThread walks upward, formats chronologically, prioritizes target images, and builds both scopes', async () => {
  const db = {
    '100001': {
      tweet: {
        id: '100001',
        url: 'https://x.com/alice/status/100001',
        text: '1/ First tweet in thread',
        author: { name: 'Alice', screen_name: 'alice' },
        media: { photos: [{ url: 'https://pbs.twimg.com/media/img1.jpg' }, { url: 'https://pbs.twimg.com/media/img2.jpg' }] },
      },
    },
    '100002': {
      tweet: {
        id: '100002',
        url: 'https://x.com/alice/status/100002',
        text: '2/ Middle tweet with a quote',
        author: { name: 'Alice', screen_name: 'alice' },
        replying_to: 'alice',
        replying_to_status: '100001',
        quote: {
          author: { name: 'Bob', screen_name: 'bob' },
          text: 'Original claim\nsecond line',
          media: { photos: [{ url: 'https://pbs.twimg.com/media/qimg.png' }] },
        },
        media: { photos: [{ url: 'https://pbs.twimg.com/media/img3.jpg' }] },
      },
    },
    '100003': {
      tweet: {
        id: '100003',
        url: 'https://x.com/alice/status/100003',
        text: '3/ Final insight where I hit Share',
        author: { name: 'Alice', screen_name: 'alice' },
        replying_to: 'alice',
        replying_to_status: '100002',
        media: { photos: [{ url: 'https://pbs.twimg.com/media/img4.jpg' }, { url: 'https://pbs.twimg.com/media/img5.jpg' }] },
      },
    },
  };

  const fetchJson = async (url) => {
    const id = url.split('/').pop();
    if (!db[id]) throw new XClipError('Not found', 404);
    return db[id];
  };
  const fetchedImgs = [];
  const fetchImage = async (src) => {
    fetchedImgs.push(src);
    return { data: `data:image/jpeg;base64,${Buffer.from(src).toString('base64')}`, type: 'image/jpeg' };
  };

  const res = await fetchXThread('https://x.com/alice/status/100003?s=20', { fetchJson, fetchImage });
  assert.equal(res.truncated, false);
  assert.equal(res.warning, '');
  assert.equal(res.thread.title, '@alice thread (3 tweets)');
  assert.equal(res.thread.tweetCount, 3);
  assert.equal(res.thread.url, 'https://x.com/alice/status/100003');
  assert.match(res.thread.text, /## Alice \(@alice\)\n\n1\/ First tweet in thread\n\n---\n\n## Alice \(@alice\)\n\n2\/ Middle tweet with a quote\n\n> \*\*Bob\*\* \(@bob\)\n>\n> Original claim  \n> second line\n\n---\n\n## Alice \(@alice\)\n\n3\/ Final insight where I hit Share/);

  assert.deepEqual(fetchedImgs, [
    'https://pbs.twimg.com/media/img4.jpg',
    'https://pbs.twimg.com/media/img5.jpg',
    'https://pbs.twimg.com/media/img1.jpg',
    'https://pbs.twimg.com/media/img2.jpg',
  ]);
  assert.equal(res.thread.images.length, 4);
  assert.deepEqual(res.thread.images.map((im) => im.tweetIdx), [2, 2, 0, 0]);
  assert.equal(res.single.title, '@alice on X');
  assert.equal(res.single.tweetCount, 1);
  assert.equal(res.single.images.length, 2);
  assert.deepEqual(res.single.images.map((im) => im.tweetIdx), [0, 0]);
  assert.doesNotMatch(res.single.text, /First tweet/);
});

await check('fetchXThread preserves tweet lists, line breaks, and quoted-tweet image slots', async () => {
  const fetchJson = async () => ({
    tweet: {
      id: '400001',
      url: 'https://x.com/yl/status/400001',
      text: 'Nice.\n- Option A\n- Option B\n\nLine one\nLine two',
      author: { name: 'Yann', screen_name: 'yl' },
      quote: {
        author: { name: 'Demo', screen_name: 'demo' },
        text: 'Gen 3\nAll autonomous',
        media: { photos: [{ url: 'https://pbs.twimg.com/media/q1.png' }] },
      },
    },
  });
  const res = await fetchXThread('https://x.com/yl/status/400001', {
    fetchJson,
    fetchImage: async () => ({ data: 'data:image/png;base64,AAAA', type: 'image/png' }),
  });
  assert.match(res.thread.text, /Nice\.\n\n- Option A\n- Option B\n\nLine one  \nLine two/);
  assert.match(res.thread.text, /> \*\*Demo\*\* \(@demo\)\n>\n> Gen 3  \n> All autonomous/);
  assert.equal(res.thread.images.length, 1);
  assert.equal(res.thread.images[0].tweetIdx, 0);
  assert.equal(res.thread.images[0].inQuote, true);
});

await check('fetchXThread falls back to vxtwitter and survives deleted ancestor', async () => {
  const fetchJson = async (url) => {
    if (new URL(url).hostname === 'api.fxtwitter.com') throw new XClipError('Upstream 503', 502);
    if (url.endsWith('/200002')) {
      return {
        tweetID: '200002',
        user_name: 'Ada',
        user_screen_name: 'ada',
        tweetURL: 'https://x.com/ada/status/200002',
        text: 'Replying to a deleted post',
        replyingToID: '200001',
        replyingTo: 'someone',
        media_extended: [],
      };
    }
    throw new XClipError('Not found', 404);
  };
  const res = await fetchXThread('https://x.com/ada/status/200002', {
    fetchJson,
    fetchImage: async () => null,
  });
  assert.equal(res.thread.tweetCount, 1);
  assert.match(res.warning, /unavailable/i);
  assert.match(res.thread.text, /Replying to a deleted post/);
});

await check('fetchXThread handles X Articles and breaks cycles', async () => {
  const fetchJson = async (url) => {
    const id = url.split('/').pop();
    if (id === '300001') {
      return {
        tweet: {
          id: '300001',
          author: { name: 'Essayist', screen_name: 'essayist' },
          text: '',
          article: {
            title: 'Why Branching Beats Linear Chat',
            content: {
              blocks: [
                { type: 'unstyled', text: 'First paragraph.' },
                { type: 'header-two', text: 'Core idea' },
                { type: 'blockquote', text: 'Follow tangents without losing the thread.' },
              ],
            },
          },
          replying_to_status: '300001',
        },
      };
    }
    throw new XClipError('Not found', 404);
  };
  const res = await fetchXThread('https://x.com/essayist/status/300001', {
    fetchJson,
    fetchImage: async () => null,
  });
  assert.equal(res.thread.tweetCount, 1);
  assert.match(res.thread.text, /### Why Branching Beats Linear Chat/);
  assert.match(res.thread.text, /#### Core idea/);
  assert.match(res.thread.text, /> Follow tangents/);
});

await check('detectImageType checks magic bytes and rejects non-images', () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]);
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16)]);
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  assert.equal(detectImageType(png), 'image/png');
  assert.equal(detectImageType(jpg), 'image/jpeg');
  assert.equal(detectImageType(svg), '');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
