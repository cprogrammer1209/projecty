/*
 * The list toolbar pieces shared by the Projects list and the Tasks lists: the right-hand Filters panel, the Columns and Sort sections of the
 * Display menu, the view switcher and saved views. It builds the QUERY (see js/query.js); the screens send it to Store.queryProjects /
 * Store.queryTasks, which filter, sort and page on the "server". Nothing here filters rows.
 *
 *   const S = ListView.session({ ctx, entity: 'PROJECT'|'TASK', listKey, scope, defaults: { columns, groupBy, mode, show }, onChange(reason) });
 *   await S.load();                 // field catalogue, views, and the last working copy
 *   S.buildQuery(q) / S.columns()   // what to ask for, and the columns to draw
 *   S.toolbarHtml() / S.chipsBar()  // View switcher + Filter button, and the rule chips with the "modified" bar
 *   S.click(target) -> bool         // handles every [data-lv] control; S.openColumns(extra) is the Display panel (columns, plus view/grouping/show for tasks)
 * A view is { filters, columns, sort, grouping, list/board, show-options }. The working copy is kept per person and list in localStorage;
 * a saved view is personal until its owner shares it with the portal.
 */
const ListView = (() => {
  const { esc, icon } = PY;
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const ico = (n, s = 12) => (typeof TaskList !== 'undefined' ? TaskList.ic(n, s) : '');
  const TOKENS = [['@today', 'Today'], ['@today+1', 'Tomorrow'], ['@today+7', 'In 7 days'], ['@today-7', '7 days ago']];
  const tokenLabel = (v) => TOKENS.find(([t]) => t === v)?.[1];

  function session(o) {
    const { ctx, entity, listKey } = o, portalId = ctx.portal.id;
    const KEY = `py-lv-${ctx.me.id}-${portalId}-${listKey}`;
    const S = { fields: [], views: [], viewId: null, base: null, cfg: null, loaded: false, panel: null, defaults: { columns: [], groupBy: null, mode: 'list', show: {}, ...(o.defaults || {}) } };
    const fieldOf = (id) => S.fields.find((f) => f.field === id);
    const pinnedField = () => S.fields.find((f) => f.pinned);

    /* ---------- config ---------- */
    const normalize = (c = {}) => ({ match: c.match || 'ALL', rules: clone(c.rules || []), sort: c.sort ? clone(c.sort) : null, columns: clone(c.columns || S.defaults.columns), groupBy: c.groupBy ?? S.defaults.groupBy, mode: c.mode || S.defaults.mode, show: { ...S.defaults.show, ...(c.show || {}) } });
    const persist = () => { try { localStorage.setItem(KEY, JSON.stringify({ viewId: S.viewId, work: S.cfg })); } catch (e) { /* not remembered */ } };
    const setViewParam = (id) => {
      const [path, qs = ''] = location.hash.replace(/^#/, '').split('?'); const p = new URLSearchParams(qs);
      if (id && !id.startsWith('sys:')) p.set('view', id); else p.delete('view');
      const next = `#${path}${p.toString() ? '?' + p : ''}`; if (next !== location.hash) history.replaceState(null, '', next);
    };
    S.dirty = () => !ListQuery.sameConfig(S.cfg, normalize(S.base?.config || {}));
    S.activeRules = () => S.cfg.rules.map((r, i) => ({ r, i })).filter(({ r }) => ListQuery.usable(r) && fieldOf(r.field));

    S.load = async () => {
      const [fields, views] = await Promise.all([Store.listFields(portalId, entity, o.scope || {}), Store.listViews(portalId, entity)]);
      S.fields = fields; S.views = views;
      let saved = {}; try { saved = JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { /* none */ }
      const urlView = ctx.query?.view && views.find((v) => v.id === ctx.query.view);
      const pick = urlView || views.find((v) => v.id === saved.viewId) || views[0];
      S.viewId = pick.id; S.base = pick;
      S.cfg = !urlView && saved.work && saved.viewId === pick.id ? normalize(saved.work) : normalize(pick.config);
      S.loaded = true; persist();
      return S;
    };
    S.reloadViews = async () => { S.views = await Store.listViews(portalId, entity); if (S.base && !S.base.system) S.base = S.views.find((v) => v.id === S.base.id) || null; if (!S.base) { S.base = S.views[0]; S.viewId = S.base.id; } };

    /** The ordered columns to draw: the title column is always there. */
    S.columns = () => {
      const ids = S.cfg.columns.filter((id) => fieldOf(id));
      const pin = pinnedField(); if (pin && !ids.includes(pin.field)) ids.unshift(pin.field);
      return ids.map(fieldOf);
    };
    S.buildQuery = (q = '', extra = {}) => ({ q, match: S.cfg.match, rules: S.cfg.rules.filter((r) => fieldOf(r.field)), sort: S.cfg.sort, groupBy: S.cfg.groupBy, show: S.cfg.show, fields: S.columns().filter((f) => f.source === 'custom').map((f) => f.field), ...extra });
    S.change = (patch, reason) => { Object.assign(S.cfg, patch); persist(); o.onChange?.(reason); };

    /* ---------- texts ---------- */
    S.labelOf = (id) => fieldOf(id)?.label || id;
    S.valueText = (id, v) => {
      const f = fieldOf(id), one = (x) => (x === '@me' ? 'Me' : f?.options?.find((op) => op.id === x)?.label ?? tokenLabel(x) ?? (f?.type === 'DATE' ? x : String(x)));
      if (v && typeof v === 'object' && !Array.isArray(v)) return `${one(v.from)} – ${one(v.to)}`;
      return Array.isArray(v) ? v.map(one).join(', ') : one(v);
    };
    S.ruleText = (r) => ListQuery.ruleText(r, S.labelOf, S.valueText);

    /** A value as text for a cell: option ids become labels, dates follow the portal's date format. Returns escaped html. */
    S.cellText = (f, v) => {
      if (ListQuery.isEmptyVal(v) && v !== false) return '<span class="mut">—</span>';
      const lab = (x) => f.options?.find((op) => op.id === x)?.label ?? x;
      if (f.type === 'BOOL') return v ? 'Yes' : 'No';
      if (f.type === 'DATE') return esc(PY.formatDate(new Date(String(v).slice(0, 10) + 'T00:00:00Z'), ctx.portal.dateFormat, 'UTC'));
      if (f.type === 'NUMBER') return esc(String(v));
      if (f.type === 'MULTI') return esc(asArr(v).map(lab).join(', '));
      return esc(String(lab(v)));
    };
    const asArr = (v) => (Array.isArray(v) ? v : [v]);

    /* ---------- toolbar ---------- */
    S.toolbarHtml = () => {
      const n = S.activeRules().length;
      return `<button class="tb lv-viewbtn" type="button" data-lv="views" aria-haspopup="true" title="Saved views">${ico('list', 13)}<span class="lv-vname">${esc(S.base?.name || 'View')}</span>${S.dirty() ? '<span class="lv-dot" title="Changed since it was saved"></span>' : ''}</button>
        <button class="tb" type="button" data-lv="filters" aria-haspopup="dialog">${ico('filter')}Filter${n ? `<span class="lv-count">${n}</span>` : ''}</button>`;
    };
    S.chipsBar = (extra = []) => {
      const chips = [...extra, ...S.activeRules().map(({ r, i }) => `<span class="fc" data-chip="${i}"><button type="button" class="lv-chip" data-lv="chip:${i}" title="Edit this filter">${esc(S.ruleText(r))}</button><button type="button" class="ibtn" data-lv="rm:${i}" aria-label="Remove this filter">${ico('x', 10)}</button></span>`)];
      const mod = S.dirty();
      if (!chips.length && !mod) return '';
      const editable = S.base && !S.base.system && S.base.canEdit;
      return `<div class="fbar" id="tv-chips">${chips.join('')}${chips.length ? `<button class="fc add" type="button" data-lv="filters">${ico('plus', 11)}Filter</button><button class="fc add" type="button" data-lv="clear">Clear filters</button>` : ''}
        ${mod ? `<span class="lv-mod"><span class="lv-dot"></span>View changed${editable ? '<button type="button" class="fc add" data-lv="save">Save changes</button>' : ''}<button type="button" class="fc add" data-lv="saveas">Save as new view…</button><button type="button" class="fc add" data-lv="reset">Reset</button></span>` : ''}</div>`;
    };
    /**
     * Sorting lives on the column header: click a label to sort ascending, again for descending, a third time to go back to the default order.
     * The sort belongs to the view (it is saved with Save changes, applied by a view, and shown by the arrow).
     */
    S.headerCells = (cell) => S.columns().map((f) => {
      if (!f.sortable) return cell(f, '', esc(f.label));
      const on = S.cfg.sort?.field === f.field, dir = on ? S.cfg.sort.dir : null;
      const next = !on ? 'ascending' : dir === 'asc' ? 'descending' : 'the default order';
      return cell(f, `aria-sort="${on ? (dir === 'desc' ? 'descending' : 'ascending') : 'none'}"`, `<button type="button" class="lv-sortbtn${on ? ' on' : ''}" data-lv="sort:${esc(f.field)}" title="Sort by ${esc(f.label)}: click for ${next}">${esc(f.label)}<span class="lv-arrow" aria-hidden="true">${on ? (dir === 'desc' ? '▼' : '▲') : '↕'}</span></button>`);
    }).join('');
    S.toggleSort = (field) => {
      const cur = S.cfg.sort;
      S.change({ sort: !cur || cur.field !== field ? { field, dir: 'asc' } : cur.dir === 'asc' ? { field, dir: 'desc' } : null }, 'sort');
    };

    /* ---------- one click handler for every [data-lv] control ---------- */
    S.click = (t) => {
      const el = t.closest?.('[data-lv]'); if (!el) return false;
      const [a, arg] = el.dataset.lv.split(/:(.*)/s);
      if (a === 'views') { openViews(el); return true; }
      if (a === 'filters') { openFilters(); return true; }
      if (a === 'chip') { openFilters(+arg); return true; }
      if (a === 'rm') { S.change({ rules: S.cfg.rules.filter((_, i) => i !== +arg) }, 'filter'); S.panel?.refresh(); return true; }
      if (a === 'clear') { S.change({ rules: [] }, 'filter'); S.panel?.refresh(); return true; }
      if (a === 'sort') { S.toggleSort(arg); return true; }
      if (a === 'reset') { S.cfg = normalize(S.base?.config || {}); persist(); o.onChange?.('view'); S.panel?.refresh(); return true; }
      if (a === 'save') { saveChanges(); return true; }
      if (a === 'saveas') { saveAs(); return true; }
      return false;
    };

    /* ---------- the Display menu sections: Columns and Sort ---------- */
    /* ---------- the Filters panel (right) ---------- */
    function openFilters(focus = -1) {
      closePanels();
      let draft = { match: S.cfg.match, rules: clone(S.cfg.rules) };
      if (!draft.rules.length) draft.rules.push(newRule());
      const panel = document.createElement('aside'); panel.className = 'lv-panel'; panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', 'Filters');
      document.body.appendChild(panel); document.body.classList.add('lv-open');
      const fieldGroup = (title, fs, cur) => (fs.length ? `<optgroup label="${title}">${fs.map((f) => `<option value="${esc(f.field)}"${f.field === cur ? ' selected' : ''}>${esc(f.label)}</option>`).join('')}</optgroup>` : '');
      const dateCtl = (key, val) => {
        const tok = TOKENS.some(([t]) => t === val) ? val : '';
        return `<span class="lv-date"><select class="py-select" data-r="tok" data-k="${key}" aria-label="Date"><option value="">Pick a date…</option>${TOKENS.map(([t, l]) => `<option value="${t}"${tok === t ? ' selected' : ''}>${l}</option>`).join('')}</select>${tok ? '' : `<input class="py-input" type="date" data-r="v" data-k="${key}" value="${esc(val || '')}">`}</span>`;
      };
      const valueCtl = (r, f) => {
        if (!ListQuery.needsValue(r.op)) return '';
        const v = r.value;
        if (f.type === 'TEXT') return `<input class="py-input" data-r="v" data-k="" value="${esc(v ?? '')}" placeholder="Value" aria-label="Value">`;
        if (f.type === 'NUMBER') return r.op === 'between' ? `<span class="lv-range"><input class="py-input" type="number" step="any" data-r="v" data-k="from" value="${esc(v?.from ?? '')}" aria-label="From"><span>and</span><input class="py-input" type="number" step="any" data-r="v" data-k="to" value="${esc(v?.to ?? '')}" aria-label="To"></span>` : `<input class="py-input" type="number" step="any" data-r="v" data-k="" value="${esc(v ?? '')}" aria-label="Value">`;
        if (f.type === 'DATE') return r.op === 'between' ? `<span class="lv-range">${dateCtl('from', v?.from)}<span>and</span>${dateCtl('to', v?.to)}</span>` : dateCtl('', v);
        const sel = Array.isArray(v) ? v : [];
        return `<button type="button" class="lv-pick" data-r="pick" aria-haspopup="true">${sel.length ? esc(S.valueText(f.field, sel)) : '<span class="mut">Choose…</span>'}</button>`;
      };
      const ruleHtml = (r, i) => {
        const f = fieldOf(r.field) || S.fields[0];
        return `<div class="lv-rule${focus === i ? ' focus' : ''}" data-i="${i}"><select class="py-select" data-r="field" aria-label="Field">${fieldGroup('Default fields', S.fields.filter((x) => x.source === 'default'), r.field)}${fieldGroup('Custom fields', S.fields.filter((x) => x.source === 'custom'), r.field)}</select>
          <select class="py-select" data-r="op" aria-label="Operator">${ListQuery.OPS[f.type].map((op) => `<option value="${op}"${op === r.op ? ' selected' : ''}>${esc(ListQuery.OP_LABEL[op])}</option>`).join('')}</select>
          <div class="lv-val">${valueCtl(r, f)}</div><button type="button" class="ibtn" data-r="rm" aria-label="Remove rule">${ico('x', 12)}</button></div>`;
      };
      const draw = () => {
        panel.innerHTML = `<header class="lv-ph"><h2>Filters</h2><span class="sp"></span><button type="button" class="ibtn" data-r="close" aria-label="Close filters">${ico('x')}</button></header>
          <div class="lv-pb"><p class="lv-match">Show rows that match <select class="py-select" data-r="match" aria-label="Match all or any"><option value="ALL"${draft.match !== 'ANY' ? ' selected' : ''}>all</option><option value="ANY"${draft.match === 'ANY' ? ' selected' : ''}>any</option></select> of these rules</p>
            <div class="lv-rules">${draft.rules.map(ruleHtml).join('')}</div>
            <button type="button" class="tb lv-add" data-r="add">${ico('plus', 12)}Add rule</button>
            <p class="lv-note">The list is filtered by the server, on the module's fields and on its custom fields. A rule without a value is ignored.</p></div>
          <footer class="lv-pf"><button type="button" class="tb" data-r="clearall">Clear all</button><span class="sp"></span><button type="button" class="tb" data-r="save">Save as view…</button><button type="button" class="tb pri" data-r="apply">Apply</button></footer>`;
        if (focus >= 0) { panel.querySelector(`.lv-rule[data-i="${focus}"]`)?.scrollIntoView({ block: 'nearest' }); focus = -1; }
      };
      function newRule() { const f = S.fields.find((x) => !x.pinned) || S.fields[0]; return { field: f.field, op: ListQuery.defaultOp(f.type), value: null }; }
      const ruleOf = (el) => draft.rules[+el.closest('.lv-rule').dataset.i];
      const setVal = (r, key, val) => { if (key) r.value = { ...(r.value && typeof r.value === 'object' && !Array.isArray(r.value) ? r.value : {}), [key]: val }; else r.value = val; };
      const commit = () => { S.change({ match: draft.match, rules: draft.rules.filter(ListQuery.usable).map(({ field, op, value }) => ({ field, op, value: ListQuery.needsValue(op) ? value : null })) }, 'filter'); };
      const apply = () => { commit(); closeFilters(); }; // Apply runs the filter and closes the panel
      panel.addEventListener('click', (e) => {
        const b = e.target.closest('[data-r]'); if (!b) return; const a = b.dataset.r;
        if (a === 'close') return closeFilters();
        if (a === 'add') { draft.rules.push(newRule()); return draw(); }
        if (a === 'rm') { draft.rules.splice(+b.closest('.lv-rule').dataset.i, 1); if (!draft.rules.length) draft.rules.push(newRule()); return draw(); }
        if (a === 'clearall') { draft.rules = [newRule()]; draft.match = 'ALL'; commit(); return draw(); } // clearing keeps the panel open to build a new filter
        if (a === 'apply') return apply();
        if (a === 'save') { apply(); return saveAs(); }
        if (a === 'pick') {
          const r = ruleOf(b), f = fieldOf(r.field), cur = new Set(Array.isArray(r.value) ? r.value : []);
          const items = [...(f.type === 'USER' || f.type === 'MULTI' && f.field === 'owners' ? [{ id: '@me', label: 'Me (the person signed in)' }] : []), ...f.options].map((x) => ({ id: x.id, html: esc(x.label), text: x.label, on: cur.has(x.id) }));
          TaskList.pop(b, { multi: true, search: `${f.label}…`, items, onPick: () => { r.value = items.filter((i) => i.on).map((i) => i.id); b.innerHTML = r.value.length ? esc(S.valueText(f.field, r.value)) : '<span class="mut">Choose…</span>'; } });
        }
      });
      panel.addEventListener('change', (e) => {
        const t = e.target, a = t.dataset.r; if (!a) return;
        if (a === 'match') { draft.match = t.value; return; }
        const r = t.closest('.lv-rule') && ruleOf(t);
        if (a === 'field') { const f = fieldOf(t.value); Object.assign(r, { field: f.field, op: ListQuery.defaultOp(f.type), value: null }); return draw(); }
        if (a === 'op') { r.op = t.value; const f = fieldOf(r.field); if (ListQuery.needsValue(r.op) && (r.op === 'between') !== (r.value && typeof r.value === 'object' && !Array.isArray(r.value))) r.value = null; if (f.type === 'MULTI' || f.type === 'SELECT' || f.type === 'USER') r.value = Array.isArray(r.value) ? r.value : null; return draw(); }
        if (a === 'tok') { setVal(r, t.dataset.k, t.value || null); return draw(); }
        if (a === 'v') setVal(r, t.dataset.k, t.type === 'number' ? (t.value === '' ? null : Number(t.value)) : t.value === '' ? null : t.value);
      });
      panel.addEventListener('input', (e) => { const t = e.target; if (t.dataset.r === 'v' && t.type !== 'date') { const r = ruleOf(t); setVal(r, t.dataset.k, t.type === 'number' ? (t.value === '' ? null : Number(t.value)) : t.value === '' ? null : t.value); } });
      panel.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('input')) { e.preventDefault(); apply(); } if (e.key === 'Escape') { e.stopPropagation(); closeFilters(); } });
      draw();
      S.panel = { el: panel, refresh: () => { draft = { match: S.cfg.match, rules: clone(S.cfg.rules) }; if (!draft.rules.length) draft.rules.push(newRule()); draw(); } };
      panel.querySelector('select, input')?.focus();
    }
    function closeFilters() { if (!S.panel) return; S.panel.el.remove(); S.panel = null; document.body.classList.remove('lv-open'); document.body.style.removeProperty('--lv-w'); }
    S.closePanel = closeFilters;
    const closePanels = () => { closeFilters(); closeColumns(); };

    /* ---------- the Columns panel (right): two panes. Left = the columns shown, in order (drag to reorder); right = every field (click or drag to add) ---------- */
    let colPanel = null;
    function closeColumns() { if (!colPanel) return; colPanel.remove(); colPanel = null; document.body.classList.remove('lv-open'); document.body.style.removeProperty('--lv-w'); }
    /**
     * The Display panel (right): the columns in two panes and, for the task lists, the Show options on top (List/Board and Group by are in the toolbar).
     * `extra` = { show: [{ key, label }], showValue } or nothing (Projects: columns only). Nothing changes until Apply, which sends columns and options together.
     */
    function openColumns(extra = null) {
      closePanels();
      const pin = pinnedField()?.field;
      let draft = S.columns().map((f) => f.field), q = '', drag = null, dropAt = -1;
      let dShow = { ...(extra?.showValue || {}) };
      const panel = document.createElement('aside'); panel.className = 'lv-panel lv-colpanel'; panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', extra ? 'Display' : 'Columns');
      document.body.appendChild(panel); document.body.classList.add('lv-open'); document.body.style.setProperty('--lv-w', 'min(640px, 100vw)'); colPanel = panel;
      const typeName = { TEXT: 'Text', NUMBER: 'Number', DATE: 'Date', SELECT: 'Choice', MULTI: 'Multi-choice', USER: 'Person', BOOL: 'Yes/No' };
      const selRow = (id, i) => { const f = fieldOf(id); return `<li class="lv-srow${id === pin ? ' pinned' : ''}" draggable="true" data-i="${i}" data-f="${esc(id)}"><button type="button" class="lv-grip" aria-label="Drag to move ${esc(f.label)}; arrow keys also move it" data-grip>⋮⋮</button><span class="lv-sl">${esc(f.label)}</span>${f.source === 'custom' ? '<em class="lv-cf">Custom</em>' : ''}${id === pin ? '<em class="lv-cf">Always shown</em>' : `<button type="button" class="ibtn" data-rm="${esc(id)}" aria-label="Remove ${esc(f.label)}">${ico('x', 11)}</button>`}</li>`; };
      const allRow = (f) => { const on = draft.includes(f.field); return `<li class="lv-arow${on ? ' on' : ''}" ${on ? '' : 'draggable="true"'} data-f="${esc(f.field)}"><button type="button" class="lv-add" data-add="${esc(f.field)}" ${on ? 'disabled' : ''} aria-label="${on ? 'Already shown' : 'Add'} ${esc(f.label)}">${on ? '✓' : '+'}</button><span class="lv-sl">${esc(f.label)}</span><small>${typeName[f.type] || ''}</small></li>`; };
      const allHtml = () => {
        const match = (f) => !q || f.label.toLowerCase().includes(q.toLowerCase());
        const grp = (title, fs) => (fs.length ? `<li class="lv-gh">${title}</li>${fs.map(allRow).join('')}` : '');
        const list = grp('Default fields', S.fields.filter((f) => f.source === 'default' && match(f))) + grp('Custom fields', S.fields.filter((f) => f.source === 'custom' && match(f)));
        return list || '<li class="lv-none">No field matches.</li>';
      };
      const settingsHtml = () => (!extra?.show.length ? '' : `<div class="lv-dsp"><div class="lv-dg"><span class="lv-dl">Show</span><span class="lv-shows">${extra.show.map((x) => `<label><input type="checkbox" data-dshow="${esc(x.key)}"${dShow[x.key] ? ' checked' : ''}><span>${esc(x.label)}</span></label>`).join('')}</span></div></div>`);
      const draw = () => {
        panel.innerHTML = `<header class="lv-ph"><h2>${extra ? 'Display' : 'Columns'}</h2><span class="sp"></span><button type="button" class="ibtn" data-c="close" aria-label="Close">${ico('x')}</button></header>
          ${settingsHtml()}<div class="lv-two"><section class="lv-pane" aria-label="Columns shown"><h3>Shown <span class="lv-n">${draft.length}</span></h3><p class="lv-hint">Drag to reorder, or focus the grip and use the arrow keys.</p><ul class="lv-sel" data-sel>${draft.map(selRow).join('')}</ul></section>
            <section class="lv-pane" aria-label="All fields"><h3>All fields</h3><input class="py-input lv-q" type="search" placeholder="Search fields" aria-label="Search fields" value="${esc(q)}"><ul class="lv-all" data-all>${allHtml()}</ul></section></div>
          <footer class="lv-pf"><button type="button" class="tb" data-c="reset">Reset to default</button><span class="sp"></span><button type="button" class="tb" data-c="close">Cancel</button><button type="button" class="tb pri" data-c="apply">Apply</button></footer>`;
      };
      const move = (id, to) => { const from = draft.indexOf(id); if (from < 0) return; const [x] = draft.splice(from, 1); draft.splice(Math.max(0, Math.min(draft.length, to)), 0, x); };
      const insertAt = (id, to) => { if (draft.includes(id)) move(id, to > draft.indexOf(id) ? to - 1 : to); else draft.splice(Math.max(0, Math.min(draft.length, to)), 0, id); };
      panel.addEventListener('click', (e) => {
        const c = e.target.closest('[data-c]')?.dataset.c, rm = e.target.closest('[data-rm]'), add = e.target.closest('[data-add]');
        if (c === 'close') return closeColumns();
        if (c === 'apply') { S.change({ columns: draft, ...(extra ? { show: dShow } : {}) }, 'columns'); return closeColumns(); }
        if (c === 'reset') { draft = clone(S.defaults.columns).filter((id) => fieldOf(id)); if (pin && !draft.includes(pin)) draft.unshift(pin); return draw(); }
        if (rm) { draft = draft.filter((x) => x !== rm.dataset.rm); return draw(); }
        if (add && !add.disabled) { draft.push(add.dataset.add); draw(); panel.querySelector('[data-sel]').lastElementChild?.scrollIntoView({ block: 'nearest' }); }
      });
      panel.addEventListener('change', (e) => { const sh = e.target.closest('[data-dshow]'); if (sh) dShow[sh.dataset.dshow] = sh.checked; });
      panel.addEventListener('input', (e) => { if (e.target.classList.contains('lv-q')) { q = e.target.value; panel.querySelector('[data-all]').innerHTML = allHtml(); } });
      // drag and drop: a shown column moves; a field from the right list is added where it is dropped
      const marks = () => panel.querySelectorAll('.lv-srow').forEach((r) => r.classList.remove('before', 'after'));
      panel.addEventListener('dragstart', (e) => { const r = e.target.closest?.('[data-f]'); if (!r || !r.draggable) return; drag = { id: r.dataset.f, from: r.classList.contains('lv-srow') ? 'sel' : 'all' }; e.dataTransfer.setData('text/plain', drag.id); e.dataTransfer.effectAllowed = 'move'; setTimeout(() => r.classList.add('dragging'), 0); });
      panel.addEventListener('dragend', () => { drag = null; dropAt = -1; marks(); panel.querySelectorAll('.dragging, .over').forEach((n) => n.classList.remove('dragging', 'over')); });
      panel.addEventListener('dragover', (e) => {
        const list = e.target.closest?.('[data-sel]'); if (!list || !drag) return; e.preventDefault(); list.classList.add('over');
        const rows = [...list.querySelectorAll('.lv-srow')]; marks(); dropAt = rows.length;
        for (const [i, row] of rows.entries()) { const b = row.getBoundingClientRect(); if (e.clientY < b.top + b.height / 2) { dropAt = i; row.classList.add('before'); break; } }
        if (dropAt === rows.length) rows.at(-1)?.classList.add('after');
      });
      panel.addEventListener('dragleave', (e) => { const list = e.target.closest?.('[data-sel]'); if (list && !list.contains(e.relatedTarget)) { list.classList.remove('over'); marks(); } });
      panel.addEventListener('drop', (e) => { const list = e.target.closest?.('[data-sel]'); if (!list || !drag) return; e.preventDefault(); const at = dropAt < 0 ? draft.length : dropAt; insertAt(drag.id, at); drag = null; dropAt = -1; draw(); });
      panel.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.stopPropagation(); return closeColumns(); }
        const grip = e.target.closest?.('[data-grip]'); if (!grip || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
        e.preventDefault(); const id = grip.closest('[data-f]').dataset.f, i = draft.indexOf(id); move(id, e.key === 'ArrowUp' ? i - 1 : i + 1); draw();
        panel.querySelector(`.lv-srow[data-f="${CSS.escape(id)}"] [data-grip]`)?.focus();
      });
      draw(); panel.querySelector('.lv-q').focus();
    }
    S.openColumns = openColumns;

    /* ---------- views ---------- */
    function applyView(v) {
      S.viewId = v.id; S.base = v; S.cfg = normalize(v.config); persist(); setViewParam(v.id); o.onChange?.('view'); S.panel?.refresh();
    }
    function openViews(anchor) {
      TaskList.pop(anchor, { cls: 'lv-vmenu', draw: (el, close) => {
        const row = (v) => `<div class="lv-vrow${v.id === S.viewId ? ' on' : ''}" data-v="${esc(v.id)}"><button type="button" class="lv-vpick" data-vact="pick">${esc(v.name)}${v.shared ? `<span class="chip">Shared${v.mine ? '' : ' by ' + esc(v.ownerName)}</span>` : ''}${v.id === S.viewId ? '<span class="pop-tick">✓</span>' : ''}</button>
          ${v.canEdit && !v.system ? `<span class="lv-vact"><button type="button" class="ibtn" data-vact="rename" title="Rename" aria-label="Rename ${esc(v.name)}">✎</button><button type="button" class="ibtn" data-vact="share" title="${v.shared ? 'Stop sharing' : 'Share with the portal'}" aria-label="${v.shared ? 'Stop sharing' : 'Share'} ${esc(v.name)}">${v.shared ? '⇥' : '⇢'}</button><button type="button" class="ibtn" data-vact="del" title="Delete" aria-label="Delete ${esc(v.name)}">${ico('x', 11)}</button></span>` : ''}</div>`;
        const draw = () => {
          const sys = S.views.filter((v) => v.system), mine = S.views.filter((v) => v.mine), others = S.views.filter((v) => !v.system && !v.mine);
          el.innerHTML = `<div class="pop-t">Views</div>${sys.map(row).join('')}${mine.length ? `<div class="pop-t">My views</div>${mine.map(row).join('')}` : ''}${others.length ? `<div class="pop-t">Shared with the portal</div>${others.map(row).join('')}` : ''}
            <div class="pop-f"><button type="button" class="tb" data-vact="new">${ico('plus', 12)}Save current as a new view…</button></div>`;
        };
        draw();
        el.addEventListener('click', async (e) => {
          const b = e.target.closest('[data-vact]'); if (!b) return;
          const id = b.closest('.lv-vrow')?.dataset.v, v = S.views.find((x) => x.id === id), a = b.dataset.vact;
          try {
            if (a === 'pick') { close(); return applyView(v); }
            if (a === 'new') { close(); return saveAs(); }
            if (a === 'share') { await Store.saveView(portalId, { id: v.id, entity, name: v.name, shared: !v.shared, config: v.config }); TaskList.toast(v.shared ? `"${v.name}" is private again.` : `"${v.name}" is shared with everyone in this portal.`); }
            if (a === 'rename') { close(); const r = await askSave({ title: 'Rename view', name: v.name, shared: v.shared, label: 'Rename' }); if (!r) return; await Store.saveView(portalId, { id: v.id, entity, name: r.name, shared: r.shared, config: v.config }); await S.reloadViews(); o.onChange?.('views'); return; }
            if (a === 'del') { await Store.deleteView(portalId, v.id); TaskList.toast(`"${v.name}" deleted.`); if (v.id === S.viewId) { await S.reloadViews(); applyView(S.views[0]); close(); return; } }
            await S.reloadViews(); draw(); o.onChange?.('views');
          } catch (err) { TaskList.toast(err.message); }
        });
      } });
    }
    async function saveChanges() {
      const v = S.base; if (!v || v.system) return saveAs();
      try { S.base = await Store.saveView(portalId, { id: v.id, entity, name: v.name, shared: v.shared, config: S.cfg }); await S.reloadViews(); persist(); o.onChange?.('views'); TaskList.toast(`"${v.name}" saved.`); } catch (err) { TaskList.toast(err.message); }
    }
    async function saveAs() {
      const r = await askSave({ title: 'Save as a view', name: '', shared: false, label: 'Save view', lead: 'A view keeps the filters, columns, sorting and grouping as they are now.' });
      if (!r) return;
      try { const v = await Store.saveView(portalId, { entity, name: r.name, shared: r.shared, config: S.cfg }); await S.reloadViews(); S.viewId = v.id; S.base = S.views.find((x) => x.id === v.id); persist(); setViewParam(v.id); o.onChange?.('views'); TaskList.toast(`View "${v.name}" saved${v.shared ? ' and shared with the portal' : ''}.`); }
      catch (err) { TaskList.toast(err.message); }
    }
    /** A small dialog: name and (optionally) "share with the portal". Resolves to { name, shared } or null. */
    function askSave({ title, name, shared, label, lead }) {
      return new Promise((resolve) => {
        const ov = document.createElement('div'); ov.className = 'ax-modal';
        ov.innerHTML = `<form class="ax-dialog lv-dialog" role="dialog" aria-modal="true" aria-labelledby="lvd-t" novalidate><h2 id="lvd-t">${esc(title)}</h2>${lead ? `<p>${esc(lead)}</p>` : ''}
          <label class="ax-vf"><span>Name</span><input class="py-input" name="name" maxlength="60" autocomplete="off" value="${esc(name)}" placeholder="For example: My open tasks"></label>
          <label class="ax-vc"><input type="checkbox" name="shared"${shared ? ' checked' : ''}><span><b>Share with everyone in this portal</b><small>Others can use this view, but only you (or an Admin) can change it.</small></span></label>
          <div class="py-alert" role="alert" data-err hidden></div>
          <div class="ax-dialog-actions"><button type="button" class="py-btn py-btn--secondary" data-x>Cancel</button><button type="submit" class="py-btn py-btn--primary">${esc(label)}</button></div></form>`;
        document.body.appendChild(ov);
        const f = ov.querySelector('form'), done = (v) => { ov.remove(); document.removeEventListener('keydown', key, true); resolve(v); };
        const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(null); } }; document.addEventListener('keydown', key, true);
        ov.addEventListener('mousedown', (e) => { if (e.target === ov) done(null); }); f.querySelector('[data-x]').addEventListener('click', () => done(null));
        f.addEventListener('submit', (e) => { e.preventDefault(); const n = f.name.value.trim(); if (!n) { const b = f.querySelector('[data-err]'); b.textContent = 'Name the view.'; b.hidden = false; return; } done({ name: n, shared: f.shared.checked }); });
        f.name.focus(); f.name.select();
      });
    }
    S.destroy = () => { closePanels(); };
    return S;
  }

  return { session };
})();
