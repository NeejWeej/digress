// Authored from scratch. No export, browser storage, account, clock or machine identifiers.
import { chapters } from './chapters.mjs';
import { overview, sunset } from './answers.js';

export function makeSample(sky) {
  const c = {
    id: 'demo-sky', title: 'Why is the sky blue?', titleKept: true,
    threads: { main: { id: 'main', parent: null, title: 'Main thread', colorIdx: -1 } },
    msgs: {}, order: {}, nextColor: 0,
  };
  function pair(thread, question, answer) {
    const q = 'q' + thread, a = 'a' + thread;
    c.msgs[q] = { id: q, role: 'user', thread, content: question };
    c.msgs[a] = { id: a, role: 'assistant', thread, content: answer };
    c.order[thread] = [q, a];
  }
  // Anchors count the visible non-space characters. Only plain text and headings precede
  // these phrases. The browser walkthrough checks the highlights on the built-in example.
  function branch(id, parent, phrase, question, reply) {
    const anchorMsg = 'a' + parent;
    const text = c.msgs[anchorMsg].content.replace(/^## /gm, '');
    const start = text.indexOf(phrase);
    if (start < 0 || start !== text.lastIndexOf(phrase)) throw new Error('Ambiguous tour anchor ' + phrase);
    const length = s => s.replace(/\s/g, '').length;
    const s = length(text.slice(0, start));
    c.threads[id] = { id, parent, title: question, anchorMsg, anchorText: phrase,
      anchorRange: { s, e: s + length(phrase) }, colorIdx: c.nextColor++ };
    pair(id, question, reply);
  }
  pair('main', c.title, overview);
  branch('sunset', 'main', 'a longer path', 'Then why are sunsets red?', sunset);
  branch('violet', 'main', 'Blue light', 'Why not violet?',
    'Violet scatters even more readily than blue. But less violet light reaches us, and our eyes are less sensitive to it. We see the mixture as blue.');
  branch('eyes', 'violet', 'our eyes', 'Would another animal see the same blue?',
    'Color depends on the eye as well as the light. Many birds see ultraviolet wavelengths that people cannot. The same sky gives them a different set of signals.');
  branch('clouds', 'main', 'Cloud droplets', 'Why are rain clouds dark?',
    'Sunlight can bounce through many droplets before it escapes. A thick cloud sends much of it back toward space, leaving the underside in shadow.');
  branch('shadow', 'clouds', 'back toward space', 'What do clouds look like from above?',
    'From a plane above a cloud deck you see the light reflected from the top. The very same cloud can look brilliant white above and dark gray below.');
  branch('twilight', 'main', 'twilight', 'Why is there still light after sunset?',
    'The horizon blocks your direct view of the Sun first. Higher layers of air stay in sunlight a little longer and scatter some of it down toward you.');
  c.msgs.summary = { id: 'summary', role: 'note', thread: 'main', fromThread: 'sunset', upTo: 'asunset',
    content: '- A lower Sun means a longer path through air. More blue light scatters away, leaving a warmer beam.' };
  c.order.main.push('summary');
  const pages = {
    guide: { id: 'guide', title: 'Field guide', kind: 'md', content: `# A sky watcher’s field guide

The color you see depends on where you look. These links take you back to the questions behind the observations.

## In daylight

- [The blue sky](#ref=t/main/m/amain) · Air scatters short wavelengths more strongly.
- [Why not violet?](#ref=t/violet/m/aviolet) · Our eyes matter, too.
- [From a plane](#ref=t/shadow/m/ashadow) · The bright tops of dark clouds.

## On the horizon

- [Why sunsets turn red](#ref=t/sunset/m/asunset) · Follow the light through a longer stretch of air.
- [Twilight](#ref=t/twilight/m/atwilight) · The sky stays lit after the ground falls into shadow.

[Move the sun in Sky study](#wiki/sky) · [Try the Digress walkthrough](#wiki/tour)` },
    sky: { id: 'sky', title: 'Sky study', kind: 'html', content: sky },
    tour: { id: 'tour', title: 'Using Digress', kind: 'md', content: '# Try Digress\n\n' +
      'Start in [the original answer](#ref=t/main/m/amain) or [the sunset branch](#ref=t/sunset/m/asunset). ' +
      'The browser demo has prepared answers for “What about the Moon?” and “Where did the blue go?”\n\n' +
      chapters.map(ch => '## ' + ch.label + '\n\n' + ch.intro + '\n\n' +
        ch.steps.map(([, instruction], i) => (i + 1) + '. ' + instruction).join('\n') + '\n\n' + ch.extra).join('\n\n') },
  };
  c.wiki = { pages, order: Object.keys(pages) };
  return { digress: 1, conversations: [c] };
}
