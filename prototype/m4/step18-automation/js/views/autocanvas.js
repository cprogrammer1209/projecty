/*
 * The workflow canvas: pan and zoom, drag nodes, drag from an output dot to another node to connect, run status on nodes.
 * It draws only what the catalog says: ports, names and icons come from the node type the backend sent.
 * In the Angular build this is replaced by an Angular-native canvas library; the data it works on is the same.
 */
const AutoCanvas = (() => {
  const { esc } = PY;
  const W = 214, MIN_H = 68, GRID = 10;
  const heightOf = (type) => Math.max(MIN_H, 40 * Math.max(type?.outputs.length || 1, 1) + 12);

  /**
   * @param host  element to fill
   * @param o     { data: {nodes, connections}, readOnly, subtitle(node), statuses(): {uid:{status,ms,ports}}, passed(): Set of connection ids,
   *               onNodeOpen(uid) (double-click or Enter), onChange(kind), onAdd(uid, port), onDropEmpty(uid, port, x, y), toast(msg), dim: bool (grey nodes that did not run) }
   */
  function create(host, o) {
    const S = { tx: 60, ty: 60, k: 1, selected: null, hoverEdge: null, temp: null };
    host.innerHTML = `<div class="axc" tabindex="0" aria-label="Workflow canvas"><div class="axc-world"><svg class="axc-edges" width="1" height="1" style="overflow:visible"></svg><div class="axc-nodes"></div></div>
      <div class="axc-ctrl" role="group" aria-label="Zoom"><button type="button" data-z="in" aria-label="Zoom in">${AutoUI.ico('plus')}</button><button type="button" data-z="out" aria-label="Zoom out">${AutoUI.ico('minus')}</button><button type="button" data-z="fit" aria-label="Fit to screen" title="Fit to screen">${AutoUI.ico('fit')}</button>${o.readOnly ? '' : `<button type="button" data-z="tidy" aria-label="Tidy up: arrange the nodes" title="Tidy up: arrange the nodes">${AutoUI.ico('tidy')}</button>`}</div>
      <div class="axc-empty" hidden></div></div>`;
    const root = host.querySelector('.axc'), world = root.querySelector('.axc-world'), edgesEl = root.querySelector('.axc-edges'), nodesEl = root.querySelector('.axc-nodes'), emptyEl = root.querySelector('.axc-empty');
    const data = () => o.data;
    const node = (uid) => data().nodes.find((n) => n.uid === uid);
    const type = (n) => AutoUI.typeOf(n.typeUid);
    const outY = (n, port) => { const t = type(n); const i = Math.max(0, t.outputs.findIndex((p) => p.id === port)); return heightOf(t) * (i + 1) / (t.outputs.length + 1); };
    const apply = () => { world.style.transform = `translate(${S.tx}px,${S.ty}px) scale(${S.k})`; root.style.setProperty('--k', S.k); root.style.backgroundPosition = `${S.tx}px ${S.ty}px`; root.style.backgroundSize = `${22 * S.k}px ${22 * S.k}px`; };
    const toWorld = (cx, cy) => { const r = root.getBoundingClientRect(); return { x: (cx - r.left - S.tx) / S.k, y: (cy - r.top - S.ty) / S.k }; };

    /* ---------- drawing ---------- */
    const bez = (x1, y1, x2, y2) => { const d = Math.max(50, Math.abs(x2 - x1) * 0.5); return `M${x1} ${y1} C${x1 + d} ${y1},${x2 - d} ${y2},${x2} ${y2}`; };
    function drawEdges() {
      const passed = o.passed?.() || new Set(); let html = '';
      for (const c of data().connections) {
        const a = node(c.from.uid), b = node(c.to.uid); if (!a || !b) continue;
        const x1 = a.position.x + W, y1 = a.position.y + outY(a, c.from.port), x2 = b.position.x, y2 = b.position.y + heightOf(type(b)) / 2;
        const mx = (x1 + x2) / 2, my = (y1 + y2) / 2, on = passed.has(c.id);
        html += `<g class="axe${on ? ' passed' : ''}${o.dim && !on ? ' idle' : ''}${S.hoverEdge === c.id ? ' hot' : ''}" data-edge="${esc(c.id)}"><path class="axe-hit" d="${bez(x1, y1, x2, y2)}"/><path class="axe-line" d="${bez(x1, y1, x2, y2)}"/>
          <polygon class="axe-arrow" points="${x2 - 9},${y2 - 5} ${x2},${y2} ${x2 - 9},${y2 + 5}"/>
          ${o.readOnly ? '' : `<g class="axe-x" data-del="${esc(c.id)}" transform="translate(${mx},${my})" role="button" aria-label="Delete connection"><circle r="10"/><path d="M-3.5 -3.5 3.5 3.5M3.5 -3.5 -3.5 3.5"/></g>`}</g>`;
      }
      if (S.temp) html += `<path class="axe-temp" d="${bez(S.temp.x1, S.temp.y1, S.temp.x2, S.temp.y2)}"/>`;
      edgesEl.innerHTML = html;
    }
    function nodeHtml(n) {
      const t = type(n); if (!t) return '';
      const st = o.statuses?.()[n.uid]; const h = heightOf(t); const used = new Set(data().connections.filter((c) => c.from.uid === n.uid).map((c) => c.from.port));
      const disabled = n.settings?.disabled; const sub = o.subtitle?.(n) || t.displayName;
      const cls = ['axn', S.selected === n.uid ? 'sel' : '', disabled ? 'dis' : '', st ? `st-${st.status}` : '', o.dim && !st ? 'norun' : '', t.kind === 'trigger' ? 'trig' : ''].filter(Boolean).join(' ');
      return `<div class="${cls}" data-uid="${esc(n.uid)}" style="left:${n.position.x}px;top:${n.position.y}px;width:${W}px;height:${h}px">
        ${t.inputs.length ? `<span class="axn-port axn-in" data-in="${esc(n.uid)}" title="Input"></span>` : ''}
        <div class="axn-body">${AutoUI.nodeIcon(t, 38)}<div class="axn-text"><b title="${esc(n.name)}">${esc(n.name)}</b><small title="${esc(sub)}">${esc(sub)}</small></div></div>
        ${t.outputs.map((p) => { const y = h * (t.outputs.indexOf(p) + 1) / (t.outputs.length + 1); const got = st?.ports?.includes(p.id);
          return `<span class="axn-port axn-out${got ? ' got' : ''}" data-out="${esc(p.id)}" style="top:${y}px" title="${esc(p.label || 'Output')}: drag to connect"></span>${p.label ? `<span class="axn-plabel" style="top:${y}px">${esc(p.label)}</span>` : ''}
          ${!o.readOnly && !used.has(p.id) ? `<button type="button" class="axn-add" data-add="${esc(p.id)}" style="top:${y}px" aria-label="Add a node after ${esc(n.name)}${p.label ? ' (' + esc(p.label) + ')' : ''}">${AutoUI.ico('plus', 14)}</button>` : ''}`; }).join('')}
        ${st ? `<span class="axn-badge b-${st.status}">${st.status === 'running' ? '<i class="ax-spin"></i>' : st.status === 'success' ? AutoUI.ico('check', 12) : AutoUI.ico('alert', 12)}${st.ms != null && st.status !== 'running' ? `<em>${AutoUI.dur(st.ms)}</em>` : ''}${st.runs > 1 ? `<em>×${st.runs}</em>` : ''}</span>` : ''}
        ${disabled ? '<span class="axn-off">Disabled</span>' : ''}
        ${o.readOnly ? '' : `<div class="axn-tools"><button type="button" data-tool="disable" title="${disabled ? 'Enable' : 'Disable'}" aria-label="${disabled ? 'Enable' : 'Disable'} node">${AutoUI.ico('power', 14)}</button><button type="button" data-tool="dup" title="Duplicate" aria-label="Duplicate node">${AutoUI.ico('copy', 14)}</button><button type="button" data-tool="del" title="Delete" aria-label="Delete node">${AutoUI.ico('trash', 14)}</button></div>`}</div>`;
    }
    function render() {
      nodesEl.innerHTML = data().nodes.map(nodeHtml).join(''); drawEdges(); apply();
      emptyEl.hidden = data().nodes.length > 0 || o.readOnly === 'quiet';
      if (!data().nodes.length) emptyEl.innerHTML = o.readOnly ? '<p>This workflow has no nodes.</p>' : `<button type="button" class="axc-first" data-first>${AutoUI.ico('plus', 22)}<b>Add first step</b><small>Every workflow starts with a trigger</small></button>`;
    }
    function fit() {
      const ns = data().nodes; if (!ns.length) { S.tx = 60; S.ty = 60; S.k = 1; return apply(); }
      const r = root.getBoundingClientRect(); const x0 = Math.min(...ns.map((n) => n.position.x)), y0 = Math.min(...ns.map((n) => n.position.y));
      const x1 = Math.max(...ns.map((n) => n.position.x + W)), y1 = Math.max(...ns.map((n) => n.position.y + heightOf(type(n) || {}))); const pad = 70;
      S.k = Math.min(1, Math.max(0.35, Math.min((r.width - pad * 2) / (x1 - x0), (r.height - pad * 2) / (y1 - y0))));
      S.tx = (r.width - (x1 - x0) * S.k) / 2 - x0 * S.k; S.ty = (r.height - (y1 - y0) * S.k) / 2 - y0 * S.k; apply();
    }
    const zoomAt = (f, cx, cy) => { const r = root.getBoundingClientRect(); cx ??= r.left + r.width / 2; cy ??= r.top + r.height / 2; const before = toWorld(cx, cy); S.k = Math.min(1.8, Math.max(0.3, S.k * f)); S.tx = cx - r.left - before.x * S.k; S.ty = cy - r.top - before.y * S.k; apply(); };

    /* ---------- rules for a new connection ---------- */
    function canConnect(fromUid, port, toUid) {
      if (fromUid === toUid) return 'A node cannot connect to itself.';
      const to = node(toUid), t = type(to); if (!t.inputs.length) return `"${to.name}" is a trigger. Nothing can feed into it.`;
      if (data().connections.some((c) => c.from.uid === fromUid && c.from.port === port && c.to.uid === toUid)) return 'These two nodes are already connected.';
      if (data().connections.some((c) => c.to.uid === toUid)) return `"${to.name}" already has an input. For now a node takes data from one node (Merge arrives later).`;
      const seen = new Set(), stack = [toUid]; while (stack.length) { const u = stack.pop(); if (u === fromUid) return 'That would make the workflow loop back on itself.'; if (seen.has(u)) continue; seen.add(u); for (const c of data().connections) if (c.from.uid === u) stack.push(c.to.uid); }
      return null;
    }
    const connect = (fromUid, port, toUid) => { const err = canConnect(fromUid, port, toUid); if (err) { o.toast?.(err); return false; }
      data().connections.push({ id: `${fromUid.slice(0, 8)}-${port}-${toUid.slice(0, 8)}-${Math.random().toString(36).slice(2, 5)}`, from: { uid: fromUid, port }, to: { uid: toUid } }); render(); o.onChange?.('connect'); return true; };

    /* ---------- interaction ---------- */
    let down = null, lastClick = { uid: null, t: 0 };
    const select = (uid) => { S.selected = uid; nodesEl.querySelectorAll('.axn').forEach((x) => x.classList.toggle('sel', x.dataset.uid === uid)); o.onSelect?.(uid); };
    root.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || e.target.closest('.axc-ctrl, .axn-tools, .axn-add, .axe-x, .axc-first')) return;
      const out = e.target.closest('[data-out]'), nEl = e.target.closest('.axn');
      if (out && !o.readOnly) { const n = node(nEl.dataset.uid); const p = out.dataset.out; const x1 = n.position.x + W, y1 = n.position.y + outY(n, p); down = { kind: 'link', uid: n.uid, port: p, x1, y1 }; S.temp = { x1, y1, x2: x1, y2: y1 }; e.preventDefault(); return; }
      if (nEl) { const n = node(nEl.dataset.uid); down = { kind: 'node', uid: n.uid, sx: e.clientX, sy: e.clientY, ox: n.position.x, oy: n.position.y, moved: false }; e.preventDefault(); return; }
      down = { kind: 'pan', sx: e.clientX, sy: e.clientY, ox: S.tx, oy: S.ty, moved: false }; root.classList.add('panning');
    });
    window.addEventListener('mousemove', onMove); window.addEventListener('mouseup', onUp);
    function onMove(e) {
      if (!down) return;
      if (down.kind === 'link') { const w = toWorld(e.clientX, e.clientY); S.temp.x2 = w.x; S.temp.y2 = w.y; drawEdges(); const hit = document.elementFromPoint(e.clientX, e.clientY)?.closest('.axn'); nodesEl.querySelectorAll('.axn.target').forEach((x) => x.classList.remove('target')); if (hit && hit.dataset.uid !== down.uid) hit.classList.add('target'); return; }
      const dx = e.clientX - down.sx, dy = e.clientY - down.sy; if (!down.moved && Math.hypot(dx, dy) < 4) return; down.moved = true;
      if (down.kind === 'pan') { S.tx = down.ox + dx; S.ty = down.oy + dy; apply(); return; }
      if (o.readOnly) return;
      const n = node(down.uid); n.position.x = Math.round(down.ox + dx / S.k); n.position.y = Math.round(down.oy + dy / S.k);
      const el = nodesEl.querySelector(`[data-uid="${CSS.escape(n.uid)}"]`); if (el) { el.style.left = n.position.x + 'px'; el.style.top = n.position.y + 'px'; } drawEdges();
    }
    function onUp(e) {
      if (!down) return; const d = down; down = null; root.classList.remove('panning'); nodesEl.querySelectorAll('.axn.target').forEach((x) => x.classList.remove('target'));
      if (d.kind === 'link') { S.temp = null; const hit = document.elementFromPoint(e.clientX, e.clientY)?.closest('.axn');
        if (hit && hit.dataset.uid !== d.uid) connect(d.uid, d.port, hit.dataset.uid);
        else if (!hit && Math.hypot(e.clientX - toScreen(d.x1, d.y1).x, e.clientY - toScreen(d.x1, d.y1).y) > 24) { const w = toWorld(e.clientX, e.clientY); drawEdges(); o.onDropEmpty?.(d.uid, d.port, w.x, w.y); } else drawEdges(); return; }
      if (d.kind === 'node') {
        if (d.moved && !o.readOnly) { const n = node(d.uid); n.position.x = Math.round(n.position.x / GRID) * GRID; n.position.y = Math.round(n.position.y / GRID) * GRID; render(); o.onChange?.('move'); }
        else if (!d.moved) { // one click selects, a second click on the same node within 350 ms opens it
          const now = Date.now(), dbl = lastClick.uid === d.uid && now - lastClick.t < 350; lastClick = { uid: d.uid, t: now }; select(d.uid);
          if (dbl) { lastClick = { uid: null, t: 0 }; o.onNodeOpen?.(d.uid); } }
      } else if (!d.moved) { select(null); }
    }
    const toScreen = (x, y) => { const r = root.getBoundingClientRect(); return { x: r.left + S.tx + x * S.k, y: r.top + S.ty + y * S.k }; };
    root.addEventListener('wheel', (e) => { e.preventDefault(); if (e.ctrlKey || e.metaKey) zoomAt(e.deltaY < 0 ? 1.1 : 0.9, e.clientX, e.clientY); else { S.tx -= e.deltaX; S.ty -= e.deltaY; apply(); } }, { passive: false });
    root.addEventListener('click', (e) => {
      const z = e.target.closest('[data-z]'); if (z) { if (z.dataset.z === 'fit') fit(); else if (z.dataset.z === 'tidy') tidy(); else zoomAt(z.dataset.z === 'in' ? 1.2 : 1 / 1.2); return; }
      if (e.target.closest('[data-first]')) { o.onAdd?.(null, null); return; }
      const add = e.target.closest('[data-add]'); if (add) { o.onAdd?.(add.closest('.axn').dataset.uid, add.dataset.add); return; }
      const del = e.target.closest('[data-del]'); if (del) { data().connections = data().connections.filter((c) => c.id !== del.dataset.del); o.data.connections = data().connections; render(); o.onChange?.('disconnect'); return; }
      const tool = e.target.closest('[data-tool]'); if (tool) { const uid = tool.closest('.axn').dataset.uid; o.onTool?.(tool.dataset.tool, uid); }
    });
    root.addEventListener('mouseover', (e) => { const g = e.target.closest('.axe'); const id = g?.dataset.edge || null; if (id !== S.hoverEdge) { S.hoverEdge = id; edgesEl.querySelectorAll('.axe').forEach((x) => x.classList.toggle('hot', x.dataset.edge === id)); } });
    /** Arrange the nodes left to right: one column per step from the trigger, branches stacked in the order of their outputs, each node centred on its branches. */
    function tidy() {
      const ns = data().nodes; if (!ns.length) return;
      const before = JSON.stringify(ns.map((n) => n.position));
      const kids = {}, hasParent = new Set(); const outIdx = (c) => Math.max(0, type(node(c.from.uid)).outputs.findIndex((p) => p.id === c.from.port));
      for (const c of data().connections) { if (!node(c.from.uid) || !node(c.to.uid)) continue; (kids[c.from.uid] ||= []).push(c); hasParent.add(c.to.uid); }
      for (const k of Object.values(kids)) k.sort((a, b) => outIdx(a) - outIdx(b) || node(a.to.uid).position.y - node(b.to.uid).position.y);
      const roots = ns.filter((n) => !hasParent.has(n.uid)).sort((a, b) => (type(b).kind === 'trigger') - (type(a).kind === 'trigger') || a.position.y - b.position.y);
      const GX = W + 96, GY = 44, X0 = 80, Y0 = 70; let cursor = Y0; const placed = new Map();
      const place = (n, depth) => {
        if (placed.has(n.uid)) return placed.get(n.uid).yc; const h = heightOf(type(n)); placed.set(n.uid, { yc: 0 });
        const cs = kids[n.uid] || [];
        if (!cs.length) { const yc = cursor + h / 2; cursor += h + GY; placed.set(n.uid, { x: X0 + depth * GX, yc, h }); return yc; }
        const ycs = cs.map((c) => place(node(c.to.uid), depth + 1)); const yc = (Math.min(...ycs) + Math.max(...ycs)) / 2;
        placed.set(n.uid, { x: X0 + depth * GX, yc, h }); return yc;
      };
      for (const r of roots) { place(r, 0); cursor += 36; }
      for (const n of ns) if (!placed.has(n.uid)) { place(n, 0); cursor += 36; } // anything caught in a loop
      for (const n of ns) { const p = placed.get(n.uid); n.position = { x: Math.round(p.x), y: Math.round(p.yc - p.h / 2) }; }
      if (JSON.stringify(ns.map((n) => n.position)) === before) { o.toast?.('The nodes are already tidy.'); return; }
      // slide the nodes to their new places, redrawing the lines as they move
      root.classList.add('axc-anim'); nodesEl.querySelectorAll('.axn').forEach((el) => { const n = node(el.dataset.uid); if (n) { el.style.left = n.position.x + 'px'; el.style.top = n.position.y + 'px'; } });
      const t0 = performance.now(); const tick = () => { drawEdges(); if (performance.now() - t0 < 480) requestAnimationFrame(tick); else { root.classList.remove('axc-anim'); render(); fit(); } }; requestAnimationFrame(tick);
      o.onChange?.('tidy');
    }
    new ResizeObserver(() => {}).observe(root);
    render();

    return { render, fit, tidy, select, get selected() { return S.selected; }, drawEdges, zoomAt, connect, canConnect, toWorld,
      centerOf: () => { const r = root.getBoundingClientRect(); return toWorld(r.left + r.width / 2, r.top + r.height / 2); },
      destroy() { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); }, W, heightOf };
  }
  return { create, W, heightOf };
})();
