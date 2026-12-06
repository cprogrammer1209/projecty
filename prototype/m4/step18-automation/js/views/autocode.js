/*
 * Full-screen code editor for the Code node (and any field of type "code").
 * Left: data of the earlier nodes (pick a node in the dropdown, click a value to insert it, wrapped in {{ }}).
 * Centre: the editor (line numbers, colours, auto-indent, auto-close, Tab, Ctrl+/). Right: what this node returned on its last run. The three panels are resizable (drag the dividers).
 * Plain textarea over a coloured <pre>, no library. The Angular build uses CodeMirror 6 for this.
 */
const AutoCodeEditor = (() => {
  const { esc } = PY;
  const KEYWORDS = 'const|let|var|return|if|else|for|while|of|in|function|new|try|catch|throw|await|async|true|false|null|undefined|typeof|switch|case|break|continue|class|this';
  const DOLLAR = '\\$\\.getLatestNodeData|\\$\\.getNodeData|\\$\\.getVariable|\\$\\.input|\\$\\.now|\\$\\.workflow|\\$\\.execution|\\$';
  const STR = '"(?:\\{\\{[\\s\\S]*?\\}\\}|\\\\.|[^"\\\\\\n])*"|\'(?:\\{\\{[\\s\\S]*?\\}\\}|\\\\.|[^\'\\\\\\n])*\'|`(?:\\{\\{[\\s\\S]*?\\}\\}|\\\\.|[^`\\\\])*`';
  // 1 {{ reference }}, 2 comment, 3 string, 4 keyword, 5 number, 6 the $ helpers
  const RX = new RegExp(`(\\{\\{[\\s\\S]*?\\}\\})|(\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/)|(${STR})|\\b(${KEYWORDS})\\b|(\\b\\d+(?:\\.\\d+)?\\b)|(${DOLLAR})`, 'g');
  const ref = (t) => `<span class="ce-x">${esc(t)}</span>`;
  /** A string keeps its colour, but a {{ reference }} inside it is marked too. */
  const str = (t) => t.split(/(\{\{[\s\S]*?\}\})/).map((part, i) => (i % 2 ? ref(part) : esc(part))).join('');
  function highlight(src) {
    let out = '', last = 0, m; RX.lastIndex = 0;
    while ((m = RX.exec(src))) {
      out += esc(src.slice(last, m.index)); last = m.index + m[0].length;
      if (m[1]) { out += ref(m[0]); continue; }
      const cls = m[2] ? 'c' : m[3] ? 's' : m[4] ? 'k' : m[5] ? 'n' : 'd';
      out += `<span class="ce-${cls}">${m[3] ? str(m[0]) : esc(m[0])}</span>`;
    }
    return out + esc(src.slice(last)) + '\n';
  }
  const PAIRS = { '(': ')', '[': ']', '{': '}', '"': '"', "'": "'", '`': '`' };
  let cur = null;

  /**
   * @param o { title, value, readOnly, o (the node view options), getRun(), onChange(value), onExecute() -> Promise, onClose() }
   */
  function open(o) {
    close();
    const root = document.createElement('div'); root.className = 'ce-ov';
    root.innerHTML = `<div class="ce-win" role="dialog" aria-modal="true" aria-label="Code editor">
      <header class="ce-h"><div><h2>${esc(o.title)}</h2><span class="ax-chip ax-chip--idle">JavaScript</span>${o.readOnly ? '<span class="ax-chip ax-chip--warn">Read only</span>' : ''}</div>
        <div class="ce-h-r"><label class="ax-check"><input type="checkbox" id="ce-in" checked> Input</label><label class="ax-check"><input type="checkbox" id="ce-out" checked> Output</label>
          ${o.readOnly || !o.onExecute ? '' : `<button class="py-btn py-btn--secondary" id="ce-run" title="Ctrl+Enter">${AutoUI.ico('play', 14)} Execute step</button>`}<button class="py-btn py-btn--primary" id="ce-done">Done</button></div></header>
      <div class="ce-body"><section class="ce-side ce-in" id="ce-inpane"></section>${AutoSplit.HANDLE}
        <section class="ce-main"><div class="ce-scroll" id="ce-scroll"><div class="ce-gut" id="ce-gut" aria-hidden="true"></div><div class="ce-code"><pre class="ce-hl" aria-hidden="true"><code id="ce-hl"></code></pre>
          <textarea id="ce-ta" class="ce-ta" spellcheck="false" wrap="off" autocomplete="off" autocapitalize="off" aria-label="JavaScript code" data-code="1" ${o.readOnly ? 'readonly' : ''}></textarea></div></div>
          <footer class="ce-f"><span id="ce-pos">Ln 1, Col 1</span><span id="ce-count"></span><span class="ce-keys">Tab indent · Shift+Tab outdent · Ctrl+/ comment · Ctrl+Enter execute · Esc close</span></footer></section>${AutoSplit.HANDLE2}
        <section class="ce-side ce-out" id="ce-outpane"></section></div></div>`;
    document.body.appendChild(root);
    const split = AutoSplit.attach(root.querySelector('.ce-body'), { key: 'py-proto-auto-split-ce', dflt: [1, 2.4, 1.1], min: [200, 320, 200] });
    const $ = (s) => root.querySelector(s); const ta = $('#ce-ta'), hl = $('#ce-hl'), gut = $('#ce-gut');
    ta.value = o.value ?? '';
    const paint = () => { hl.innerHTML = highlight(ta.value); const n = ta.value.split('\n').length; gut.innerHTML = Array.from({ length: n }, (_, i) => `<span>${i + 1}</span>`).join(''); $('#ce-count').textContent = `${n} line${n === 1 ? '' : 's'}`; pos(); };
    const pos = () => { const before = ta.value.slice(0, ta.selectionStart).split('\n'); $('#ce-pos').textContent = `Ln ${before.length}, Col ${before.at(-1).length + 1}`; };
    const emit = () => { paint(); o.onChange?.(ta.value); };
    const edit = (start, end, text, selStart, selEnd) => { // one undo-friendly edit
      ta.focus(); ta.setSelectionRange(start, end);
      if (!document.execCommand || !document.execCommand('insertText', false, text)) { ta.setRangeText(text, start, end, 'end'); }
      ta.setSelectionRange(selStart ?? start + text.length, selEnd ?? selStart ?? start + text.length); emit();
    };
    const lineBounds = () => { const v = ta.value; const s = v.lastIndexOf('\n', ta.selectionStart - 1) + 1; let e = v.indexOf('\n', ta.selectionEnd); if (e < 0) e = v.length; if (ta.selectionEnd > ta.selectionStart && v[ta.selectionEnd - 1] === '\n') e = ta.selectionEnd - 1; return [s, e]; };

    ta.addEventListener('input', emit); ta.addEventListener('click', pos); ta.addEventListener('keyup', pos);
    ta.addEventListener('focus', () => { AutoFields.state.focused = ta; });
    ta.addEventListener('keydown', (e) => {
      if (o.readOnly) return; const v = ta.value, s = ta.selectionStart, en = ta.selectionEnd;
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $('#ce-run')?.click(); return; }
      if (e.key === 'Tab') { e.preventDefault();
        if (s !== en && v.slice(s, en).includes('\n') || e.shiftKey) { const [a, b] = lineBounds(); const block = v.slice(a, b); const out = block.split('\n').map((l) => (e.shiftKey ? l.replace(/^( {1,2}|\t)/, '') : '  ' + l)).join('\n'); edit(a, b, out, a, a + out.length); }
        else edit(s, en, '  '); return; }
      if (e.key === '/' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); const [a, b] = lineBounds(); const lines = v.slice(a, b).split('\n'); const all = lines.every((l) => /^\s*\/\//.test(l) || !l.trim());
        const out = lines.map((l) => (all ? l.replace(/^(\s*)\/\/ ?/, '$1') : l.replace(/^(\s*)/, '$1// '))).join('\n'); edit(a, b, out, a, a + out.length); return; }
      if (e.key === 'Enter') { e.preventDefault(); const ls = v.lastIndexOf('\n', s - 1) + 1; const line = v.slice(ls, s); const indent = line.match(/^\s*/)[0]; const prev = v[s - 1], next = v[en];
        if ((prev === '{' && next === '}') || (prev === '[' && next === ']') || (prev === '(' && next === ')')) edit(s, en, `\n${indent}  \n${indent}`, s + 3 + indent.length);
        else edit(s, en, '\n' + indent + (/[{[(]\s*$/.test(line) ? '  ' : '')); return; }
      if (e.key === 'Backspace' && s === en && PAIRS[v[s - 1]] && PAIRS[v[s - 1]] === v[s]) { e.preventDefault(); edit(s - 1, s + 1, ''); return; }
      if (PAIRS[e.key] && !e.ctrlKey && !e.metaKey) {
        const close = PAIRS[e.key];
        if (s !== en) { e.preventDefault(); edit(s, en, e.key + v.slice(s, en) + close, s + 1, en + 1); return; }
        if ((e.key === '"' || e.key === "'" || e.key === '`') && /[\w$]/.test(v[s - 1] || '')) return; // an apostrophe inside a word
        if (v[s] === e.key && (e.key === '"' || e.key === "'" || e.key === '`')) { e.preventDefault(); ta.setSelectionRange(s + 1, s + 1); pos(); return; }
        e.preventDefault(); edit(s, s, e.key + close, s + 1); return; }
      if (')]}'.includes(e.key) && v[s] === e.key && s === en) { e.preventDefault(); ta.setSelectionRange(s + 1, s + 1); pos(); }
    });

    /* side panes */
    const inPane = AutoInput.mount($('#ce-inpane'), { o: o.o, state: o.inState, getRun: o.getRun, insertHint: 'Click a value to insert it into the code. It is inserted inside {{ }}, and replaced by its value when the code runs.' });
    const outPane = $('#ce-outpane');
    const drawOut = () => {
      const run = o.getRun(); const type = AutoUI.typeOf(o.o.node.typeUid);
      if (!run) { outPane.innerHTML = '<div class="ndv-ch"><h3>Output</h3></div><div class="ndv-cb"><div class="ax-empty-s">' + (o.o.runValues ? 'This node did not run in this execution.' : 'No output yet. Press Execute step to run this node and see what it returns.') + '</div></div>'; return; }
      const data = type.outputs.map((p) => run.outputs?.[p.id]).find((d) => d != null);
      outPane.innerHTML = `<div class="ndv-ch"><h3>Output</h3>${AutoUI.statusChip(run.continuedOnError ? 'error' : run.status)}<span class="ndv-src">${AutoUI.dur(run.durationMs)}</span></div><div class="ndv-cb">
        ${run.error ? `<div class="ndv-err"><b>This node failed</b><p>${esc(run.error.message)}</p></div>` : ''}${data != null ? AutoUI.jsonView(data) : ''}
        ${run.logs?.length ? `<details class="ndv-logs" open><summary>Console (${run.logs.length})</summary><pre>${esc(run.logs.join('\n'))}</pre></details>` : ''}</div>`;
    };
    $('#ce-run')?.addEventListener('click', async (ev) => { const b = ev.currentTarget; b.disabled = true; b.innerHTML = '<i class="ax-spin"></i> Executing…'; try { await o.onExecute(); } finally { b.disabled = false; b.innerHTML = `${AutoUI.ico('play', 14)} Execute step`; } await inPane.refresh(); drawOut(); });
    $('#ce-in').addEventListener('change', (e) => { root.querySelector('.ce-body').classList.toggle('no-in', !e.target.checked); split.apply(); });
    $('#ce-out').addEventListener('change', (e) => { root.querySelector('.ce-body').classList.toggle('no-out', !e.target.checked); split.apply(); });
    const shut = () => { split.destroy(); document.removeEventListener('keydown', onKey, true); root.remove(); if (cur === api) cur = null; AutoFields.state.focused = null; o.onClose?.(ta.value); };
    const onKey = (e) => { if (e.key === 'Escape' && !document.querySelector('.axf-pop')) { e.stopPropagation(); shut(); } };
    document.addEventListener('keydown', onKey, true);
    $('#ce-done').addEventListener('click', shut);
    const api = { close: shut }; cur = api;
    paint(); drawOut(); inPane.refresh(); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); pos();
    return api;
  }
  function close() { cur?.close(); }
  return { open, close, highlight };
})();
