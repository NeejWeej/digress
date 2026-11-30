// Markdown flows as the reader resizes the pane. Locate the top and bottom of a snip
// relative to the rendered blocks they touch, independently of the saved screenshot.
import { charPos, flatLen } from './anchors.js';
import { IMG_MAX } from './media.js';
import { color } from './state.js';

export const snipBlocks = body => [...body.children].filter(el => !el.matches('.snipbox,.dmark,.dregion,sup.fn'));

export function captureSnipBox(body, rect, wordless) {
  const bounds = body.getBoundingClientRect();
  const elements = snipBlocks(body);
  const blocks = elements.map(el => el.getBoundingClientRect());
  function edgeAt(y) {
    let distance = Infinity, edge;
    blocks.forEach((b, index) => {
      const gap = Math.max(b.top - y, y - b.bottom, 0);
      if (b.height && gap < distance) {
        distance = gap;
        edge = { index, fraction: (y - b.top) / b.height };
      }
    });
    return edge;
  }
  const top = edgeAt(bounds.top + rect.y), bottom = edgeAt(bounds.top + rect.y + rect.h);
  if (wordless && top) {
    const block = elements[top.index];
    top.offset = charPos(body, block, 0) + flatLen(block) * Math.max(0, Math.min(1, top.fraction));
  }
  if (top && bottom && bounds.width) return { captureWidth: body.offsetWidth, x: rect.x / bounds.width, w: rect.w / bounds.width, top, bottom };
}

// The rasterizer samples at 2x until IMG_MAX. An uncapped older shot therefore
// tells us its original CSS width even though its box only stored fractions.
function captureWidth(box, shot) {
  if (Number.isFinite(box.captureWidth) && box.captureWidth > 0) return box.captureWidth;
  if (box.w > 0 && shot.w > 0 && shot.h > 0 && Math.max(shot.w, shot.h) < IMG_MAX) {
    return shot.w / (2 * box.w);
  }
}

function enclosedBlock(blocks, box) {
  const first = box.top.index + (box.top.fraction >= 1 ? 1 : 0);
  const last = box.bottom.index - (box.bottom.fraction <= 0 ? 1 : 0);
  return first === last ? blocks[first] : null;
}

export function drawSnipBoxes(body, branches, marker) {
  const blocks = snipBlocks(body), regions = [];
  // Redo/edit shares the captured box. Keep its badges together.
  const byBox = new Map();
  for (const t of branches) {
    const box = t.anchorBox;
    if (!t.anchorShot || !box) continue;
    const validEdge = edge => Number.isInteger(edge?.index) && edge.index >= 0 && edge.index < blocks.length && Number.isFinite(edge.fraction);
    const badge = body.querySelector('sup.fn[data-tid="' + CSS.escape(t.id) + '"]');
    if (!validEdge(box.top) || !validEdge(box.bottom) || !Number.isFinite(box.x) || !Number.isFinite(box.w)) {
      continue;
    }
    const key = JSON.stringify(box);
    let el = byBox.get(key);
    if (!el) {
      el = document.createElement('div');
      el.className = 'dregion text-snip';
      el.dataset.tid = t.id;
      el.style.setProperty('--c', color(t));
      el.style.left = (100 * box.x) + '%';
      el.style.width = (100 * box.w) + '%';
      body.append(el);
      byBox.set(key, el);
      const block = enclosedBlock(blocks, box);
      const width = captureWidth(box, t.anchorShot);
      const equation = block?.matches('p') && block.childElementCount === 1
        && block.firstElementChild.matches('.math.display') && [...block.childNodes].every(
          n => n === block.firstElementChild || !n.textContent.trim());
      if (equation && width) {
        // Display math stays centered at its typeset width. Clip the original
        // horizontal crop at the pane edges when the reader narrows the pane.
        const inset = fraction => `clamp(0px, calc(50% + ${(fraction - 0.5) * width}px), 100%)`;
        el.style.left = inset(box.x);
        el.style.right = inset(1 - box.x - box.w);
        el.style.width = 'auto';
      }
      const textWidth = width && t.anchorRange && badge && block?.matches('p,h1,h2,h3,h4,h5,h6')
        && !block.querySelector('.math,img,svg') ? width : null;
      regions.push({ el, box, textWidth });
    }
    if (!badge) el.append(marker(t));
  }
  if (!regions.length) return;
  function position() {
    const b = body.getBoundingClientRect();
    if (!b.height || !body.offsetHeight) return;
    const scale = b.height / body.offsetHeight;
    const edgeY = edge => {
      const r = blocks[edge.index].getBoundingClientRect();
      return (r.top - b.top + edge.fraction * r.height) / scale - body.clientTop;
    };
    const width = body.offsetWidth;
    for (const { el, box, textWidth } of regions) {
      // The existing clickable text highlight follows individual line fragments
      // during reflow. A single rectangle would cover unrelated words.
      if (textWidth) {
        const hidden = Math.abs(width - textWidth) > 2;
        if (el.hidden !== hidden) el.hidden = hidden;
      }
      const top = edgeY(box.top);
      el.style.top = top + 'px';
      el.style.height = Math.max(1, edgeY(box.bottom) - top) + 'px';
    }
  }
  const observer = new ResizeObserver(position);
  observer.observe(body);
  for (const { box } of regions) {
    observer.observe(blocks[box.top.index]);
    observer.observe(blocks[box.bottom.index]);
  }
  position();
  // Leave text selection, hyperlinks and image controls underneath the tint usable.
  body.addEventListener('click', e => {
    if (!getSelection().isCollapsed || e.target.closest('a,button,input,.anchor,sup.fn,.dimg') || body.closest('.snipping') || body.querySelector('.snipbox')) return;
    for (const { el } of regions) {
      const r = el.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) continue;
      const badge = body.querySelector('sup.fn[data-tid="' + CSS.escape(el.dataset.tid) + '"]');
      if (badge) { e.stopPropagation(); badge.click(); }
      return;
    }
  });
  return () => observer.disconnect();
}
