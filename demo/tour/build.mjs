// Build a separate static document. The tour never boots the demo connector or app.
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import path from 'node:path';
import { chapters } from './chapters.mjs';
import { makeSample } from './sample.mjs';

const source = file => new URL(file, import.meta.url);
const read = file => readFileSync(source(file), 'utf8');
const esc = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const number = i => String(i + 1).padStart(2, '0');

function chapter({ id, title, label, intro, steps, extra }, i, focus) {
  const [, description] = steps[0];
  const buttons = steps.map(([key, text], index) => {
    const cues = ['', '-dark'].map(suffix => {
      const { cue, pages = [] } = focus[key + suffix + '.webp'] || {};
      function rect(coords) {
        if (coords.length !== 4 || !coords.every(n => Number.isFinite(n) && n >= 0 && n <= 100))
          throw new Error('Invalid screenshot bounds for ' + key);
        return coords.join(',');
      }
      return (cue ? ` data-cue${suffix}="${rect(cue)}"` : '') +
        (pages.length ? ` data-pages${suffix}="${pages.map(rect).join(';')}"` : '');
    }).join('');
    return `<button type="button" data-image="${key}"${cues} aria-label="Step ${index + 1}" aria-pressed="${index === 0}"><span hidden>${esc(text)}</span></button>`;
  }).join('');
  return `<article class="lesson" id="${id}" aria-labelledby="${id}-title">
    <p class="caption"><span>${number(i)}</span> ${esc(label)}</p>
    <h2 id="${id}-title">${esc(title)}</h2>
    <p class="lead">${esc(intro)}</p>
    <div class="reel" aria-label="${esc(label)} walkthrough" role="group">
      <button type="button" class="enlarge" aria-label="Enlarge ${esc(label)} screenshot">
        <img width="1120" height="680" alt="${esc(description)}" loading="lazy">
        <span class="cue" aria-hidden="true" hidden></span>
        <span class="zoom-mark" aria-hidden="true"></span>
      </button>
      <div class="controls">
        <button type="button" class="play-lesson" aria-label="Play steps"><span></span></button>
        <div class="steps">${buttons}</div>
        <span class="count">1 / ${steps.length}</span>
        <button type="button" class="before" aria-label="Previous step">←</button>
        <button type="button" class="after" aria-label="Next step">→</button>
      </div>
      <p class="instruction" aria-live="polite">${esc(description)}</p>
    </div>
    <p class="aside">${esc(extra)}</p>
  </article>`;
}

export function buildTour(out, html, recording) {
  const dir = path.join(out, 'demo', 'tour');
  mkdirSync(dir, { recursive: true });
  // Reuse the real pre-paint theme/font code, stopping before it reads saved app settings.
  // No separate theme registry to go stale. Fail closed if that boundary moves.
  const boot = html.match(/<script>(\s*\/\* Themes:[\s\S]*?)\(function\(\)\{var s=\{\};try\{s=JSON\.parse\(localStorage/);
  if (!boot || /<\/script>|localStorage|sessionStorage|indexedDB/.test(boot[1])) throw new Error('Check the tour appearance bootstrap');
  writeFileSync(path.join(dir, 'appearance.js'), boot[1] + "applyTheme('system'); BASE_FONTS.forEach(fontCss); applyFont('default');\n");
  for (const f of ['tour.css', 'tour.js', 'answers.js']) copyFileSync(source(f), path.join(dir, f));
  const sky = read('sky.html');
  const archive = makeSample(sky);
  const [conversation] = archive.conversations;
  const bytes = gzipSync(JSON.stringify(archive), { level: 9 });
  bytes[9] = 255; // gzip OS field, unknown on every build machine
  // A normal conversation address. Both the tour and the demo work under a subpath.
  const sunset = conversation.threads.sunset.id;
  const target = new URLSearchParams({ c: conversation.id, t: sunset, m: conversation.order[sunset][1] });
  const example = esc('./#' + target);
  writeFileSync(path.join(dir, 'sky.digress'), bytes);
  const frameNames = new Set();
  for (const { steps } of chapters) for (const [key] of steps) {
    if (!/^[a-z]+$/.test(key) || frameNames.has(key)) throw new Error('Invalid or duplicate frame ' + key);
    frameNames.add(key);
    if (!recording) for (const variant of ['', '-dark']) {
      const name = key + variant + '.webp';
      copyFileSync(source('frames/' + name), path.join(dir, name));
    }
  }
  const nav = chapters.map((ch, i) =>
    `<a href="#${ch.id}"><span>${number(i)}</span>${esc(ch.label)}</a>`).join('');
  const focus = recording ? {} : JSON.parse(read('frames/focus.json'));
  const lessons = chapters.map((ch, i) => chapter(ch, i, focus)).join('\n');
  const parts = { nav, sky: esc(sky), example, lessons, first: chapters[0].id };
  writeFileSync(path.join(out, 'tour.html'), read('page.html').replace(/{{(\w+)}}/g, (_, k) => {
    if (!Object.hasOwn(parts, k)) throw new Error('Unknown tour field ' + k);
    return parts[k];
  }));
  return conversation;
}
