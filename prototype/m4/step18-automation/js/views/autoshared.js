/*
 * Small UI kit for the Automation screens: icons, chips, time text, JSON / table viewers, toast, confirm dialog.
 * Knows nothing about any node: node names, colours and icons come from the catalog the backend sends (AutoUI.catalog).
 */
const AutoUI = (() => {
  const { esc } = PY;
  const state = { catalog: null };
  const ICONS = {
    play: '<path d="m6 3 14 9-14 9z"/>', stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>', trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/>',
    copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/>', undo: '<path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-15-6.7L3 13"/>',
    redo: '<path d="M21 7v6h-6"/><path d="M3 17a9 9 0 0 1 15-6.7L21 13"/>', x: '<path d="M18 6 6 18M6 6l12 12"/>', plus: '<path d="M12 5v14M5 12h14"/>', minus: '<path d="M5 12h14"/>',
    fit: '<path d="M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3"/>', power: '<path d="M18.4 6.6a9 9 0 1 1-12.8 0M12 2v10"/>',
    more: '<circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/>', check: '<path d="M20 6 9 17l-5-5"/>', alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01"/>',
    chevron: '<path d="m9 18 6-6-6-6"/>', down: '<path d="m6 9 6 6 6-6"/>', back: '<path d="M19 12H5M12 19l-7-7 7-7"/>', clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>', zap: '<path d="M13 2 3 14h9l-1 8 10-12h-9z"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>', fx: '<path d="M9 4H7a2 2 0 0 0-2 2v2M5 12h5M15 12l5 6M20 12l-5 6M7 20h2a2 2 0 0 0 2-2V6"/>', external: '<path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
    expand: '<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>', tidy: '<rect x="3" y="4" width="6" height="6" rx="1"/><rect x="15" y="3" width="6" height="5" rx="1"/><rect x="15" y="12" width="6" height="5" rx="1"/><path d="M9 7h3M12 5.5v8.5h3M12 5.5h3"/>',
    link: '<path d="M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1"/>', archive: '<rect x="2" y="4" width="20" height="5" rx="1"/><path d="M4 9v10a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9M10 13h4"/>',
  };
  const ico = (name, size = 16) => `<svg class="ax-i" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;

  /* ---------- catalog (set once by the first screen, comes from the backend) ---------- */
  const typeOf = (uid) => state.catalog?.nodeTypes.find((t) => t.typeUid === uid);
  const groupOf = (type) => state.catalog?.groups.find((g) => g.id === type?.group);
  const moduleLabel = (id) => state.catalog?.modules.find((m) => m.id === id)?.label ?? id;
  const nodeIcon = (type, size = 36) => `<span class="ax-ico" style="--c:${groupOf(type)?.color || '#5B6270'};width:${size}px;height:${size}px">${type ? `<svg viewBox="0 0 24 24" width="${Math.round(size * 0.55)}" height="${Math.round(size * 0.55)}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${type.icon.svg}</svg>` : '?'}</span>`;

  /* ---------- time ---------- */
  const rel = (ms) => { const s = Math.round((Date.now() - ms) / 1000); if (s < 45) return 'just now'; if (s < 3600) return `${Math.round(s / 60)} min ago`; if (s < 86400) return `${Math.round(s / 3600)} h ago`; const d = Math.round(s / 86400); return d === 1 ? 'yesterday' : `${d} days ago`; };
  const abs = (ms, tz = 'UTC') => PY.formatDate(ms, 'MMM d, h:mm a', tz);
  const dur = (ms) => (ms == null ? '—' : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`);
  const expiry = (e) => { if (!e.expiresAt) return 'Kept forever'; const left = e.expiresAt - Date.now(); if (left <= 0) return 'Expiring'; const d = Math.ceil(left / 86400000); return d <= 1 ? 'Expires today' : `Expires in ${d} days`; };

  /* ---------- chips ---------- */
  const STATUS = { success: ['Success', 'ok'], error: ['Failed', 'bad'], running: ['Running', 'run'], canceled: ['Stopped', 'idle'], skipped: ['Not run', 'idle'] };
  const statusChip = (s) => { const [label, kind] = STATUS[s] || [s, 'idle']; return `<span class="ax-chip ax-chip--${kind}"><i></i>${label}</span>`; };
  const modeChip = (m) => `<span class="ax-chip ax-chip--${m === 'live' ? 'live' : 'test'}">${m === 'live' ? 'Live' : 'Test'}</span>`;

  /* ---------- data viewers ---------- */
  const typeClass = (v) => (v === null ? 'null' : Array.isArray(v) ? 'arr' : typeof v);
  /** a.b[0].c, and a["content-type"] when the key is not a plain name: exactly what an expression needs after ".data". */
  const joinPath = (prefix, key) => (typeof key === 'number' ? `${prefix}[${key}]` : /^[A-Za-z_$][\w$]*$/.test(key) ? (prefix ? `${prefix}.${key}` : key) : `${prefix}["${key}"]`);
  function jsonHtml(v, indent = 0, path = '', ins = false) {
    const pad = '  '.repeat(indent), pad2 = '  '.repeat(indent + 1);
    const leaf = (html, cls) => (ins && path ? `<span class="j-leaf ${cls}" data-path="${esc(path)}" title="Click to insert ${esc(path)}">${html}</span>` : `<span class="${cls}">${html}</span>`);
    if (v === null) return leaf('null', 'j-null');
    if (Array.isArray(v)) return v.length ? `[\n${v.map((x, i) => pad2 + jsonHtml(x, indent + 1, joinPath(path, i), ins)).join(',\n')}\n${pad}]` : '[]';
    if (typeof v === 'object') { const k = Object.keys(v); return k.length ? `{\n${k.map((key) => { const p = joinPath(path, key); return `${pad2}${ins ? `<span class="j-key j-leaf" data-path="${esc(p)}" title="Click to insert ${esc(p)}">"${esc(key)}"</span>` : `<span class="j-key">"${esc(key)}"</span>`}: ${jsonHtml(v[key], indent + 1, p, ins)}`; }).join(',\n')}\n${pad}}` : '{}'; }
    if (typeof v === 'string') return leaf(`"${esc(v)}"`, 'j-str');
    return leaf(esc(String(v)), `j-${typeof v}`);
  }
  const jsonView = (data, { insertable = false } = {}) => `<pre class="ax-json${insertable ? ' ax-json--ins' : ''}">${jsonHtml(data, 0, '', insertable)}</pre>`;
  /** Flatten to path -> value rows (paths are what an expression needs after ".data"). */
  function flatten(v, prefix = '', out = []) {
    if (v !== null && typeof v === 'object') {
      const keys = Array.isArray(v) ? v.map((_, i) => i) : Object.keys(v);
      if (!keys.length) out.push([prefix, Array.isArray(v) ? '[]' : '{}', 'empty']);
      for (const k of keys) flatten(v[k], joinPath(prefix, k), out);
    } else out.push([prefix, v === null ? 'null' : String(v), typeClass(v)]);
    return out;
  }
  const tableView = (data, { insertable = false } = {}) => {
    const rows = flatten(data);
    if (!rows.length) return '<p class="ax-empty-s">No fields.</p>';
    return `<table class="ax-tbl"><tbody>${rows.map(([p, v, t]) => `<tr${insertable ? ` class="ins" data-path="${esc(p)}" title="Click to insert ${esc(p)}"` : ''}><th>${esc(p)}</th><td class="t-${t}">${esc(v)}</td></tr>`).join('')}</tbody></table>`;
  };

  /* ---------- toast + confirm ---------- */
  function toast(msg, kind = '') {
    let host = document.getElementById('ax-toasts'); if (!host) { host = document.createElement('div'); host.id = 'ax-toasts'; document.body.appendChild(host); }
    const t = document.createElement('div'); t.className = 'ax-toast' + (kind ? ' ' + kind : ''); t.setAttribute('role', 'status'); t.textContent = msg; host.appendChild(t);
    setTimeout(() => t.remove(), 3600);
  }
  function confirmDialog({ title, body, label = 'Confirm', danger = false, onConfirm }) {
    const ov = document.createElement('div'); ov.className = 'ax-modal';
    ov.innerHTML = `<div class="ax-dialog" role="dialog" aria-modal="true" aria-labelledby="axd-t"><h2 id="axd-t">${esc(title)}</h2><p>${esc(body)}</p>
      <div class="ax-dialog-actions"><button class="py-btn py-btn--secondary" data-x>Cancel</button><button class="py-btn ${danger ? 'py-btn--danger' : 'py-btn--primary'}" data-ok>${esc(label)}</button></div></div>`;
    document.body.appendChild(ov);
    const close = () => { ov.remove(); document.removeEventListener('keydown', key); };
    const key = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', key);
    ov.addEventListener('click', (e) => { if (e.target === ov || e.target.closest('[data-x]')) close(); });
    ov.querySelector('[data-ok]').addEventListener('click', async () => { close(); await onConfirm(); });
    ov.querySelector('[data-ok]').focus();
  }
  const copy = async (text, msg = 'Copied') => { try { await navigator.clipboard.writeText(text); toast(msg); } catch (e) { toast('Copy is blocked in this browser', 'err'); } };

  /** Load the catalog once. Everything the screens know about nodes is in it. */
  async function load() { if (!state.catalog) state.catalog = await AutomationApi.nodeTypes(); return state.catalog; }

  return { state, ico, typeOf, groupOf, moduleLabel, nodeIcon, rel, abs, dur, expiry, statusChip, modeChip, jsonView, tableView, flatten, toast, confirmDialog, copy, load,
    get catalog() { return state.catalog; } };
})();
