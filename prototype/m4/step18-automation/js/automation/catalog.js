/*
 * MOCK OF THE AUTOMATION SERVICE: the node catalog.
 * This is the ONLY place that knows what nodes exist and which fields they have. The screens (js/views/automation.js)
 * never mention a node by name: they draw whatever `AutomationApi.nodeTypes()` returns, exactly as they will from
 * GET /api/automation/node-types. Adding a node means adding it here (later: in NestJS), not in the UI.
 *
 * Field types the UI knows how to draw (the fixed vocabulary):
 *   string number boolean options json code keyValueList conditions readonly notice
 * Field options: required, default, placeholder, description, options[{value,label}], expressionAllowed,
 *   displayOptions.show { otherField: [values] }, typeOptions { rows, language, min, max, operators... }, validation.
 */
const AutomationCatalog = (() => {
  const GROUPS = [
    { id: 'trigger', label: 'Triggers', description: 'Start the workflow. Every workflow has exactly one.', color: '#B45309' },
    // one group per ProjectY module: its event trigger lives here (later its action nodes too)
    { id: 'tasks', label: 'Tasks', description: 'Start when something happens to a task.', color: '#0F766E', module: 'tasks' },
    { id: 'projects', label: 'Projects', description: 'Start when something happens to a project.', color: '#4F46E5', module: 'projects' },
    { id: 'members', label: 'Users', description: 'Start when something happens to a person in the portal.', color: '#BE185D', module: 'members' },
    { id: 'flow', label: 'Flow', description: 'Decide which path the data takes.', color: '#7C3AED' },
    { id: 'code', label: 'Transform', description: 'Reshape the data with your own code.', color: '#0E7490' },
    { id: 'network', label: 'Network', description: 'Talk to other systems.', color: '#2A5BD7' },
  ];

  /** ProjectY modules that can own an execution. A run belongs to the module of its TRIGGER node (only triggers decide this). */
  const MODULES = [{ id: 'projects', label: 'Projects' }, { id: 'tasks', label: 'Tasks' }, { id: 'members', label: 'Users' }];
  const EVENT_TYPES = [['TaskCreated', 'tasks'], ['TaskUpdated', 'tasks'], ['TaskStatusChanged', 'tasks'], ['TaskClosed', 'tasks'], ['TaskCommentAdded', 'tasks'], ['ProjectCreated', 'projects'], ['ProjectStatusChanged', 'projects'], ['UserActivated', 'members']];
  const envelope = (type, aggregateType, aggregateId, payload) => ({
    eventId: '0193c1f2-7a4e-7b1d-9d52-4f6a1c0e9b11', type, version: 1, occurredAt: '2026-12-06T09:15:42Z', portalId: '01a247aa-f508-712a-8405-e9d56c1805b1',
    aggregateType, aggregateId, actor: { userId: '01a1f0c4-33aa-7c10-b2d4-0e2f1d9a7c55', name: 'Priya Nair' }, payload,
  });
  const EVENT_SAMPLES = {
    TaskCreated: envelope('TaskCreated', 'Task', 'tsk_8841', { projectKey: 'WEB', taskKey: 'WEB-T41', listId: 'lst_general', parentId: null, statusId: 'st_open' }),
    TaskUpdated: envelope('TaskUpdated', 'Task', 'tsk_8841', { projectKey: 'WEB', taskKey: 'WEB-T41', changes: ['priority', 'customValues.severity'] }),
    TaskStatusChanged: envelope('TaskStatusChanged', 'Task', 'tsk_8841', { projectKey: 'WEB', taskKey: 'WEB-T41', fromStatusId: 'st_open', toStatusId: 'st_progress' }),
    TaskClosed: envelope('TaskClosed', 'Task', 'tsk_8841', { projectKey: 'WEB', taskKey: 'WEB-T41' }),
    TaskCommentAdded: envelope('TaskCommentAdded', 'Task', 'tsk_8841', { projectKey: 'WEB', taskKey: 'WEB-T41', commentId: 'cmt_302' }),
    ProjectCreated: envelope('ProjectCreated', 'Project', 'prj_204', { projectKey: 'WEB' }),
    ProjectStatusChanged: envelope('ProjectStatusChanged', 'Project', 'prj_204', { projectKey: 'WEB', fromStatus: 'Active', toStatus: 'On Hold' }),
    UserActivated: envelope('UserActivated', 'Member', 'usr_77', { profileKey: 'EMPLOYEE' }),
  };

  const OPERATORS = {
    string: [['equals', 'is equal to'], ['notEquals', 'is not equal to'], ['contains', 'contains'], ['notContains', 'does not contain'], ['startsWith', 'starts with'], ['endsWith', 'ends with'], ['regex', 'matches regex'], ['isEmpty', 'is empty', true], ['isNotEmpty', 'is not empty', true]],
    number: [['equals', 'is equal to'], ['notEquals', 'is not equal to'], ['gt', 'is greater than'], ['gte', 'is greater than or equal to'], ['lt', 'is less than'], ['lte', 'is less than or equal to']],
    boolean: [['isTrue', 'is true', true], ['isFalse', 'is false', true]],
    date: [['before', 'is before'], ['after', 'is after']],
    any: [['exists', 'exists', true], ['notExists', 'does not exist', true]],
  };

  const svg = (d) => ({ svg: d }); // the icon "asset" the backend serves: inner SVG of a 24x24 viewBox
  const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((d) => ({ value: d.toLowerCase(), label: d }));
  const opt = (arr) => arr.map((v) => (typeof v === 'string' ? { value: v, label: v } : { value: v[0], label: v[1] }));
  const show = (o) => ({ show: o });

  /** A ProjectY event trigger belongs to one module, and the module comes from the node, not from the event. */
  const pick = (obj, keys) => Object.fromEntries(keys.map((k) => [k, obj[k]]));
  const eventNode = ({ module, typeUid, displayName, description, events, icon, projectKey }) => ({
    typeUid, typeVersion: 1, kind: 'trigger', displayName, group: module, module, icon: svg(icon), description: `${description} Its runs are also listed in the ${MODULES.find((m) => m.id === module).label} module.`,
    inputs: [], outputs: [{ id: 'main', label: '' }], supportsSettings: false,
    testData: { description: 'A sample event of the chosen type.', valueBy: 'eventType', values: pick(EVENT_SAMPLES, events) },
    properties: [
      { name: 'eventType', displayName: 'Event', type: 'options', default: events[0], required: true, options: events.map((e) => ({ value: e, label: e, module })) },
      ...(projectKey ? [{ name: 'projectKey', displayName: 'Only for project key (optional)', type: 'string', placeholder: 'WEB', description: 'Leave empty to react to every project.' }] : []),
      { name: 'notice', displayName: '', type: 'notice', description: 'Events carry ids and keys only. To use more details (like the priority), add an HTTP Request node after this one.' },
    ],
  });
  const EVENT_NODES = [
    eventNode({ module: 'tasks', typeUid: 'projecty.trigger.task', displayName: 'Task Event', description: 'Start the workflow when a task is created, changed, closed or commented on.', events: ['TaskCreated', 'TaskUpdated', 'TaskStatusChanged', 'TaskClosed', 'TaskCommentAdded'], projectKey: true,
      icon: '<path d="m9 11 3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>' }),
    eventNode({ module: 'projects', typeUid: 'projecty.trigger.project', displayName: 'Project Event', description: 'Start the workflow when a project is created or changes status.', events: ['ProjectCreated', 'ProjectStatusChanged'], projectKey: true,
      icon: '<path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.7-.9L9.6 3.9A2 2 0 0 0 7.9 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"/>' }),
    eventNode({ module: 'members', typeUid: 'projecty.trigger.member', displayName: 'User Event', description: 'Start the workflow when a person joins the portal.', events: ['UserActivated'],
      icon: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>' }),
  ];

  const NODE_TYPES = [
    {
      typeUid: 'projecty.trigger.manual', typeVersion: 1, displayName: 'Manual Trigger', group: 'trigger', kind: 'trigger', icon: svg('<path d="M9 11V5a2 2 0 0 1 4 0v6"/><path d="M13 9a2 2 0 0 1 4 0v3"/><path d="M17 11a2 2 0 0 1 4 0v4a7 7 0 0 1-7 7h-2a7 7 0 0 1-5-2l-4-5a2 2 0 0 1 3-3l2 2V9a2 2 0 0 1 4 0"/>'),
      description: 'Start the workflow by pressing Execute. Handy while building.', inputs: [], outputs: [{ id: 'main', label: '' }], supportsSettings: false,
      properties: [
        { name: 'payload', displayName: 'Data to start with', type: 'json', default: '{\n  "example": "value"\n}', description: 'This JSON object is what the trigger returns.', typeOptions: { rows: 5 }, expressionAllowed: false },
      ],
    },
    {
      typeUid: 'projecty.trigger.webhook', typeVersion: 1, displayName: 'Webhook', group: 'trigger', kind: 'trigger', icon: svg('<path d="M18 16.98h-5.99c-1.1 0-1.95.94-2.48 1.9A4 4 0 0 1 2 17c.01-.7.2-1.4.57-2"/><path d="m6 17 3.13-5.78c.53-.97.43-2.22-.26-3.07A4 4 0 0 1 17 6.5"/><path d="m12 6 3.13 5.73C15.66 12.7 16.9 13 18 13a4 4 0 0 1 0 8"/>'),
      description: 'Start the workflow when another system calls a web address.', inputs: [], outputs: [{ id: 'main', label: '' }], supportsSettings: false,
      testData: { description: 'A sample request, used by "Send sample request" while testing.', value: { method: 'POST', headers: { 'content-type': 'application/json' }, query: {}, body: { orderId: 'A-1042', total: 249.5, currency: 'USD' } } },
      properties: [
        { name: 'testUrl', displayName: 'Test URL', type: 'readonly', description: 'Works only while you are listening for a test event in the editor. Runs are stored as test executions.' },
        { name: 'liveUrl', displayName: 'Live URL', type: 'readonly', description: 'Works after you publish the workflow. Runs are stored as live executions.' },
        { name: 'method', displayName: 'HTTP method', type: 'options', default: 'POST', options: opt(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) },
        { name: 'authentication', displayName: 'Authentication', type: 'options', default: 'none', options: opt([['none', 'None'], ['header', 'Header secret']]) },
        { name: 'headerName', displayName: 'Header name', type: 'string', default: 'X-Webhook-Secret', required: true, displayOptions: show({ authentication: ['header'] }) },
        { name: 'headerValue', displayName: 'Header value', type: 'string', required: true, typeOptions: { secret: true }, displayOptions: show({ authentication: ['header'] }) },
      ],
    },
    {
      typeUid: 'projecty.trigger.schedule', typeVersion: 1, displayName: 'Schedule', group: 'trigger', kind: 'trigger', icon: svg('<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>'),
      description: 'Start the workflow at fixed times.', inputs: [], outputs: [{ id: 'main', label: '' }], supportsSettings: false,
      properties: [
        { name: 'mode', displayName: 'Run', type: 'options', default: 'everyDay', options: opt([['everyMinutes', 'Every few minutes'], ['everyHour', 'Every hour'], ['everyDay', 'Every day'], ['everyWeek', 'Every week'], ['cron', 'Cron expression']]) },
        { name: 'minutes', displayName: 'Every how many minutes', type: 'number', default: 15, required: true, typeOptions: { min: 1, max: 59 }, displayOptions: show({ mode: ['everyMinutes'] }) },
        { name: 'weekday', displayName: 'On', type: 'options', default: 'monday', options: WEEKDAYS, displayOptions: show({ mode: ['everyWeek'] }) },
        { name: 'time', displayName: 'At (HH:mm)', type: 'string', default: '09:00', required: true, placeholder: '09:00', validation: { pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', message: 'Use the 24-hour form HH:mm.' }, displayOptions: show({ mode: ['everyDay', 'everyWeek'] }) },
        { name: 'cron', displayName: 'Cron expression', type: 'string', default: '0 9 * * 1-5', required: true, placeholder: '0 9 * * 1-5', description: 'Minute hour day month weekday.', displayOptions: show({ mode: ['cron'] }) },
        { name: 'timezone', displayName: 'Time zone', type: 'options', default: 'Asia/Kolkata', options: opt(['Asia/Kolkata', 'UTC', 'Europe/London', 'America/New_York', 'America/Los_Angeles']) },
      ],
    },
    ...EVENT_NODES,
    {
      typeUid: 'projecty.flow.if', typeVersion: 1, kind: 'node', displayName: 'If / Else', group: 'flow', icon: svg('<path d="M6 3v12"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>'),
      description: 'Send the data down a "true" or a "false" path.', inputs: [{ id: 'main', label: '' }], outputs: [{ id: 'true', label: 'true' }, { id: 'false', label: 'false' }], supportsSettings: true,
      properties: [
        { name: 'conditions', displayName: 'Conditions', type: 'conditions', default: { combinator: 'AND', rules: [{ left: '', type: 'string', op: 'equals', right: '' }] }, required: true, expressionAllowed: true, typeOptions: { operators: OPERATORS } },
      ],
    },
    {
      typeUid: 'projecty.code.js', typeVersion: 1, kind: 'node', displayName: 'Code', group: 'code', icon: svg('<path d="m16 18 6-6-6-6"/><path d="m8 6-6 6 6 6"/>'),
      description: 'Run JavaScript on the data of the previous node and return a JSON object.', inputs: [{ id: 'main', label: '' }], outputs: [{ id: 'main', label: '' }], supportsSettings: true,
      properties: [
        { name: 'code', displayName: 'JavaScript', type: 'code', required: true, typeOptions: { language: 'javascript', rows: 14 },
          default: '// "input" is the JSON object from the previous node.\n// Read any earlier node inside {{ }}: {{ $.getLatestNodeData("Node name").data }}\n// Return a JSON object: it becomes this node\'s data.\nreturn { ...input, processedAt: new Date().toISOString() };',
          description: 'Runs in an isolated sandbox: no network, no require, 5 second limit. console.log output is saved with the run.' },
      ],
    },
    {
      typeUid: 'projecty.network.http', typeVersion: 1, kind: 'node', displayName: 'HTTP Request', group: 'network', icon: svg('<circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>'),
      description: 'Call another system with GET, POST, PUT, PATCH, DELETE and more. Returns statusCode, headers and data.', inputs: [{ id: 'main', label: '' }], outputs: [{ id: 'main', label: '' }], supportsSettings: true,
      properties: [
        { name: 'method', displayName: 'Method', type: 'options', default: 'GET', required: true, options: opt(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']) },
        { name: 'url', displayName: 'URL', type: 'string', required: true, expressionAllowed: true, placeholder: 'https://api.example.com/users', validation: { pattern: '^(https?://|\\{\\{)', message: 'Start with http:// or https://, or use an expression.' } },
        { name: 'query', displayName: 'Query parameters', type: 'keyValueList', expressionAllowed: true, default: [] },
        { name: 'headers', displayName: 'Headers', type: 'keyValueList', expressionAllowed: true, default: [] },
        { name: 'bodyType', displayName: 'Body', type: 'options', default: 'json', options: opt([['none', 'None'], ['json', 'JSON'], ['form', 'Form fields'], ['raw', 'Raw text']]), displayOptions: show({ method: ['POST', 'PUT', 'PATCH', 'DELETE'] }) },
        { name: 'body', displayName: 'JSON body', type: 'json', expressionAllowed: true, default: '{\n  \n}', typeOptions: { rows: 6 }, displayOptions: show({ method: ['POST', 'PUT', 'PATCH', 'DELETE'], bodyType: ['json'] }) },
        { name: 'formFields', displayName: 'Form fields', type: 'keyValueList', expressionAllowed: true, default: [], displayOptions: show({ method: ['POST', 'PUT', 'PATCH', 'DELETE'], bodyType: ['form'] }) },
        { name: 'rawBody', displayName: 'Raw body', type: 'string', expressionAllowed: true, typeOptions: { rows: 4 }, displayOptions: show({ method: ['POST', 'PUT', 'PATCH', 'DELETE'], bodyType: ['raw'] }) },
        { name: 'failOnError', displayName: 'Fail on 4xx / 5xx', type: 'boolean', default: true, description: 'When off, an error status is returned as data instead of stopping the run.' },
        { name: 'timeoutMs', displayName: 'Timeout (ms)', type: 'number', default: 30000, typeOptions: { min: 1, max: 120000 } },
        { name: 'notice', displayName: '', type: 'notice', description: 'Saved logins (credentials) arrive later. For now add an Authorization header above. Requests to private or internal addresses are blocked.' },
      ],
    },
  ];

  /** Settings every node can have (served once; nodes with supportsSettings use them). */
  const NODE_SETTINGS = [
    { name: 'disabled', displayName: 'Disable this node', type: 'boolean', default: false, description: 'The data passes straight through without running it.' },
    { name: 'retryOnFail', displayName: 'Retry on failure', type: 'boolean', default: false },
    { name: 'maxTries', displayName: 'Max tries', type: 'number', default: 3, typeOptions: { min: 2, max: 5 }, displayOptions: show({ retryOnFail: [true] }) },
    { name: 'waitBetweenTries', displayName: 'Wait between tries (ms)', type: 'number', default: 1000, typeOptions: { min: 0, max: 60000 }, displayOptions: show({ retryOnFail: [true] }) },
    { name: 'onError', displayName: 'On error', type: 'options', default: 'stop', options: opt([['stop', 'Stop the workflow'], ['continue', 'Continue with the error as data']]) },
    { name: 'notes', displayName: 'Notes', type: 'string', typeOptions: { rows: 3 }, description: 'Only for people reading the workflow.' },
  ];

  const RETENTION_OPTIONS = [
    { id: '1d', label: '1 day', ms: 86400000 }, { id: '7d', label: '7 days', ms: 7 * 86400000 }, { id: '30d', label: '30 days', ms: 30 * 86400000 },
    { id: '90d', label: '90 days', ms: 90 * 86400000 }, { id: '1y', label: '1 year', ms: 365 * 86400000 }, { id: 'forever', label: 'Keep forever', ms: null },
  ];
  const RETENTION_DEFAULT = { test: '7d', live: '30d' };

  const hash = () => 'cat-' + NODE_TYPES.length + '-' + NODE_TYPES.reduce((n, t) => n + t.properties.length, 0);
  const byUid = (uid) => NODE_TYPES.find((t) => t.typeUid === uid);
  const clone = (v) => JSON.parse(JSON.stringify(v));

  return {
    /** GET /api/automation/node-types */
    response: () => clone({ hash: hash(), groups: GROUPS, modules: MODULES, nodeSettings: NODE_SETTINGS, retention: { options: RETENTION_OPTIONS, defaults: RETENTION_DEFAULT }, nodeTypes: NODE_TYPES }),
    byUid, GROUPS, MODULES, NODE_SETTINGS, RETENTION_OPTIONS, RETENTION_DEFAULT, OPERATORS, EVENT_SAMPLES,
    isTrigger: (typeUid) => byUid(typeUid)?.kind === 'trigger',
    /** Which module owns a run of this trigger node: the module of the node type (null for Webhook, Schedule, Manual). */
    moduleOfTrigger: (node) => byUid(node.typeUid)?.module ?? null,
    defaults(typeUid, settings = false) {
      const t = byUid(typeUid); if (!t) return {};
      const out = {};
      for (const p of settings ? NODE_SETTINGS : t.properties) if (p.default !== undefined) out[p.name] = clone(p.default);
      return out;
    },
    /** A field is shown when every key of displayOptions.show matches (generic rule, same one the UI applies). */
    visible(prop, values) {
      const s = prop.displayOptions?.show; if (!s) return true;
      return Object.entries(s).every(([k, allowed]) => allowed.includes(values[k]));
    },
  };
})();
if (typeof module !== 'undefined') module.exports = AutomationCatalog;
