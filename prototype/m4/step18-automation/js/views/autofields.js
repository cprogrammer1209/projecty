/*
 * Draws a node's fields from the schema the backend sent (AutoFields), and the node details view with Input,
 * Parameters and Output side by side (AutoNdv). There is one renderer per FIELD TYPE, never one per node.
 * Field types: string number boolean options json code keyValueList conditions readonly notice.
 */
const AutoFields = (() => {
  const { esc } = PY;
  const visible = (p, vals) => { const s = p.displayOptions?.show; return !s || Object.entries(s).every(([k, allowed]) => allowed.includes(vals[k])); };
  const state = { focused: null }; // the last expression-capable input the user clicked into (for "click a value to insert it")
  const attr = (v) => esc(v ?? '');

  /** Insert text where the caret is and tell the field it changed. */
  function insertAt(el, text) {
    const s = el.selectionStart ?? el.value.length, e = el.selectionEnd ?? el.value.length;
    el.value = el.value.slice(0, s) + text + el.value.slice(e); el.selectionStart = el.selectionEnd = s + text.length; el.focus(); el.dispatchEvent(new Event('input', { bubbles: true }));
  }
  /** `{{ $.getVariable("name") }}`: a portal variable, reached the same way as node data (always inside {{ }}, in a Code node too). */
  const variableExpr = (name) => `{{ $.getVariable("${name.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}") }}`;
  const pathExpr = (name, path) => `{{ $.getLatestNodeData("${name}").data${path ? (path.startsWith('[') ? path : '.' + path) : ''} }}`;
  /** Insert a value from an earlier node into the field being edited. Returns false if no field is focused. */
  function insertExpression(text) {
    const el = state.focused; if (!el || !document.contains(el)) return false;
    // in a Code node the reference keeps its {{ }}: it is replaced by the value before the code runs
    insertAt(el, text); return true;
  }

  /** Rewrite $.getLatestNodeData("old") to the new name in every field of every node (renaming keeps expressions working). */
  function renameRefs(nodes, oldName, newName) {
    const rx = new RegExp(`getLatestNodeData\\(\\s*(["'])${oldName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\1\\s*\\)`, 'g');
    const walk = (v) => { if (typeof v === 'string') return v.replace(rx, `getLatestNodeData("${newName.replace(/"/g, '\\"')}")`); if (Array.isArray(v)) return v.map(walk); if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])); return v; };
    for (const n of nodes) n.parameters = walk(n.parameters);
  }

  /* ---------- one field ---------- */
  const fxBtn = (p) => (p.expressionAllowed ? `<button type="button" class="axf-fx" data-fx title="Use data from an earlier node (expression)" aria-label="Insert data from an earlier node"><span class="axf-fxt">fx</span></button>` : '');
  function control(p, v, c) {
    const dis = c.readOnly ? 'disabled' : '', id = `axf-${p.name}`;
    const rows = p.typeOptions?.rows;
    const isExpr = typeof v === 'string' && v.includes('{{');
    switch (p.type) {
      case 'string':
        return `<div class="axf-x">${rows ? `<textarea id="${id}" class="py-input axf-ta${isExpr ? ' is-expr' : ''}" data-f="${p.name}" data-x="${p.expressionAllowed ? 1 : 0}" rows="${rows}" ${dis} placeholder="${attr(p.placeholder)}">${esc(v ?? '')}</textarea>`
          : `<input id="${id}" class="py-input${isExpr ? ' is-expr' : ''}" ${p.typeOptions?.secret ? 'type="password" autocomplete="off"' : 'type="text"'} data-f="${p.name}" data-x="${p.expressionAllowed ? 1 : 0}" value="${attr(v)}" ${dis} placeholder="${attr(p.placeholder)}">`}${c.readOnly ? '' : fxBtn(p)}</div>`;
      case 'number': return `<input id="${id}" class="py-input" type="number" data-f="${p.name}" value="${attr(v)}" ${p.typeOptions?.min != null ? `min="${p.typeOptions.min}"` : ''} ${p.typeOptions?.max != null ? `max="${p.typeOptions.max}"` : ''} ${dis}>`;
      case 'boolean': return `<label class="ax-toggle"><input id="${id}" type="checkbox" data-f="${p.name}" ${v ? 'checked' : ''} ${dis}><span aria-hidden="true"></span><em>${v ? 'On' : 'Off'}</em></label>`;
      case 'options': return `<select id="${id}" class="py-select" data-f="${p.name}" ${dis}>${p.options.map((o) => `<option value="${attr(o.value)}"${o.value === v ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`;
      case 'json': case 'code':
        return `<div class="axf-x"><textarea id="${id}" class="py-input axf-ta axf-mono${isExpr && p.type !== 'code' ? ' is-expr' : ''}" data-f="${p.name}" data-x="${p.expressionAllowed ? 1 : 0}" data-code="${p.type === 'code' ? 1 : 0}" spellcheck="false" rows="${rows || 6}" ${dis}>${esc(v ?? '')}</textarea>${p.type === 'code' && c.openCode ? `<button type="button" class="axf-fx axf-expand" data-expand title="Open the full-screen code editor" aria-label="Open the full-screen code editor">${AutoUI.ico('expand', 14)}</button>` : c.readOnly ? '' : fxBtn(p)}</div>${p.type === 'json' ? '<p class="axf-bad" data-json-err hidden>This is not valid JSON.</p>' : ''}`;
      case 'readonly': { const val = c.computed?.[p.name] ?? ''; return `<div class="axf-x"><input class="py-input axf-mono" readonly value="${attr(val)}" aria-label="${attr(p.displayName)}"><button type="button" class="axf-fx axf-copy" data-copy="${attr(val)}" title="Copy" aria-label="Copy">${AutoUI.ico('copy', 14)}</button></div>`; }
      case 'keyValueList': {
        const list = Array.isArray(v) ? v : [];
        return `<div class="axf-kvs" data-kv="${p.name}">${list.map((r, i) => `<div class="axf-kv" data-i="${i}"><input class="py-input" data-kvk placeholder="Name" value="${attr(r.key)}" ${dis}><input class="py-input${String(r.value ?? '').includes('{{') ? ' is-expr' : ''}" data-kvv data-x="${p.expressionAllowed ? 1 : 0}" placeholder="Value" value="${attr(r.value)}" ${dis}>${c.readOnly ? '' : `<button type="button" class="axf-rm" data-kvdel aria-label="Remove row">${AutoUI.ico('x', 14)}</button>`}</div>`).join('')}
          ${c.readOnly ? (list.length ? '' : '<p class="axf-none">None</p>') : `<button type="button" class="axf-add" data-kvadd>${AutoUI.ico('plus', 14)} Add</button>`}</div>`;
      }
      case 'conditions': {
        const ops = p.typeOptions.operators; const cv = v || { combinator: 'AND', rules: [] };
        return `<div class="axf-conds" data-cond="${p.name}"><div class="axf-comb">Pass when <select class="py-select" data-comb ${dis}><option value="AND"${cv.combinator === 'AND' ? ' selected' : ''}>all</option><option value="OR"${cv.combinator === 'OR' ? ' selected' : ''}>any</option></select> of these are true</div>
          ${cv.rules.map((r, i) => { const list = ops[r.type] || ops.string; const unary = list.find((o) => o[0] === r.op)?.[2];
            return `<div class="axf-rule" data-i="${i}"><input class="py-input${String(r.left ?? '').includes('{{') ? ' is-expr' : ''}" data-rl data-x="1" placeholder="Value to check, e.g. an expression" value="${attr(r.left)}" ${dis}>
              <div class="axf-rule-row"><select class="py-select" data-rt ${dis} aria-label="Type">${Object.keys(ops).map((k) => `<option value="${k}"${k === r.type ? ' selected' : ''}>${k === 'any' ? 'any' : k}</option>`).join('')}</select>
              <select class="py-select" data-ro ${dis} aria-label="Operator">${list.map((o) => `<option value="${o[0]}"${o[0] === r.op ? ' selected' : ''}>${esc(o[1])}</option>`).join('')}</select>
              ${c.readOnly ? '' : `<button type="button" class="axf-rm" data-rdel aria-label="Remove condition">${AutoUI.ico('x', 14)}</button>`}</div>
              ${unary ? '' : `<input class="py-input${String(r.right ?? '').includes('{{') ? ' is-expr' : ''}" data-rr data-x="1" placeholder="Compare with" value="${attr(r.right)}" ${dis}>`}</div>`; }).join('')}
          ${c.readOnly ? '' : `<button type="button" class="axf-add" data-radd>${AutoUI.ico('plus', 14)} Add condition</button>`}</div>`;
      }
      case 'notice': return `<div class="axf-note">${AutoUI.ico('alert', 14)}<span>${esc(p.description)}</span></div>`;
    }
    return '';
  }
  function fieldHtml(p, v, c) {
    if (p.type === 'notice') return `<div class="axf" data-prop="${p.name}">${control(p, v, c)}</div>`;
    return `<div class="axf" data-prop="${p.name}"><label class="axf-l" for="axf-${p.name}">${esc(p.displayName)}${p.required ? '<span class="req" aria-label="required"> *</span>' : ''}</label>${control(p, v, c)}
      ${p.description && p.type !== 'readonly' ? `<p class="axf-hint">${esc(p.description)}</p>` : p.type === 'readonly' && p.description ? `<p class="axf-hint">${esc(p.description)}</p>` : ''}${p.expressionAllowed ? '<div class="axf-prev" hidden></div>' : ''}</div>`;
  }

  /* ---------- the fx popover: pick data from an earlier node ---------- */
  let pop = null;
  function closePop() { pop?.remove(); pop = null; document.removeEventListener('mousedown', outside, true); document.removeEventListener('keydown', escClose, true); }
  const outside = (e) => { if (pop && !pop.contains(e.target) && !e.target.closest('[data-fx]')) closePop(); };
  const escClose = (e) => { if (e.key === 'Escape') { e.stopPropagation(); closePop(); } };
  async function openFx(btn, input, ctx) {
    closePop(); const r = btn.getBoundingClientRect();
    pop = document.createElement('div'); pop.className = 'axf-pop'; pop.style.top = Math.min(r.bottom + 6, innerHeight - 380) + 'px'; pop.style.left = Math.max(12, Math.min(r.right - 360, innerWidth - 372)) + 'px';
    pop.innerHTML = '<p class="axf-pop-h">Loading…</p>'; document.body.appendChild(pop);
    document.addEventListener('mousedown', outside, true); document.addEventListener('keydown', escClose, true);
    const cx = await ctx.context?.(); if (!pop) return;
    const nodes = cx?.nodes || [];
    pop.innerHTML = `<p class="axf-pop-h">Insert data from an earlier node</p>
      ${nodes.length ? nodes.map((n, i) => `<details class="axf-pop-n"${i === 0 ? ' open' : ''}><summary>${AutoUI.nodeIcon(AutoUI.typeOf(n.typeUid), 20)}<b>${esc(n.name)}</b>${n.data ? '' : '<em>no data yet</em>'}</summary>
        ${n.data ? `<button type="button" class="axf-pop-i all" data-ins="${attr(pathExpr(n.name, ''))}">Whole object <code>.data</code></button>${AutoUI.flatten(n.data).map(([p, val]) => `<button type="button" class="axf-pop-i" data-ins="${attr(pathExpr(n.name, p))}"><code>${esc(p)}</code><span>${esc(val.length > 28 ? val.slice(0, 28) + '…' : val)}</span></button>`).join('')}`
          : `<button type="button" class="axf-pop-i all" data-ins="${attr(pathExpr(n.name, ''))}">Insert <code>.data</code> anyway</button><p class="axf-pop-s">Run the workflow once to see its fields here.</p>`}</details>`).join('')
        : '<p class="axf-pop-s">No earlier nodes. Connect this node after another one to read its data.</p>'}
      ${cx?.variables?.length ? `<p class="axf-pop-h">Variables</p>${cx.variables.map((v) => `<button type="button" class="axf-pop-i" data-ins="${attr(variableExpr(v.name))}"><code>${esc(v.name)}</code><span>${v.secret ? 'secret' : esc((typeof v.value === 'string' ? v.value : JSON.stringify(v.value)).slice(0, 28))}</span></button>`).join('')}` : ''}
      <p class="axf-pop-h">Helpers</p>${(cx?.functions || []).map((f) => `<button type="button" class="axf-pop-i fn" data-ins="${attr('{{ ' + f.code + ' }}')}"><code>${esc(f.code)}</code><span>${esc(f.description)}</span></button>`).join('')}`;
    pop.addEventListener('click', (e) => { const b = e.target.closest('[data-ins]'); if (!b) return; insertAt(input, b.dataset.ins); closePop(); });
  }

  /* ---------- mount ---------- */
  /**
   * @param ctx { props, values, readOnly, computed, onChange(name, value), preview(text)->Promise<{ok,value,error,noData}>, context()->Promise }
   */
  function mount(el, ctx) {
    const { props } = ctx; const deps = new Set(props.flatMap((p) => Object.keys(p.displayOptions?.show || {})));
    const timers = new Map();
    const paint = () => { closePop(); el.innerHTML = props.filter((p) => visible(p, ctx.values)).map((p) => fieldHtml(p, ctx.values[p.name], ctx)).join('') || '<p class="axf-none">Nothing to set here.</p>'; wire(); };
    const set = (name, v, repaintIfDep = true) => { ctx.values[name] = v; ctx.onChange?.(name, v); if (repaintIfDep && deps.has(name)) paint(); };
    function showPreview(box, text) {
      if (!box || !ctx.preview) return; clearTimeout(timers.get(box));
      if (!String(text ?? '').includes('{{')) { box.hidden = true; return; }
      timers.set(box, setTimeout(async () => { const r = await ctx.preview(text); if (!box.isConnected) return; box.hidden = false;
        box.className = 'axf-prev ' + (r.ok ? 'ok' : r.noData ? 'idle' : 'bad');
        box.innerHTML = r.ok ? `<b>Result</b> <code>${esc(typeof r.value === 'string' ? r.value : JSON.stringify(r.value))}</code>` : `<b>${r.noData ? 'No result yet' : 'Problem'}</b> ${esc(r.error)}`; }, 220));
    }
    function wire() {
      el.querySelectorAll('[data-f]').forEach((inp) => {
        const name = inp.dataset.f, p = props.find((x) => x.name === name);
        const box = inp.closest('.axf')?.querySelector('.axf-prev');
        if (inp.dataset.x === '1' || inp.dataset.code === '1') inp.addEventListener('focus', () => { state.focused = inp; });
        if (inp.tagName === 'TEXTAREA' && inp.dataset.code === '1') {
          inp.addEventListener('keydown', (e) => { if (e.key === 'Tab') { e.preventDefault(); insertAt(inp, '  '); } });
          // coloured code: a <pre> with the highlighted text sits under the transparent textarea and follows its scroll
          const box2 = inp.closest('.axf-x'), pre = document.createElement('pre'), codeEl = document.createElement('code'); pre.className = 'axf-hl'; pre.setAttribute('aria-hidden', 'true'); pre.appendChild(codeEl);
          box2.classList.add('has-hl'); box2.insertBefore(pre, inp); inp.setAttribute('wrap', 'off');
          const paintHl = () => { codeEl.innerHTML = AutoCodeEditor.highlight(inp.value); pre.scrollTop = inp.scrollTop; pre.scrollLeft = inp.scrollLeft; };
          inp.addEventListener('input', paintHl); inp.addEventListener('scroll', () => { pre.scrollTop = inp.scrollTop; pre.scrollLeft = inp.scrollLeft; }); paintHl();
        }
        const jsonErr = inp.closest('.axf')?.querySelector('[data-json-err]');
        const onInput = () => {
          let v = inp.type === 'checkbox' ? inp.checked : inp.value;
          if (p.type === 'number') v = inp.value === '' ? '' : Number(inp.value);
          if (inp.dataset.code !== '1') inp.classList.toggle('is-expr', typeof v === 'string' && v.includes('{{'));
          if (p.type === 'boolean') inp.nextElementSibling?.nextElementSibling && (inp.nextElementSibling.nextElementSibling.textContent = v ? 'On' : 'Off');
          if (jsonErr) { let bad = false; if (String(v).trim() && !String(v).includes('{{')) { try { JSON.parse(v); } catch (e) { bad = true; } } jsonErr.hidden = !bad; }
          set(name, v, inp.tagName === 'SELECT' || inp.type === 'checkbox' || p.type === 'number');
          if (p.expressionAllowed) showPreview(box, v);
        };
        inp.addEventListener(inp.tagName === 'SELECT' || inp.type === 'checkbox' ? 'change' : 'input', onInput);
        if (p.expressionAllowed && typeof ctx.values[name] === 'string') showPreview(box, ctx.values[name]);
        if (jsonErr && String(inp.value).trim() && !inp.value.includes('{{')) { try { JSON.parse(inp.value); } catch (e) { jsonErr.hidden = false; } }
      });
      el.querySelectorAll('[data-fx]').forEach((b) => b.addEventListener('click', () => { const inp = b.closest('.axf-x').querySelector('[data-f]'); state.focused = inp; openFx(b, inp, ctx); }));
      el.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', () => AutoUI.copy(b.dataset.copy)));
      el.querySelectorAll('[data-expand]').forEach((b) => b.addEventListener('click', () => { const inp = b.closest('.axf-x').querySelector('[data-f]'); ctx.openCode(props.find((x) => x.name === inp.dataset.f), inp); }));
      el.querySelectorAll('[data-kv]').forEach((wrap) => {
        const name = wrap.dataset.kv; const list = () => ctx.values[name] || [];
        const read = () => [...wrap.querySelectorAll('.axf-kv')].map((r) => ({ key: r.querySelector('[data-kvk]').value, value: r.querySelector('[data-kvv]').value }));
        wrap.querySelectorAll('.axf-kv').forEach((r) => { r.querySelectorAll('input').forEach((i) => { i.addEventListener('input', () => { i.classList.toggle('is-expr', i.value.includes('{{')); set(name, read(), false); }); if (i.dataset.x === '1') i.addEventListener('focus', () => { state.focused = i; }); }); r.querySelector('[data-kvdel]')?.addEventListener('click', () => { const next = list().filter((_, k) => k !== +r.dataset.i); set(name, next, false); paint(); }); });
        wrap.querySelector('[data-kvadd]')?.addEventListener('click', () => { set(name, [...list(), { key: '', value: '' }], false); paint(); el.querySelectorAll(`[data-kv="${name}"] [data-kvk]`).forEach((x, i, all) => { if (i === all.length - 1) x.focus(); }); });
      });
      el.querySelectorAll('[data-cond]').forEach((wrap) => {
        const name = wrap.dataset.cond, p = props.find((x) => x.name === name); const ops = p.typeOptions.operators;
        const cur = () => ctx.values[name] || { combinator: 'AND', rules: [] };
        const commit = (mut, repaint) => { const v = JSON.parse(JSON.stringify(cur())); mut(v); set(name, v, false); if (repaint) paint(); };
        const pbox = wrap.closest('.axf')?.querySelector('.axf-prev'); const lastText = () => { const r = cur().rules.find((x) => String(x.left ?? '').includes('{{') || String(x.right ?? '').includes('{{')); return r ? (String(r.left).includes('{{') ? r.left : r.right) : ''; };
        const prev = () => showPreview(pbox, lastText()); prev();
        wrap.querySelector('[data-comb]')?.addEventListener('change', (e) => commit((v) => { v.combinator = e.target.value; }));
        wrap.querySelectorAll('.axf-rule').forEach((r) => { const i = +r.dataset.i;
          const L = r.querySelector('[data-rl]'), R = r.querySelector('[data-rr]');
          [L, R].filter(Boolean).forEach((x) => { x.addEventListener('focus', () => { state.focused = x; }); });
          L.addEventListener('input', () => { L.classList.toggle('is-expr', L.value.includes('{{')); commit((v) => { v.rules[i].left = L.value; }); prev(); });
          R?.addEventListener('input', () => { R.classList.toggle('is-expr', R.value.includes('{{')); commit((v) => { v.rules[i].right = R.value; }); prev(); });
          r.querySelector('[data-rt]').addEventListener('change', (e) => commit((v) => { v.rules[i].type = e.target.value; v.rules[i].op = (ops[e.target.value] || ops.string)[0][0]; }, true));
          r.querySelector('[data-ro]').addEventListener('change', (e) => commit((v) => { v.rules[i].op = e.target.value; }, true));
          r.querySelector('[data-rdel]')?.addEventListener('click', () => commit((v) => { v.rules.splice(i, 1); }, true)); });
        wrap.querySelector('[data-radd]')?.addEventListener('click', () => commit((v) => { v.rules.push({ left: '', type: 'string', op: 'equals', right: '' }); }, true));
      });
    }
    paint();
    return { paint };
  }

  return { mount, visible, insertExpression, pathExpr, variableExpr, renameRefs, state, closePop };
})();

/* ================================================================================================================ */
/**
 * The Input pane: pick ANY earlier node in the dropdown, see its data, click a value to insert it into the field being edited
 * (as a {{ }} expression, in a Code node too). Used by the node details view and by the code editor.
 */
const AutoInput = (() => {
  const { esc } = PY;
  const firstData = (outputs) => Object.values(outputs || {}).find((d) => d != null) ?? null;
  /** Every node in front of this one, nearest first, with the output that leads towards it. */
  function ancestors(wf, uid) {
    const list = []; const seen = new Set([uid]); let frontier = [{ uid, port: null }];
    while (frontier.length) { const next = [];
      for (const f of frontier) for (const c of wf.connections.filter((x) => x.to.uid === f.uid)) if (!seen.has(c.from.uid)) { seen.add(c.from.uid); const n = wf.nodes.find((x) => x.uid === c.from.uid); list.push({ node: n, port: c.from.port, direct: f.uid === uid }); next.push({ uid: c.from.uid, port: c.from.port }); }
      frontier = next; }
    return list;
  }
  /** @param ctx { o, state: {src, view}, getRun(), insertHint } */
  function mount(el, ctx) {
    const { o, state } = ctx; const node = o.node;
    /**
     * Two tabs above the Input: Nodes (the data of earlier nodes) and Variables (the portal's variables, click one to insert {{ $.getVariable("name") }}
     * into the field being edited). A secret is listed but its value is never shown. Read-only views (a stored execution) show Nodes only.
     */
    let vars = [];
    const tabsHtml = () => `<div class="ndv-tabs ndv-intabs" role="tablist" aria-label="What to insert"><button type="button" role="tab" data-intab="nodes" class="${state.tab !== 'vars' ? 'on' : ''}">Nodes</button><button type="button" role="tab" data-intab="vars" class="${state.tab === 'vars' ? 'on' : ''}">Variables<em>${vars.length}</em></button></div>`;
    const showVal = (v) => { if (v.secret) return '••••••'; const t = typeof v.value === 'string' ? v.value : JSON.stringify(v.value); return t.length > 40 ? t.slice(0, 40) + '…' : t; };
    const varsHtml = () => `<div class="ndv-ch"><h3>Variables</h3><span class="ndv-src">Shared by every workflow of this portal</span></div><div class="ndv-cb">${vars.length ? `<ul class="ndv-vlist">${vars.map((v) => `<li><button type="button" class="ndv-vrow" data-var="${esc(v.name)}" title="${v.secret ? 'Secret: the value is never shown' : 'Insert $.getVariable(&quot;' + esc(v.name) + '&quot;)'}"><code>${esc(v.name)}</code>${v.secret ? '<span class="ax-chip ax-chip--warn">Secret</span>' : ''}<span class="val">${esc(showVal(v))}</span></button></li>`).join('')}</ul>
      <p class="ax-hint">${esc(ctx.insertHint || 'Click a variable to insert it into the field you are editing in the middle.')}</p>` : '<div class="ax-empty-s">No variables yet. Create them under Automation &gt; Variables.</div>'}</div>`;
    const wireTabs = () => {
      el.querySelectorAll('[data-intab]').forEach((b) => b.addEventListener('click', () => { state.tab = b.dataset.intab; refresh(); }));
      el.querySelectorAll('[data-var]').forEach((b) => b.addEventListener('click', () => { if (!AutoFields.insertExpression(AutoFields.variableExpr(b.dataset.var))) AutoUI.toast('Click into a field first, then click a variable to insert it.'); }));
    };
    async function refresh() {
      const anc = ancestors(o.wf(), node.uid); const type = AutoUI.typeOf(node.typeUid);
      if (!state.view) state.view = 'table';
      const tabbed = !o.readOnly && !!o.api?.context;
      if (tabbed) vars = (await o.api.context(node.uid).catch(() => null))?.variables || [];
      if (!tabbed) state.tab = 'nodes';
      if (state.tab === 'vars') { el.innerHTML = tabsHtml() + varsHtml(); wireTabs(); return; }
      const tabs = tabbed ? tabsHtml() : '';
      if (!anc.length) {
        el.innerHTML = tabs + `<div class="ndv-ch"><h3>Input</h3></div><div class="ndv-cb"><div class="ax-empty-s">${esc(type.kind === 'trigger' ? 'A trigger starts the workflow, so it has no input.' : 'Not connected to another node yet. Connect it after a node to use that node\'s data.')}</div></div>`; wireTabs(); return;
      }
      if (!anc.some((a) => a.node.uid === state.src)) state.src = anc[0].node.uid;
      const src = anc.find((a) => a.node.uid === state.src);
      const run = ctx.getRun?.(); let data = null, runInfo = null;
      if (src.direct && run) { data = run.input; runInfo = run; }
      else { const r = (await o.runsOf(src.node.uid)).at(-1); if (r) { runInfo = r; data = src.direct ? (r.outputs?.[src.port] ?? null) : firstData(r.outputs); } }
      const ins = !o.readOnly;
      el.innerHTML = tabs + `<div class="ndv-ch"><h3>Input</h3><select class="py-select ndv-srcsel" data-src aria-label="Show the data of this earlier node">${anc.map((a) => `<option value="${esc(a.node.uid)}"${a.node.uid === state.src ? ' selected' : ''}>${esc(a.node.name)}${a.direct ? ' (previous)' : ''}</option>`).join('')}</select>
        <span class="ndv-seg" role="group" aria-label="View"><button type="button" data-view="table" class="${state.view === 'table' ? 'on' : ''}">Table</button><button type="button" data-view="json" class="${state.view === 'json' ? 'on' : ''}">JSON</button></span></div>
        <div class="ndv-cb"><div class="ndv-srcmeta">Output of <b>${esc(src.node.name)}</b>${runInfo ? ` · ${AutoUI.statusChip(runInfo.continuedOnError ? 'error' : runInfo.status)}` : ''}</div>
        ${data != null ? (state.view === 'table' ? AutoUI.tableView(data, { insertable: ins }) : AutoUI.jsonView(data, { insertable: ins })) : `<div class="ax-empty-s">${o.runValues ? 'This node did not run in this execution.' : `No data yet. Execute the workflow (or press Execute step) to see what <b>${esc(src.node.name)}</b> returns.`}</div>`}
        ${data != null && ins ? `<p class="ax-hint">${esc(ctx.insertHint || 'Click a value to insert it into the field you are editing in the middle.')}</p>` : ''}</div>`;
      el.querySelector('[data-src]').addEventListener('change', (e) => { state.src = e.target.value; refresh(); });
      el.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => { state.view = b.dataset.view; refresh(); }));
      wireTabs();
      el.querySelectorAll('[data-path]').forEach((t) => t.addEventListener('click', (e) => {
        e.stopPropagation(); if (!ins) return;
        if (!AutoFields.insertExpression(AutoFields.pathExpr(src.node.name, t.dataset.path))) AutoUI.toast('Click into a field first, then click a value here to insert it.'); }));
    }
    return { refresh };
  }
  return { mount, ancestors };
})();

/* ================================================================================================================ */
/** The node details view, full screen: Input (any earlier node) | Parameters and Settings | Output. Double-click a node to open it. */
const AutoNdv = (() => {
  const { esc } = PY;
  let cur = null;

  /**
   * @param o { node, wf(): {nodes, connections}, readOnly, canExecute, runsOf(uid): Promise<run[]> (stored runs of a node: latest test run in the editor, a chosen execution on the execution page),
   *            runValues: bool (show the parameters the run used), api: { context(uid), preview(uid,text) }, onChange(), onRename(uid,newName)->error|null, onExecute(uid)->Promise,
   *            onNavigate(uid) (open another node), onClose(), banner }
   */
  async function open(o) {
    closeCurrent(true);
    const type = AutoUI.typeOf(o.node.typeUid), cat = AutoUI.catalog;
    const ndv = { o, tab: 'params', runIdx: null, port: null, outView: 'json', inState: { src: null, view: 'table' }, runs: [], shut: (s) => shut(s) };
    cur = ndv;
    const root = document.createElement('div'); root.className = 'ndv-ov'; root.innerHTML = '<div class="ndv" role="dialog" aria-modal="true" aria-label="Node details"></div>'; document.body.appendChild(root); ndv.root = root;
    document.body.classList.add('ndv-open');
    document.addEventListener('keydown', onKey);
    await refresh();
    return { refresh, close: shut };

    async function refresh() {
      ndv.runs = await o.runsOf(o.node.uid);
      if (ndv.runIdx == null || ndv.runIdx >= ndv.runs.length) ndv.runIdx = Math.max(0, ndv.runs.length - 1);
      paint();
    }
    function neighbours() { const wf = o.wf(); const byUid = (u) => wf.nodes.find((n) => n.uid === u);
      const prev = wf.connections.filter((c) => c.to.uid === o.node.uid).map((c) => ({ node: byUid(c.from.uid), port: c.from.port }));
      const next = wf.connections.filter((c) => c.from.uid === o.node.uid).map((c) => ({ node: byUid(c.to.uid), port: c.from.port }));
      return { prev: prev[0] || null, next }; }
    function paint() {
      const n = o.node, run = ndv.runs[ndv.runIdx] || null, { prev, next } = neighbours();
      const el = root.querySelector('.ndv');
      const params = o.runValues && run ? { ...run.parameters } : { ...defaultsOf(type.properties), ...n.parameters };
      const settingsVals = o.runValues && run ? { ...defaultsOf(cat.nodeSettings), ...(run.settings || {}) } : { ...defaultsOf(cat.nodeSettings), ...(n.settings || {}) };
      const portLabel = (p) => { const t = AutoUI.typeOf(o.wf().nodes.find((x) => x.uid === n.uid).typeUid); return t.outputs.length > 1 ? ` (${t.outputs.find((x) => x.id === p)?.label || p})` : ''; };
      el.innerHTML = `
        <header class="ndv-h"><div class="ndv-nav" role="group" aria-label="Move between nodes">
            <button type="button" class="ndv-navb" data-prev ${prev ? `title="Previous node: ${esc(prev.node.name)} (Alt+Left)"` : 'disabled'}>${AutoUI.ico('back', 14)}<span>${prev ? esc(prev.node.name) : 'No previous node'}</span></button>
            <button type="button" class="ndv-navb" data-next ${next.length ? `title="${next.length > 1 ? 'Choose the next node' : 'Next node: ' + esc(next[0].node.name)} (Alt+Right)"` : 'disabled'}><span>${next.length > 1 ? `${next.length} next nodes` : next.length ? esc(next[0].node.name) : 'No next node'}</span>${AutoUI.ico(next.length > 1 ? 'down' : 'chevron', 14)}</button></div>
          <div class="ndv-id">${AutoUI.nodeIcon(type, 36)}<div class="ndv-title"><input class="ndv-name" value="${esc(n.name)}" ${o.readOnly ? 'disabled' : ''} aria-label="Node name" maxlength="60"><p class="axf-bad" data-name-err hidden></p>
          <div class="ndv-ids"><span title="The node type, the same for every ${esc(type.displayName)} node. Its version is pinned in the workflow.">Type <code>${esc(n.typeUid)}</code> v${n.typeVersion}</span><button type="button" class="ndv-uid" data-copy-uid title="Unique id of this node in this workflow. Click to copy.">Node uid <code>${esc(n.uid)}</code>${AutoUI.ico('copy', 12)}</button></div></div></div>
          <div class="ndv-actions">${o.readOnly ? '' : `<button class="py-btn py-btn--secondary" data-exec ${o.canExecute ? '' : 'disabled'} title="${o.canExecute ? 'Runs the workflow up to this node' : 'You do not have permission to execute'}">${AutoUI.ico('play', 14)} Execute step</button>`}<button class="py-btn py-btn--ghost py-btn--icon" data-close aria-label="Close (Esc)" title="Close (Esc)">${AutoUI.ico('x')}</button></div></header>
        ${o.banner ? `<div class="ndv-banner">${esc(o.banner)}</div>` : ''}
        <div class="ndv-cols">
          <section class="ndv-col ndv-in" data-inpane></section>${AutoSplit.HANDLE}
          <section class="ndv-col ndv-mid"><div class="ndv-tabs" role="tablist"><button role="tab" data-tab="params" class="${ndv.tab === 'params' ? 'on' : ''}">Parameters</button><button role="tab" data-tab="settings" class="${ndv.tab === 'settings' ? 'on' : ''}">Settings</button></div>
            <div class="ndv-cb ndv-form" data-form></div></section>${AutoSplit.HANDLE2}
          <section class="ndv-col ndv-out"><div class="ndv-ch"><h3>Output</h3>${outputMeta(run)}</div><div class="ndv-cb" data-out></div></section>
        </div>`;
      void portLabel;
      ndv.split?.destroy(); ndv.split = AutoSplit.attach(el.querySelector('.ndv-cols'), { key: 'py-proto-auto-split-ndv' }); // the same widths for every node
      el.querySelector('[data-close]').addEventListener('click', () => shut());
      if (!root.dataset.outside) { root.dataset.outside = '1'; root.addEventListener('mousedown', (e) => { if (e.target === root) shut(); }); } // a click on the dimmed canvas closes it, like n8n
      el.querySelector('[data-copy-uid]').addEventListener('click', () => AutoUI.copy(n.uid, 'Node uid copied'));
      el.querySelector('[data-exec]')?.addEventListener('click', async () => { await o.onExecute?.(n.uid); });
      el.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => { ndv.tab = b.dataset.tab; paint(); }));
      el.querySelector('[data-prev]')?.addEventListener('click', () => go(prev.node.uid));
      el.querySelector('[data-next]')?.addEventListener('click', (e) => { if (next.length === 1) go(next[0].node.uid); else nextMenu(e.currentTarget, next); });
      const nameInp = el.querySelector('.ndv-name'), nameErr = el.querySelector('[data-name-err]');
      const commitName = () => { const v = nameInp.value.trim(); if (v === n.name) { nameErr.hidden = true; return; } const err = o.onRename?.(n.uid, v);
        if (err) { nameErr.textContent = err; nameErr.hidden = false; nameInp.value = n.name; } else nameErr.hidden = true; };
      nameInp.addEventListener('change', commitName); nameInp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); nameInp.blur(); } });
      ndv.input = AutoInput.mount(el.querySelector('[data-inpane]'), { o, state: ndv.inState, getRun: () => ndv.runs[ndv.runIdx] || null }); ndv.input.refresh();
      paintOut(run); paintForm(el.querySelector('[data-form]'), params, settingsVals);
    }
    function defaultsOf(props) { return Object.fromEntries(props.filter((p) => p.default !== undefined).map((p) => [p.name, JSON.parse(JSON.stringify(p.default))])); }
    function go(uid) { if (o.onNavigate) o.onNavigate(uid); }
    function nextMenu(btn, next) {
      document.querySelectorAll('.ax-menu').forEach((m) => m.remove());
      const m = document.createElement('div'); m.className = 'ax-menu'; const b = btn.getBoundingClientRect(); m.style.top = b.bottom + 4 + 'px'; m.style.left = Math.max(8, Math.min(b.left, innerWidth - 260)) + 'px'; m.style.zIndex = 80;
      m.innerHTML = next.map((x, i) => { const t = AutoUI.typeOf(x.node.typeUid); const pl = AutoUI.typeOf(o.node.typeUid).outputs.length > 1 ? AutoUI.typeOf(o.node.typeUid).outputs.find((p) => p.id === x.port)?.label : '';
        return `<button data-i="${i}">${AutoUI.nodeIcon(t, 20)} <span>${esc(x.node.name)}</span>${pl ? `<em>${esc(pl)}</em>` : ''}</button>`; }).join('');
      document.body.appendChild(m); const off = () => { m.remove(); document.removeEventListener('mousedown', away, true); }; const away = (e) => { if (!m.contains(e.target)) off(); }; document.addEventListener('mousedown', away, true);
      m.addEventListener('click', (e) => { const bt = e.target.closest('[data-i]'); if (bt) { off(); go(next[+bt.dataset.i].node.uid); } });
    }
    function outputMeta(run) {
      const runs = ndv.runs;
      const sel = runs.length > 1 ? `<select class="py-select ndv-runsel" data-run aria-label="Run">${runs.map((r, i) => `<option value="${i}"${i === ndv.runIdx ? ' selected' : ''}>Run ${i + 1} of ${runs.length}</option>`).join('')}</select>` : '';
      return `${run ? AutoUI.statusChip(run.continuedOnError ? 'error' : run.status) + `<span class="ndv-src">${AutoUI.dur(run.durationMs)}</span>` : ''}${sel}${run && !run.error ? `<span class="ndv-seg" role="group" aria-label="View"><button type="button" data-oview="json" class="${ndv.outView === 'json' ? 'on' : ''}">JSON</button><button type="button" data-oview="table" class="${ndv.outView === 'table' ? 'on' : ''}">Table</button></span>` : ''}`;
    }
    function paintOut(run) {
      const el = root.querySelector('.ndv'), outEl = el.querySelector('[data-out]');
      if (!run) outEl.innerHTML = `<div class="ax-empty-s">${o.runValues ? 'This node did not run in this execution.' : 'No output yet. Press Execute step, or run the workflow.'}</div>`;
      else {
        const ports = type.outputs; const port = ndv.port && ports.some((p) => p.id === ndv.port) ? ndv.port : (ports.find((p) => run.outputs?.[p.id] != null) || ports[0]).id;
        const data = run.outputs?.[port];
        outEl.innerHTML = `${ports.length > 1 ? `<div class="ndv-ports" role="tablist">${ports.map((p) => `<button role="tab" data-port="${p.id}" class="${p.id === port ? 'on' : ''}">${esc(p.label || 'Output')}<i class="${run.outputs?.[p.id] != null ? 'got' : ''}"></i></button>`).join('')}</div>` : ''}
          ${run.error ? `<div class="ndv-err"><b>${run.continuedOnError ? 'Failed, then continued' : 'This node failed'}</b><p>${esc(run.error.message)}</p>${run.error.details ? AutoUI.jsonView(run.error.details) : ''}</div>` : ''}
          ${data != null ? (ndv.outView === 'table' ? AutoUI.tableView(data) : AutoUI.jsonView(data)) : run.error ? '' : `<div class="ax-empty-s">No data went down the <b>${esc(ports.find((p) => p.id === port)?.label || 'this')}</b> path in this run.</div>`}
          ${run.logs?.length ? `<details class="ndv-logs" open><summary>Console (${run.logs.length})</summary><pre>${esc(run.logs.join('\n'))}</pre></details>` : ''}
          ${run.attempts > 1 ? `<p class="ax-empty-s">Succeeded after ${run.attempts} tries.</p>` : ''}
          ${run.resolved ? `<details class="ndv-logs"><summary>Values this run used (expressions resolved)</summary>${AutoUI.jsonView(run.resolved)}</details>` : ''}`;
        outEl.querySelectorAll('[data-port]').forEach((b) => b.addEventListener('click', () => { ndv.port = b.dataset.port; paintOut(run); }));
      }
      el.querySelectorAll('[data-oview]').forEach((b) => b.addEventListener('click', () => { ndv.outView = b.dataset.oview; paint(); }));
      el.querySelector('[data-run]')?.addEventListener('change', (e) => { ndv.runIdx = +e.target.value; ndv.port = null; paint(); });
    }
    function paintForm(formEl, params, settingsVals) {
      if (ndv.tab === 'settings' && !type.supportsSettings) { formEl.innerHTML = '<p class="axf-none">This node has no extra settings.</p>'; return; }
      const isSettings = ndv.tab === 'settings'; const props = isSettings ? cat.nodeSettings : type.properties; const values = isSettings ? settingsVals : params;
      const desc = !isSettings && type.description ? `<p class="ndv-desc">${esc(type.description)}</p>` : '';
      formEl.innerHTML = desc + '<div data-fields></div>';
      AutoFields.mount(formEl.querySelector('[data-fields]'), {
        props, values, readOnly: o.readOnly, computed: o.node.computed,
        onChange: (name, v) => { if (isSettings) { (o.node.settings ||= {})[name] = v; } else o.node.parameters[name] = v; o.onChange?.(name); },
        preview: (text) => o.api.preview(o.node.uid, text), context: () => o.api.context(o.node.uid),
        openCode: (prop, inp) => AutoCodeEditor.open({ title: `${o.node.name} · ${prop.displayName}`, value: inp.value, readOnly: o.readOnly, o, inState: ndv.inState, getRun: () => ndv.runs[ndv.runIdx] || null,
          onChange: (v) => { inp.value = v; values[prop.name] = v; o.node.parameters[prop.name] = v; o.onChange?.(prop.name); },
          onExecute: o.canExecute ? async () => { await o.onExecute?.(o.node.uid); await refreshQuiet(); } : null,
          onClose: () => { if (cur === ndv) refreshQuiet().then(() => cur === ndv && paint()); } }),
      });
    }
    async function refreshQuiet() { ndv.runs = await o.runsOf(o.node.uid); ndv.runIdx = Math.max(0, ndv.runs.length - 1); }

    function onKey(e) {
      if (document.querySelector('.ce-ov')) return;
      if (e.key === 'Escape' && !document.querySelector('.axf-pop, .ax-menu')) shut();
      if (e.altKey && e.key === 'ArrowLeft') { const { prev } = neighbours(); if (prev) { e.preventDefault(); go(prev.node.uid); } }
      if (e.altKey && e.key === 'ArrowRight') { const { next } = neighbours(); if (next.length) { e.preventDefault(); next.length === 1 ? go(next[0].node.uid) : root.querySelector('[data-next]')?.click(); } }
    }
    function shut(silent) {
      if (cur === ndv) cur = null; document.removeEventListener('keydown', onKey); AutoFields.closePop(); AutoCodeEditor.close(); root.remove(); document.body.classList.remove('ndv-open'); if (!silent) o.onClose?.();
    }
  }
  function closeCurrent(silent) { if (cur) cur.shut(silent); }
  return { open, close: closeCurrent, get current() { return cur; } };
})();
