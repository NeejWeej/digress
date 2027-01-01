// Mobile PWA Web Share Target handler & in-app Share Sheet modal.
// Opens whenever Digress is launched from Android's Share menu (/?share_url=...&share_text=...&share_title=...)
// and lets the reader preview, toggle X thread scope, pick Branch vs. New document, choose an existing
// conversation/branch or create a new one, add an optional note, and remember per-site defaults on this device.

import { state, io, app, $ } from './state.js';
import { uploadLimitBytes, uploadLimitLabel } from './connectors.js';
import { trunc } from './text.js';

const RULES_KEY = 'digress:clip-rules';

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

const DEFAULT_HOST_RULES = {
  'x.com': { mode: 'branch', convTitle: 'Twitter clippings' },
  'news.ycombinator.com': { mode: 'branch', convTitle: 'HN clippings' },
};

export function normalizeRuleHost(urlStr) {
  if (!urlStr) return '';
  try {
    const h = new URL(urlStr).hostname.toLowerCase().replace(/^www\./, '');
    return X_HOSTS.has(h) ? 'x.com' : h;
  } catch (_) {
    return '';
  }
}

export function isXStatusUrl(urlStr) {
  if (!urlStr) return false;
  try {
    const u = new URL(urlStr);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    const h = u.hostname.toLowerCase().replace(/^www\./, '');
    if (!X_HOSTS.has(h)) return false;
    return /^\/(?:i\/web|i|[A-Za-z0-9_]{1,30})\/status(?:es)?\/\d{5,25}(?:\/|$)/i.test(u.pathname);
  } catch (_) {
    return false;
  }
}

/**
 * Parses Android Web Share Target params (`share_url`, `share_text`, `share_title`).
 * Returns null if none are present.
 */
export function parseSharedQuery(search) {
  const sp = new URLSearchParams(search || '');
  const rawUrl = (sp.get('share_url') || '').trim();
  const rawText = (sp.get('share_text') || '').trim();
  const rawTitle = (sp.get('share_title') || '').trim();
  if (!rawUrl && !rawText && !rawTitle) return null;

  let foundUrl = '';
  for (const s of [rawUrl, rawText]) {
    if (!s) continue;
    const m = s.match(/https?:\/\/[^\s<>()]+/i);
    if (m) {
      foundUrl = m[0].replace(/[.,!?;:'")\]}>]+$/, '');
      break;
    }
  }
  const host = normalizeRuleHost(foundUrl);
  return {
    url: foundUrl,
    text: rawText,
    title: rawTitle,
    isX: isXStatusUrl(foundUrl),
    host,
  };
}

export function stripSharedQuery() {
  try {
    const u = new URL(location.href);
    let changed = false;
    for (const k of ['share_url', 'share_text', 'share_title']) {
      if (u.searchParams.has(k)) { u.searchParams.delete(k); changed = true; }
    }
    if (changed) {
      const qs = u.searchParams.toString();
      history.replaceState(history.state, '', u.pathname + (qs ? '?' + qs : '') + u.hash);
    }
  } catch (_) {}
}

function loadSavedRules() {
  try {
    const raw = localStorage.getItem(RULES_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_) {
    return {};
  }
}

function saveHostRule(host, rule) {
  if (!host) return;
  try {
    const all = loadSavedRules();
    all[host] = {
      mode: rule.mode === 'branch' ? 'branch' : 'doc',
      convTitle: rule.mode === 'branch' ? String(rule.convTitle || '').trim() : '',
    };
    localStorage.setItem(RULES_KEY, JSON.stringify(all));
  } catch (_) {}
}

function resolveDefaultRule(shared) {
  if (!shared.url) return { mode: 'branch', convTitle: '' };
  const host = shared.host;
  const saved = loadSavedRules();
  if (host && saved[host]) {
    const r = saved[host];
    return { mode: r.mode === 'branch' ? 'branch' : 'doc', convTitle: String(r.convTitle || '') };
  }
  if (host && DEFAULT_HOST_RULES[host]) return { ...DEFAULT_HOST_RULES[host] };
  return { mode: 'doc', convTitle: '' };
}

function hasActiveConv() {
  const c = state.conv;
  if (!c) return false;
  if (c.doc || Object.keys(c.threads || {}).length > 1 || (c.order && c.order.main && c.order.main.length)) return true;
  return state.convList.some((x) => !x.trashed && x.id === c.id);
}

const fmtBytes = (b) => b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / (1024 * 1024)).toFixed(1)} MB`;

export function createShareTarget() {
  const ingestClip = (...a) => app.ingestClip(...a);
  const clipBranchesOf = (...a) => app.clipBranchesOf(...a);
  const articleToMarkdown = (...a) => app.articleToMarkdown(...a);
  const openPdfFromBlob = (...a) => app.openPdfFromBlob(...a);
  const leaveOk = (...a) => app.leaveOk(...a);

  const modal = $('#shareClipModal');
  const prevKind = $('#scPrevKind');
  const prevStatus = $('#scPrevStatus');
  const prevTxt = $('#scPrevTxt');
  const prevThumbs = $('#scPrevThumbs');
  const prevWarn = $('#scPrevWarn');
  const prevAct = $('#scPrevAct');
  const xSeg = $('#scXSeg');
  const xThreadBtn = $('#scXThread');
  const modeSeg = $('#scModeSeg');
  const branchBtn = $('#scModeBranch');
  const branchFields = $('#scBranchFields');
  const convSelect = $('#scConv');
  const newConvWrap = $('#scNewConvWrap');
  const newConvInput = $('#scNewConv');
  const branchSelectWrap = $('#scBranchWrap');
  const branchSelect = $('#scBranch');
  const moreDetails = $('#scMore');
  const branchTitleWrap = $('#scBranchTitleWrap');
  const branchTitleInput = $('#scBranchTitle');
  const questionInput = $('#scQuestion');
  const rememberWrap = $('#scRememberWrap');
  const rememberInput = $('#scRemember');
  const rememberLbl = $('#scRememberLbl');
  const msgEl = $('#scMsg');
  const cancelBtn = $('#scCancel');
  const goBtn = $('#scGo');
  const closeX = $('#scClose');

  let curShared = null;
  let fetchState = 'idle'; // 'idle' | 'loading' | 'ready' | 'warn' | 'error'
  let fetched = null;      // X: { kind:'x', data } | Link: { kind:'pdf'|'html'|'text', blob?, text?, html?, name, url, article? } | Plain: { kind:'plain', text, title }
  let linkWarn = null;     // { codes: string[], message, url }
  let abortCtrl = null;
  let mode = 'branch';
  let xScope = 'thread';
  let sending = false;
  const branchCache = new Map();

  function setMsg(text, isErr) {
    msgEl.textContent = text || '';
    msgEl.classList.toggle('err', !!isErr);
  }

  function currentXPayload() {
    if (!fetched || fetched.kind !== 'x' || !fetched.data) return null;
    return xScope === 'single' ? fetched.data.single : fetched.data.thread;
  }

  function syncPrimaryLabel() {
    if (sending) { goBtn.disabled = true; goBtn.textContent = 'Sending…'; return; }
    if (fetchState === 'loading') { goBtn.disabled = true; goBtn.textContent = 'Fetching…'; return; }
    if (fetchState !== 'ready') { goBtn.disabled = true; goBtn.textContent = 'Send to Digress'; return; }
    goBtn.disabled = false;
    if (mode === 'doc') {
      goBtn.textContent = fetched && fetched.kind === 'pdf' ? 'Open PDF' : 'Open as document';
      return;
    }
    const isNewConv = convSelect.value === '__new__';
    if (!isNewConv && branchSelect.value && branchSelect.value !== '__new__') {
      const opt = branchSelect.options[branchSelect.selectedIndex];
      const lbl = opt ? opt.textContent : 'branch';
      goBtn.textContent = `Add to ${trunc(lbl, 24)}`;
      return;
    }
    let dest = 'Clippings';
    if (isNewConv) {
      dest = newConvInput.value.trim() || 'Clippings';
    } else if (convSelect.value === '__current__') {
      dest = (state.conv && state.conv.title) || 'current conversation';
    } else {
      const hit = state.convList.find((c) => c.id === convSelect.value);
      dest = (hit && hit.title) || 'Digress';
    }
    goBtn.textContent = `Clip to ${trunc(dest, 26)}`;
  }

  function renderPreview() {
    prevThumbs.innerHTML = '';
    prevThumbs.hidden = true;
    prevWarn.textContent = '';
    prevWarn.hidden = true;
    prevAct.innerHTML = '';
    prevAct.hidden = true;

    if (!curShared) return;

    if (fetchState === 'loading') {
      prevKind.textContent = curShared.isX ? 'X post' : (curShared.host ? `Link · ${curShared.host}` : 'Shared link');
      prevStatus.textContent = curShared.isX ? 'Fetching thread…' : 'Fetching…';
      prevStatus.className = 'sc-pstat';
      prevTxt.textContent = curShared.url || curShared.title || curShared.text;
      syncPrimaryLabel();
      return;
    }

    if (fetchState === 'warn' && linkWarn) {
      prevKind.textContent = curShared.host ? `Link · ${curShared.host}` : 'Link';
      prevStatus.textContent = 'Needs OK';
      prevStatus.className = 'sc-pstat warn';
      prevTxt.textContent = linkWarn.message;
      prevAct.hidden = false;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'mbtn';
      b.textContent = 'Fetch anyway';
      b.onclick = () => startPrefetch(linkWarn.codes);
      prevAct.appendChild(b);
      syncPrimaryLabel();
      return;
    }

    if (fetchState === 'error') {
      prevKind.textContent = curShared.isX ? 'X post' : (curShared.host ? `Link · ${curShared.host}` : 'Shared link');
      prevStatus.textContent = 'Failed';
      prevStatus.className = 'sc-pstat err';
      prevTxt.textContent = (fetched && fetched.error) || 'Could not fetch that link.';
      prevAct.hidden = false;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'mbtn';
      b.textContent = 'Retry';
      b.onclick = () => startPrefetch([]);
      prevAct.appendChild(b);
      syncPrimaryLabel();
      return;
    }

    if (fetchState === 'ready' && fetched) {
      if (fetched.kind === 'x') {
        const p = currentXPayload();
        const total = fetched.data.thread ? fetched.data.thread.tweetCount : 1;
        xThreadBtn.textContent = total > 1 ? `Thread up to here (${total})` : 'Thread up to here';
        const imgCount = (p && p.images && p.images.length) || 0;
        const bits = [p.tweetCount > 1 ? `X thread · ${p.tweetCount} tweets` : 'Post on X'];
        if (imgCount) bits.push(`${imgCount} image${imgCount === 1 ? '' : 's'}`);
        prevKind.textContent = bits.join(' · ');
        prevStatus.textContent = 'Ready';
        prevStatus.className = 'sc-pstat ok';
        prevTxt.textContent = (p.text || '').replace(/^#+\s+/gm, '').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();

        if (imgCount) {
          prevThumbs.hidden = false;
          for (const im of p.images) {
            if (!im || typeof im.data !== 'string' || !/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(im.data)) continue;
            const img = document.createElement('img');
            img.className = 'sc-thumb';
            img.src = im.data;
            img.alt = '';
            prevThumbs.appendChild(img);
          }
        }
        const notes = [];
        if (fetched.data.truncated && xScope === 'thread') notes.push('Capped at the 25 most recent posts in this thread.');
        if (fetched.data.warning && xScope === 'thread') notes.push(fetched.data.warning);
        if (notes.length) { prevWarn.textContent = notes.join(' '); prevWarn.hidden = false; }
      } else if (fetched.kind === 'pdf') {
        prevKind.textContent = `PDF · ${curShared.host || 'link'} · ${fmtBytes(fetched.blob.size)}`;
        prevStatus.textContent = 'Ready';
        prevStatus.className = 'sc-pstat ok';
        prevTxt.textContent = fetched.name || fetched.url;
      } else if (fetched.kind === 'html' || fetched.kind === 'text') {
        const kindLbl = fetched.kind === 'html' ? 'Article' : 'Text';
        prevKind.textContent = `${kindLbl}${curShared.host ? ` · ${curShared.host}` : ''}`;
        prevStatus.textContent = 'Ready';
        prevStatus.className = 'sc-pstat ok';
        prevTxt.textContent = fetched.name || (fetched.text || '').replace(/\s+/g, ' ').trim() || fetched.url;
      } else if (fetched.kind === 'plain') {
        prevKind.textContent = `Shared text · ${fetched.text.length} chars`;
        prevStatus.textContent = 'Ready';
        prevStatus.className = 'sc-pstat ok';
        prevTxt.textContent = fetched.title ? `${fetched.title} — ${fetched.text}` : fetched.text;
      }
    }

    syncPrimaryLabel();
  }

  function setMode(m) {
    const isPdf = fetched && fetched.kind === 'pdf';
    mode = isPdf ? 'doc' : (m === 'doc' ? 'doc' : 'branch');
    branchBtn.disabled = !!isPdf;
    branchBtn.title = isPdf ? 'PDFs open as a document conversation' : '';
    for (const b of modeSeg.querySelectorAll('button')) {
      b.classList.toggle('active', b.dataset.mode === mode);
    }
    branchFields.hidden = mode !== 'branch';
    syncBranchInputs();
    syncPrimaryLabel();
  }

  function setXScope(scope) {
    xScope = scope === 'single' ? 'single' : 'thread';
    for (const b of xSeg.querySelectorAll('button')) {
      b.classList.toggle('active', b.dataset.xscope === xScope);
    }
    renderPreview();
  }

  function populateBranches(branches) {
    branchSelect.innerHTML = '';
    const optNew = document.createElement('option');
    optNew.value = '__new__';
    optNew.textContent = '+ New clipped branch';
    branchSelect.appendChild(optNew);
    for (const br of branches || []) {
      const opt = document.createElement('option');
      opt.value = br.id;
      opt.textContent = br.id === 'main' ? 'Main thread' : br.title;
      branchSelect.appendChild(opt);
    }
    branchSelect.value = '__new__';
    syncBranchInputs();
  }

  function syncBranchInputs() {
    const isNewConv = convSelect.value === '__new__';
    newConvWrap.hidden = !isNewConv;
    branchSelectWrap.hidden = isNewConv;
    const isNewBranch = isNewConv || branchSelect.value === '__new__';
    branchTitleWrap.hidden = mode !== 'branch' || !isNewBranch;
    syncPrimaryLabel();
  }

  async function onConvChange() {
    syncBranchInputs();
    const val = convSelect.value;
    if (val === '__new__') return;
    const targetId = val === '__current__' ? (state.conv && state.conv.id) : val;
    if (!targetId) { populateBranches([]); return; }
    if (state.conv && state.conv.id === targetId) {
      const list = clipBranchesOf(state.conv);
      branchCache.set(targetId, list);
      populateBranches(list);
      return;
    }
    if (branchCache.has(targetId)) {
      populateBranches(branchCache.get(targetId));
      return;
    }
    branchSelect.innerHTML = '<option value="__new__">Loading branches…</option>';
    const doc = await io.store.get(targetId).catch(() => null);
    const list = clipBranchesOf(doc);
    branchCache.set(targetId, list);
    if (convSelect.value === val) populateBranches(list);
  }

  function populateConversations(rule) {
    convSelect.innerHTML = '';
    const hasCur = hasActiveConv();
    if (hasCur) {
      const curOpt = document.createElement('option');
      curOpt.value = '__current__';
      curOpt.textContent = `Current: ${state.conv.title || 'Untitled'}`;
      convSelect.appendChild(curOpt);
    }

    const convs = state.convList
      .filter((c) => !c.trashed)
      .slice()
      .sort((a, b) => (b.updated || 0) - (a.updated || 0))
      .slice(0, 100);
    const wantLower = (rule.convTitle || '').trim().toLowerCase();
    let matchedId = '';

    if (convs.length) {
      const grp = document.createElement('optgroup');
      grp.label = 'Existing conversations';
      for (const c of convs) {
        const opt = document.createElement('option');
        opt.value = c.id;
        opt.textContent = c.title || 'Untitled';
        grp.appendChild(opt);
        if (!matchedId && wantLower && String(c.title || '').trim().toLowerCase() === wantLower) {
          matchedId = c.id;
        }
      }
      convSelect.appendChild(grp);
    }

    const newOpt = document.createElement('option');
    newOpt.value = '__new__';
    newOpt.textContent = '+ New conversation…';
    convSelect.appendChild(newOpt);

    if (matchedId) {
      convSelect.value = matchedId;
      newConvInput.value = '';
    } else if (wantLower) {
      convSelect.value = '__new__';
      newConvInput.value = rule.convTitle;
    } else if (hasCur) {
      convSelect.value = '__current__';
      newConvInput.value = '';
    } else {
      convSelect.value = '__new__';
      newConvInput.value = 'Clippings';
    }
    onConvChange();
  }

  async function startPrefetch(confirmCodes) {
    if (!curShared) return;
    if (abortCtrl) abortCtrl.abort();
    abortCtrl = new AbortController();
    const sig = abortCtrl.signal;

    linkWarn = null;
    fetched = null;
    setMsg('');

    if (!curShared.url) {
      fetchState = 'ready';
      fetched = { kind: 'plain', text: curShared.text || curShared.title, title: curShared.title };
      renderPreview();
      return;
    }

    fetchState = 'loading';
    renderPreview();

    try {
      if (curShared.isX) {
        if (!io.files || !io.files.fetchX) {
          throw new Error('Clipping X links needs a Digress server.');
        }
        const data = await io.files.fetchX(curShared.url, sig);
        if (sig.aborted) return;
        fetched = { kind: 'x', data };
        fetchState = 'ready';
        renderPreview();
        return;
      }

      if (!io.files || !io.files.fromLink) {
        throw new Error('Opening web links needs a Digress server.');
      }
      const d = await io.files.fromLink(curShared.url, confirmCodes || [], sig);
      if (sig.aborted) return;
      const maxUpload = uploadLimitBytes(io.files);
      if (d.blob.size > maxUpload) {
        throw new Error(`That file is over the ${uploadLimitLabel(maxUpload)} upload limit.`);
      }
      const source = d.url || curShared.url;
      let fallbackName = curShared.title || d.name || '';
      if (!fallbackName) { try { fallbackName = new URL(source).hostname; } catch (_) { fallbackName = 'Clipped link'; } }

      if (d.kind === 'pdf') {
        fetched = { kind: 'pdf', blob: d.blob, name: fallbackName, url: source };
        fetchState = 'ready';
        setMode('doc');
        renderPreview();
      } else if (d.kind === 'html') {
        const rawHtml = await d.blob.text();
        if (sig.aborted) return;
        const article = await articleToMarkdown(rawHtml, source);
        if (sig.aborted) return;
        const name = (article && article.title) || fallbackName;
        fetched = { kind: 'html', html: rawHtml, text: String((article && article.md) || '').trim(), article, name, url: source };
        fetchState = 'ready';
        renderPreview();
      } else {
        const text = await d.blob.text();
        if (sig.aborted) return;
        fetched = { kind: 'text', text, name: fallbackName, url: source };
        fetchState = 'ready';
        renderPreview();
      }
    } catch (e) {
      if (sig.aborted || (e && e.name === 'AbortError')) return;
      if (e && Array.isArray(e.warnings) && e.warnings.length) {
        const prev = Array.isArray(confirmCodes) ? confirmCodes : [];
        const codes = [...new Set([...prev, ...e.warnings.map((w) => w.code)])];
        let host = '';
        try { host = new URL(e.url).host; } catch (_) {}
        linkWarn = {
          codes,
          url: e.url,
          message: `${e.message} ${host ? host + ': ' : ''}${e.warnings.map((w) => w.text).join('; ')}.`,
        };
        fetchState = 'warn';
        renderPreview();
        return;
      }
      fetched = { error: (e && e.message) || 'Could not fetch that link.' };
      fetchState = 'error';
      renderPreview();
    }
  }

  function closeShareClip() {
    if (abortCtrl) { abortCtrl.abort(); abortCtrl = null; }
    modal.classList.remove('show');
    curShared = null;
    fetched = null;
    linkWarn = null;
    fetchState = 'idle';
    sending = false;
  }

  async function doSend() {
    if (sending || fetchState !== 'ready' || !fetched || !curShared) return;
    sending = true;
    setMsg('');
    syncPrimaryLabel();

    try {
      let rememberedTitle = '';
      const opts = { mode };

      if (mode === 'branch') {
        if (convSelect.value === '__current__' && hasActiveConv()) {
          opts.useCurrentConv = true;
          rememberedTitle = (state.conv && state.conv.title) || 'Clippings';
        } else if (convSelect.value && convSelect.value !== '__new__') {
          opts.convId = convSelect.value;
          const hit = state.convList.find((c) => c.id === opts.convId);
          opts.convTitle = (hit && hit.title) || 'Clippings';
          rememberedTitle = opts.convTitle;
        } else {
          opts.convTitle = newConvInput.value.trim() || 'Clippings';
          rememberedTitle = opts.convTitle;
        }

        if (convSelect.value !== '__new__' && branchSelect.value && branchSelect.value !== '__new__') {
          opts.targetThreadId = branchSelect.value;
        } else {
          const bt = branchTitleInput.value.trim();
          if (bt) opts.branchTitle = bt;
        }

        const q = questionInput.value.trim();
        if (q) opts.question = q;
      }

      if (rememberInput.checked && curShared.host) {
        saveHostRule(curShared.host, { mode, convTitle: rememberedTitle });
      }

      if (mode === 'doc' && !await leaveOk()) {
        sending = false;
        syncPrimaryLabel();
        return;
      }

      if (fetched.kind === 'pdf') {
        await openPdfFromBlob(fetched.blob, fetched.name, fetched.url);
      } else if (fetched.kind === 'x') {
        const p = currentXPayload();
        await ingestClip({ ...p, ...opts });
      } else if (fetched.kind === 'html') {
        await ingestClip({
          title: fetched.name,
          url: fetched.url,
          html: mode === 'doc' ? fetched.html : '',
          text: mode === 'branch' ? fetched.text : '',
          ...opts,
        });
      } else if (fetched.kind === 'text') {
        await ingestClip({ title: fetched.name, url: fetched.url, text: fetched.text, ...opts });
      } else {
        await ingestClip({ title: fetched.title, text: fetched.text, ...opts });
      }

      closeShareClip();
    } catch (e) {
      sending = false;
      setMsg((e && e.message) || 'Could not clip to Digress.', true);
      syncPrimaryLabel();
    }
  }

  function openShareClip(shared) {
    if (!shared) return;
    curShared = shared;
    branchCache.clear();
    sending = false;
    setMsg('');
    branchTitleInput.value = '';
    questionInput.value = '';
    rememberInput.checked = false;
    moreDetails.open = false;

    const rule = resolveDefaultRule(shared);
    xSeg.hidden = !shared.isX;
    xScope = 'thread';
    xThreadBtn.textContent = 'Thread up to here';
    for (const b of xSeg.querySelectorAll('button')) {
      b.classList.toggle('active', b.dataset.xscope === 'thread');
    }

    if (shared.host) {
      rememberWrap.hidden = false;
      rememberLbl.textContent = `Remember for ${shared.host}`;
    } else {
      rememberWrap.hidden = true;
    }

    populateConversations(rule);
    setMode(rule.mode);
    modal.classList.add('show');
    startPrefetch([]);
  }

  // Event wiring
  for (const b of xSeg.querySelectorAll('button')) {
    b.addEventListener('click', () => setXScope(b.dataset.xscope));
  }
  for (const b of modeSeg.querySelectorAll('button')) {
    b.addEventListener('click', () => setMode(b.dataset.mode));
  }
  convSelect.addEventListener('change', onConvChange);
  branchSelect.addEventListener('change', syncBranchInputs);
  newConvInput.addEventListener('input', syncPrimaryLabel);
  cancelBtn.onclick = closeShareClip;
  closeX.onclick = closeShareClip;
  goBtn.onclick = doSend;
  modal.addEventListener('mousedown', (e) => { if (e.target === modal) closeShareClip(); });
  document.addEventListener('keydown', (e) => {
    if (!modal.classList.contains('show')) return;
    if (e.key === 'Escape' && !e.defaultPrevented) {
      e.preventDefault();
      e.stopPropagation();
      closeShareClip();
    } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !goBtn.disabled) {
      e.preventDefault();
      doSend();
    }
  });

  return { openShareClip, closeShareClip };
}
