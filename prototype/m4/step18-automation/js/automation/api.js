/*
 * MOCK OF THE AUTOMATION API (automation-service, NestJS + MongoDB). The screens only call this object, one method per
 * endpoint, so the Angular port is mechanical. State is in localStorage (the real service keeps it in MongoDB).
 *
 *   nodeTypes()                         GET    /api/automation/node-types
 *   listWorkflows / getWorkflow         GET    /api/automation/workflows[/{id}]
 *   createWorkflow / saveWorkflow       POST/PUT /api/automation/workflows[/{id}]     (saveWorkflow checks `revision`)
 *   duplicateWorkflow / deleteWorkflow  POST .../{id}/duplicate, DELETE .../{id}
 *   validate                            POST   .../{id}/validate                     (the UI only shows the answer)
 *   publish / unpublish                 POST   .../{id}/publish | /unpublish          (publish = new immutable version)
 *   runTest                             POST   .../{id}/executions/test               (runs the DRAFT, mode=test)
 *   simulateLive                        stands in for a live webhook call / schedule tick / ProjectY event (mode=live,
 *                                       runs the PUBLISHED version only)
 *   listExecutions / getExecution       GET    /api/automation/executions[/{id}]
 *   getNodeRuns                         GET    .../executions/{id}/nodes/{nodeUid}/runs   (what a click on a node reads)
 *   expressionContext / previewExpression  GET/POST .../workflows/{id}/nodes/{uid}/expression-...
 *   listVariables / createVariable      GET/POST /api/automation/variables
 *   updateVariable / deleteVariable     PUT/DELETE /api/automation/variables/{id}   (a secret's value is write-only: never returned)
 * Every record has portalId and another portal's record is "not found", like the real service.
 */
const AutomationApi = (() => {
  const Cat = AutomationCatalog;
  const KEY = 'py-proto-m4-step18-automation-auto';
  const LATENCY_MS = 120;
  const DAY = 86400000;

  /* ---------- storage ---------- */
  let adb = load();
  function load() { try { return JSON.parse(localStorage.getItem(KEY)) || fresh(); } catch (e) { return fresh(); } }
  function fresh() { return { workflows: [], executions: [], nodeRuns: [], seeded: {}, seq: 0 }; }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(adb)); } catch (e) { /* storage full: demo data only */ } };
  const fail = (code, message, extra = {}) => { throw Object.assign(new Error(message), { code, message, ...extra }); };
  const call = async (fn) => { await PY.delay(LATENCY_MS); const out = fn(); save(); return out; };
  const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const id = (p) => `${p}_${(++adb.seq).toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  const uuid = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => { const r = (Math.random() * 16) | 0; return (c === 'x' ? r : (r & 3) | 8).toString(16); });
  const userName = () => (typeof Store !== 'undefined' && Store.currentUser?.()?.fullName) || 'Priya Nair';
  const wfOf = (portalId, wid) => adb.workflows.find((w) => w.portalId === portalId && w.id === wid) || fail('NOT_FOUND', 'Workflow not found.');
  const execOf = (portalId, eid) => adb.executions.find((e) => e.portalId === portalId && e.id === eid) || fail('NOT_FOUND', 'Execution not found.');
  const webhookPath = (node) => 'wh_' + node.uid.replace(/-/g, '').slice(0, 16);

  /* ---------- workflows ---------- */
  const retentionMs = (rid) => Cat.RETENTION_OPTIONS.find((o) => o.id === rid)?.ms ?? null;
  const triggerOf = (wf) => wf.nodes.find((n) => Cat.isTrigger(n.typeUid));
  const snap = (wf) => ({ id: wf.id, name: wf.name, nodes: clone(wf.nodes), connections: clone(wf.connections) });
  const sameGraph = (a, b) => JSON.stringify([a.nodes, a.connections]) === JSON.stringify([b.nodes, b.connections]);
  const present = (wf) => {
    const w = clone(wf);
    for (const n of w.nodes) if (n.typeUid === 'projecty.trigger.webhook') n.computed = { testUrl: `https://automation.projecty.app/webhook-test/${webhookPath(n)}`, liveUrl: `https://automation.projecty.app/webhook/${webhookPath(n)}` };
    const active = w.versions.find((v) => v.no === w.activeVersion);
    w.hasUnpublishedChanges = !!active && !sameGraph(active.snapshot, w);
    w.versions = w.versions.map((v) => ({ no: v.no, publishedAt: v.publishedAt, publishedBy: v.publishedBy }));
    return w;
  };
  const row = (wf) => {
    const t = triggerOf(wf); const last = adb.executions.filter((e) => e.workflowId === wf.id).sort((a, b) => b.startedAt - a.startedAt)[0];
    const active = wf.versions.find((v) => v.no === wf.activeVersion);
    return { id: wf.id, name: wf.name, status: wf.status, activeVersion: wf.activeVersion, nodeCount: wf.nodes.length, triggerType: t?.typeUid ?? null, triggerName: t ? Cat.byUid(t.typeUid)?.displayName : null,
      hasUnpublishedChanges: !!active && !sameGraph(active.snapshot, wf), updatedAt: wf.updatedAt, updatedBy: wf.updatedBy, lastExecution: last ? { id: last.id, status: last.status, mode: last.mode, startedAt: last.startedAt } : null };
  };

  /** Problems the editor shows. `errors` block a run; `warnings` do not. forPublish adds the rules for going live. */
  function validate(wf, { forPublish = false } = {}) {
    const P = []; const err = (message, nodeUid) => P.push({ level: 'error', message, nodeUid }); const warn = (message, nodeUid) => P.push({ level: 'warning', message, nodeUid });
    const nodes = wf.nodes || [], conns = wf.connections || [];
    if (!nodes.length) { err('Add a trigger to start the workflow.'); return { valid: false, problems: P }; }
    const triggers = nodes.filter((n) => Cat.isTrigger(n.typeUid));
    if (!triggers.length) err('The workflow needs a trigger node to start it.');
    triggers.slice(1).forEach((n) => err(`A workflow can have only one trigger. "${n.name}" is an extra one.`, n.uid));
    const names = new Map(); for (const n of nodes) { if (names.has(n.name)) err(`Two nodes are called "${n.name}". Names must be unique because expressions use them.`, n.uid); names.set(n.name, 1); }
    const incoming = {}; for (const c of conns) incoming[c.to.uid] = (incoming[c.to.uid] || 0) + 1;
    for (const n of nodes) {
      const t = Cat.byUid(n.typeUid);
      if (!t) { err(`Unknown node type ${n.typeUid}.`, n.uid); continue; }
      if (t.kind === 'trigger' && incoming[n.uid]) err(`"${n.name}" is a trigger and cannot receive data.`, n.uid);
      if (t.kind !== 'trigger' && !incoming[n.uid]) warn(`"${n.name}" is not connected, so it never runs.`, n.uid);
      if (incoming[n.uid] > 1) err(`"${n.name}" has ${incoming[n.uid]} inputs. For now a node takes data from one node (Merge arrives later).`, n.uid);
      const params = { ...Cat.defaults(n.typeUid), ...n.parameters };
      for (const p of t.properties) {
        if (!Cat.visible(p, params) || p.type === 'readonly' || p.type === 'notice') continue;
        const v = params[p.name]; const isExpr = typeof v === 'string' && v.includes('{{');
        const empty = v == null || v === '' || (Array.isArray(v) && !v.length);
        if (p.required && empty) { err(`"${n.name}": ${p.displayName} is required.`, n.uid); continue; }
        if (p.type === 'json' && !empty && !isExpr) { try { JSON.parse(v); } catch (e) { err(`"${n.name}": ${p.displayName} is not valid JSON.`, n.uid); } }
        if (p.validation?.pattern && !empty && !isExpr && typeof v === 'string' && !new RegExp(p.validation.pattern).test(v)) err(`"${n.name}": ${p.displayName}. ${p.validation.message || 'Invalid value.'}`, n.uid);
        if (p.type === 'number' && !empty && p.typeOptions && (+v < (p.typeOptions.min ?? -Infinity) || +v > (p.typeOptions.max ?? Infinity))) err(`"${n.name}": ${p.displayName} must be between ${p.typeOptions.min} and ${p.typeOptions.max}.`, n.uid);
        if (p.type === 'conditions') { (v?.rules || []).forEach((r, i) => { if (!String(r.left ?? '').trim()) err(`"${n.name}": condition ${i + 1} has no value to check.`, n.uid); }); }
      }
    }
    // a loop is not possible yet (Loop arrives later)
    const next = {}; for (const c of conns) (next[c.from.uid] ||= []).push(c.to.uid);
    const seen = new Map(); let cyc = null;
    const visit = (u) => { if (cyc) return; seen.set(u, 1); for (const v of next[u] || []) { if (seen.get(v) === 1) { cyc = v; return; } if (!seen.has(v)) visit(v); } seen.set(u, 2); };
    for (const n of nodes) if (!seen.has(n.uid)) visit(n.uid);
    if (cyc) err('The workflow loops back on itself. Loops arrive with the Loop node.', cyc);
    if (forPublish && triggers.length === 1 && triggers[0].typeUid === 'projecty.trigger.manual') err('A workflow that starts with the Manual Trigger cannot run by itself. Use a Webhook, Schedule or ProjectY Event trigger to publish.', triggers[0].uid);
    return { valid: !P.some((p) => p.level === 'error'), problems: P };
  }

  const blank = (portalId, name) => ({ id: id('wf'), portalId, name, status: 'draft', revision: 1, activeVersion: null, versions: [], nodes: [], connections: [],
    retention: clone(Cat.RETENTION_DEFAULT), createdAt: Date.now(), createdBy: userName(), updatedAt: Date.now(), updatedBy: userName() });

  /* ---------- executions ---------- */
  const expiresFor = (wf, mode, startedAt) => { const ms = retentionMs(wf.retention?.[mode]); return ms == null ? null : startedAt + ms; };
  function sweep() { // MongoDB's TTL index does this on its own in the real service
    const now = Date.now(); const dead = new Set(adb.executions.filter((e) => e.expiresAt && e.expiresAt < now).map((e) => e.id));
    if (!dead.size) return;
    adb.executions = adb.executions.filter((e) => !dead.has(e.id)); adb.nodeRuns = adb.nodeRuns.filter((r) => !dead.has(r.executionId));
  }
  const summarize = (e) => { const runs = adb.nodeRuns.filter((r) => r.executionId === e.id); const bad = runs.find((r) => r.status === 'error' && !r.continuedOnError);
    const { snapshot, ...rest } = e; return { ...rest, nodeRunCount: runs.length, failedNode: bad ? bad.nodeName : null }; };
  const triggerLabel = (wf, mode) => { const t = triggerOf(wf); if (!t) return '—'; const type = Cat.byUid(t.typeUid); const p = { ...Cat.defaults(t.typeUid), ...t.parameters };
    if (type.module) return `${type.displayName}: ${p.eventType}`;
    return { 'projecty.trigger.manual': 'Pressed Execute', 'projecty.trigger.webhook': mode === 'test' ? 'Test webhook call' : 'Webhook call', 'projecty.trigger.schedule': mode === 'test' ? 'Pressed Execute (schedule)' : 'Schedule' }[t.typeUid]; };

  async function runInto(portalId, wf, { mode, startAt, instant, onEvent, upToUid, triggerData, versionNo = null }) {
    const snapshot = snap(wf); const startedAt = startAt ?? Date.now();
    const tnode = triggerOf(wf); const module = tnode ? Cat.moduleOfTrigger(tnode) : null; // only the trigger node decides
    const evData = triggerData ?? (module ? sampleFor(tnode) : null);
    const subject = module && evData ? { type: evData.aggregateType, id: evData.aggregateId, key: evData.payload?.taskKey ?? evData.payload?.projectKey ?? null, projectKey: evData.payload?.projectKey ?? null, event: evData.type } : null;
    const exec = { id: id('ex'), portalId, workflowId: wf.id, workflowName: wf.name, mode, status: 'running', versionNo, trigger: triggerLabel(wf, mode), module, subject, startedAt, finishedAt: null, durationMs: null, error: null,
      expiresAt: expiresFor(wf, mode, startedAt), retention: wf.retention?.[mode] ?? 'forever', upTo: upToUid || null, snapshot };
    adb.executions.push(exec); save();
    onEvent?.({ type: 'started', execution: summarize(exec) });
    const res = await AutomationEngine.execute(snapshot, triggerData ? { data: triggerData } : null, {
      instant, startAt, upToUid, execution: { id: exec.id, mode }, variables: varMap(portalId),
      shouldCancel: () => !!cancelFlags[exec.id],
      onEvent: (ev) => onEvent?.(ev.type === 'node-done' ? { ...ev, run: clone(ev.run) } : { type: ev.type, nodeUid: ev.nodeUid }),
    });
    for (const r of res.runs) adb.nodeRuns.push({ id: id('nr'), executionId: exec.id, portalId, workflowId: wf.id, ...scrubSecrets(portalId, clone(r)) });
    exec.status = res.status; exec.error = res.error ? { nodeUid: res.error.nodeUid, nodeName: res.error.nodeName, message: res.error.message } : null;
    exec.finishedAt = res.finishedAt; exec.durationMs = Math.max(1, res.finishedAt - startedAt);
    delete cancelFlags[exec.id]; save();
    const out = { execution: summarize(exec), runs: adb.nodeRuns.filter((r) => r.executionId === exec.id).map(clone) };
    onEvent?.({ type: 'done', ...out });
    return out;
  }
  const cancelFlags = {};
  function sampleFor(t) { const c = Cat.byUid(t.typeUid); if (!c?.testData) return null; const p = { ...Cat.defaults(t.typeUid), ...t.parameters }; return clone(c.testData.valueBy ? c.testData.values[p[c.testData.valueBy]] : c.testData.value); }

  const latest = (portalId, workflowId) => { // newest test execution, else newest of any mode
    const list = adb.executions.filter((e) => e.portalId === portalId && e.workflowId === workflowId && e.status !== 'running').sort((a, b) => b.startedAt - a.startedAt);
    return list.find((e) => e.mode === 'test') || list[0] || null;
  };
  function latestMap(portalId, workflowId) {
    const e = latest(portalId, workflowId); if (!e) return {};
    const map = {}; for (const r of adb.nodeRuns.filter((x) => x.executionId === e.id).sort((a, b) => a.runIndex - b.runIndex)) map[r.nodeUid] = r; return map;
  }
  const parentOf = (wf, uid) => wf.connections.find((c) => c.to.uid === uid);

  /* ---------- seed: a few workflows with history so no screen starts empty ---------- */
  const N = (uid, typeUid, name, x, y, parameters = {}, settings = {}) => ({ uid, typeUid, typeVersion: 1, name, position: { x, y }, parameters, settings });
  const C = (a, port, b) => ({ id: `${a}-${port}-${b}`, from: { uid: a, port }, to: { uid: b } });
  async function seed(portalId) {
    const U = (s) => `00000000-0000-4000-8000-${s.padStart(12, '0')}`;
    const t0 = Date.now();
    // 1. Event -> task details -> If -> (parallel) notify + summary / low
    const w1 = blank(portalId, 'Escalate high-priority tasks');
    w1.nodes = [
      N(U('a1'), 'projecty.trigger.task', 'Task Event', 40, 200, { eventType: 'TaskCreated', projectKey: '' }),
      N(U('a2'), 'projecty.network.http', 'Get task details', 300, 200, { method: 'GET', url: 'https://api.example.com/tasks/{{ $.getLatestNodeData("Task Event").data.aggregateId }}', query: [], headers: [{ key: 'Accept', value: 'application/json' }] }),
      N(U('a3'), 'projecty.flow.if', 'Is it high priority?', 560, 200, { conditions: { combinator: 'AND', rules: [{ left: '{{ $.getLatestNodeData("Get task details").data.data.priority }}', type: 'string', op: 'equals', right: 'HIGH' }] } }),
      N(U('a4'), 'projecty.network.http', 'Notify the channel', 840, 90, { method: 'POST', url: 'https://hooks.example.com/escalations', bodyType: 'json', body: '{\n  "text": "High priority: {{ $.getLatestNodeData("Get task details").data.data.key }} {{ $.getLatestNodeData("Get task details").data.data.title }}"\n}', query: [], headers: [] }),
      N(U('a5'), 'projecty.code.js', 'Build summary', 840, 250, { code: 'const task = {{ $.getLatestNodeData("Get task details").data.data }};\nconsole.log("Escalating", task.key);\nreturn { key: task.key, line: `${task.key}: ${task.title} (${task.openSubtasks} open sub-tasks)` };' }),
      N(U('a6'), 'projecty.code.js', 'Mark as normal', 840, 400, { code: 'return { escalated: false, reason: "priority is not HIGH" };' }),
    ];
    w1.connections = [C(U('a1'), 'main', U('a2')), C(U('a2'), 'main', U('a3')), C(U('a3'), 'true', U('a4')), C(U('a3'), 'true', U('a5')), C(U('a3'), 'false', U('a6'))];
    w1.status = 'active'; w1.activeVersion = 1; w1.versions = [{ no: 1, publishedAt: t0 - 5 * DAY, publishedBy: 'Priya Nair', snapshot: snap(w1) }]; w1.revision = 4;
    // 2. Schedule -> orders -> Code -> post (draft with a failed test run)
    const w2 = blank(portalId, 'Daily overdue orders digest');
    w2.nodes = [
      N(U('b1'), 'projecty.trigger.schedule', 'Every morning', 40, 160, { mode: 'everyDay', time: '09:00', timezone: 'Asia/Kolkata' }),
      N(U('b2'), 'projecty.network.http', 'Fetch overdue orders', 300, 160, { method: 'GET', url: 'https://api.example.com/orders', query: [{ key: 'status', value: 'overdue' }], headers: [] }, { retryOnFail: true, maxTries: 3, waitBetweenTries: 1000 }),
      N(U('b3'), 'projecty.code.js', 'Count and format', 560, 160, { code: 'const res = {{ $.getLatestNodeData("Fetch overdue orders").data.data }};\nreturn { total: res.total, text: `${res.total} orders are overdue` };' }),
      N(U('b4'), 'projecty.network.http', 'Post the digest', 820, 160, { method: 'POST', url: 'https://hooks.example.com/digest', bodyType: 'json', body: '{ "text": "{{ $.getLatestNodeData("Count and format").data.text }}" }', query: [], headers: [] }),
    ];
    w2.connections = [C(U('b1'), 'main', U('b2')), C(U('b2'), 'main', U('b3')), C(U('b3'), 'main', U('b4'))]; w2.revision = 3;
    // 3. Webhook -> create order (draft, never run live)
    const w3 = blank(portalId, 'New order intake');
    w3.nodes = [
      N(U('c1'), 'projecty.trigger.webhook', 'Webhook', 40, 150, { method: 'POST', authentication: 'none' }),
      N(U('c2'), 'projecty.code.js', 'Add received time', 300, 150, { code: 'return { ...input.body, receivedAt: new Date().toISOString() };' }),
      N(U('c3'), 'projecty.network.http', 'Create order', 560, 150, { method: 'POST', url: 'https://api.example.com/orders', bodyType: 'json', body: '{{ $.getLatestNodeData("Add received time").data }}', query: [], headers: [] }),
    ];
    w3.connections = [C(U('c1'), 'main', U('c2')), C(U('c2'), 'main', U('c3'))]; w3.revision = 2;
    // 4. Project event -> If -> Code (gives the Projects module runs)
    const w4 = blank(portalId, 'Flag projects put on hold');
    w4.nodes = [
      N(U('d1'), 'projecty.trigger.project', 'Project status changed', 40, 150, { eventType: 'ProjectStatusChanged', projectKey: '' }),
      N(U('d2'), 'projecty.flow.if', 'Put on hold?', 300, 150, { conditions: { combinator: 'AND', rules: [{ left: '{{ $.getLatestNodeData("Project status changed").data.payload.toStatus }}', type: 'string', op: 'equals', right: 'On Hold' }] } }),
      N(U('d3'), 'projecty.network.http', 'Tell the project owner', 580, 60, { method: 'POST', url: 'https://hooks.example.com/project-hold', bodyType: 'json', body: '{ "project": "{{ $.getLatestNodeData("Project status changed").data.payload.projectKey }}", "status": "on hold" }', query: [], headers: [] }),
      N(U('d4'), 'projecty.code.js', 'Ignore', 580, 240, { code: 'return { ignored: true };' }),
    ];
    w4.connections = [C(U('d1'), 'main', U('d2')), C(U('d2'), 'true', U('d3')), C(U('d2'), 'false', U('d4'))];
    w4.status = 'active'; w4.activeVersion = 1; w4.versions = [{ no: 1, publishedAt: t0 - 4 * DAY, publishedBy: 'Sara Whitfield', snapshot: snap(w4) }]; w4.revision = 2;
    // 5. Task status changed -> describe it -> post (so moving a task in the Tasks module really starts a run)
    const w5 = blank(portalId, 'Announce task status changes');
    w5.nodes = [
      N(U('e1'), 'projecty.trigger.task', 'Task status changed', 40, 150, { eventType: 'TaskStatusChanged', projectKey: '' }),
      N(U('e2'), 'projecty.code.js', 'Describe the change', 300, 150, { code: 'const e = {{ $.getLatestNodeData("Task status changed").data }};\nreturn { line: `${e.payload.taskKey} moved to ${e.payload.toStatus} (by ${e.actor.name})` };' }),
      N(U('e3'), 'projecty.network.http', 'Post to the channel', 570, 150, { method: 'POST', url: 'https://hooks.example.com/status', bodyType: 'json', body: '{ "text": "{{ $.getLatestNodeData("Describe the change").data.line }}" }', query: [], headers: [] }),
    ];
    w5.connections = [C(U('e1'), 'main', U('e2')), C(U('e2'), 'main', U('e3'))];
    w5.status = 'active'; w5.activeVersion = 1; w5.versions = [{ no: 1, publishedAt: t0 - 3 * DAY, publishedBy: 'Sara Whitfield', snapshot: snap(w5) }]; w5.revision = 2;
    for (const w of [w1, w2, w3, w4, w5]) { w.updatedAt = t0 - 3600000; adb.workflows.push(w); }

    // history, produced by the engine itself (instant mode, stamped in the past). Tied to REAL tasks and projects of this portal, so each record's page shows its own runs.
    let projects = [], tasks = [];
    try { projects = await Store.projects(portalId); const all = await Store.allTasks(portalId, { scope: 'all' }); const pk = Object.fromEntries(projects.map((p) => [p.id, p.key])); tasks = all.tasks.filter((t) => pk[t.projectId]).slice(0, 6).map((t) => ({ id: t.id, key: t.key, projectKey: pk[t.projectId] })); } catch (e) { /* signed out or no access: use sample ids */ }
    if (!tasks.length) tasks = ['tsk_8841', 'tsk_8802', 'tsk_8870', 'tsk_8813'].map((id, i) => ({ id, key: 'WEB-T' + (41 + i), projectKey: 'WEB' }));
    if (!projects.length) projects = [{ id: 'prj_web', key: 'WEB' }, { id: 'prj_api', key: 'API' }, { id: 'prj_mob', key: 'MOB' }];
    const live = (w, daysAgo, hour, data) => runInto(portalId, w, { mode: 'live', versionNo: 1, instant: true, startAt: t0 - daysAgo * DAY - hour * 3600000, triggerData: data });
    const ev = (t) => ({ ...Cat.EVENT_SAMPLES.TaskCreated, aggregateId: t.id, payload: { ...Cat.EVENT_SAMPLES.TaskCreated.payload, taskKey: t.key, projectKey: t.projectKey } });
    const pev = (p, toStatus) => ({ ...Cat.EVENT_SAMPLES.ProjectStatusChanged, aggregateId: p.id, payload: { projectKey: p.key, fromStatus: 'Active', toStatus } });
    const when = [[4, 2], [3, 5], [2, 1], [1, 7], [0, 3], [0, 1]];
    for (let i = 0; i < Math.min(tasks.length, 6); i++) await live(w1, when[i][0], when[i][1], ev(tasks[i]));
    for (let i = 0; i < Math.min(projects.length, 3); i++) await live(w4, [3, 2, 0][i], [4, 6, 5][i], pev(projects[i], ['On Hold', 'Completed', 'On Hold'][i]));
    const sev = (t, from, to) => ({ ...Cat.EVENT_SAMPLES.TaskStatusChanged, aggregateId: t.id, actor: { userId: 'u1', name: 'Sara Whitfield' }, payload: { projectKey: t.projectKey, taskKey: t.key, fromStatus: from, toStatus: to } });
    await live(w5, 2, 3, sev(tasks[0], 'Open', 'In Progress')); await live(w5, 1, 2, sev(tasks[1] || tasks[0], 'Open', 'In Progress')); await live(w5, 0, 2, sev(tasks[0], 'In Progress', 'Closed'));
    await runInto(portalId, w1, { mode: 'test', instant: true, startAt: t0 - 5 * DAY - 7200000, triggerData: ev(tasks[0]) });
    await runInto(portalId, w2, { mode: 'test', instant: true, startAt: t0 - 2 * DAY });
    const broken = clone(w2); broken.nodes.find((n) => n.uid === U('b2')).parameters.url = 'https://api.example.com/error';
    await runInto(portalId, broken, { mode: 'test', instant: true, startAt: t0 - 1 * DAY - 3600000 });
    await runInto(portalId, w3, { mode: 'test', instant: true, startAt: t0 - 6 * 3600000 });
    adb.seeded[portalId] = true; save();
  }
  /* ---------- variables: named values any node of any workflow of the portal can read with $.getVariable("name") ---------- */
  const VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,59}$/;
  const varOf = (portalId, vid) => (adb.variables || []).find((v) => v.portalId === portalId && v.id === vid) || fail('NOT_FOUND', 'Variable not found.');
  /** What the browser gets: a secret never carries its value (hasValue says one is stored). */
  const varView = (v) => ({ id: v.id, name: v.name, secret: v.secret, value: v.secret ? null : clone(v.value), hasValue: v.value !== undefined && v.value !== null, description: v.description, updatedAt: v.updatedAt, updatedBy: { userId: 'usr_me', name: v.updatedBy } });
  /** name -> real value, for the engine only (the real service reads and decrypts them server side). */
  const varMap = (portalId) => Object.fromEntries((adb.variables || []).filter((v) => v.portalId === portalId).map((v) => [v.name, clone(v.value)]));
  /** A secret's value is removed from everything that is saved (node inputs, outputs, logs), like the real service does. */
  const scrubSecrets = (portalId, run) => {
    const secrets = (adb.variables || []).filter((v) => v.portalId === portalId && v.secret && typeof v.value === 'string' && v.value.length > 3).map((v) => v.value); if (!secrets.length) return run;
    let text = JSON.stringify(run); for (const s of secrets) text = text.split(JSON.stringify(s).slice(1, -1)).join('••••••'); return JSON.parse(text);
  };
  const seedVariables = (portalId) => {
    adb.variables = adb.variables || []; adb.varsSeeded = adb.varsSeeded || {}; if (adb.varsSeeded[portalId]) return; adb.varsSeeded[portalId] = true;
    const at = Date.now() - 3 * DAY;
    adb.variables.push({ id: id('var'), portalId, name: 'api_base_url', value: 'https://api.example.com', secret: false, description: 'Base address of the orders API', updatedAt: at, updatedBy: 'Priya Nair' },
      { id: id('var'), portalId, name: 'default_region', value: 'eu', secret: false, description: '', updatedAt: at, updatedBy: 'Priya Nair' },
      { id: id('var'), portalId, name: 'orders_api_key', value: 'sk_live_demo_8f2c', secret: true, description: 'Bearer token for the orders API', updatedAt: at, updatedBy: 'Priya Nair' });
  };
  const ensure = async (portalId) => { if (!adb.seeded[portalId]) await seed(portalId); seedVariables(portalId); sweep(); };

  /* ---------- public API ---------- */
  return {
    reset() { adb = fresh(); save(); },
    nodeTypes: () => call(() => Cat.response()),

    listWorkflows: async (portalId, { q = '', status = '' } = {}) => { await ensure(portalId); return call(() => adb.workflows.filter((w) => w.portalId === portalId && (!status || w.status === status) && w.name.toLowerCase().includes(q.trim().toLowerCase())).map(row).sort((a, b) => b.updatedAt - a.updatedAt)); },
    getWorkflow: async (portalId, wid) => { await ensure(portalId); return call(() => present(wfOf(portalId, wid))); },
    createWorkflow: async (portalId, { name }) => { await ensure(portalId); return call(() => { const w = blank(portalId, (name || '').trim() || 'My workflow'); adb.workflows.push(w); return present(w); }); },
    saveWorkflow: (portalId, wid, { name, nodes, connections, retention, revision }) => call(() => {
      const w = wfOf(portalId, wid);
      if (revision !== w.revision) fail('REVISION_CONFLICT', 'Someone saved a newer version of this workflow. Reload to continue.', { currentRevision: w.revision });
      const uids = new Set(); for (const n of nodes) { if (!/^[0-9a-f-]{36}$/i.test(n.uid)) fail('INVALID_UID', `Node uid "${n.uid}" is not a UUID.`); if (uids.has(n.uid)) fail('DUPLICATE_UID', `Two nodes share the uid ${n.uid}.`); uids.add(n.uid); if (!Cat.byUid(n.typeUid)) fail('UNKNOWN_NODE_TYPE', `Unknown node type ${n.typeUid}.`); }
      if (!(name || '').trim()) fail('VALIDATION', 'The workflow needs a name.');
      Object.assign(w, { name: name.trim(), nodes: clone(nodes), connections: clone(connections).filter((c) => uids.has(c.from.uid) && uids.has(c.to.uid)), retention: clone(retention ?? w.retention),
        revision: w.revision + 1, updatedAt: Date.now(), updatedBy: userName() });
      return { revision: w.revision, updatedAt: w.updatedAt, hasUnpublishedChanges: present(w).hasUnpublishedChanges };
    }),
    duplicateWorkflow: (portalId, wid) => call(() => {
      const src = wfOf(portalId, wid); const w = blank(portalId, `Copy of ${src.name}`); const map = {};
      w.nodes = clone(src.nodes).map((n) => { const u = uuid(); map[n.uid] = u; return { ...n, uid: u }; });
      w.connections = clone(src.connections).map((c) => ({ ...c, id: id('cn'), from: { ...c.from, uid: map[c.from.uid] }, to: { uid: map[c.to.uid] } })); w.retention = clone(src.retention);
      adb.workflows.push(w); return present(w);
    }),
    deleteWorkflow: (portalId, wid) => call(() => { const w = wfOf(portalId, wid); adb.workflows = adb.workflows.filter((x) => x !== w); const gone = new Set(adb.executions.filter((e) => e.workflowId === wid).map((e) => e.id)); adb.executions = adb.executions.filter((e) => e.workflowId !== wid); adb.nodeRuns = adb.nodeRuns.filter((r) => !gone.has(r.executionId)); return { id: wid }; }),

    validate: (portalId, draft, opts) => call(() => validate(draft, opts)),
    publish: (portalId, wid, draft) => call(() => {
      const w = wfOf(portalId, wid);
      if (draft) { w.nodes = clone(draft.nodes); w.connections = clone(draft.connections); }
      const v = validate(w, { forPublish: true });
      if (!v.valid) fail('VALIDATION_FAILED', 'Fix the problems before publishing.', { problems: v.problems });
      const no = (w.versions.at(-1)?.no ?? 0) + 1;
      w.versions.push({ no, publishedAt: Date.now(), publishedBy: userName(), snapshot: snap(w) }); w.activeVersion = no; w.status = 'active'; w.revision += 1; w.updatedAt = Date.now(); w.updatedBy = userName();
      return present(w);
    }),
    unpublish: (portalId, wid) => call(() => { const w = wfOf(portalId, wid); w.status = 'draft'; w.activeVersion = null; w.revision += 1; w.updatedAt = Date.now(); return present(w); }),

    /** Runs the draft the editor sends (or the saved one). Resolves when the run ends; onEvent drives the live canvas (SSE in the real service). */
    runTest: async (portalId, wid, { draft, upToUid, triggerData, onEvent } = {}) => {
      const w = wfOf(portalId, wid); const wf = { ...w, nodes: draft?.nodes ?? w.nodes, connections: draft?.connections ?? w.connections, name: draft?.name ?? w.name, retention: draft?.retention ?? w.retention };
      const v = validate(wf); if (!v.valid) fail('VALIDATION_FAILED', 'Fix the problems before running.', { problems: v.problems });
      return runInto(portalId, wf, { mode: 'test', upToUid, triggerData, onEvent });
    },
    cancelExecution: (portalId, eid) => { execOf(portalId, eid); cancelFlags[eid] = true; },
    /** Stands in for the outside world starting a published workflow. */
    simulateLive: async (portalId, wid, { triggerData, onEvent } = {}) => {
      const w = wfOf(portalId, wid); if (w.status !== 'active') fail('NOT_PUBLISHED', 'Only a published workflow runs live.');
      const ver = w.versions.find((x) => x.no === w.activeVersion);
      return runInto(portalId, { ...ver.snapshot, retention: w.retention }, { mode: 'live', versionNo: ver.no, triggerData, onEvent });
    },
    sampleTrigger: (portalId, wid, draft) => { const w = wfOf(portalId, wid); const t = (draft?.nodes ?? w.nodes).find((n) => Cat.isTrigger(n.typeUid)); return t ? sampleFor(t) : null; },

    /** `subjectId` lists the runs about ONE record (one task, one project); `projectKey` lists the runs about a project and its tasks; `module` lists the runs of one module. Newest first. */
    listExecutions: async (portalId, { workflowId = '', mode = '', status = '', module = '', subjectId = '', projectKey = '' } = {}) => { await ensure(portalId); return call(() => { sweep();
      return adb.executions.filter((e) => e.portalId === portalId && (!workflowId || e.workflowId === workflowId) && (!mode || e.mode === mode) && (!status || e.status === status) && (!module || e.module === module) && (!subjectId || e.subject?.id === subjectId) && (!projectKey || e.subject?.projectKey === projectKey)).sort((a, b) => b.startedAt - a.startedAt).map(summarize); }); },
    getExecution: (portalId, eid) => call(() => { const e = execOf(portalId, eid);
      const runs = adb.nodeRuns.filter((r) => r.executionId === eid).sort((a, b) => a.startedAt - b.startedAt).map((r) => ({ nodeUid: r.nodeUid, nodeName: r.nodeName, runIndex: r.runIndex, status: r.status, continuedOnError: !!r.continuedOnError, durationMs: r.durationMs, startedAt: r.startedAt,
        ports: Object.entries(r.outputs || {}).filter(([, d]) => d != null).map(([p]) => p), inputFrom: r.inputFrom }));
      return { ...summarize(e), snapshot: clone(e.snapshot), runs }; }),
    /** What clicking a node reads: every run of that node in this execution, complete with input, output, logs and error. */
    getNodeRuns: (portalId, eid, nodeUid) => call(() => { execOf(portalId, eid); return adb.nodeRuns.filter((r) => r.executionId === eid && r.nodeUid === nodeUid).sort((a, b) => a.runIndex - b.runIndex).map(clone); }),
    latestExecution: (portalId, wid) => call(() => { const e = latest(portalId, wid); if (!e) return null; return { execution: summarize(e), runs: adb.nodeRuns.filter((r) => r.executionId === e.id).map(clone) }; }),
    deleteExecution: (portalId, eid) => call(() => { execOf(portalId, eid); adb.executions = adb.executions.filter((e) => e.id !== eid); adb.nodeRuns = adb.nodeRuns.filter((r) => r.executionId !== eid); return { id: eid }; }),
    deleteTestExecutions: (portalId, wid) => call(() => { const ids = new Set(adb.executions.filter((e) => e.portalId === portalId && e.workflowId === wid && e.mode === 'test').map((e) => e.id)); adb.executions = adb.executions.filter((e) => !ids.has(e.id)); adb.nodeRuns = adb.nodeRuns.filter((r) => !ids.has(r.executionId)); return { deleted: ids.size }; }),

    /** What an expression in this node can reach: earlier nodes (with their latest data) and the helper functions. */
    expressionContext: (portalId, wid, draft, nodeUid) => call(() => {
      const w = wfOf(portalId, wid); const wf = { nodes: draft?.nodes ?? w.nodes, connections: draft?.connections ?? w.connections }; const map = latestMap(portalId, wid);
      const before = []; const seen = new Set([nodeUid]); let frontier = [nodeUid];
      while (frontier.length) { const next = []; for (const u of frontier) for (const c of wf.connections.filter((x) => x.to.uid === u)) if (!seen.has(c.from.uid)) { seen.add(c.from.uid); next.push(c.from.uid); before.push(c.from.uid); } frontier = next; }
      const nodes = before.map((u) => { const n = wf.nodes.find((x) => x.uid === u); const r = map[u]; return { uid: u, name: n.name, typeUid: n.typeUid, data: r ? clone(Object.values(r.outputs || {}).find((d) => d != null) ?? null) : null }; });
      return { nodes, variables: (adb.variables || []).filter((v) => v.portalId === portalId).map((v) => ({ name: v.name, secret: v.secret, value: v.secret ? null : clone(v.value) })), functions: [
        { code: '$.getLatestNodeData("Node name").data', description: 'The JSON object a node returned (its latest run).' },
        { code: '$.getNodeData("node-uid").data', description: 'Same, by the node\'s uid. Keeps working if the node is renamed.' },
        { code: '$.getVariable("name")', description: 'A portal variable (Automation > Variables).' },
        { code: '$.input', description: 'The JSON object this node received.' }, { code: '$.now', description: 'The current time as text.' },
        { code: '$.workflow.name', description: 'The name of this workflow.' }, { code: '$.execution.mode', description: '"test" or "live".' } ] };
    }),
    previewExpression: (portalId, wid, draft, nodeUid, text) => call(() => {
      const w = wfOf(portalId, wid); const wf = { id: w.id, name: draft?.name ?? w.name, nodes: draft?.nodes ?? w.nodes, connections: draft?.connections ?? w.connections }; const map = latestMap(portalId, wid);
      const par = parentOf(wf, nodeUid); const pr = par && map[par.from.uid]; const input = pr ? pr.outputs?.[par.from.port] ?? null : null;
      if (!Object.keys(map).length) return { ok: false, noData: true, error: 'Run the workflow once to see results here.' };
      return AutomationEngine.preview(wf, map, input, text, varMap(portalId));
    }),
    /**
     * Something happened in ProjectY (the Store calls this after a task or project change, like the Kafka consumer will).
     * Every PUBLISHED workflow whose trigger is this event (and project filter) starts a LIVE run on its published version.
     */
    publishEvent: async (portalId, { type, aggregateType, aggregateId, payload, actor }) => {
      await ensure(portalId);
      const env = { eventId: uuid(), type, version: 1, occurredAt: new Date().toISOString(), portalId, aggregateType, aggregateId, actor, payload };
      const started = [];
      for (const w of adb.workflows.filter((x) => x.portalId === portalId && x.status === 'active')) {
        const ver = w.versions.find((v) => v.no === w.activeVersion); const t = ver?.snapshot.nodes.find((n) => Cat.isTrigger(n.typeUid)); if (!t || !Cat.moduleOfTrigger(t)) continue;
        const p = { ...Cat.defaults(t.typeUid), ...t.parameters };
        if (p.eventType !== type || (p.projectKey && p.projectKey !== payload.projectKey)) continue;
        started.push(runInto(portalId, { ...ver.snapshot, retention: w.retention }, { mode: 'live', versionNo: ver.no, triggerData: env }));
      }
      return Promise.all(started);
    },
    listVariables: async (portalId) => { await ensure(portalId); return call(() => adb.variables.filter((v) => v.portalId === portalId).sort((x, y) => x.name.localeCompare(y.name)).map(varView)); },
    createVariable: async (portalId, { name, value, secret = false, description = '' }) => { await ensure(portalId); return call(() => {
      name = String(name || '').trim(); if (!VAR_NAME.test(name)) fail('VALIDATION', 'The name may use letters, digits and underscores, and must not start with a digit.');
      if (adb.variables.some((v) => v.portalId === portalId && v.name === name)) fail('CONFLICT', `A variable called "${name}" already exists.`);
      if (value === undefined || value === null || value === '') fail('VALIDATION', 'Enter a value.');
      const v = { id: id('var'), portalId, name, value: clone(value), secret: !!secret, description: String(description || '').trim(), updatedAt: Date.now(), updatedBy: userName() }; adb.variables.push(v); return varView(v); }); },
    /** value omitted = keep the stored one (that is how a secret is edited without being shown). A name cannot change: workflows refer to it. */
    updateVariable: (portalId, vid, { value, secret, description }) => call(() => {
      const v = varOf(portalId, vid); if (value !== undefined) v.value = clone(value); if (secret !== undefined && !(v.secret && !secret)) v.secret = !!secret; // a secret cannot be made visible again
      if (description !== undefined) v.description = String(description).trim(); v.updatedAt = Date.now(); v.updatedBy = userName(); return varView(v); }),
    deleteVariable: (portalId, vid) => call(() => { varOf(portalId, vid); adb.variables = adb.variables.filter((v) => !(v.portalId === portalId && v.id === vid)); return { id: vid }; }),
    newUid: uuid,
    retentionLabel: (rid) => Cat.RETENTION_OPTIONS.find((o) => o.id === rid)?.label ?? rid,
  };
})();
