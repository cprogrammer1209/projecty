/*
 * Automation module (a sidebar module like Projects and Tasks). Routes:
 *   #/p/:slug/automation                         Workflows list
 *   #/p/:slug/automation/executions              every execution (test and live)
 *   #/p/:slug/automation/executions/:eid         one execution: the canvas with what each node did; click a node for its data
 *   #/p/:slug/automation/variables               portal-wide variables (any node reads one with $.getVariable("name"); a secret is write-only)
 *   #/p/:slug/automation/workflows/:id           the editor (?tab=executions for that workflow's runs)
 * Also: Automation.moduleRuns(), the "Automation runs" list that Tasks and Projects (and any later module) show for the
 * workflows whose TRIGGER belongs to that module, newest first.
 * Nothing here names a node: everything comes from AutomationApi.nodeTypes() (AutoUI.catalog).
 */
const Automation = (() => {
  const { esc, icon, Router } = PY;
  const ico = AutoUI.ico;
  const base = (ctx) => `#/p/${ctx.slug}/automation`;
  const go = (ctx, path) => Router.navigate(`/p/${ctx.slug}/automation${path}`);
  const clone = (v) => JSON.parse(JSON.stringify(v));

  /** A short line under the node name: the first fields the user set, built only from the schema. */
  function subtitle(n) {
    const t = AutoUI.typeOf(n.typeUid); if (!t) return '';
    const vals = { ...Object.fromEntries(t.properties.filter((p) => p.default !== undefined).map((p) => [p.name, p.default])), ...n.parameters };
    const bits = [];
    for (const p of t.properties) {
      if (bits.length >= 2) break; if (p.displayOptions?.show && !Object.entries(p.displayOptions.show).every(([k, a]) => a.includes(vals[k]))) continue;
      const v = vals[p.name];
      if (p.type === 'options' && v != null && v !== '' && v !== 'none') bits.push(p.options.find((o) => o.value === v)?.label ?? v);
      else if (p.type === 'string' && v && !p.typeOptions?.secret) bits.push(String(v).length > 30 ? String(v).slice(0, 30) + '…' : String(v));
      else if (p.type === 'conditions') bits.push(`${v?.rules?.length || 0} condition${v?.rules?.length === 1 ? '' : 's'}`);
    }
    return bits.join(' · ') || t.displayName;
  }

  const tabsNav = (ctx, active) => `<nav class="ptabs" aria-label="Automation sections"><a href="${base(ctx)}" ${active === 'workflows' ? 'class="active" aria-current="page"' : ''}>Workflows</a><a href="${base(ctx)}/executions" ${active === 'executions' ? 'class="active" aria-current="page"' : ''}>Executions</a><a href="${base(ctx)}/variables" ${active === 'variables' ? 'class="active" aria-current="page"' : ''}>Variables</a></nav>`;
  const wfStatus = (r) => r.status === 'active' ? `<span class="ax-chip ax-chip--ok"><i></i>Published v${r.activeVersion}</span>${r.hasUnpublishedChanges ? ' <span class="ax-chip ax-chip--warn">Draft changed</span>' : ''}` : '<span class="ax-chip ax-chip--idle"><i></i>Draft</span>';

  /* ================================================================ executions table (shared) */
  /** o: { showWorkflow, showSubject, showMode } */
  function execTable(rows, o = {}) {
    if (!rows.length) return '';
    return `<div class="table-wrap"><table class="ax-t"><thead><tr><th>Status</th>${o.showWorkflow ? '<th>Workflow</th>' : ''}${o.showSubject ? '<th>Event</th>' : ''}${o.showMode === false ? '' : '<th>Mode</th>'}<th>Started</th><th>Duration</th>${o.showSubject ? '' : '<th>Trigger</th>'}${o.compact ? '' : '<th>Version</th><th>Kept</th>'}</tr></thead><tbody>
      ${rows.map((e) => `<tr class="click" data-eid="${esc(e.id)}" tabindex="0" role="link" aria-label="Open execution"><td>${AutoUI.statusChip(e.status)}${e.failedNode ? `<small class="ax-fail">at ${esc(e.failedNode)}</small>` : ''}</td>
        ${o.showWorkflow ? `<td><strong>${esc(e.workflowName)}</strong></td>` : ''}
        ${o.showSubject ? `<td>${e.subject ? `<strong>${esc(e.subject.event)}</strong>${e.subject.key ? `<small class="ax-key">${esc(e.subject.key)}</small>` : ''}` : '<span class="ax-dim">—</span>'}</td>` : ''}
        ${o.showMode === false ? '' : `<td>${AutoUI.modeChip(e.mode)}</td>`}
        <td class="nowrap" title="${esc(AutoUI.abs(e.startedAt))}">${esc(AutoUI.rel(e.startedAt))}</td><td class="nowrap">${e.status === 'running' ? '…' : AutoUI.dur(e.durationMs)}</td>
        ${o.showSubject ? '' : `<td>${esc(e.trigger)}</td>`}${o.compact ? '' : `<td class="nowrap">${e.mode === 'live' ? `v${e.versionNo}` : '<span class="ax-dim" title="Test runs use the draft as it was when you pressed Execute">Draft copy</span>'}</td>
        <td class="nowrap ax-dim">${esc(AutoUI.expiry(e))}</td>`}</tr>`).join('')}</tbody></table></div>`;
  }
  const wireRows = (el, open) => el.querySelectorAll('[data-eid]').forEach((r) => { r.addEventListener('click', () => open(r.dataset.eid)); r.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(r.dataset.eid); }); });

  /* ================================================================ list */
  async function list(el, ctx) {
    await AutoUI.load();
    const s = { rows: null, q: '', status: '', error: null };
    const canManage = ctx.can('AUTOMATION_MANAGE');
    const render = () => {
      const body = (s.rows || []).map((r) => `<tr class="click" data-open="${esc(r.id)}" tabindex="0" role="link" aria-label="Open ${esc(r.name)}">
        <td><strong>${esc(r.name)}</strong><small class="ax-sub">${r.nodeCount} node${r.nodeCount === 1 ? '' : 's'}</small></td><td>${wfStatus(r)}</td>
        <td>${r.triggerType ? `<span class="ax-trig">${AutoUI.nodeIcon(AutoUI.typeOf(r.triggerType), 22)}${esc(r.triggerName)}</span>` : '<span class="ax-dim">None yet</span>'}</td>
        <td>${r.lastExecution ? `${AutoUI.statusChip(r.lastExecution.status)} ${AutoUI.modeChip(r.lastExecution.mode)}<small class="ax-sub">${esc(AutoUI.rel(r.lastExecution.startedAt))}</small>` : '<span class="ax-dim">Never run</span>'}</td>
        <td class="nowrap"><span title="${esc(AutoUI.abs(r.updatedAt))}">${esc(AutoUI.rel(r.updatedAt))}</span><small class="ax-sub">${esc(r.updatedBy)}</small></td>
        <td class="ax-more"><button class="py-btn py-btn--ghost py-btn--icon" data-more="${esc(r.id)}" aria-label="More actions for ${esc(r.name)}" aria-haspopup="menu">${ico('more')}</button></td></tr>`).join('');
      const filtering = s.q || s.status;
      return `<div class="users-page projects-page auto-page"><div class="page-title"><div><h1>Automation</h1><p>${s.rows ? `${s.rows.length} workflow${s.rows.length === 1 ? '' : 's'} in ${esc(ctx.portal.name)}` : ' '}</p></div>
        <div class="page-actions">${canManage ? `<button class="py-btn py-btn--primary" id="new-wf">${icon('plus')}New workflow</button>` : ''}</div></div>${tabsNav(ctx, 'workflows')}
        ${s.error ? PY.alertBox(s.error) : ''}
        <section class="panel"><div class="filters"><label class="py-input-wrap search">${icon('search')}<input id="wf-q" placeholder="Search workflows" aria-label="Search workflows" value="${esc(s.q)}"></label>
          <select class="py-select" id="wf-status" aria-label="Filter by status"><option value="">All statuses</option><option value="active"${s.status === 'active' ? ' selected' : ''}>Published</option><option value="draft"${s.status === 'draft' ? ' selected' : ''}>Draft</option></select></div>
          ${s.rows?.length ? `<div class="table-wrap"><table class="ax-t"><thead><tr><th>Workflow</th><th>Status</th><th>Trigger</th><th>Last run</th><th>Updated</th><th></th></tr></thead><tbody>${body}</tbody></table></div>`
            : `<div class="ax-empty"><h3>${s.rows ? (filtering ? 'No workflows match.' : 'No workflows yet') : 'Loading workflows…'}</h3>${s.rows && !filtering ? `<p>A workflow starts with a trigger, then passes data from node to node.</p>${canManage ? '<button class="py-btn py-btn--primary" data-newempty>Create the first workflow</button>' : ''}` : ''}</div>`}</section></div>`;
    };
    const paint = () => {
      const focusQ = document.activeElement?.id === 'wf-q', pos = document.activeElement?.selectionStart;
      el.innerHTML = render();
      if (focusQ) { const q = el.querySelector('#wf-q'); q.focus(); q.setSelectionRange(pos, pos); }
      el.querySelector('#wf-q').addEventListener('input', (e) => { s.q = e.target.value; load(); });
      el.querySelector('#wf-status').addEventListener('change', (e) => { s.status = e.target.value; load(); });
      const create = async () => { try { const w = await AutomationApi.createWorkflow(ctx.portal.id, { name: 'My workflow' }); go(ctx, `/workflows/${w.id}`); } catch (e) { AutoUI.toast(e.message, 'err'); } };
      el.querySelector('#new-wf')?.addEventListener('click', create); el.querySelector('[data-newempty]')?.addEventListener('click', create);
      el.querySelectorAll('[data-open]').forEach((r) => { const open = () => go(ctx, `/workflows/${r.dataset.open}`); r.addEventListener('click', (e) => { if (!e.target.closest('.ax-more')) open(); }); r.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); }); });
      el.querySelectorAll('[data-more]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); rowMenu(b, s.rows.find((r) => r.id === b.dataset.more)); }));
    };
    function rowMenu(btn, r) {
      document.querySelectorAll('.ax-menu').forEach((m) => m.remove());
      const m = document.createElement('div'); m.className = 'ax-menu'; const b = btn.getBoundingClientRect(); m.style.top = b.bottom + 4 + 'px'; m.style.left = Math.min(b.right - 170, innerWidth - 180) + 'px';
      m.innerHTML = `<button data-a="open">Open</button>${canManage ? '<button data-a="dup">Duplicate</button><button data-a="del" class="danger">Delete</button>' : ''}`; document.body.appendChild(m);
      const off = () => { m.remove(); document.removeEventListener('mousedown', away, true); }; const away = (e) => { if (!m.contains(e.target)) off(); }; document.addEventListener('mousedown', away, true);
      m.addEventListener('click', async (e) => { const a = e.target.dataset.a; if (!a) return; off();
        if (a === 'open') go(ctx, `/workflows/${r.id}`);
        if (a === 'dup') { const w = await AutomationApi.duplicateWorkflow(ctx.portal.id, r.id); AutoUI.toast('Duplicated as a draft'); go(ctx, `/workflows/${w.id}`); }
        if (a === 'del') AutoUI.confirmDialog({ title: `Delete "${r.name}"?`, body: 'The workflow and all of its executions are deleted. This cannot be undone.', label: 'Delete workflow', danger: true, onConfirm: async () => { await AutomationApi.deleteWorkflow(ctx.portal.id, r.id); AutoUI.toast('Workflow deleted'); load(); } }); });
    }
    const load = async () => { try { s.rows = await AutomationApi.listWorkflows(ctx.portal.id, { q: s.q, status: s.status }); } catch (e) { s.error = e.message; s.rows = s.rows || []; } paint(); };
    paint(); load();
  }

  /* ================================================================ executions (portal level) */
  async function executions(el, ctx) {
    await AutoUI.load();
    const s = { rows: null, wfs: [], workflowId: '', mode: '', status: '' };
    const render = () => `<div class="users-page projects-page auto-page"><div class="page-title"><div><h1>Automation</h1><p>Every run of every workflow. Test runs come from the editor; live runs come from published workflows.</p></div></div>${tabsNav(ctx, 'executions')}
      <section class="panel"><div class="filters">
        <select class="py-select" id="f-wf" aria-label="Workflow"><option value="">All workflows</option>${s.wfs.map((w) => `<option value="${esc(w.id)}"${w.id === s.workflowId ? ' selected' : ''}>${esc(w.name)}</option>`).join('')}</select>
        <span class="ax-seg" role="group" aria-label="Mode">${[['', 'All'], ['live', 'Live'], ['test', 'Test']].map(([v, l]) => `<button type="button" data-mode="${v}" class="${s.mode === v ? 'on' : ''}">${l}</button>`).join('')}</span>
        <select class="py-select" id="f-st" aria-label="Status"><option value="">Any status</option><option value="success"${s.status === 'success' ? ' selected' : ''}>Success</option><option value="error"${s.status === 'error' ? ' selected' : ''}>Failed</option></select></div>
        ${s.rows?.length ? execTable(s.rows, { showWorkflow: true }) : `<div class="ax-empty"><h3>${s.rows ? 'No executions match.' : 'Loading…'}</h3></div>`}</section></div>`;
    const paint = () => { el.innerHTML = render();
      el.querySelector('#f-wf').addEventListener('change', (e) => { s.workflowId = e.target.value; load(); }); el.querySelector('#f-st').addEventListener('change', (e) => { s.status = e.target.value; load(); });
      el.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => { s.mode = b.dataset.mode; load(); })); wireRows(el, (id) => go(ctx, `/executions/${id}`)); };
    const load = async () => { s.wfs = s.wfs.length ? s.wfs : await AutomationApi.listWorkflows(ctx.portal.id); s.rows = await AutomationApi.listExecutions(ctx.portal.id, { workflowId: s.workflowId, mode: s.mode, status: s.status }); paint(); };
    paint(); load();
  }

  /* ================================================================ variables (portal level) */
  const VAR_TYPES = [['text', 'Text'], ['number', 'Number'], ['boolean', 'True / false'], ['json', 'JSON']];
  const varTypeOf = (v) => (typeof v === 'number' ? 'number' : typeof v === 'boolean' ? 'boolean' : v !== null && typeof v === 'object' ? 'json' : 'text');
  const varText = (v) => (v === null || v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v, null, 2));
  const varShown = (v) => { if (v.secret) return '••••••'; const t = varText(v.value); return t.length > 60 ? t.slice(0, 60) + '…' : t; };
  async function variables(el, ctx) {
    await AutoUI.load();
    const pid = ctx.portal.id; const canManage = ctx.can('AUTOMATION_MANAGE'); const s = { rows: null, error: null };
    const refer = (name) => AutoFields.variableExpr(name);
    const render = () => `<div class="users-page projects-page auto-page"><div class="page-title"><div><h1>Automation</h1><p>Values shared by every workflow of this portal. Use one in any field as <code>{{ $.getVariable("name") }}</code>, or in a Code node as <code>$.getVariable("name")</code>.</p></div>
      <div class="page-actions">${canManage ? `<button class="py-btn py-btn--primary" id="new-var">${icon('plus')}New variable</button>` : ''}</div></div>${tabsNav(ctx, 'variables')}
      ${s.error ? PY.alertBox(s.error) : ''}
      <section class="panel">${s.rows?.length ? `<div class="table-wrap"><table class="ax-t"><thead><tr><th>Name</th><th>Value</th><th>Use it as</th><th>Updated</th><th></th></tr></thead><tbody>
        ${s.rows.map((v) => `<tr><td><strong class="mono">${esc(v.name)}</strong>${v.secret ? '<span class="ax-chip ax-chip--warn">Secret</span>' : ''}${v.description ? `<small class="ax-sub">${esc(v.description)}</small>` : ''}</td>
          <td class="mono ax-val">${esc(varShown(v))}</td><td><button class="py-btn py-btn--ghost" data-copy="${esc(v.id)}" aria-label="Copy the reference to ${esc(v.name)}">${ico('copy')} Copy</button></td>
          <td class="nowrap"><span title="${esc(AutoUI.abs(v.updatedAt))}">${esc(AutoUI.rel(v.updatedAt))}</span><small class="ax-sub">${esc(v.updatedBy.name)}</small></td>
          <td class="ax-more">${canManage ? `<button class="py-btn py-btn--ghost" data-edit="${esc(v.id)}">Edit</button><button class="py-btn py-btn--ghost py-btn--icon" data-del="${esc(v.id)}" aria-label="Delete ${esc(v.name)}">${ico('trash')}</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`
        : `<div class="ax-empty"><h3>${s.rows ? 'No variables yet' : 'Loading variables…'}</h3>${s.rows ? `<p>Keep a base URL, an API key or any value you reuse in one place, and read it from any workflow.</p>${canManage ? '<button class="py-btn py-btn--primary" data-newempty>Create the first variable</button>' : ''}` : ''}</div>`}</section></div>`;
    const paint = () => {
      el.innerHTML = render();
      el.querySelector('#new-var')?.addEventListener('click', () => form(null)); el.querySelector('[data-newempty]')?.addEventListener('click', () => form(null));
      el.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => form(s.rows.find((v) => v.id === b.dataset.edit))));
      el.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => { const v = s.rows.find((x) => x.id === b.dataset.del);
        AutoUI.confirmDialog({ title: `Delete "${v.name}"?`, body: 'Workflows that read this variable will fail until it is created again.', label: 'Delete variable', danger: true, onConfirm: async () => { await AutomationApi.deleteVariable(pid, v.id); AutoUI.toast('Variable deleted'); load(); } }); }));
      el.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', () => { const v = s.rows.find((x) => x.id === b.dataset.copy); AutoUI.copy(refer(v.name), `Copied ${refer(v.name)} (in a Code node use $.getVariable("${v.name}"))`); }));
    };
    /** v = null while adding. A secret's value is never sent to the browser, so its field starts empty (empty = keep the stored one). */
    function form(v) {
      const f = { name: v?.name ?? '', type: v ? (v.secret ? 'text' : varTypeOf(v.value)) : 'text', value: v && !v.secret ? varText(v.value) : '', secret: !!v?.secret, description: v?.description ?? '' };
      const ov = document.createElement('div'); ov.className = 'ax-modal';
      const valueField = () => f.type === 'boolean' ? `<select class="py-select" name="value"><option value="">${v?.secret ? 'Keep the current value' : 'Choose…'}</option><option value="true"${f.value === 'true' ? ' selected' : ''}>true</option><option value="false"${f.value === 'false' ? ' selected' : ''}>false</option></select>`
        : f.type === 'json' || (f.type === 'text' && !f.secret) ? `<textarea class="py-input mono" name="value" rows="3" autocomplete="off" placeholder="${f.type === 'json' ? '{&quot;region&quot;: &quot;eu&quot;}' : 'Value'}">${esc(f.value)}</textarea>`
        : `<input class="py-input mono" name="value" autocomplete="off" type="${f.secret ? 'password' : f.type === 'number' ? 'number' : 'text'}" step="any" placeholder="${v?.secret ? 'Leave empty to keep the current secret' : f.type === 'number' ? '42' : 'Value'}" value="${esc(f.value)}">`;
      ov.innerHTML = `<form class="ax-dialog ax-vform" role="dialog" aria-modal="true" aria-labelledby="axv-t"><h2 id="axv-t">${v ? 'Edit variable' : 'New variable'}</h2>
        <label class="ax-vf"><span>Name</span><input class="py-input mono" name="name" autocomplete="off" maxlength="60" placeholder="api_base_url" value="${esc(f.name)}"${v ? ' disabled' : ''}><small>Letters, digits and underscores. It cannot be changed later, because workflows refer to it.</small></label>
        <label class="ax-vf"><span>Type</span><select class="py-select" name="type">${VAR_TYPES.map(([k, l]) => `<option value="${k}"${f.type === k ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
        <label class="ax-vf"><span>Value</span><span data-valuebox>${valueField()}</span></label>
        <label class="ax-vf"><span>Description <em>(optional)</em></span><input class="py-input" name="description" autocomplete="off" maxlength="200" value="${esc(f.description)}"></label>
        <label class="ax-vc"><input type="checkbox" name="secret"${f.secret ? ' checked' : ''}${v?.secret ? ' disabled' : ''}><span><b>Save as a secret</b><small>${v?.secret ? 'This is a secret: its value is stored encrypted and can only be replaced, never shown.' : 'Once saved, the value can never be viewed again. It is stored encrypted and still works in your workflows; to change it you enter a new value.'}</small></span></label>
        <div class="py-alert" role="alert" data-err hidden></div>
        <div class="ax-dialog-actions"><button type="button" class="py-btn py-btn--secondary" data-x>Cancel</button><button type="submit" class="py-btn py-btn--primary">Save</button></div></form>`;
      document.body.appendChild(ov); const fm = ov.querySelector('form'); const q = (n) => fm.elements[n];
      const shut = () => { ov.remove(); document.removeEventListener('keydown', esc_); }; const esc_ = (e) => { if (e.key === 'Escape') shut(); }; document.addEventListener('keydown', esc_);
      ov.addEventListener('mousedown', (e) => { if (e.target === ov) shut(); }); ov.querySelector('[data-x]').addEventListener('click', shut);
      const repaintValue = () => { f.type = q('type').value; f.secret = q('secret').checked; ov.querySelector('[data-valuebox]').innerHTML = valueField(); };
      q('type').addEventListener('change', () => { f.value = ''; repaintValue(); }); q('secret').addEventListener('change', repaintValue);
      const err = (m) => { const b = ov.querySelector('[data-err]'); b.textContent = m; b.hidden = !m; };
      fm.addEventListener('submit', async (e) => { e.preventDefault(); err('');
        const raw = q('value').value; let value;
        if (raw !== '' && (f.type === 'text' || raw.trim() !== '')) {
          if (f.type === 'number') { if (!Number.isFinite(Number(raw))) return err('That is not a number.'); value = Number(raw); }
          else if (f.type === 'boolean') value = raw === 'true';
          else if (f.type === 'json') { try { value = JSON.parse(raw); } catch (x) { return err('That is not valid JSON.'); } }
          else value = raw;
        }
        if (!v && value === undefined) return err('Enter a value.');
        try {
          if (v) { const body = { description: q('description').value }; if (value !== undefined) body.value = value; if (q('secret').checked !== v.secret) body.secret = q('secret').checked; await AutomationApi.updateVariable(pid, v.id, body); AutoUI.toast('Variable saved'); }
          else { await AutomationApi.createVariable(pid, { name: q('name').value.trim(), value, secret: q('secret').checked, description: q('description').value }); AutoUI.toast(q('secret').checked ? 'Secret saved. Its value cannot be viewed again.' : 'Variable created'); }
          shut(); load();
        } catch (x) { err(x.message); } });
      q(v ? 'value' : 'name').focus();
    }
    const load = async () => { try { s.rows = await AutomationApi.listVariables(pid); s.error = null; } catch (e) { s.error = e.message; s.rows = s.rows || []; } paint(); };
    paint(); load();
  }

  /* ================================================================ runs of ONE record: shown on each task and each project */
  const runCache = new Map();
  /**
   * The live runs that happened because of events on this record, newest first.
   * subjectId = one task or one project. projectKey = a project AND its tasks (the project's Automation tab).
   */
  async function recordRuns(el, ctx, { subjectId = '', projectKey = '', noun, backLabel, onCount }) {
    await AutoUI.load();
    const pid = ctx.portal.id, cacheKey = `${pid}:${subjectId || 'project:' + projectKey}`;
    const back = '#' + location.hash.replace(/^#/, '');
    const s = { rows: runCache.get(cacheKey) || null }; let alive = 0;
    const paint = () => { if (!el.isConnected) return;
      el.innerHTML = `<section class="panel ax-mr"><div class="ax-mr-h"><div><h2>Automation runs${s.rows?.length ? ` <span class="tab-count">${s.rows.length}</span>` : ''}</h2><p>Workflows that ran because of something that happened to this ${esc(noun)}${projectKey ? ' or to its tasks' : ''}, newest first.</p></div>
          <div class="ax-mr-r"><a class="py-btn py-btn--secondary" href="${base(ctx)}">${ico('zap', 14)} Open Automation</a></div></div>
        ${s.rows?.length ? execTable(s.rows, { showWorkflow: true, showSubject: true, showMode: false, compact: true })
          : `<div class="ax-empty"><h3>${s.rows ? `No workflow has run for this ${esc(noun)} yet` : 'Loading…'}</h3>${s.rows ? `<p>When something happens to it (for example its status changes), published workflows that listen for that event run, and each run is listed here.</p>` : ''}</div>`}</section>`;
      wireRows(el, (id) => Router.navigate(`/p/${ctx.slug}/automation/executions/${id}?back=${encodeURIComponent(back)}&label=${encodeURIComponent(backLabel)}`)); };
    const load = async () => { try { s.rows = await AutomationApi.listExecutions(pid, { subjectId, projectKey, mode: 'live' }); runCache.set(cacheKey, s.rows); } catch (e) { s.rows = s.rows || []; } onCount?.(s.rows.length); paint();
      if (el.isConnected && (s.rows.some((r) => r.status === 'running') || alive++ < 3)) setTimeout(() => el.isConnected && load(), 1500); }; // a change made just now may still be starting its workflow
    paint(); load();
  }

  /* ================================================================ execution detail */
  async function execution(el, ctx) {
    await AutoUI.load(); const eid = ctx.params.eid;
    let ex; try { ex = await AutomationApi.getExecution(ctx.portal.id, eid); } catch (e) { el.innerHTML = `<div class="users-page auto-page"><div class="ax-empty"><h3>Execution not found</h3><p>It may have been deleted or expired.</p><a class="py-btn py-btn--secondary" href="${base(ctx)}/executions">Back to executions</a></div></div>`; return; }
    const from = ctx.query.from || '';
    const backHref = ctx.query.back || (from.startsWith('wf:') ? `${base(ctx)}/workflows/${from.slice(3)}?tab=executions` : `${base(ctx)}/executions`);
    const backText = ctx.query.label || (from.startsWith('wf:') ? 'Workflow executions' : 'Executions');
    const data = { nodes: ex.snapshot.nodes, connections: ex.snapshot.connections };
    const stat = {}; for (const r of ex.runs) { const c = stat[r.nodeUid] || { runs: 0 }; stat[r.nodeUid] = { status: r.status === 'error' && r.continuedOnError ? 'success' : r.status, ms: r.durationMs, ports: r.ports, runs: c.runs + 1 }; }
    const passed = () => new Set(data.connections.filter((c) => stat[c.from.uid]?.ports.includes(c.from.port) && stat[c.to.uid]).map((c) => c.id));
    el.innerHTML = `<div class="ax-ex"><header class="ax-eh"><a class="ax-back" href="${esc(backHref)}">${ico('back', 14)} ${esc(backText)}</a>
      <div class="ax-ex-t"><h1>${esc(ex.workflowName)}</h1><div class="ax-ex-m">${AutoUI.modeChip(ex.mode)}${AutoUI.statusChip(ex.status)}<span>Started ${esc(AutoUI.abs(ex.startedAt, ctx.timeZone))} (${esc(AutoUI.rel(ex.startedAt))})</span><span>Took ${AutoUI.dur(ex.durationMs)}</span><span>${esc(ex.trigger)}</span>
        <span>${ex.mode === 'live' ? `Published version v${ex.versionNo}` : 'Ran the draft as it was then'}</span><span>${esc(AutoUI.expiry(ex))}</span></div>
        ${ex.error ? `<p class="ax-ex-err">${ico('alert', 14)} Stopped at <b>${esc(ex.error.nodeName)}</b>: ${esc(ex.error.message)}</p>` : ''}</div>
      <div class="ax-eh-r"><a class="py-btn py-btn--secondary" href="${base(ctx)}/workflows/${esc(ex.workflowId)}">Open workflow</a>${ctx.can('AUTOMATION_MANAGE') ? '<button class="py-btn py-btn--secondary" id="del-ex">Delete</button>' : ''}</div></header>
      <div class="ax-exb"><div class="ax-canvas" id="cv"></div><aside class="ax-runs"><h3>Node runs, in order</h3><ol>${ex.runs.map((r) => `<li><button data-uid="${esc(r.nodeUid)}">${AutoUI.statusChip(r.continuedOnError ? 'error' : r.status)}<b>${esc(r.nodeName)}</b>${stat[r.nodeUid].runs > 1 ? `<em>run ${r.runIndex + 1}</em>` : ''}<span>${AutoUI.dur(r.durationMs)}</span></button></li>`).join('')}</ol>
        <p class="ax-hint">Nodes that did not run are dimmed (for example the path an If / Else did not take). Double-click a node to see exactly what it received and returned.</p></aside></div></div>`;
    const openNode = (uid) => { const node = data.nodes.find((n) => n.uid === uid);
      AutoNdv.open({ node: clone(node), wf: () => data, readOnly: true, runValues: true, banner: `Stored data from this ${ex.mode} execution. Fields show the values this run used and cannot be edited here.`, onNavigate: (u) => openNode(u), runsOf: (u) => AutomationApi.getNodeRuns(ctx.portal.id, eid, u), api: { context: async () => ({ nodes: [], functions: [] }), preview: async () => ({ ok: false, noData: true, error: 'Not available when viewing a past run.' }) } }); };
    const cv = AutoCanvas.create(el.querySelector('#cv'), { data, readOnly: true, dim: true, subtitle, statuses: () => stat, passed, onNodeOpen: openNode });
    requestAnimationFrame(() => cv.fit());
    el.querySelectorAll('.ax-runs [data-uid]').forEach((b) => b.addEventListener('click', () => openNode(b.dataset.uid)));
    el.querySelector('#del-ex')?.addEventListener('click', () => AutoUI.confirmDialog({ title: 'Delete this execution?', body: 'Its stored data for every node is removed.', label: 'Delete', danger: true, onConfirm: async () => { await AutomationApi.deleteExecution(ctx.portal.id, eid); AutoUI.toast('Execution deleted'); Router.navigate(backHref.slice(1)); } }));
  }

  /* ================================================================ editor */
  async function editor(el, ctx) {
    const cat = await AutoUI.load(); const pid = ctx.portal.id, wid = ctx.params.id;
    const canManage = ctx.can('AUTOMATION_MANAGE'), canExec = ctx.can('AUTOMATION_EXECUTE');
    let wf; try { wf = await AutomationApi.getWorkflow(pid, wid); } catch (e) { el.innerHTML = `<div class="users-page auto-page"><div class="ax-empty"><h3>Workflow not found</h3><a class="py-btn py-btn--secondary" href="${base(ctx)}">Back to workflows</a></div></div>`; return; }
    const first = await AutomationApi.latestExecution(pid, wid);
    const S = { tab: ctx.query.tab === 'executions' ? 'executions' : 'editor', lastRuns: {}, cur: {}, curPassed: new Set(), running: false, execId: null, banner: null, problems: [], saving: 'saved', savedAt: Date.now(), conflict: false, listening: null, hist: [], hi: -1, execRows: null, execMode: '' };
    const setLast = (runs) => { S.lastRuns = {}; for (const r of runs.sort((a, b) => a.runIndex - b.runIndex)) (S.lastRuns[r.nodeUid] ||= []).push(r); };
    if (first) setLast(first.runs);
    const draft = () => ({ name: wf.name, nodes: wf.nodes, connections: wf.connections, retention: wf.retention });
    const snap = () => JSON.stringify({ nodes: wf.nodes, connections: wf.connections });
    S.hist = [snap()]; S.hi = 0;
    let cv = null, ndvHandle = null, saveTimer = null, histTimer = null, valTimer = null;

    const triggerNode = () => wf.nodes.find((n) => AutoUI.typeOf(n.typeUid)?.kind === 'trigger');
    const statuses = () => S.cur;
    const passed = () => S.curPassed;

    /* ----- shell ----- */
    el.innerHTML = `<div class="ax-editor"><header class="ax-eh"><a class="ax-back" href="${base(ctx)}">${ico('back', 14)} Workflows</a>
        <input class="ax-wfname" id="wf-name" value="${esc(wf.name)}" ${canManage ? '' : 'disabled'} aria-label="Workflow name" maxlength="80">
        <span id="wf-chips"></span>
        <div class="ax-eh-r"><span class="ax-save" id="save-state" role="status"></span>
          ${canManage ? `<button class="py-btn py-btn--ghost py-btn--icon" id="undo" aria-label="Undo" title="Undo (Ctrl+Z)">${ico('undo')}</button><button class="py-btn py-btn--ghost py-btn--icon" id="redo" aria-label="Redo" title="Redo (Ctrl+Shift+Z)">${ico('redo')}</button>` : ''}
          <button class="py-btn py-btn--secondary" id="problems"></button>
          <button class="py-btn py-btn--secondary" id="settings-btn" aria-haspopup="dialog">${ico('archive', 14)} Keep runs</button>
          <span id="pub-actions"></span></div></header>
      <nav class="ptabs ax-etabs"><a href="#" data-tab="editor" class="active">Editor</a><a href="#" data-tab="executions">Executions <span class="tab-count" id="ex-count"></span></a></nav>
      <div class="ax-ebody" id="tab-editor"><div class="ax-canvas" id="cv"></div>
        ${canManage ? `<div class="ax-addbtn"><span class="ax-dbl">Double-click a node to open it</span><button class="py-btn py-btn--secondary" id="tidy" title="Arrange the nodes neatly from left to right">${ico('tidy', 14)} Tidy up</button><button class="py-btn py-btn--secondary" id="open-palette" aria-label="Add a node">${ico('plus', 14)} Add node</button></div>` : '<div class="ax-addbtn"><span class="ax-dbl">Double-click a node to open it</span></div>'}
        <div class="ax-runbar" id="runbar"></div><aside class="ax-palette" id="palette" hidden></aside></div>
      <div class="ax-etab2" id="tab-executions" hidden></div></div>`;
    const $ = (s) => el.querySelector(s);

    /* ----- header bits ----- */
    function paintHeader() {
      $('#wf-chips').innerHTML = wf.status === 'active' ? `<span class="ax-chip ax-chip--ok"><i></i>Published v${wf.activeVersion}</span>${wf.hasUnpublishedChanges ? ' <span class="ax-chip ax-chip--warn" title="Live runs still use the published version until you publish again">Unpublished changes</span>' : ''}` : '<span class="ax-chip ax-chip--idle"><i></i>Draft</span>';
      $('#save-state').textContent = S.conflict ? 'Not saved: conflict' : S.saving === 'saving' ? 'Saving…' : S.saving === 'dirty' ? 'Unsaved changes' : `Saved ${AutoUI.rel(S.savedAt)}`;
      $('#save-state').className = 'ax-save' + (S.conflict ? ' bad' : '');
      const errs = S.problems.filter((p) => p.level === 'error').length, warns = S.problems.length - errs;
      $('#problems').innerHTML = S.problems.length ? `${ico('alert', 14)} ${errs ? `${errs} problem${errs === 1 ? '' : 's'}` : ''}${errs && warns ? ', ' : ''}${warns ? `${warns} warning${warns === 1 ? '' : 's'}` : ''}` : `${ico('check', 14)} No problems`;
      $('#problems').classList.toggle('has', !!errs);
      $('#pub-actions').innerHTML = canManage ? (wf.status === 'active' ? `${canExec ? '<button class="py-btn py-btn--secondary" id="sim" title="Prototype helper: stands in for a webhook call, a schedule tick or a ProjectY event reaching the published workflow">Simulate live event</button>' : ''}<button class="py-btn py-btn--secondary" id="unpub">Unpublish</button>${wf.hasUnpublishedChanges ? '<button class="py-btn py-btn--primary" id="pub">Publish changes</button>' : ''}` : '<button class="py-btn py-btn--primary" id="pub">Publish</button>') : '';
      $('#pub')?.addEventListener('click', publish); $('#unpub')?.addEventListener('click', unpublish); $('#sim')?.addEventListener('click', simulateLive);
      if (canManage) { $('#undo').disabled = S.hi <= 0; $('#redo').disabled = S.hi >= S.hist.length - 1; }
    }
    $('#problems').addEventListener('click', showProblems);

    /* ----- changes: history, autosave, validation ----- */
    function changed(kind) {
      wf.hasUnpublishedChanges = wf.status === 'active' ? true : false; S.saving = 'dirty'; S.conflict = false; paintHeader();
      clearTimeout(histTimer); histTimer = setTimeout(pushHist, kind === 'params' ? 700 : 0);
      clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 900);
      clearTimeout(valTimer); valTimer = setTimeout(revalidate, 400);
    }
    function pushHist() { const s = snap(); if (s === S.hist[S.hi]) return; S.hist = S.hist.slice(0, S.hi + 1); S.hist.push(s); if (S.hist.length > 60) S.hist.shift(); S.hi = S.hist.length - 1; paintHeader(); }
    function restore(i) { const o = JSON.parse(S.hist[i]); wf.nodes = o.nodes; wf.connections = o.connections; S.hi = i; cv.destroy(); mountCanvas(); S.cur = {}; S.curPassed = new Set(); changedNoHist(); }
    function changedNoHist() { S.saving = 'dirty'; clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 900); clearTimeout(valTimer); valTimer = setTimeout(revalidate, 300); paintHeader(); }
    async function saveNow() {
      clearTimeout(saveTimer); if (!canManage || S.conflict || !el.isConnected) return; S.saving = 'saving'; paintHeader();
      try { const r = await AutomationApi.saveWorkflow(pid, wid, { ...draft(), revision: wf.revision }); wf.revision = r.revision; wf.hasUnpublishedChanges = r.hasUnpublishedChanges; S.saving = 'saved'; S.savedAt = Date.now(); }
      catch (e) { if (e.code === 'REVISION_CONFLICT') { S.conflict = true; conflictBanner(); } else { AutoUI.toast(e.message, 'err'); } S.saving = 'dirty'; }
      if (el.isConnected) paintHeader();
    }
    function conflictBanner() { S.banner = { kind: 'bad', html: `Someone else saved a newer version of this workflow. Your latest changes are not saved. <button class="ax-linkbtn" id="reload">Reload their version</button>` }; paintRunbar(); $('#reload')?.addEventListener('click', () => { Router.rerender(); }); }
    async function revalidate() { if (!el.isConnected) return; const v = await AutomationApi.validate(pid, draft()); S.problems = v.problems; paintHeader(); }

    /* ----- canvas ----- */
    function mountCanvas() {
      cv = AutoCanvas.create($('#cv'), { data: wf, readOnly: !canManage, subtitle, statuses, passed, toast: (m) => AutoUI.toast(m, 'err'),
        onNodeOpen: (uid) => openNode(uid), onChange: (k) => changed(k), onAdd: (uid, port) => openPalette({ after: uid ? { uid, port } : null }),
        onDropEmpty: (uid, port, x, y) => openPalette({ after: { uid, port }, pos: { x, y } }), onTool: nodeTool });
    }
    function nodeTool(tool, uid) {
      const n = wf.nodes.find((x) => x.uid === uid);
      if (tool === 'disable') { (n.settings ||= {}).disabled = !n.settings.disabled; }
      if (tool === 'del') { wf.nodes = wf.nodes.filter((x) => x.uid !== uid); wf.connections = wf.connections.filter((c) => c.from.uid !== uid && c.to.uid !== uid); cv.destroy(); mountCanvas(); }
      if (tool === 'dup') { const t = AutoUI.typeOf(n.typeUid); if (t.kind === 'trigger') return AutoUI.toast('A workflow can have only one trigger.', 'err');
        const c = clone(n); c.uid = AutomationApi.newUid(); c.name = uniqueName(n.name.replace(/\d+$/, '')); c.position = { x: n.position.x + 40, y: n.position.y + 90 }; wf.nodes.push(c); }
      cv.render(); changed('tool');
    }
    const uniqueName = (base_) => { const names = new Set(wf.nodes.map((n) => n.name)); if (!names.has(base_)) return base_; let i = 1; while (names.has(base_ + i)) i++; return base_ + i; };

    /* ----- palette: the nodes the backend offers ----- */
    function openPalette({ after = null, pos = null } = {}) {
      const p = $('#palette'); const hasTrigger = !!triggerNode(); const onlyTriggers = !wf.nodes.length;
      const isTrig = (t) => t.kind === 'trigger';
      const wanted = (t) => (onlyTriggers ? isTrig(t) : hasTrigger ? !isTrig(t) : true); // first step: triggers only; later: no second trigger
      let q = '';
      const paint = () => { const sections = cat.groups.map((g) => ({ g, items: cat.nodeTypes.filter((t) => t.group === g.id && wanted(t) && `${t.displayName} ${t.description}`.toLowerCase().includes(q.toLowerCase())) })).filter((x) => x.items.length);
        p.innerHTML = `<div class="ax-pal-h"><h2>${onlyTriggers ? 'What starts this workflow?' : 'Add a node'}</h2><button class="py-btn py-btn--ghost py-btn--icon" data-x aria-label="Close">${ico('x')}</button></div>
        <label class="py-input-wrap ax-pal-s">${icon('search')}<input id="pal-q" placeholder="Search nodes" value="${esc(q)}" aria-label="Search nodes"></label>
        <div class="ax-pal-l">${sections.map(({ g, items }) => `<h3>${esc(g.label)}${g.module ? '<span class="ax-pal-mod">Module</span>' : ''}</h3><p class="ax-pal-d">${esc(g.description)}</p>${items.map((t) => `<button class="ax-pal-i" data-add="${esc(t.typeUid)}">${AutoUI.nodeIcon(t, 34)}<span><b>${esc(t.displayName)}</b><small>${esc(t.description)}</small></span></button>`).join('')}`).join('') || '<p class="ax-empty-s">No nodes match.</p>'}
          ${hasTrigger && !onlyTriggers ? '<p class="ax-hint">This workflow already has its trigger. A workflow can have only one.</p>' : ''}</div>`;
        p.querySelector('[data-x]').addEventListener('click', () => { p.hidden = true; });
        const qi = p.querySelector('#pal-q'); qi.addEventListener('input', () => { q = qi.value; paint(); const n = p.querySelector('#pal-q'); n.focus(); n.setSelectionRange(q.length, q.length); });
        p.querySelectorAll('[data-add]').forEach((b) => b.addEventListener('click', () => { p.hidden = true; addNode(b.dataset.add, { after, pos }); })); };
      paint(); p.hidden = false; p.querySelector('#pal-q').focus();
    }
    function addNode(typeUid, { after, pos }) {
      const t = AutoUI.typeOf(typeUid); const W = AutoCanvas.W;
      const params = Object.fromEntries(t.properties.filter((p) => p.default !== undefined).map((p) => [p.name, clone(p.default)]));
      let position = pos ? { x: Math.round(pos.x / 10) * 10, y: Math.round((pos.y - 34) / 10) * 10 } : null;
      if (!position && after) { const par = wf.nodes.find((n) => n.uid === after.uid); const pt = AutoUI.typeOf(par.typeUid); const idx = Math.max(0, pt.outputs.findIndex((o) => o.id === after.port));
        position = { x: par.position.x + W + 80, y: par.position.y + (pt.outputs.length > 1 ? (idx - (pt.outputs.length - 1) / 2) * 130 : 0) }; }
      if (!position) { const c = cv.centerOf(); position = wf.nodes.length ? { x: Math.round(c.x / 10) * 10 - 100, y: Math.round(c.y / 10) * 10 - 30 } : { x: 80, y: 160 }; }
      while (wf.nodes.some((n) => Math.abs(n.position.x - position.x) < W - 20 && Math.abs(n.position.y - position.y) < 72)) position.y += 100;
      const node = { uid: AutomationApi.newUid(), typeUid, typeVersion: t.typeVersion, name: uniqueName(t.displayName), position, parameters: params, settings: {} };
      wf.nodes.push(node);
      if (after) wf.connections.push({ id: `${after.uid.slice(0, 8)}-${after.port}-${node.uid.slice(0, 8)}`, from: { uid: after.uid, port: after.port }, to: { uid: node.uid } });
      cv.render(); if (!wf.nodes.slice(0, -1).length) setTimeout(() => cv.fit(), 0); changed('add'); openNode(node.uid);
    }

    /* ----- node details ----- */
    async function openNode(uid) {
      const node = wf.nodes.find((n) => n.uid === uid); if (!node) return;
      const hasWebhook = node.typeUid === 'projecty.trigger.webhook'; void hasWebhook;
      ndvHandle = await AutoNdv.open({ node, wf: () => wf, readOnly: !canManage, canExecute: canExec && !S.running, runsOf: async (u) => S.lastRuns[u] || [],
        api: { context: (u) => AutomationApi.expressionContext(pid, wid, draft(), u), preview: (u, text) => AutomationApi.previewExpression(pid, wid, draft(), u, text) },
        onChange: () => { cv.render(); changed('params'); }, onRename: rename, onExecute: (u) => run(u), onNavigate: (u) => { cv.select(u); openNode(u); }, onClose: () => { ndvHandle = null; cv.render(); } });
    }
    function rename(uid, name) {
      if (!name) return 'A node needs a name.'; const n = wf.nodes.find((x) => x.uid === uid); if (wf.nodes.some((x) => x.uid !== uid && x.name === name)) return `Another node is already called "${name}". Names must be unique because expressions use them.`;
      const old = n.name; n.name = name; AutoFields.renameRefs(wf.nodes, old, name); cv.render(); changed('rename'); AutoUI.toast('Renamed. Expressions that used the old name were updated.'); return null;
    }

    /* ----- running (test executions) ----- */
    function paintRunbar() {
      const bar = $('#runbar'); const n = wf.nodes.length;
      if (S.listening) { const L = S.listening; bar.innerHTML = `<div class="ax-listen"><div><b>Waiting for a test call…</b><span id="countdown"></span><p>Call this address (POST) to run the workflow with the call's data. It only works while you are listening.</p>
        <div class="ax-url"><code>${esc(L.url)}</code><button class="py-btn py-btn--ghost py-btn--icon" data-copy aria-label="Copy">${ico('copy', 14)}</button></div></div><div class="ax-listen-b"><button class="py-btn py-btn--primary" id="send-sample" title="Prototype helper: sends the sample request, like curl would">Send sample request</button><button class="py-btn py-btn--secondary" id="stop-listen">Cancel</button></div></div>`;
        bar.querySelector('[data-copy]').addEventListener('click', () => AutoUI.copy(L.url)); bar.querySelector('#send-sample').addEventListener('click', () => { const d = L.data; stopListening(); run(null, { triggerData: d, skipListen: true }); }); bar.querySelector('#stop-listen').addEventListener('click', stopListening); return; }
      const bn = S.banner ? `<div class="ax-banner ${S.banner.kind}" role="status">${S.banner.html}<button class="ax-x" data-bn aria-label="Dismiss">${ico('x', 14)}</button></div>` : '';
      bar.innerHTML = `${bn}${n ? `<div class="ax-runrow">${S.running ? `<button class="py-btn py-btn--secondary" id="stop-run">${ico('stop', 14)} Stop</button><span class="ax-running"><i class="ax-spin"></i> Executing…</span>` : `<button class="py-btn py-btn--primary ax-exec" id="exec" ${canExec ? '' : 'disabled title="You do not have permission to execute workflows"'}>${ico('play', 14)} Execute workflow</button>${S.cur && Object.keys(S.cur).length && canManage ? '<button class="py-btn py-btn--secondary" id="clear-run">Clear results</button>' : ''}`}</div>` : ''}`;
      bar.querySelector('#exec')?.addEventListener('click', () => run()); bar.querySelector('#stop-run')?.addEventListener('click', () => { AutomationApi.cancelExecution(pid, S.execId); });
      bar.querySelector('#clear-run')?.addEventListener('click', () => { S.cur = {}; S.curPassed = new Set(); cv.render(); paintRunbar(); });
      bar.querySelector('[data-bn]')?.addEventListener('click', () => { S.banner = null; paintRunbar(); });
      bar.querySelector('[data-view-ex]')?.addEventListener('click', () => Router.navigate(`/p/${ctx.slug}/automation/executions/${S.banner.id}?from=wf:${wid}`));
    }
    let listenTimer = null;
    function stopListening() { clearInterval(listenTimer); S.listening = null; paintRunbar(); }
    async function run(upToUid = null, opts = {}) {
      if (S.running) return; await saveNow();
      const v = await AutomationApi.validate(pid, draft()); S.problems = v.problems; paintHeader();
      if (!v.valid) { showProblems(); return AutoUI.toast('Fix the problems before running.', 'err'); }
      const t = triggerNode();
      if (t?.typeUid === 'projecty.trigger.webhook' && !opts.skipListen) { // test webhook: wait for a call, like n8n
        const sample = AutomationApi.sampleTrigger(pid, wid, draft()); const until = Date.now() + 120000; S.listening = { url: wf.nodes.find((n) => n.uid === t.uid).computed?.testUrl || (await AutomationApi.getWorkflow(pid, wid)).nodes.find((n) => n.uid === t.uid).computed.testUrl, data: sample };
        paintRunbar(); listenTimer = setInterval(() => { const left = Math.max(0, Math.round((until - Date.now()) / 1000)); const c = $('#countdown'); if (c) c.textContent = ` ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`; if (!left) stopListening(); }, 500); return; }
      S.running = true; S.cur = {}; S.curPassed = new Set(); S.banner = null; paintRunbar(); cv.render();
      const runsNow = {};
      try {
        const res = await AutomationApi.runTest(pid, wid, { draft: draft(), upToUid, triggerData: opts.triggerData, onEvent: (ev) => {
          if (ev.type === 'started') S.execId = ev.execution.id;
          if (ev.type === 'node-start') S.cur[ev.nodeUid] = { status: 'running', runs: (S.cur[ev.nodeUid]?.runs || 0) };
          if (ev.type === 'node-done') { const r = ev.run; (runsNow[r.nodeUid] ||= []).push(r);
            S.cur[r.nodeUid] = { status: r.status === 'error' && r.continuedOnError ? 'success' : r.status, ms: r.durationMs, ports: Object.entries(r.outputs || {}).filter(([, d]) => d != null).map(([k]) => k), runs: runsNow[r.nodeUid].length };
            S.curPassed = new Set(wf.connections.filter((c) => S.cur[c.from.uid]?.ports?.includes(c.from.port) && S.cur[c.to.uid]).map((c) => c.id)); }
          if (el.isConnected) { cv.render(); } } });
        setLast(res.runs); const e = res.execution;
        S.banner = { kind: e.status === 'success' ? 'ok' : 'bad', id: e.id, html: `<span><b>Test execution ${e.status === 'success' ? 'succeeded' : e.status === 'canceled' ? 'was stopped' : 'failed'}</b> in ${AutoUI.dur(e.durationMs)}${e.status === 'error' ? ` at <b>${esc(e.error.nodeName)}</b>: ${esc(e.error.message)}` : ''}. Saved as a test execution.</span> <button class="ax-linkbtn" data-view-ex>View execution</button>` };
        refreshExecCount();
      } catch (e) { if (e.code === 'VALIDATION_FAILED') { S.problems = e.problems; paintHeader(); showProblems(); } else AutoUI.toast(e.message, 'err'); }
      S.running = false; if (!el.isConnected) return; cv.render(); paintRunbar(); ndvHandle?.refresh();
    }
    async function simulateLive() {
      try { const sample = AutomationApi.sampleTrigger(pid, wid); const r = await AutomationApi.simulateLive(pid, wid, { triggerData: sample });
        S.banner = { kind: r.execution.status === 'success' ? 'ok' : 'bad', id: r.execution.id, html: `<span><b>Live execution ${r.execution.status === 'success' ? 'succeeded' : 'failed'}</b> using published version v${r.execution.versionNo}, not the draft. It is kept: ${esc(AutoUI.expiry(r.execution).toLowerCase())}.</span> <button class="ax-linkbtn" data-view-ex>View execution</button>` };
        paintRunbar(); refreshExecCount(); } catch (e) { AutoUI.toast(e.message, 'err'); }
    }

    /* ----- publish ----- */
    async function publish() {
      await saveNow(); try { const w = await AutomationApi.publish(pid, wid, draft()); wf.status = w.status; wf.activeVersion = w.activeVersion; wf.revision = w.revision; wf.hasUnpublishedChanges = false; wf.nodes = w.nodes.map((n) => ({ ...n })); cv.destroy(); mountCanvas();
        AutoUI.toast(`Published as version ${w.activeVersion}. Live runs now use it.`); paintHeader(); }
      catch (e) { if (e.code === 'VALIDATION_FAILED') { S.problems = e.problems; paintHeader(); showProblems(); AutoUI.toast(e.problems.find((p) => p.level === 'error')?.message || e.message, 'err'); } else AutoUI.toast(e.message, 'err'); }
    }
    function unpublish() {
      AutoUI.confirmDialog({ title: 'Unpublish this workflow?', body: 'Its triggers stop starting live runs. Existing executions are kept. You can publish again any time.', label: 'Unpublish', onConfirm: async () => { const w = await AutomationApi.unpublish(pid, wid); wf.status = w.status; wf.activeVersion = null; wf.revision = w.revision; wf.hasUnpublishedChanges = false; AutoUI.toast('Unpublished'); paintHeader(); } });
    }

    /* ----- popovers: problems, keep runs ----- */
    function popover(btn, html, wire) {
      document.querySelectorAll('.ax-pop').forEach((x) => x.remove());
      const b = btn.getBoundingClientRect(); const p = document.createElement('div'); p.className = 'ax-pop'; p.style.top = b.bottom + 6 + 'px'; p.style.left = Math.max(12, Math.min(b.right - 380, innerWidth - 392)) + 'px'; p.innerHTML = html; document.body.appendChild(p);
      const off = () => { p.remove(); document.removeEventListener('mousedown', away, true); document.removeEventListener('keydown', esc_, true); }; const away = (e) => { if (!p.contains(e.target) && !btn.contains(e.target)) off(); }; const esc_ = (e) => { if (e.key === 'Escape') off(); };
      document.addEventListener('mousedown', away, true); document.addEventListener('keydown', esc_, true); wire?.(p, off);
    }
    function showProblems() {
      popover($('#problems'), S.problems.length ? `<h3>Problems</h3><ul class="ax-prob">${S.problems.map((p, i) => `<li class="${p.level}"><button ${p.nodeUid ? `data-p="${i}"` : 'disabled'}>${ico('alert', 14)}<span>${esc(p.message)}</span></button></li>`).join('')}</ul>` : '<h3>No problems</h3><p class="ax-hint">The workflow is valid: it has one trigger, every node is connected and every required field is set.</p>',
        (p, off) => p.querySelectorAll('[data-p]').forEach((b) => b.addEventListener('click', () => { off(); openNode(S.problems[+b.dataset.p].nodeUid); })));
    }
    $('#settings-btn').addEventListener('click', () => {
      const o = cat.retention.options; const sel = (k) => `<select class="py-select" data-ret="${k}" ${canManage ? '' : 'disabled'}>${o.map((x) => `<option value="${x.id}"${wf.retention[k] === x.id ? ' selected' : ''}>${esc(x.label)}</option>`).join('')}</select>`;
      popover($('#settings-btn'), `<h3>How long to keep executions</h3><p class="ax-hint">Each execution and the data of every node in it are deleted after this time. Choose "Keep forever" to never delete them; that uses more storage.</p>
        <label class="ax-pop-f">Test executions ${sel('test')}</label><label class="ax-pop-f">Live executions ${sel('live')}</label><p class="ax-hint">Applies to runs that start from now on.</p>`,
        (p) => p.querySelectorAll('[data-ret]').forEach((s) => s.addEventListener('change', () => { wf.retention[s.dataset.ret] = s.value; changed('retention'); AutoUI.toast('Saved. Applies to new runs.'); })));
    });

    /* ----- executions tab ----- */
    async function refreshExecCount() { const rows = await AutomationApi.listExecutions(pid, { workflowId: wid }); S.execRows = rows; $('#ex-count').textContent = rows.length; if (S.tab === 'executions') paintExecs(); }
    function paintExecs() {
      const host = $('#tab-executions'); const rows = (S.execRows || []).filter((e) => !S.execMode || e.mode === S.execMode);
      host.innerHTML = `<section class="panel"><div class="filters"><span class="ax-seg" role="group" aria-label="Mode">${[['', 'All'], ['live', 'Live'], ['test', 'Test']].map(([v, l]) => `<button type="button" data-mode="${v}" class="${S.execMode === v ? 'on' : ''}">${l}</button>`).join('')}</span>
        ${canManage && (S.execRows || []).some((e) => e.mode === 'test') ? '<button class="py-btn py-btn--secondary" id="clear-tests" style="margin-left:auto">Delete test executions</button>' : ''}</div>
        ${rows.length ? execTable(rows) : `<div class="ax-empty"><h3>${S.execRows ? 'No executions yet' : 'Loading…'}</h3>${S.execRows ? '<p>Press Execute workflow for a test run. Live runs appear once the workflow is published and its trigger fires.</p>' : ''}</div>`}</section>`;
      host.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => { S.execMode = b.dataset.mode; paintExecs(); })); wireRows(host, (id) => Router.navigate(`/p/${ctx.slug}/automation/executions/${id}?from=wf:${wid}`));
      host.querySelector('#clear-tests')?.addEventListener('click', () => AutoUI.confirmDialog({ title: 'Delete all test executions?', body: 'Live executions are not affected.', label: 'Delete', danger: true, onConfirm: async () => { await AutomationApi.deleteTestExecutions(pid, wid); S.lastRuns = {}; refreshExecCount(); AutoUI.toast('Test executions deleted'); } }));
    }
    el.querySelectorAll('[data-tab]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); showTab(a.dataset.tab); }));
    function showTab(t) { S.tab = t; $('#tab-editor').hidden = t !== 'editor'; $('#tab-executions').hidden = t !== 'executions'; el.querySelectorAll('[data-tab]').forEach((a) => a.classList.toggle('active', a.dataset.tab === t)); history.replaceState(null, '', `#/p/${ctx.slug}/automation/workflows/${wid}${t === 'executions' ? '?tab=executions' : ''}`); if (t === 'executions') { paintExecs(); refreshExecCount(); } else cv.fit(); }

    /* ----- wiring ----- */
    $('#wf-name').addEventListener('input', (e) => { wf.name = e.target.value; changed('name'); });
    $('#wf-name').addEventListener('blur', (e) => { if (!e.target.value.trim()) { e.target.value = wf.name = 'My workflow'; changed('name'); } });
    $('#open-palette')?.addEventListener('click', () => openPalette());
    $('#tidy')?.addEventListener('click', () => cv.tidy());
    $('#undo')?.addEventListener('click', () => S.hi > 0 && restore(S.hi - 1)); $('#redo')?.addEventListener('click', () => S.hi < S.hist.length - 1 && restore(S.hi + 1));
    const onKey = (e) => {
      if (!el.isConnected) { document.removeEventListener('keydown', onKey); return; }
      if (document.body.classList.contains('ndv-open') || /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName)) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); if (canManage) (e.shiftKey ? $('#redo') : $('#undo')).click(); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); if (canManage) $('#redo').click(); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveNow(); }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && canManage && cv.selected) { nodeTool('del', cv.selected); }
      else if (e.key === 'Enter' && cv.selected) { openNode(cv.selected); }
    };
    document.addEventListener('keydown', onKey);
    Router.leaveGuard = () => { if (S.saving === 'dirty' && !S.conflict) saveNow(); clearInterval(listenTimer); return true; };
    mountCanvas(); paintHeader(); paintRunbar(); revalidate(); refreshExecCount();
    requestAnimationFrame(() => cv.fit());
    if (S.tab === 'executions') showTab('executions');
    if (!wf.nodes.length && canManage) setTimeout(() => openPalette(), 250);
  }

  return { list, executions, variables, execution, editor, recordRuns, tabsNav };
})();
