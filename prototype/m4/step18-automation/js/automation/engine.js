/*
 * MOCK OF THE AUTOMATION WORKERS (BullMQ + the run engine).
 * Runs a workflow snapshot node by node and reports every node run. Rules mirrored from the plan:
 *  - A node gets ONE JSON object in and returns ONE JSON object per output port ({ port: data|null }).
 *  - A node that returns nothing on a port does not wake what is connected to it (If/Else sends data to true OR false).
 *  - Several connections from one port are PARALLEL branches: they run at the same time.
 *  - Another node's data is read with $.getLatestNodeData("Node name").data (its returned JSON object).
 *  - Each node run is its own record (the API stores it in execution_node_runs).
 * Real build: expressions are an AST interpreter and the Code node runs in isolated-vm. Here both use `new Function`
 * because this is a throw-away prototype with no untrusted users.
 */
const AutomationEngine = (() => {
  const Cat = typeof AutomationCatalog !== 'undefined' ? AutomationCatalog : require('./catalog.js');
  const MAX_NODE_RUNS = 200;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const fmt = (v) => (typeof v === 'string' ? v : JSON.stringify(v));

  /* ---------- the mock "internet" the HTTP Request node talks to ---------- */
  const PRIVATE_HOST = [/^localhost$/i, /^127\./, /^10\./, /^192\.168\./, /^172\.(1[6-9]|2\d|3[01])\./, /^169\.254\./, /^0\./, /^\[?::1\]?$/, /\.(svc|local|internal)$/i,
    /^(platform|work|automation)-service$/i, /^(postgres|redis|kafka|mongo|mongodb)(\.|$)/i];
  const sumChars = (s) => [...String(s)].reduce((n, c) => n + c.charCodeAt(0), 0);

  function mockHttp({ method, url, headers, query, body, timeoutMs }) {
    let u;
    try { u = new URL(url); } catch (e) { throw new Error(`Invalid URL: "${url}"`); }
    if (!/^https?:$/.test(u.protocol)) throw new Error(`Blocked: the ${u.protocol.replace(':', '')} protocol is not allowed. Use http or https.`);
    if (PRIVATE_HOST.some((rx) => rx.test(u.hostname))) throw new Error(`Blocked: ${u.hostname} is a private or internal address. The HTTP Request node cannot call it.`);
    if (/\.invalid$/i.test(u.hostname)) throw new Error(`getaddrinfo ENOTFOUND ${u.hostname}`);
    const q = { ...Object.fromEntries(u.searchParams), ...query };
    const path = u.pathname.replace(/\/+$/, '') || '/';
    const res = (statusCode, data, extra = {}) => ({ statusCode, headers: { 'content-type': 'application/json', 'x-request-id': 'req_' + sumChars(url + method).toString(36), ...extra }, data });
    let m;
    if (u.hostname === 'api.example.com') {
      if ((m = /^\/status\/(\d{3})$/.exec(path))) return res(+m[1], { status: +m[1] });
      if (path === '/error') return res(500, { error: 'Internal Server Error' });
      if (path === '/users' && method === 'GET') return res(200, { total: 3, users: [{ id: 1, name: 'Asha Rao', plan: 'pro' }, { id: 2, name: 'Marcus Lee', plan: 'free' }, { id: 3, name: 'Elena Petrova', plan: 'pro' }] });
      if ((m = /^\/users\/([^/]+)$/.exec(path)) && method === 'GET') return res(200, { id: m[1], name: 'Asha Rao', email: 'asha@example.com', plan: 'pro' });
      if ((m = /^\/tasks\/([^/]+)$/.exec(path)) && method === 'GET') {
        const high = m[1] === 'tsk_8841' || sumChars(m[1]) % 2 === 0;
        return res(200, { id: m[1], key: 'WEB-T41', title: high ? 'Checkout fails for coupon codes' : 'Update footer copyright year', priority: high ? 'HIGH' : 'LOW', assignee: high ? 'Priya Nair' : null, openSubtasks: high ? 2 : 0 });
      }
      if (path === '/orders' && method === 'GET') return res(200, { total: q.status === 'overdue' ? 4 : 12, status: q.status ?? 'all', orders: [{ id: 'A-1042', total: 249.5, daysLate: 6 }, { id: 'A-1051', total: 89, daysLate: 3 }] });
      if (path === '/orders' && method === 'POST') return res(201, { id: 'ord_' + sumChars(JSON.stringify(body)).toString(36), created: true, ...(body && typeof body === 'object' ? body : { raw: body }) }, { location: '/orders/new' });
    }
    return res(200, { method, url: u.origin + u.pathname, query: q, headers, body: body ?? null, note: 'Echo from the prototype\'s mock server.' });
  }

  /* ---------- expressions ---------- */
  function makeDollar({ wf, latestByUid, input, execution, variables = {} }) {
    const uidByName = Object.fromEntries(wf.nodes.map((n) => [n.name, n.uid]));
    const wrap = (run, node) => ({ uid: run.nodeUid, name: node.name, runIndex: run.runIndex, status: run.status, data: clone(Object.values(run.outputs || {}).find((d) => d != null) ?? null) });
    return {
      getLatestNodeData(name) {
        const uid = uidByName[name];
        if (!uid) throw new Error(`There is no node called "${name}" in this workflow.`);
        const run = latestByUid[uid];
        if (!run) throw new Error(`"${name}" has no data yet. Check it comes before this node and has run.`);
        return wrap(run, wf.nodes.find((n) => n.uid === uid));
      },
      getNodeData(uid) {
        const run = latestByUid[uid];
        if (!run) throw new Error(`The node ${uid} has no data yet.`);
        return wrap(run, wf.nodes.find((n) => n.uid === uid));
      },
      /** A portal-wide variable (Automation > Variables). A secret is readable here like any other: it is only hidden in the screens. */
      getVariable(name) {
        if (!Object.prototype.hasOwnProperty.call(variables, name)) throw new Error(`There is no variable called "${name}". Create it under Automation > Variables.`);
        return clone(variables[name]);
      },
      input: clone(input ?? null),
      now: new Date().toISOString(),
      workflow: { name: wf.name, id: wf.id },
      execution: { id: execution?.id ?? null, mode: execution?.mode ?? 'test' },
    };
  }
  const evalExpr = (expr, $) => new Function('$', '"use strict"; return (' + expr + '\n);')($);
  const isSingleExpr = (s) => { const t = s.trim(); return t.startsWith('{{') && t.endsWith('}}') && (t.match(/\{\{/g) || []).length === 1; };
  /** "{{ expr }}" alone keeps the real type; text with expressions inside becomes a string. */
  function resolveText(str, $) {
    if (typeof str !== 'string' || !str.includes('{{')) return str;
    if (isSingleExpr(str)) return evalExpr(str.trim().slice(2, -2), $);
    return str.replace(/\{\{([\s\S]+?)\}\}/g, (_, e) => { const v = evalExpr(e, $); return v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v); });
  }
  /**
   * The Code node: every {{ expression }} in the code is replaced by its value before the code runs (comments are left alone).
   * Outside a string the value becomes a JavaScript literal (a number, text, true/false, an object: `const t = {{ $.getLatestNodeData("X").data.total }};`).
   * Inside a string or template literal it becomes the text itself (`"Total: {{ ... }}"`). Plain `$.getLatestNodeData(...)` without braces still works.
   */
  function resolveCode(code, $) {
    const text = (v) => (typeof v === 'string' ? v : v === undefined ? 'undefined' : JSON.stringify(v));
    return String(code ?? '').replace(/(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|("(?:\{\{[\s\S]*?\}\}|\\.|[^"\\\n])*"|'(?:\{\{[\s\S]*?\}\}|\\.|[^'\\\n])*'|`(?:\{\{[\s\S]*?\}\}|\\.|[^`\\])*`)|\{\{([\s\S]*?)\}\}/g, (m, comment, str, expr) => {
      if (comment) return m;
      if (str) {
        if (!str.includes('{{')) return m; const q = str[0];
        return str.replace(/\{\{([\s\S]*?)\}\}/g, (_, x) => { const t = text(evalExpr(x, $)); return q === '`' ? t.replace(/[\\`]|\$\{/g, (c) => '\\' + c) : JSON.stringify(t).slice(1, -1).replace(q === "'" ? /'/g : /(?!)/g, "\\'"); });
      }
      const v = evalExpr(expr, $); return v === undefined ? 'undefined' : JSON.stringify(v);
    });
  }
  const asText = (v) => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

  /** Resolve the fields of a node (only fields that are shown). Throws a readable error naming the field. */
  function resolveParams(type, params, $) {
    const out = {}; const visible = (p) => Cat.visible(p, params);
    for (const p of type.properties) {
      if (!visible(p) || p.type === 'readonly' || p.type === 'notice') continue;
      let v = params[p.name];
      try {
        if (p.type === 'string') { v = p.expressionAllowed ? asText(resolveText(v ?? '', $)) : (v ?? ''); }
        else if (p.type === 'number') { v = v === '' || v == null ? null : Number(v); if (v != null && Number.isNaN(v)) throw new Error('must be a number'); }
        else if (p.type === 'json') {
          const text = p.expressionAllowed ? (typeof v === 'string' && v.includes('{{') ? v.replace(/\{\{([\s\S]+?)\}\}/g, (_, e) => { const r = evalExpr(e, $); return typeof r === 'string' ? r : JSON.stringify(r) ?? 'null'; }) : v) : v;
          try { v = text == null || String(text).trim() === '' ? null : JSON.parse(text); } catch (e) { throw new Error('is not valid JSON'); }
        } else if (p.type === 'keyValueList') {
          v = (v || []).filter((r) => String(r.key ?? '').trim() !== '').map((r) => ({ key: r.key, value: p.expressionAllowed ? asText(resolveText(r.value ?? '', $)) : (r.value ?? '') }));
        } else if (p.type === 'conditions') {
          v = { combinator: v?.combinator ?? 'AND', rules: (v?.rules || []).map((r) => ({ ...r, left: p.expressionAllowed ? resolveText(r.left ?? '', $) : r.left, right: p.expressionAllowed ? resolveText(r.right ?? '', $) : r.right })) };
        }
      } catch (e) { throw new Error(`Field "${p.displayName}" ${/^(must|is) /.test(e.message) ? e.message : 'could not be read: ' + e.message}`); }
      if (p.required && (v == null || v === '' || (Array.isArray(v) && !v.length))) throw new Error(`Field "${p.displayName}" is required.`);
      if (p.validation?.pattern && typeof v === 'string' && v !== '' && !new RegExp(p.validation.pattern).test(v)) throw new Error(`Field "${p.displayName}": ${p.validation.message || 'invalid value'}`);
      out[p.name] = v;
    }
    return out;
  }

  /* ---------- node behaviours (what the workers run) ---------- */
  function compare(rule) {
    const { type, op } = rule, l = rule.left, r = rule.right;
    switch (type) {
      case 'number': { const a = Number(l), b = Number(r); return { equals: a === b, notEquals: a !== b, gt: a > b, gte: a >= b, lt: a < b, lte: a <= b }[op]; }
      case 'boolean': { const t = l === true || String(l).toLowerCase() === 'true'; return op === 'isTrue' ? t : !t; }
      case 'date': { const a = Date.parse(l), b = Date.parse(r); return op === 'before' ? a < b : a > b; }
      case 'any': { const e = l !== undefined && l !== null && l !== ''; return op === 'exists' ? e : !e; }
      default: {
        const a = asText(l), b = asText(r);
        switch (op) {
          case 'equals': return a === b; case 'notEquals': return a !== b; case 'contains': return a.includes(b); case 'notContains': return !a.includes(b);
          case 'startsWith': return a.startsWith(b); case 'endsWith': return a.endsWith(b);
          case 'regex': try { return new RegExp(b).test(a); } catch (e) { throw new Error(`"${b}" is not a valid regular expression.`); }
          case 'isEmpty': return a === ''; case 'isNotEmpty': return a !== '';
        }
      }
    }
    return false;
  }

  const BEHAVIOUR = {
    'projecty.trigger.manual': ({ p }) => ({ main: p.payload ?? {} }),
    'projecty.trigger.webhook': ({ trigger, node }) => ({ main: trigger?.data ?? Cat.byUid(node.typeUid).testData.value }),
    'projecty.trigger.schedule': ({ p }) => {
      const label = { everyMinutes: `every ${p.minutes} minutes`, everyHour: 'every hour', everyDay: `every day at ${p.time}`, everyWeek: `every ${p.weekday} at ${p.time}`, cron: `cron ${p.cron}` }[p.mode];
      return { main: { timestamp: new Date().toISOString(), timezone: p.timezone, schedule: label } };
    },
    'projecty.trigger.task': ({ p, trigger }) => ({ main: trigger?.data ?? Cat.EVENT_SAMPLES[p.eventType] }),
    'projecty.trigger.project': ({ p, trigger }) => ({ main: trigger?.data ?? Cat.EVENT_SAMPLES[p.eventType] }),
    'projecty.trigger.member': ({ p, trigger }) => ({ main: trigger?.data ?? Cat.EVENT_SAMPLES[p.eventType] }),
    'projecty.flow.if': ({ p, input }) => {
      const rules = p.conditions.rules; if (!rules.length) throw new Error('Add at least one condition.');
      const results = rules.map(compare);
      const ok = p.conditions.combinator === 'OR' ? results.some(Boolean) : results.every(Boolean);
      return { true: ok ? input : null, false: ok ? null : input };
    },
    'projecty.code.js': async ({ p, input, $, logs }) => {
      const con = { log: (...a) => logs.push(a.map(fmt).join(' ')), info: (...a) => logs.push(a.map(fmt).join(' ')), warn: (...a) => logs.push('[warn] ' + a.map(fmt).join(' ')), error: (...a) => logs.push('[error] ' + a.map(fmt).join(' ')) };
      let out;
      try { out = new Function('input', '$', 'console', '"use strict";\n' + resolveCode(p.code, $))(clone(input), $, con); if (out && typeof out.then === 'function') out = await out; }
      catch (e) { throw new Error(`Code error: ${e.message}`); }
      if (out === null || typeof out !== 'object' || Array.isArray(out)) throw new Error('The Code node must return a JSON object, for example: return { total: 3 };');
      try { return { main: JSON.parse(JSON.stringify(out)) }; } catch (e) { throw new Error('The returned object cannot be saved as JSON (circular reference?).'); }
    },
    'projecty.network.http': ({ p }) => {
      const headers = Object.fromEntries(p.headers.map((h) => [h.key.toLowerCase(), h.value]));
      const query = Object.fromEntries(p.query.map((h) => [h.key, h.value]));
      let body = null;
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(p.method)) {
        if (p.bodyType === 'json') { body = p.body; if (body != null && !headers['content-type']) headers['content-type'] = 'application/json'; }
        else if (p.bodyType === 'form') body = Object.fromEntries(p.formFields.map((h) => [h.key, h.value]));
        else if (p.bodyType === 'raw') body = p.rawBody;
      }
      const r = mockHttp({ method: p.method, url: p.url, headers, query, body, timeoutMs: p.timeoutMs });
      if (r.statusCode >= 400 && p.failOnError) { const err = new Error(`Request failed with status code ${r.statusCode}`); err.details = { statusCode: r.statusCode, data: r.data }; throw err; }
      return { main: r };
    },
  };

  /* ---------- the run ---------- */
  /**
   * @param wf       snapshot { id, name, nodes, connections }
   * @param trigger  { data? } data handed to the trigger node (a webhook call)
   * @param opts     { instant, startAt, upToUid, shouldCancel, onEvent, execution, variables }
   * @returns { status: 'success'|'error'|'canceled', runs, error }
   */
  async function execute(wf, trigger, opts = {}) {
    const { instant = false, upToUid = null, shouldCancel = () => false, onEvent = () => {}, execution = null, variables = {} } = opts;
    let vt = opts.startAt ?? Date.now(); // virtual clock for seeding
    const nowMs = () => (instant ? vt : Date.now());
    const nodes = Object.fromEntries(wf.nodes.map((n) => [n.uid, n]));
    const out = (uid, port) => wf.connections.filter((c) => c.from.uid === uid && c.from.port === port);
    const runs = []; const latestByUid = {}; let failed = null; let canceled = false; let count = 0;

    const start = wf.nodes.find((n) => Cat.isTrigger(n.typeUid));
    if (!start) return { status: 'error', runs, error: { message: 'The workflow has no trigger node.' } };
    let allowed = null; // "execute up to this node": only the nodes on the way to it
    if (upToUid) {
      allowed = new Set([upToUid]); let grew = true;
      while (grew) { grew = false; for (const c of wf.connections) if (allowed.has(c.to.uid) && !allowed.has(c.from.uid)) { allowed.add(c.from.uid); grew = true; } }
    }

    async function runNode(node, input, from) {
      if (failed || canceled) return;
      if (shouldCancel()) { canceled = true; return; }
      if (allowed && !allowed.has(node.uid)) return;
      if (++count > MAX_NODE_RUNS) { failed = { nodeUid: node.uid, message: `Stopped after ${MAX_NODE_RUNS} node runs.` }; return; }
      const type = Cat.byUid(node.typeUid);
      const run = { nodeUid: node.uid, nodeName: node.name, typeUid: node.typeUid, typeVersion: node.typeVersion, runIndex: runs.filter((r) => r.nodeUid === node.uid).length,
        status: 'running', startedAt: nowMs(), input: clone(input ?? null), inputFrom: from, logs: [], parameters: clone(node.parameters), resolved: null, outputs: {}, error: null, settings: clone(node.settings || {}) };
      runs.push(run); onEvent({ type: 'node-start', nodeUid: node.uid, run });
      const settings = { ...Cat.defaults(node.typeUid, true), ...(node.settings || {}) };
      const t0 = Date.now();
      const firstPort = type.outputs[0]?.id;
      try {
        if (!instant) await sleep(node.typeUid === 'projecty.network.http' ? 550 + Math.random() * 600 : 260 + Math.random() * 220);
        if (type.supportsSettings && settings.disabled) { run.disabled = true; run.outputs = { [firstPort]: clone(input) }; }
        else {
          const tries = type.supportsSettings && settings.retryOnFail ? Math.max(2, +settings.maxTries || 3) : 1;
          let lastErr;
          for (let attempt = 1; attempt <= tries; attempt++) {
            try {
              const $ = makeDollar({ wf, latestByUid, input, execution, variables });
              const p = resolveParams(type, { ...Cat.defaults(node.typeUid), ...node.parameters }, $);
              run.resolved = clone(p);
              const o = await BEHAVIOUR[node.typeUid]({ p, input, $, logs: run.logs, node, trigger: node.uid === start.uid ? trigger : null });
              run.outputs = clone(o); run.attempts = attempt; lastErr = null; break;
            } catch (e) { lastErr = e; run.attempts = attempt; if (attempt < tries) { run.logs.push(`Attempt ${attempt} failed: ${e.message}. Retrying.`); if (!instant) await sleep(Math.min(+settings.waitBetweenTries || 0, 2500)); } }
          }
          if (lastErr) throw lastErr;
        }
        run.status = 'success';
      } catch (e) {
        run.error = { message: e.message, ...(e.details ? { details: e.details } : {}) };
        if (type.supportsSettings && settings.onError === 'continue') { run.status = 'error'; run.continuedOnError = true; run.outputs = { [firstPort]: { error: e.message } }; }
        else { run.status = 'error'; failed = { nodeUid: node.uid, nodeName: node.name, message: e.message }; }
      }
      const spent = instant ? 18 + Math.round(((sumChars(node.uid + run.runIndex) % 40) + (node.typeUid.includes('http') ? 120 : 0)) * 3) : Date.now() - t0;
      vt += spent; run.durationMs = spent; run.finishedAt = nowMs();
      latestByUid[node.uid] = run;
      onEvent({ type: 'node-done', nodeUid: node.uid, run });
      if (run.status === 'error' && !run.continuedOnError) return;
      const branches = [];
      for (const [port, data] of Object.entries(run.outputs)) {
        if (data == null) continue;
        for (const c of out(node.uid, port)) if (nodes[c.to.uid]) branches.push(runNode(nodes[c.to.uid], data, { uid: node.uid, name: node.name, port }));
      }
      await Promise.all(branches); // parallel branches
    }

    await runNode(start, null, null);
    return { status: canceled ? 'canceled' : failed ? 'error' : 'success', runs, error: failed, finishedAt: nowMs() };
  }

  /** Evaluate one text against the latest data (the editor's live preview of {{ }}). */
  function preview(wf, latestByUid, input, text, variables = {}) {
    try {
      const $ = makeDollar({ wf, latestByUid, input, execution: null, variables });
      const v = resolveText(text, $);
      return { ok: true, value: v === undefined ? null : v };
    } catch (e) { return { ok: false, error: e.message }; }
  }

  return { execute, preview, mockHttp };
})();
if (typeof module !== 'undefined') module.exports = AutomationEngine;
