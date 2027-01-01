// Fetch an X/Twitter thread upward from a shared status link, for mobile PWA Share Target clipping.
//
// Walks `replying_to_status` upward via api.fxtwitter.com (with api.vxtwitter.com fallback),
// grabs up to 4 images from pbs.twimg.com (validated by magic bytes and public-IP DNS checks),
// and formats the result identically to extension/x.js so web/js/doc.js's ingestClip() can
// consume it directly. No X login, cookies, or npm dependencies.

import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import { publicAddress } from './fetchdoc.mjs';
import { isImage, IMAGE_TYPES, MAX_IMAGE_BYTES } from './content.mjs';

const X_HOSTS = new Set([
  'x.com',
  'twitter.com',
  'mobile.x.com',
  'mobile.twitter.com',
  'fxtwitter.com',
  'vxtwitter.com',
  'fixupx.com',
  'fixvx.com',
]);

const ALLOWED_IMAGE_HOSTS = new Set([
  'pbs.twimg.com',
]);

const MAX_DEFAULT_TWEETS = 25;
const MAX_DEFAULT_IMAGES = 4;
const MAX_JSON_BYTES = 2 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15000;

function safeLookup(hostname, opts, cb) {
  dns.lookup(hostname, { all: true, family: opts && opts.family, hints: opts && opts.hints }, (err, list) => {
    if (err) return cb(err);
    if (!list.length || !list.every((a) => publicAddress(a.address))) {
      return cb(Object.assign(new Error('blocked address'), { code: 'EBLOCKED' }));
    }
    if (opts && opts.all) return cb(null, list);
    cb(null, list[0].address, list[0].family);
  });
}

export class XClipError extends Error {
  constructor(msg, status = 400) {
    super(msg);
    this.status = status;
  }
}

export function detectImageType(buf) {
  if (!buf || buf.length <= 12) return '';
  for (const type of IMAGE_TYPES) {
    if (isImage(type, buf)) return type;
  }
  return '';
}

/**
 * Parses an X/Twitter status URL into { user, id, canonicalUrl } or null.
 */
export function parseXStatusUrl(input) {
  const raw = String(input || '').trim();
  if (!raw) return null;
  let u;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  if (!X_HOSTS.has(host)) return null;

  const m = u.pathname.match(/^\/(?:i\/web|i|([A-Za-z0-9_]{1,30}))\/status(?:es)?\/(\d{5,25})(?:\/|$)/i);
  if (!m) return null;
  const user = m[1] || 'i';
  const id = m[2];
  return {
    user,
    id,
    canonicalUrl: `https://x.com/${user}/status/${id}`,
  };
}

function isAllowedTestUrl(u, testBase) {
  if (!testBase) return false;
  try {
    const t = new URL(testBase);
    return t.origin === u.origin && net.isIP(t.hostname) === 4 && t.hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

function getBuffer(urlStr, { accept, maxBytes, signal, testBase = '' }) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(urlStr);
    } catch {
      return reject(new XClipError('Invalid URL.', 400));
    }
    const testOk = isAllowedTestUrl(u, testBase);
    if (u.protocol !== 'https:' && !(testOk && u.protocol === 'http:')) {
      return reject(new XClipError('Only HTTPS links are allowed.', 400));
    }
    const mod = u.protocol === 'https:' ? https : http;
    const reqOpts = {
      method: 'GET',
      signal,
      agent: false,
      headers: {
        'user-agent': 'Digress (X thread clipper)',
        accept,
        'accept-encoding': 'identity',
      },
    };
    if (!testOk) reqOpts.lookup = safeLookup;

    const req = mod.request(u, reqOpts, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new XClipError(`Upstream returned HTTP ${res.statusCode}.`, res.statusCode === 404 ? 404 : 502));
      }
      const declared = Number(res.headers['content-length'] || 0);
      if (declared > maxBytes) {
        res.destroy();
        return reject(new XClipError('Response too large.', 413));
      }
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > maxBytes) {
          res.destroy(new XClipError('Response too large.', 413));
          return;
        }
        chunks.push(c);
      });
      res.on('end', () => resolve({ body: Buffer.concat(chunks), headers: res.headers }));
      res.on('error', reject);
    });
    req.setTimeout(FETCH_TIMEOUT_MS, () => req.destroy(new XClipError('Request timed out.', 504)));
    req.on('error', reject);
    req.end();
  });
}

async function defaultFetchJson(urlStr, signal, testBase) {
  const { body } = await getBuffer(urlStr, {
    accept: 'application/json',
    maxBytes: MAX_JSON_BYTES,
    signal,
    testBase,
  });
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    throw new XClipError('Upstream returned invalid JSON.', 502);
  }
}

async function defaultFetchImage(urlStr, signal, testBase) {
  let u;
  try {
    u = new URL(urlStr);
  } catch {
    return null;
  }
  const testOk = isAllowedTestUrl(u, testBase);
  if (!testOk && (u.protocol !== 'https:' || !ALLOWED_IMAGE_HOSTS.has(u.hostname.toLowerCase()))) return null;
  try {
    const { body } = await getBuffer(u.href, {
      accept: 'image/png, image/jpeg, image/webp, image/gif;q=0.9',
      maxBytes: MAX_IMAGE_BYTES,
      signal,
      testBase,
    });
    const type = detectImageType(body);
    if (!type) return null;
    return { data: `data:${type};base64,${body.toString('base64')}`, type };
  } catch {
    return null;
  }
}

function extractArticleText(article) {
  if (!article || typeof article !== 'object') return '';
  const parts = [];
  if (article.title) parts.push(`### ${String(article.title).trim()}`);
  const blocks = article.content && Array.isArray(article.content.blocks) ? article.content.blocks : [];
  if (blocks.length) {
    for (const b of blocks) {
      const t = String((b && b.text) || '').trim();
      if (!t) continue;
      if (b.type === 'header-one' || b.type === 'header-two') parts.push(`#### ${t}`);
      else if (b.type === 'blockquote') parts.push(`> ${t}`);
      else if (b.type === 'unordered-list-item') parts.push(`- ${t}`);
      else parts.push(t);
    }
  } else if (article.preview_text) {
    parts.push(String(article.preview_text).trim());
  }
  return parts.join('\n\n');
}

function collectMediaUrls(media) {
  if (!media || typeof media !== 'object') return [];
  const urls = [];
  if (Array.isArray(media.photos)) {
    for (const p of media.photos) {
      if (p && typeof p.url === 'string' && p.url) urls.push(p.url);
    }
  }
  if (!urls.length && Array.isArray(media.videos)) {
    for (const v of media.videos) {
      if (v && typeof v.thumbnail_url === 'string' && v.thumbnail_url) urls.push(v.thumbnail_url);
    }
  }
  return urls;
}

export function normalizeFxTweet(data, fallbackId = '') {
  const t = data && data.tweet;
  if (!t || typeof t !== 'object') return null;
  const id = String(t.id || fallbackId || '').trim();
  const handleRaw = String((t.author && t.author.screen_name) || '').replace(/^@/, '').trim();
  const handle = handleRaw ? `@${handleRaw}` : '';
  const author = String((t.author && t.author.name) || '').trim();
  const url = t.url || (handleRaw && id ? `https://x.com/${handleRaw}/status/${id}` : '');
  const articleText = extractArticleText(t.article);
  const rawText = String(t.text || '').trim();
  const mainText = articleText
    ? (rawText && !articleText.includes(rawText) ? `${rawText}\n\n${articleText}` : articleText)
    : rawText;

  const q = t.quote && typeof t.quote === 'object' ? t.quote : null;
  const qHandleRaw = q ? String((q.author && q.author.screen_name) || '').replace(/^@/, '').trim() : '';
  const quotedHandle = qHandleRaw ? `@${qHandleRaw}` : '';
  const quotedAuthor = q ? String((q.author && q.author.name) || '').trim() : '';
  const quotedText = q ? String(q.text || '').trim() : '';

  const imgSrcs = collectMediaUrls(t.media);
  const quoteImgSrcs = q ? collectMediaUrls(q.media) : [];
  if (t.article && t.article.cover_media && t.article.cover_media.media_info && t.article.cover_media.media_info.original_img_url) {
    imgSrcs.unshift(t.article.cover_media.media_info.original_img_url);
  }

  return {
    id,
    author,
    handle,
    url,
    mainText,
    quotedAuthor,
    quotedHandle,
    quotedText,
    imgSrcs: [...new Set(imgSrcs)],
    quoteImgSrcs: [...new Set(quoteImgSrcs)],
    parentId: t.replying_to_status ? String(t.replying_to_status).trim() : '',
    parentUser: t.replying_to ? String(t.replying_to).replace(/^@/, '').trim() : '',
    createdAt: t.created_at || '',
  };
}

export function normalizeVxTweet(t, fallbackId = '') {
  if (!t || typeof t !== 'object' || !t.tweetID) return null;
  const id = String(t.tweetID || fallbackId || '').trim();
  const handleRaw = String(t.user_screen_name || '').replace(/^@/, '').trim();
  const handle = handleRaw ? `@${handleRaw}` : '';
  const author = String(t.user_name || '').trim();
  const url = t.tweetURL || (handleRaw && id ? `https://x.com/${handleRaw}/status/${id}` : '');
  const mainText = String(t.text || '').trim();

  const q = t.qrt && typeof t.qrt === 'object' ? t.qrt : null;
  const qHandleRaw = q ? String(q.user_screen_name || '').replace(/^@/, '').trim() : '';
  const quotedHandle = qHandleRaw ? `@${qHandleRaw}` : '';
  const quotedAuthor = q ? String(q.user_name || '').trim() : '';
  const quotedText = q ? String(q.text || '').trim() : '';

  const mediaList = Array.isArray(t.media_extended) ? t.media_extended : [];
  const imgSrcs = mediaList.filter((m) => m && m.type === 'image' && m.url).map((m) => m.url);
  if (!imgSrcs.length) {
    for (const m of mediaList) {
      if (m && m.thumbnail_url) imgSrcs.push(m.thumbnail_url);
    }
  }
  const qMedia = q && Array.isArray(q.media_extended) ? q.media_extended : [];
  const quoteImgSrcs = qMedia.filter((m) => m && m.type === 'image' && m.url).map((m) => m.url);

  return {
    id,
    author,
    handle,
    url,
    mainText,
    quotedAuthor,
    quotedHandle,
    quotedText,
    imgSrcs: [...new Set(imgSrcs)],
    quoteImgSrcs: [...new Set(quoteImgSrcs)],
    parentId: t.replyingToID ? String(t.replyingToID).trim() : '',
    parentUser: t.replyingTo ? String(t.replyingTo).replace(/^@/, '').trim() : '',
    createdAt: t.date || '',
  };
}

const LIST_LINE_RE = /^(?:[-*•]\s+|\d+[.)]\s+)/;

// Preserve intentional line breaks inside a tweet (including blank lines before bullet/numbered lists)
// so Markdown doesn't collapse multi-line posts or quote tweets into one run-on paragraph.
export function formatTweetBody(raw) {
  const s = String(raw || '').replace(/\r\n?/g, '\n').trim();
  if (!s) return '';
  return s.split(/\n{2,}/).map((para) => {
    const lines = para.split('\n').map((l) => l.replace(/[ \t]+$/g, ''));
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.trim()) continue;
      const isList = LIST_LINE_RE.test(line.trimStart());
      const norm = isList && line.trimStart().startsWith('•')
        ? line.replace(/^(\s*)•\s+/, '$1- ')
        : line;
      if (!out.length) {
        out.push(norm);
        continue;
      }
      const prev = out[out.length - 1];
      const prevIsList = LIST_LINE_RE.test(prev.trimStart());
      if (isList && !prevIsList) {
        out.push('\n\n' + norm);
      } else if (isList || prevIsList) {
        out.push('\n' + norm);
      } else {
        out.push('  \n' + norm);
      }
    }
    return out.join('');
  }).filter(Boolean).join('\n\n');
}

export function formatTweetPart(info) {
  const parts = [];
  if (info.author || info.handle) {
    parts.push(`## ${info.author || info.handle}${info.author && info.handle ? ` (${info.handle})` : ''}`);
  }
  const mainBody = formatTweetBody(info.mainText);
  if (mainBody) parts.push(mainBody);
  const quotedBody = formatTweetBody(info.quotedText);
  if (quotedBody) {
    const qHead = (info.quotedAuthor || info.quotedHandle)
      ? `**${info.quotedAuthor || info.quotedHandle}**${info.quotedAuthor && info.quotedHandle ? ` (${info.quotedHandle})` : ''}`
      : '';
    const qBlock = qHead ? `${qHead}\n\n${quotedBody}` : quotedBody;
    parts.push(qBlock.split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n'));
  }
  return parts.join('\n\n') || '(empty post)';
}

export function buildClipPayload(tweets, imageMap, { includeThread = true, maxImages = MAX_DEFAULT_IMAGES } = {}) {
  const list = includeThread ? tweets : tweets.slice(-1);
  if (!list.length) throw new XClipError('No posts to format.', 404);
  const target = list[list.length - 1];
  const text = list.map((t) => formatTweetPart(t)).join('\n\n---\n\n');

  const slots = [];
  const pushSlots = (srcs, tweetIdx, inQuote) => {
    for (const src of srcs || []) slots.push({ src, tweetIdx, inQuote });
  };
  const lastIdx = list.length - 1;
  pushSlots(target.imgSrcs, lastIdx, false);
  for (let i = 0; i < lastIdx; i++) pushSlots(list[i].imgSrcs, i, false);
  pushSlots(target.quoteImgSrcs, lastIdx, true);
  for (let i = 0; i < lastIdx; i++) pushSlots(list[i].quoteImgSrcs, i, true);

  const seenSrc = new Set();
  const images = [];
  for (const slot of slots) {
    if (images.length >= maxImages) break;
    if (seenSrc.has(slot.src)) continue;
    seenSrc.add(slot.src);
    const img = imageMap && imageMap.get(slot.src);
    if (img) {
      images.push({ ...img, tweetIdx: slot.tweetIdx, ...(slot.inQuote ? { inQuote: true } : {}) });
    }
  }

  const who = target.handle || target.author || 'Post';
  const title = list.length > 1 ? `${who} thread (${list.length} tweets)` : `${who} on X`;
  return {
    title,
    url: target.url,
    text,
    images,
    tweetCount: list.length,
  };
}

async function fetchOneTweet(user, id, { fetchJson, signal, testBase }) {
  const safeUser = user && /^[A-Za-z0-9_]{1,30}$/.test(user) ? user : 'i';
  const fxBase = testBase ? `${testBase.replace(/\/+$/, '')}/fx` : 'https://api.fxtwitter.com';
  const vxBase = testBase ? `${testBase.replace(/\/+$/, '')}/vx` : 'https://api.vxtwitter.com';
  let lastErr = null;

  try {
    const data = await fetchJson(`${fxBase}/${safeUser}/status/${id}`, signal, testBase);
    const norm = normalizeFxTweet(data, id);
    if (norm) return { tweet: norm, source: 'fxtwitter' };
  } catch (e) {
    lastErr = e;
  }

  try {
    const data = await fetchJson(`${vxBase}/${safeUser}/status/${id}`, signal, testBase);
    const norm = normalizeVxTweet(data, id);
    if (norm) return { tweet: norm, source: 'vxtwitter' };
  } catch (e) {
    lastErr = lastErr || e;
  }

  throw lastErr || new XClipError('Could not load that post (it may be private or deleted).', 404);
}

/**
 * Fetches an X/Twitter status and walks upward through replying_to_status up to maxTweets.
 * Returns both `thread` and `single` ingestClip-compatible payloads so the UI can toggle
 * scope instantaneously without a second fetch.
 */
export async function fetchXThread(inputUrl, {
  maxTweets = MAX_DEFAULT_TWEETS,
  maxImages = MAX_DEFAULT_IMAGES,
  signal,
  testBase = '',
  fetchJson = defaultFetchJson,
  fetchImage = defaultFetchImage,
} = {}) {
  const parsed = parseXStatusUrl(inputUrl);
  if (!parsed) throw new XClipError('That doesn’t look like an X/Twitter post link.', 400);

  const seen = new Set();
  const chainRev = [];
  let curUser = parsed.user;
  let curId = parsed.id;
  let truncated = false;
  let parentWarning = '';

  while (curId) {
    if (seen.has(curId)) break;
    if (chainRev.length >= maxTweets) {
      truncated = true;
      break;
    }
    seen.add(curId);

    let res;
    try {
      res = await fetchOneTweet(curUser, curId, { fetchJson, signal, testBase });
    } catch (e) {
      if (chainRev.length === 0) {
        if (e instanceof XClipError) throw e;
        throw new XClipError('Could not fetch that post from X (it may be private or deleted).', 502);
      }
      parentWarning = 'An earlier post in this thread was unavailable (deleted or private).';
      break;
    }

    chainRev.push(res.tweet);
    curId = res.tweet.parentId;
    curUser = res.tweet.parentUser || 'i';
  }

  const tweets = chainRev.reverse();
  const target = tweets[tweets.length - 1];

  const candidateSrcs = [...new Set([
    ...target.imgSrcs,
    ...tweets.slice(0, -1).flatMap((t) => t.imgSrcs),
    ...target.quoteImgSrcs,
    ...tweets.slice(0, -1).flatMap((t) => t.quoteImgSrcs),
  ])].slice(0, maxImages);

  const imageMap = new Map();
  const downloaded = await Promise.all(candidateSrcs.map(async (src) => [src, await fetchImage(src, signal, testBase)]));
  for (const [src, img] of downloaded) {
    if (img) imageMap.set(src, img);
  }

  return {
    truncated,
    warning: parentWarning,
    thread: buildClipPayload(tweets, imageMap, { includeThread: true, maxImages }),
    single: buildClipPayload(tweets, imageMap, { includeThread: false, maxImages }),
  };
}
