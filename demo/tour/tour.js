// No app startup, connections or browser storage. Only public, built-in example content.
import { createAppearance } from '../../js/appearance.js';

const $ = selector => document.querySelector(selector);
const all = selector => [...document.querySelectorAll(selector)];
const sky = $('#sky');

// Show the very same HTML page that's in the downloadable Wiki. The opaque frame
// only receives the authored page and palette. Ignore all requests for app actions.
function syncSky(initial = false) {
  const style = getComputedStyle(document.documentElement);
  const vars = {};
  for (const key of ['--panel', '--ink', '--accent', '--sans']) vars[key] = style.getPropertyValue(key).trim();
  const msg = { type: 'wiki:theme', vars, mode: document.documentElement.dataset.mode };
  if (initial) Object.assign(msg, { type: 'wiki:render', pageId: 'sky', html: $('#landscape').content.textContent });
  sky.contentWindow.postMessage(msg, '*');
}
window.addEventListener('message', e => {
  if (e.source === sky.contentWindow && e.data?.type === 'ready') syncSky(true);
});
sky.src = 'wiki-frame.html';

const toggle = $('#chapter-toggle');
const links = all('#chapter-list a');
const stops = links.map(link => $(link.hash));
let active = -1;
function followScroll() {
  // Track the chapter at the reading edge even when two are on screen, including the short last one.
  const end = window.scrollY + innerHeight >= document.documentElement.scrollHeight - 3;
  let i = 0;
  while (i + 1 < stops.length && (end || stops[i + 1].getBoundingClientRect().top < 154)) i++;
  if (active === i) return;
  if (active >= 0) links[active].removeAttribute('aria-current');
  active = i;
  links[i].setAttribute('aria-current', 'location');
  toggle.textContent = 'Chapters · ' + links[i].lastChild.textContent;
}
function showChapters(on) {
  toggle.setAttribute('aria-expanded', String(on));
}
toggle.onclick = () => showChapters(toggle.getAttribute('aria-expanded') !== 'true');
document.addEventListener('click', e => {
  if (!e.target.closest('#chapter-toggle')) showChapters(false);
});
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (toggle.getAttribute('aria-expanded') === 'true') { showChapters(false); toggle.focus(); }
});
window.addEventListener('scroll', followScroll, { passive: true });
window.addEventListener('resize', followScroll);
document.fonts.ready.then(followScroll);
followScroll();

const viewer = $('#viewer');
const pan = $('.pan');
const magnify = $('#magnify');
const full = $('.pan img');
const fullCue = $('.pan .cue');
let playing = null;
let enlarged = null;
function placeBox(el, rect) {
  el.hidden = !rect;
  if (!rect) return;
  const [left, top, width, height] = rect.split(',').map(n => n + '%');
  Object.assign(el.style, { left, top, width, height });
}
// The reading screenshots contain real PDF pages. Put just those pixels on
// .dpage canvases so the app's CSS can preview every paper setting, even zoomed.
function setFrame(img, src, pages) {
  if (img.getAttribute('src') === src) return;
  const frame = img.parentElement;
  frame.querySelectorAll('.dpage').forEach(page => page.remove());
  // Lazy images may still be far below the viewport. Wait for the current
  // frame's load event instead of forcing a decode (or decoding an old frame).
  img.onload = pages ? () => {
    for (const rect of pages.split(';')) {
      const page = document.createElement('span');
      page.className = 'dpage';
      page.setAttribute('aria-hidden', 'true');
      placeBox(page, rect);
      const [x, y, w, h] = rect.split(',').map((n, i) =>
        Math.round(n * (i % 2 ? img.naturalHeight : img.naturalWidth) / 100));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      canvas.getContext('2d').drawImage(img, x, y, w, h, 0, 0, w, h);
      page.append(canvas);
      img.after(page);
    }
  } : null;
  img.src = src;
}
function centerViewer() {
  const target = fullCue.hidden ? full : fullCue;
  pan.scrollTo(target.offsetLeft + (target.offsetWidth - pan.clientWidth) / 2,
    target.offsetTop + (target.offsetHeight - pan.clientHeight) / 2);
}
function zoom(on) {
  pan.classList.toggle('zoomed', on);
  magnify.setAttribute('aria-pressed', String(on));
  magnify.textContent = on ? 'Fit' : 'Zoom in';
  centerViewer();
}
magnify.onclick = full.onclick = () => zoom(!pan.classList.contains('zoomed'));
$('#dismiss').onclick = () => viewer.close();
viewer.onclose = () => { enlarged = null; zoom(false); };
viewer.querySelector('.before').onclick = () => enlarged.move(-1);
viewer.querySelector('.after').onclick = () => enlarged.move(1);
viewer.onkeydown = e => {
  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
    e.preventDefault();
    enlarged.move(e.key === 'ArrowRight' ? 1 : -1);
  }
};

function lesson(article) {
  const find = selector => article.querySelector(selector);
  const play = find('.play-lesson');
  const image = find('img');
  image.addEventListener('load', () => image.classList.add('switch'));
  const cue = find('.cue');
  const steps = [...article.querySelectorAll('[data-image]')];
  const last = steps.length - 1;
  let index = 0, timer, version = 0;
  const reel = { move: delta => show(index + delta), stop, updateImage };
  function updateImage() {
    const dark = document.documentElement.dataset.mode === 'dark';
    const { image: key, cue: lightCue, cueDark, pages: lightPages, pagesDark } = steps[index].dataset;
    const src = 'demo/tour/' + key + (dark ? '-dark' : '') + '.webp';
    const pages = dark ? pagesDark : lightPages;
    setFrame(image, src, pages);
    const rect = dark ? cueDark : lightCue;
    placeBox(cue, rect);
    if (enlarged === reel) {
      setFrame(full, src, pages);
      placeBox(fullCue, rect);
      centerViewer();
    }
  }
  updateImage();
  function stop() {
    version++;
    clearTimeout(timer);
    if (playing === reel) playing = null;
    play.classList.remove('playing');
    play.setAttribute('aria-label', 'Play steps');
  }
  function show(i, autoplay = false) {
    if (!autoplay) stop();
    index = (i + steps.length) % steps.length;
    steps.forEach((button, n) => button.setAttribute('aria-pressed', String(index === n)));
    const step = steps[index];
    find('.count').textContent = (index + 1) + ' / ' + steps.length;
    image.classList.remove('switch');
    updateImage();
    image.alt = find('.instruction').textContent = step.textContent;
    if (enlarged === reel) {
      full.alt = $('.viewer-steps p').textContent = image.alt;
    }
  }
  function advance() {
    show(index + 1, true);
    if (index === last) { stop(); return; }
    schedule();
  }
  function schedule() {
    // Give each caption reading time after its frame actually loads, including on a slow connection.
    const start = ++version;
    image.decode().then(() => {
      if (playing === reel && start === version) timer = setTimeout(advance, 4500);
    }, () => { if (start === version) stop(); });
  }
  play.onclick = () => {
    if (playing === reel) { stop(); return; }
    playing?.stop();
    if (index === last) show(0);
    playing = reel;
    play.classList.add('playing');
    play.setAttribute('aria-label', 'Pause steps');
    schedule();
  };
  steps.forEach((step, i) => { step.onclick = () => show(i); });
  find('.before').onclick = () => reel.move(-1);
  find('.after').onclick = () => reel.move(1);
  find('.enlarge').onclick = () => {
    playing?.stop();
    enlarged = reel;
    $('.viewer-head strong').textContent = article.querySelector('.caption').textContent;
    show(index);
    viewer.showModal();
    zoom(innerWidth <= 700 && !fullCue.hidden);
  };
  return reel;
}
const reels = all('.lesson').map(lesson);
document.addEventListener('visibilitychange', () => { if (document.hidden) playing?.stop(); });

const { themeB } = createAppearance({
  settings: { theme: 'system' },
  saveSettings() {}, // A preview lasts for this page, independent of the app's saved choices.
  syncWikiTheme: syncSky,
  onThemeChange() {
    playing?.stop();
    for (const reel of reels) reel.updateImage();
  },
});
themeB.addEventListener('click', () => showChapters(false));
