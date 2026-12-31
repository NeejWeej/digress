// Only accepted source goes on the reply. Every other part of an edit session belongs to this tab.
import { runId } from './connectors.js';
import { app, io, state } from './state.js';

export function createDiagramEditor({ openSide, closeSide, mountPreview, sweep, readState }) {
  const drafts = new Map();
  let nextSession = 1;
  return function openEditor(box, source, opts = {}) {
    const cid = state.conv.id, mid = box.dataset.sourceMid, index = box.dataset.diagram;
    const message = () => state.conv?.id === cid && state.conv.msgs[mid];
    const accepted = () => message()?.diagramEdits?.[index];
    const key = JSON.stringify([cid, mid, index]);
    let draft = drafts.get(key);
    if (!draft || draft.base !== accepted()) {
      draft = { session: nextSession++, initialState: readState(box), base: accepted(), versions: [source], at: 0, chat: [], input: '' };
      drafts.set(key, draft);
    }
    const prefill = typeof opts?.prefill === 'string' ? opts.prefill.trim() : '';
    if (prefill) draft.input = prefill;
    const root = document.createElement('section');
    root.className = 'diagram-editor';
    root.innerHTML = `<div class="de-preview"></div><div class="de-history" role="log"></div>
      <form><textarea rows="2" aria-label="Diagram adjustment" placeholder="Ask a question or describe a change…"></textarea>
      <div class="de-actions"><button class="mbtn" type="submit">Send</button><button class="tb" type="button" data-do="undo">Undo</button><button class="tb" type="button" data-do="redo">Redo</button></div></form>
      <small>Only the version you use is saved to the conversation.</small>
      <div class="de-actions"><button class="mbtn primary" data-do="use">Use this version</button><button class="tb" data-do="discard">Discard draft</button></div>
      <div class="de-status" role="status"></div>`;
    const preview = root.querySelector('.de-preview'), history = root.querySelector('.de-history');
    const field = root.querySelector('textarea'), form = root.querySelector('form'), status = root.querySelector('[role=status]');
    const button = name => root.querySelector('[data-do=' + name + ']');
    let busy = false, controller, run;
    const observer = new MutationObserver(sync);
    let pendingQuestion = '';
    openSide({ el: root, src: box, kind: 'adjust', title: 'Adjust diagram', onClose() {
      if (run) io.llm.stop?.(run).catch(() => {});
      controller?.abort();
      if (pendingQuestion && !draft.input) draft.input = pendingQuestion;
      queueMicrotask(sweep);
      observer.disconnect();
    } });
    function sync() {
      button('undo').disabled = busy || draft.at === 0;
      button('redo').disabled = busy || draft.at + 1 === draft.versions.length;
      button('use').disabled = busy || !draft.at || !preview.querySelector('.wg-box:not(.wg-wait,.wg-bad)');
      form.querySelector('button').disabled = busy || !field.value.trim();
    }
    function show() {
      const { box } = mountPreview(preview, draft.versions[draft.at], draft.session, draft.at === 0 ? draft.initialState : null);
      watch(box);
      sync();
    }
    function watch(box) {
      observer.disconnect();
      observer.observe(box, { attributes: true, attributeFilter: ['class'] });
    }
    function line(role, content) {
      const p = document.createElement('p'), who = document.createElement('strong');
      who.textContent = role === 'user' ? 'You · ' : 'Diagram · ';
      p.append(who, content);
      history.append(p);
      history.scrollTop = history.scrollHeight;
    }
    for (const m of draft.chat) line(m.role, m.content);
    field.value = draft.input;
    field.oninput = () => { draft.input = field.value; sync(); };
    field.onkeydown = e => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); }
    };
    button('undo').onclick = () => { draft.at--; show(); };
    button('redo').onclick = () => { draft.at++; show(); };
    button('discard').onclick = () => { drafts.delete(key); closeSide(); };
    button('use').onclick = () => {
      const m = message();
      if (!m || accepted() !== draft.base) { status.textContent = 'This diagram changed elsewhere. Reopen Adjust to use its latest version.'; return; }
      (m.diagramEdits ||= {})[index] = draft.versions[draft.at];
      drafts.delete(key);
      m.ver = (m.ver || 0) + 1;
      closeSide();
      app.refreshAll();
      app.toast('Diagram updated');
    };
    show();
    if (prefill) {
      field.focus({ preventScroll: true });
      field.setSelectionRange(field.value.length, field.value.length);
    }
    form.onsubmit = async e => {
      e.preventDefault();
      const question = field.value.trim(), m = message();
      if (busy || !question || !m) return;
      if (io.llm.defaultModel === 'demo') {
        status.textContent = 'Adjust needs a connected model. Add a Gemini key in the demo’s Connections.';
        return;
      }
      pendingQuestion = question;
      busy = true;
      controller = new AbortController();
      run = runId();
      const ask = { role: 'user', content: question };
      const messages = [...draft.chat, { ...ask, content: PROMPTS.adjust.ask(question, draft.versions[draft.at], readState(preview.firstElementChild)) }];
      line(ask.role, question);
      field.value = draft.input = '';
      status.textContent = 'Thinking…';
      sync();
      try {
        const result = await io.llm.complete({ system: PROMPTS.adjust.system, messages, model: app.modelFor(m.thread), web: false, signal: controller.signal, run });
        run = null;
        if (!root.isConnected || !message()) return;
        const { explanation, source: next } = JSON.parse(result.text.trim().replace(/^```(?:json)?\s*|\s*```$/g, ''));
        if (typeof explanation !== 'string' || !(next === null || (typeof next === 'string' && next.trim()))) throw new Error('The reply was incomplete. Try again.');
        if (next && next !== draft.versions[draft.at]) {
          // Validate the first drawing using the same runtime as the reader, while the old preview stays put.
          const { box: candidate, ready } = mountPreview(preview, next, draft.session, null, true);
          await ready;
          if (candidate.classList.contains('wg-bad')) throw new Error(candidate.dataset.err);
          if (!root.isConnected || !message()) return;
          // Inline DOM listeners are removed by the sandbox. A drawing can succeed with inert buttons.
          const buttons = candidate.querySelectorAll('.wg-stage button:enabled');
          if ([...buttons].some(button => !button.closest('[data-click],[data-drag]'))) {
            throw new Error('The revised diagram has a button without a click action. Ask for buttons wired with data-click.');
          }
          draft.versions.splice(draft.at + 1, Infinity, next);
          draft.at++;
          candidate.hidden = false;
          preview.replaceChildren(candidate);
          watch(candidate);
          sweep();
        }
        draft.chat.push(ask, { role: 'assistant', content: explanation });
        line('assistant', explanation);
        status.textContent = '';
      } catch (err) {
        if (!root.isConnected) return;
        preview.querySelector('.wg-box[hidden]')?.remove();
        sweep();
        history.lastElementChild?.remove();
        if (!field.value) field.value = draft.input = question;
        status.textContent = 'Couldn’t complete the adjustment. ' + err.message;
      } finally { run = null; pendingQuestion = ''; busy = false; sync(); }
    };
  };
}
