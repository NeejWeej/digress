// A temporary map. Only the explicit jump callback can change the underlying workspace.
import { branchNum, color, ic } from './state.js';
import { plain, trunc } from './text.js';

const W = 300, H = 154, STEP = 200;
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const home = { pitch: -14, yaw: 23 };
// Keep only the control's size and relative position across visits in this page.
const minCube = 76, gripHeight = 38;
let cubeSpot = { x:1, y:0 }, cubeSize = minCube;
let gripLeft = true, gripTop = false;

// Reserve a row for each leaf. Side questions advance to the right. Alternatives
// sit above and behind their original, with space for their own descendants.
function layout(conv, kidsOf) {
  const nodes = [];
  let row = 0;
  function place(id, parent, x, z) {
    const n = { id, parent, x, z, index: nodes.length };
    nodes.push(n);
    const kids = kidsOf(id);
    const alts = kids.filter(t => t.alt);
    for (const [i,t] of alts.entries()) {
      const depth = alts.length - i;
      const alt = place(t.id, n, x, z - Math.min(depth, 6)*260);
      alt.take = i+1;
    }
    const branches = [];
    for (const t of kids) if (!t.alt) branches.push(place(t.id, n, x + W + 124, z - 70));
    n.y = branches.length ? (branches[0].y + branches.at(-1).y) / 2 : row++ * STEP;
    return n;
  }
  place(conv.doc ? 'doc' : 'main', null, 0, 0);
  return nodes;
}

function describe(n, conv, threadModel) {
  const t = conv.threads[n.id], ids = conv.order[n.id] || [];
  const first = role => {
    for (const id of ids) {
      const m = conv.msgs[id];
      if (m?.role === role && m.content) return plain(m.content.slice(0, 600));
    }
    return '';
  };
  n.label = !t ? 'Document' : n.id === 'main' ? 'Main thread' : t.alt ? 'Alternative ' + n.take : 'Branch ' + branchNum(t);
  n.title = !t ? conv.doc.name : trunc(first('user') || t.title || n.label, 96);
  n.preview = !t ? 'Source document' : trunc(first('assistant') || t.anchorText || 'No reply yet', 180);
  n.meta = t ? threadModel(n.id) : (conv.doc.kind || 'Document').toUpperCase();
  n.count = t ? ids.length + (ids.length === 1 ? ' message' : ' messages') : '';
  n.color = t?.parent ? color(t) : 'var(--accent)';
}

function card(n) {
  const el = document.createElement('button');
  el.className = 'space-card';
  el.tabIndex = -1; // The card picker also reaches every offscreen card.
  el.dataset.thread = n.id;
  el.style.setProperty('--tone', n.color);
  el.style.transform = `var(--orbit) translate3d(${n.x - W/2}px,${n.y - H/2}px,${n.z}px) var(--face,)`;
  el.innerHTML = '<span><b></b></span><strong></strong><span class="space-excerpt"></span>';
  el.querySelector('b').textContent = n.label;
  for (const text of [n.meta, n.count]) {
    if (!text) continue;
    const detail = document.createElement('small');
    detail.textContent = text;
    el.firstElementChild.append(detail);
  }
  el.querySelector('strong').textContent = n.title;
  el.lastElementChild.textContent = n.preview;
  return el;
}

// A branch curves across X/Z, a stack of versions curves out to the left.
// Keep the full stroke inside the SVG viewport. Chromium can clip negative
// coordinates on a composited plane even with overflow:visible.
function connector(n) {
  const p = n.parent, stack = p.x === n.x;
  const x = p.x + (stack ? -W/2 : W/2), dy = n.y - p.y, dz = n.z - p.z;
  const dx = n.x - W/2 - x;
  const w = stack ? 0 : Math.hypot(dx, dz), h = stack ? Math.hypot(dy, dz) : dy;
  const bend = stack ? -Math.min(180, 48 + h*.08) : w/2;
  const left = Math.min(0, bend)-6, top = Math.min(0, h)-6;
  const rotation = stack ? `rotateX(${Math.atan2(dz,dy)}rad)` : `rotateY(${Math.atan2(-dz,dx)}rad)`;
  const edge = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  edge.style.transform = `var(--orbit) translate3d(${x}px,${p.y}px,${p.z}px) ${rotation} translate(${left}px,${top}px)`;
  edge.style.width = w-left+6 + 'px';
  edge.style.height = Math.max(0,h)-top+6 + 'px';
  edge.style.color = n.color;
  edge.innerHTML = `<g transform="translate(${-left} ${-top})"><path d="M0 0 C${bend} 0,${bend} ${h},${w} ${h}" ${stack ? 'stroke-dasharray="8 6"' : ''}/><circle r="4"/><circle cx="${w}" cy="${h}" r="4"/></g>`;
  return edge;
}

export function explore({ conv, start, kidsOf, threadModel, signal, close, jump }) {
  const nodes = layout(conv, kidsOf);
  let current = nodes.find(n => n.id === start) || nodes[0];
  const dialog = document.createElement('dialog');
  dialog.className = 'space-map';
  dialog.setAttribute('aria-label', '3D Canvas');
  dialog.innerHTML = `
    <header><b>${ic('cube')}3D Canvas</b>
      <button data-help aria-label="3D Canvas controls" title="3D Canvas controls (?)" aria-expanded="false" aria-controls="spaceHelp"><i>?</i></button>
      <aside id="spaceHelp" aria-label="3D Canvas controls" hidden>
        <div><button data-input="touch">Touch</button><button data-input="mouse">Mouse &amp; keys</button></div>
        <dl></dl>
        <dl>
          <dt>Fit</dt><dd>Show the whole tree</dd>
          <dt>Grip</dt><dd>Drag the dots to move the cube. Tap them to put it back.</dd>
          <dt>Size</dt><dd>Drag the striped corner to resize the cube.</dd>
          <dt>Open in 2D</dt><dd>Go to the selected card in Canvas</dd>
        </dl>
      </aside>
      <span></span>
      <button data-jump>${ic('canvas')}Open in 2D</button>
      <button data-exit aria-label="Exit 3D Canvas" title="Exit 3D Canvas (Esc)">${ic('x')}</button>
    </header>
    <div class="space-stage">
      <div class="space-world"></div>
      <div class="space-nav">
        <button data-home title="Drag to orbit. Click to reset the view" aria-label="Reset 3D view">
          <span class="space-cube"><i></i><i></i><i></i><i></i><i></i></span>
        </button>
        <button data-grip title="Drag to move the cube. Click to return it to the corner" aria-label="Return cube to corner"></button>
        <button data-resize role="slider" aria-label="Cube size" title="Drag to resize the cube, or use the arrow keys"></button>
      </div>
    </div>
    <footer>
      <div class="space-picker">
        <button data-prev aria-label="Previous card">${ic('back')}</button>
        <label><small></small><select aria-label="Focus card"></select>${ic('chev')}</label>
        <button data-next aria-label="Next card">${ic('back')}</button>
      </div>
      <div class="space-tools">
        <button data-out aria-label="Zoom out">${ic('minus')}</button>
        <button data-fit title="Fit all cards">Fit</button>
        <button data-in aria-label="Zoom in">${ic('plus')}</button>
      </div>
    </footer>`;
  const el = selector => dialog.querySelector(selector);
  const stage = el('.space-stage'), world = el('.space-world'), cube = el('.space-cube'), picker = el('select');
  el('header span').textContent = conv.title || 'New conversation';
  world.style.setProperty('--w', W + 'px');
  world.style.setProperty('--h', H + 'px');
  const options = document.createDocumentFragment();
  for (const n of nodes) {
    describe(n, conv, threadModel);
    options.append(new Option(n.take ? n.label + ' · ' + n.title + ' · ' + (n.meta || n.count) : n.title, n.id));
  }
  picker.append(options);

  const cam = { ...home, x: 0, y: 0, k: 1 };
  let frame = 0, rect;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  function rotation() {
    return new window.DOMMatrix().rotateAxisAngle(1, 0, 0, cam.pitch).rotateAxisAngle(0, 1, 0, cam.yaw);
  }
  // Keep an extra screen of cards around the viewport for glides. On large
  // trees, the browser then only resolves transforms for the local neighborhood.
  function showNearby(m, center) {
    const halfW = rect.width / cam.k + W, halfH = rect.height / cam.k + H;
    const cx = center.x - cam.x / cam.k, cy = center.y - cam.y / cam.k;
    for (const n of nodes) {
      const x = m.m11*n.x + m.m21*n.y + m.m31*n.z - cx;
      const y = m.m12*n.x + m.m22*n.y + m.m32*n.z - cy;
      const visible = Math.abs(x) < halfW && Math.abs(y) < halfH;
      if (visible && !n.card) {
        n.card = card(n);
        n.card.setAttribute('aria-pressed', String(n === current));
        world.append(n.card);
      } else if (!visible && n.card) {
        n.card.remove(); n.card = null;
      }
      // A link may cross the viewport even when both ends are outside.
      const p = n.parent;
      n.left = x; n.top = y;
      if (!p) continue;
      const crosses = Math.min(p.left,x) < halfW && Math.max(p.left,x) > -halfW &&
                      Math.min(p.top,y) < halfH && Math.max(p.top,y) > -halfH;
      if (crosses && !n.edge) {
        n.edge = connector(n);
        n.edge.classList.toggle('trail', !!n.trail);
        world.prepend(n.edge);
      } else if (!crosses && n.edge) {
        n.edge.remove(); n.edge = null;
      }
    }
  }
  function paint() {
    frame = 0;
    // Fingers report separate moves. Read both together before deciding intent.
    if (gesture) movePair();
    // Compose the rotation with each plane's placement. Software WebKit
    // flattens nested 3D transforms before painting, losing their Z offsets.
    const m = rotation(), center = m.transformPoint(current);
    const orbit = `rotateX(${cam.pitch}deg) rotateY(${cam.yaw}deg)`;
    if (cube.style.getPropertyValue('--orbit') !== orbit) {
      // All cards are parallel. Turn their shared face around its own center
      // when the normal points away, keeping each button and its hit area.
      dialog.classList.toggle('from-behind', m.m33 < 0);
      world.classList.toggle('edge-on', Math.abs(m.m11) < .012);
      world.style.setProperty('--orbit', orbit);
      cube.style.setProperty('--orbit', orbit);
    }
    showNearby(m, center);
    const {x,y} = center;
    world.style.transform = `translate(${cam.x}px,${cam.y}px) scale(${cam.k}) translate(${-x}px,${-y}px)`;
    world.classList.toggle('far', cam.k < .55);
  }
  function draw(glide = false) {
    world.classList.toggle('glide', glide && !reduced.matches);
    if (!frame) frame = requestAnimationFrame(paint);
  }
  const readingZoom = () => clamp(Math.min((rect.width-34)/W, (rect.height-24)/H), .1, 1.12);
  function select(n) {
    for (let p = current; p; p = p.parent) { p.trail = false; p.edge?.classList.remove('trail'); }
    current.card?.setAttribute('aria-pressed', 'false');
    current = n;
    for (let p = n; p; p = p.parent) { p.trail = true; p.edge?.classList.add('trail'); }
    n.card?.setAttribute('aria-pressed', 'true');
    picker.value = n.id;
    el('label small').textContent = `${n.index + 1} / ${nodes.length}`;
    el('[data-prev]').disabled = !n.index;
    el('[data-next]').disabled = n.index === nodes.length - 1;
  }
  function focus(n) {
    select(n);
    cam.x = cam.y = 0;
    cam.k = Math.max(cam.k, readingZoom());
    // Jump directly across long distances instead of flying through empty space.
    draw(!!n.card);
  }
  function reset() {
    Object.assign(cam, home, { x: 0, y: 0, k: readingZoom() });
    draw(true);
  }
  function fit(initial = false) {
    // Match the orthographic CSS rotation. Include the projected corners of each
    // card, even if the camera has been orbited since the last fit.
    const m = rotation();
    const w = Math.abs(m.m11)*W + Math.abs(m.m21)*H, h = Math.abs(m.m12)*W + Math.abs(m.m22)*H;
    let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
    for (const n of nodes) {
      const {x,y} = m.transformPoint({ x:n.x-current.x, y:n.y-current.y, z:n.z-current.z });
      l = Math.min(l,x); t = Math.min(t,y); r = Math.max(r,x); b = Math.max(b,y);
    }
    const k = Math.min(1.12, (rect.width - 64)/(r-l+w), (rect.height - 64)/(b-t+h));
    // Open on the whole tree when readable. Otherwise show the neighborhood
    // of the starting card and leave Fit available for a distant overview.
    cam.k = Math.max(initial ? Math.min(.66, readingZoom()) : .001, k);
    const roomX = Math.max(0, (rect.width - w*cam.k)/2 - 32);
    const roomY = Math.max(0, (rect.height - h*cam.k)/2 - 32);
    cam.x = clamp(-(l+r)*cam.k/2, -roomX, roomX);
    cam.y = clamp(-(t+b)*cam.k/2, -roomY, roomY);
    if (initial && !world.style.transform) paint();
    else draw(!initial);
  }
  function zoom(factor, x = 0, y = 0) {
    const k = clamp(cam.k*factor, Math.min(.1, cam.k), 2.5);
    cam.x = x - (x-cam.x)*k/cam.k;
    cam.y = y - (y-cam.y)*k/cam.k;
    cam.k = k;
    draw();
  }

  const pointers = new Map();
  let canTap = false, orbiting = false, gesture = null;
  function orbit(dx, dy) {
    cam.yaw = (cam.yaw + dx*.35) % 360;
    cam.pitch = clamp(cam.pitch - dy*.35, -80, 80);
    draw();
  }

  // Neither grip needs a layout read or a redraw of the map while dragging.
  const nav = el('.space-nav'), grip = el('[data-grip]'), homeButton = el('[data-home]');
  const resize = el('[data-resize]');
  nav.style.setProperty('--grip-height', gripHeight+'px');
  let drag = null, rangeX, rangeY, size, maxCube;
  function sizeCube(width) {
    size = clamp(Math.round(width), minCube, maxCube);
    rangeX = Math.max(1, rect.width - size - 20);
    rangeY = Math.max(1, rect.height - size - gripHeight - 20);
    nav.style.setProperty('--size', size+'px');
    resize.setAttribute('aria-valuenow', size);
  }
  function placeCube(x, y) {
    cubeSpot = { x:clamp(x,0,1), y:clamp(y,0,1) };
    nav.style.transform = `translate(${cubeSpot.x*rangeX}px,${cubeSpot.y*rangeY}px)`;
  }
  function orientGrip() {
    nav.classList.toggle('left-grip', gripLeft);
    nav.classList.toggle('top-grip', gripTop);
  }
  // Only change corners after a move. Resizing across the midpoint must
  // leave the handle under the finger for the next adjustment.
  function finishMove(reset) {
    if (reset) placeCube(1,0);
    gripLeft = cubeSpot.x > .5;
    gripTop = cubeSpot.y > .5;
    orientGrip();
  }
  function measure() {
    rect = stage.getBoundingClientRect();
    maxCube = Math.max(minCube, Math.floor(Math.min(196, rect.width-20, rect.height-gripHeight-20)));
    resize.setAttribute('aria-valuemin', minCube);
    resize.setAttribute('aria-valuemax', maxCube);
    sizeCube(cubeSize);
    placeCube(cubeSpot.x, cubeSpot.y);
    orientGrip();
  }
  function resizeFrom(start, width) {
    sizeCube(width);
    cubeSize = size;
    // Anchor the opposite corner until the control reaches the stage boundary.
    const delta = start.size-size;
    placeCube((start.left + (gripLeft ? delta : 0))/rangeX,
              (start.top + (gripTop ? delta : 0))/rangeY);
  }
  const placement = () => ({ size, spot:cubeSpot, left:cubeSpot.x*rangeX, top:cubeSpot.y*rangeY });
  nav.onpointerdown = e => {
    const button = e.target.closest('button');
    if (!button || drag || pointers.size || e.button !== 0) return;
    drag = { id:e.pointerId, button, x:e.clientX, y:e.clientY, ...placement() };
    button.setPointerCapture(e.pointerId);
    button.classList.add('held');
  };
  nav.onpointermove = e => {
    if (drag?.id !== e.pointerId) return;
    const dx = e.clientX-drag.x, dy = e.clientY-drag.y;
    if (!drag.moved && Math.hypot(dx,dy) < 5) return;
    drag.moved = true;
    if (drag.button === grip) {
      placeCube(drag.spot.x + dx/rangeX, drag.spot.y + dy/rangeY);
    } else if (drag.button === resize) {
      const x = gripLeft ? -dx : dx, y = gripTop ? -dy : dy;
      resizeFrom(drag, drag.size + (x+y)/2);
    } else {
      orbit(dx,dy);
      drag.x = e.clientX;
      drag.y = e.clientY;
    }
  };
  nav.onpointerup = nav.onpointercancel = nav.onlostpointercapture = e => {
    if (drag?.id !== e.pointerId) return;
    const {button, moved} = drag;
    drag = null;
    button.classList.remove('held');
    const tap = e.type === 'pointerup' && !moved;
    if (button === grip) finishMove(tap);
    else if (button === homeButton && tap) reset();
  };
  // Only keyboard and assistive clicks need handling after pointerup.
  homeButton.onclick = e => { if (!e.detail) reset(); };
  grip.onclick = e => { if (!e.detail) finishMove(true); };

  function pair() {
    const [a,b] = pointers.values();
    return { x:(a.x+b.x-rect.left-rect.right)/2, y:(a.y+b.y-rect.top-rect.bottom)/2,
      vx:b.x-a.x, vy:b.y-a.y, span:Math.max(1, Math.hypot(b.x-a.x,b.y-a.y)) };
  }
  function movePair() {
    const now = pair(), {start, base} = gesture;
    const dx = now.x-start.x, dy = now.y-start.y;
    // Lock until a finger lifts. A twist changes the separation vector but
    // barely moves the midpoint or changes the span, so it does neither.
    if (!gesture.action) {
      const travel = Math.hypot(dx,dy), spread = Math.abs(now.span-start.span);
      const relative = Math.hypot(now.vx-start.vx, now.vy-start.vy);
      // A single leading finger can change the span by twice the midpoint
      // travel. Give its partner a little time to catch up on short moves.
      const pinchRatio = spread < 16 ? 2.2 : 1.2;
      if (spread >= 6 && spread > travel*pinchRatio) gesture.action = 'zoom';
      else if (travel >= 6 && travel > relative*.65) gesture.action = 'pan';
      else return;
    }
    if (gesture.action === 'zoom') cam.k = clamp(base.k*now.span/start.span, Math.min(.1, base.k), 2.5);
    cam.x = now.x + (base.x-start.x)*cam.k/base.k;
    cam.y = now.y + (base.y-start.y)*cam.k/base.k;
  }
  stage.onpointerdown = e => {
    if (drag || nav.contains(e.target) || pointers.size >= 2) return;
    canTap = !pointers.size;
    if (!pointers.size) orbiting = e.pointerType === 'mouse' && (e.shiftKey || e.button !== 0);
    pointers.set(e.pointerId, { x:e.clientX, y:e.clientY });
    if (pointers.size === 2) gesture = { start:pair(), base:{...cam} };
    stage.setPointerCapture(e.pointerId);
  };
  stage.onpointermove = e => {
    const last = pointers.get(e.pointerId);
    if (!last) return;
    const dx = e.clientX-last.x, dy = e.clientY-last.y;
    if (!gesture && !last.moving && Math.hypot(dx,dy) < 4) return;
    canTap = false;
    last.x = e.clientX; last.y = e.clientY;
    if (!gesture) {
      last.moving = true;
      if (orbiting) return orbit(dx,dy);
      cam.x += dx; cam.y += dy;
    }
    draw();
  };
  stage.onpointerup = stage.onlostpointercapture = stage.onpointercancel = e => {
    if (!pointers.has(e.pointerId)) return;
    if (gesture) {
      if (frame) movePair();
      gesture = null;
      for (const p of pointers.values()) p.moving = false;
    }
    pointers.delete(e.pointerId);
    if (!canTap || e.type !== 'pointerup' || e.button !== 0) return;
    const hit = document.elementFromPoint(e.clientX,e.clientY)?.closest('.space-card');
    if (hit) focus(nodes.find(n => n.card === hit));
  };
  stage.onclick = e => {
    // Assistive activation has no pointer sequence.
    const hit = e.target.closest('.space-card');
    if (!e.detail && hit) focus(nodes.find(n => n.card === hit));
  };
  stage.oncontextmenu = e => e.preventDefault();
  stage.onwheel = e => {
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? rect.height : 1;
    zoom(Math.exp(-e.deltaY*unit*(e.ctrlKey ? .01 : .0016)), e.clientX-rect.left-rect.width/2, e.clientY-rect.top-rect.height/2);
    cam.x -= e.deltaX*unit;
  };
  const help = el('#spaceHelp'), helpButton = el('[data-help]');
  function controls(touch) {
    for (const b of help.querySelectorAll('button')) {
      b.setAttribute('aria-pressed', String((b.dataset.input === 'touch') === touch));
    }
    help.querySelector('dl').innerHTML = touch ? `
      <dt>Pan</dt><dd>Drag with one or two fingers</dd>
      <dt>Orbit</dt><dd>Drag the cube. Turn halfway around to see card backs.</dd>
      <dt>Reset</dt><dd>Tap the cube</dd>
      <dt>Zoom</dt><dd>Pinch or spread two fingers</dd>
      <dt>Focus</dt><dd>Tap a card or use the arrows</dd>
      <dt>Exit</dt><dd>Tap × to return to your view</dd>` : `
      <dt>Pan</dt><dd>Drag the map</dd>
      <dt>Orbit</dt><dd>Drag the cube or Shift + drag the map to see both sides.</dd>
      <dt>Reset</dt><dd>Click the cube</dd>
      <dt>Zoom</dt><dd>Scroll</dd>
      <dt>Focus</dt><dd>Click a card or press ← or →</dd>
      <dt>Exit</dt><dd>Press Esc to return to your view</dd>`;
  }
  function showHelp(open, touch = false) {
    if (open) controls(touch);
    help.hidden = !open;
    helpButton.setAttribute('aria-expanded', String(open));
  }
  let touchHelp = false;
  helpButton.onpointerdown = e => { touchHelp = e.pointerType === 'touch'; };
  helpButton.onclick = e => showHelp(help.hidden, !!e.detail && touchHelp);
  for (const b of help.querySelectorAll('button')) b.onclick = () => controls(b.dataset.input === 'touch');
  function outsideHelp(e) {
    if (!help.hidden && !help.contains(e.target) && !helpButton.contains(e.target)) showHelp(false);
  }
  dialog.onpointerdown = outsideHelp;
  dialog.addEventListener('focusin', outsideHelp);
  el('[data-fit]').onclick = () => fit();
  el('[data-out]').onclick = () => zoom(1/1.2);
  el('[data-in]').onclick = () => zoom(1.2);
  el('[data-prev]').onclick = () => focus(nodes[current.index-1]);
  el('[data-next]').onclick = () => focus(nodes[current.index+1]);
  picker.onchange = () => focus(nodes[picker.selectedIndex]);
  el('[data-jump]').onclick = () => jump(current.id, current.label);
  el('[data-exit]').onclick = close;
  dialog.addEventListener('close', close, { signal });
  function dismiss() {
    if (help.hidden) return close();
    showHelp(false);
    helpButton.focus();
  }
  dialog.oncancel = e => { e.preventDefault(); dismiss(); };
  dialog.onclick = e => e.stopPropagation();
  // The app's document-level shortcuts also run in capture, even in a modal.
  window.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); dismiss(); }
    else if (!e.altKey && !e.ctrlKey && !e.metaKey) {
      if (e.key === '?') {
        e.preventDefault();
        if (!e.repeat) { helpButton.focus(); showHelp(help.hidden); }
      }
      if (e.target === resize) {
        const width = { ArrowUp:size+8, ArrowRight:size+8, ArrowDown:size-8, ArrowLeft:size-8, Home:minCube, End:maxCube }[e.key];
        if (width != null) { e.preventDefault(); resizeFrom(placement(), width); }
        return;
      }
      if (e.target === picker) return;
      if (e.key === 'ArrowLeft' && current.index) focus(nodes[current.index-1]);
      if (e.key === 'ArrowRight' && current.index+1 < nodes.length) focus(nodes[current.index+1]);
    }
  }, { capture:true, signal });
  signal.addEventListener('abort', () => {
    cancelAnimationFrame(frame);
    dialog.close();
    dialog.remove();
  }, { once:true });
  document.body.append(dialog);
  dialog.showModal();
  measure();
  window.addEventListener('resize', () => {
    measure();
    fit(true);
  }, { signal });
  select(current);
  fit(true);
}
