/*
 * The list query contract, shared by the mock API (js/store.js applies it) and the screens (js/views/listview.js builds it).
 * The real services will implement exactly this, so every list is filtered, searched, sorted and paged on the SERVER:
 *
 *   query    = { q, match: 'ALL'|'ANY', rules: [{ field, op, value }], sort: { field, dir: 'asc'|'desc' } | null,
 *                groupBy, show: { subtasks, archivedLists, closed }, fields: [custom field apiNames wanted back], page: { size = 50, cursor } }
 *   response = { items, total, nextCursor, groups: [{ id, count }] (when groupBy is set), ...what the list already got }
 *
 * A rule is { field, op, value }. `field` is a default field of the module ("status", "dueDate") or a custom field's apiName ("cf_..."),
 * `op` is one of the operators of that field's type (OPS below), `value` depends on the operator (see needsValue). A rule without a value
 * where one is needed is ignored, so a half-built rule never empties the list. Dates may be tokens: "@today", "@today+7", "@today-3".
 * People may be "@me". The field catalogue (id, label, type, options, sortable) comes from Store.listFields.
 *
 * Field types:  TEXT  NUMBER  DATE  SELECT (one of a list)  MULTI (several of a list)  USER (one person)  BOOL
 */
const ListQuery = (() => {
  const PAGE_SIZE = 50;

  /** Custom field types (store.js FIELD_TYPES) to query types. */
  const TYPE_OF_CUSTOM = { TEXT: 'TEXT', LONG_TEXT: 'TEXT', NUMBER: 'NUMBER', DECIMAL: 'NUMBER', DATE: 'DATE', CHECKBOX: 'BOOL', PICKLIST: 'SELECT', MULTI_PICKLIST: 'MULTI', USER: 'USER' };

  const OP_LABEL = {
    contains: 'contains', not_contains: 'does not contain', is: 'is', is_not: 'is not', starts_with: 'starts with', empty: 'is empty', not_empty: 'is not empty',
    eq: '=', ne: '≠', gt: '>', gte: '≥', lt: '<', lte: '≤', between: 'is between',
    before: 'is before', after: 'is after',
    in: 'is any of', not_in: 'is none of', has_any: 'has any of', has_all: 'has all of', has_none: 'has none of',
    is_true: 'is checked', is_false: 'is not checked',
  };
  const OPS = {
    TEXT: ['contains', 'not_contains', 'is', 'is_not', 'starts_with', 'empty', 'not_empty'],
    NUMBER: ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'between', 'empty', 'not_empty'],
    DATE: ['is', 'before', 'after', 'between', 'empty', 'not_empty'],
    SELECT: ['in', 'not_in', 'empty', 'not_empty'],
    MULTI: ['has_any', 'has_all', 'has_none', 'empty', 'not_empty'],
    USER: ['in', 'not_in', 'empty', 'not_empty'],
    BOOL: ['is_true', 'is_false'],
  };
  const NO_VALUE = new Set(['empty', 'not_empty', 'is_true', 'is_false']);
  const needsValue = (op) => !NO_VALUE.has(op);
  const defaultOp = (type) => OPS[type][0];

  const pad = (n) => String(n).padStart(2, '0');
  const isoOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00`); d.setDate(d.getDate() + n); return isoOf(d); };
  /** "@today", "@today+7" or a plain yyyy-mm-dd. */
  function resolveDate(v, today = isoOf(new Date())) {
    const m = /^@today(?:([+-])(\d+))?$/.exec(String(v ?? '').trim());
    if (!m) return String(v ?? '');
    return m[1] ? addDays(today, (m[1] === '-' ? -1 : 1) * Number(m[2])) : today;
  }
  const lc = (v) => String(v ?? '').toLowerCase();
  const isEmptyVal = (v) => v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length);
  const asList = (v) => (Array.isArray(v) ? v : isEmptyVal(v) ? [] : [v]);

  /** Does one value satisfy one rule? `type` is the field's query type; env = { today, meId }. */
  function matchRule(raw, rule, type, env = {}) {
    const { op } = rule;
    if (op === 'empty') return isEmptyVal(raw);
    if (op === 'not_empty') return !isEmptyVal(raw);
    if (op === 'is_true') return raw === true;
    if (op === 'is_false') return raw !== true;
    const v = rule.value;
    const who = (x) => (x === '@me' ? env.meId : x);
    switch (type) {
      case 'TEXT': {
        const a = lc(raw), b = lc(v);
        if (op === 'contains') return a.includes(b);
        if (op === 'not_contains') return !a.includes(b);
        if (op === 'is') return a === b;
        if (op === 'is_not') return a !== b;
        if (op === 'starts_with') return a.startsWith(b);
        return true;
      }
      case 'NUMBER': {
        if (isEmptyVal(raw)) return false;
        const n = Number(raw);
        if (op === 'between') return n >= Number(v?.from) && n <= Number(v?.to);
        const x = Number(v);
        return { eq: n === x, ne: n !== x, gt: n > x, gte: n >= x, lt: n < x, lte: n <= x }[op] ?? true;
      }
      case 'DATE': {
        if (isEmptyVal(raw)) return false;
        const d = String(raw).slice(0, 10);
        if (op === 'between') return d >= resolveDate(v?.from, env.today) && d <= resolveDate(v?.to, env.today);
        const x = resolveDate(v, env.today);
        return { is: d === x, before: d < x, after: d > x }[op] ?? true;
      }
      case 'SELECT': case 'USER': {
        const set = asList(v).map(who);
        return op === 'not_in' ? !set.includes(raw) : set.includes(raw);
      }
      case 'MULTI': {
        const have = asList(raw), want = asList(v).map(who);
        if (op === 'has_all') return want.every((x) => have.includes(x));
        if (op === 'has_none') return !want.some((x) => have.includes(x));
        return want.some((x) => have.includes(x));
      }
      default: return true;
    }
  }
  /** A rule that cannot be applied yet (its value is missing) is skipped. */
  function usable(rule) {
    if (!rule?.field || !rule.op) return false;
    if (!needsValue(rule.op)) return true;
    const v = rule.value;
    if (rule.op === 'between') return !isEmptyVal(v?.from) && !isEmptyVal(v?.to);
    return !isEmptyVal(v);
  }
  /** Rows that match the rules, All (AND) or Any (OR). typeOf(field) -> type, valueOf(row, field) -> raw value. */
  function filterRows(rows, query, typeOf, valueOf, env) {
    const rules = (query.rules || []).filter(usable);
    if (!rules.length) return rows;
    const any = query.match === 'ANY';
    return rows.filter((row) => {
      const hits = rules.map((r) => matchRule(valueOf(row, r.field), r, typeOf(r.field), env));
      return any ? hits.some(Boolean) : hits.every(Boolean);
    });
  }
  /** Orders by the field (empty last, either direction). */
  function sortRows(rows, sort, typeOf, valueOf, tie) {
    if (!sort?.field) return tie ? [...rows].sort(tie) : rows;
    const dir = sort.dir === 'desc' ? -1 : 1, type = typeOf(sort.field);
    const key = (row) => { const v = valueOf(row, sort.field); return Array.isArray(v) ? v[0] : v; };
    return [...rows].sort((a, b) => {
      const x = key(a), y = key(b), ex = isEmptyVal(x), ey = isEmptyVal(y);
      if (ex || ey) return ex && ey ? (tie ? tie(a, b) : 0) : ex ? 1 : -1; // empty is last in both directions
      const c = type === 'NUMBER' ? Number(x) - Number(y) : String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: 'base' });
      return c ? c * dir : (tie ? tie(a, b) : 0);
    });
  }

  /* ---------- paging: the cursor is opaque to the screens ---------- */
  const encodeCursor = (offset) => btoa(JSON.stringify({ o: offset }));
  const decodeCursor = (c) => { try { return Math.max(0, JSON.parse(atob(c)).o | 0); } catch (e) { return 0; } };
  function page(items, p = {}) {
    const size = Math.max(1, Math.min(200, p.size || PAGE_SIZE)), from = p.cursor ? decodeCursor(p.cursor) : 0;
    const slice = items.slice(from, from + size);
    return { items: slice, total: items.length, nextCursor: from + size < items.length ? encodeCursor(from + size) : null };
  }

  /** A short text for a chip: "Status is any of To do, Done". `labelOf(field)` and `valueText(field, value)` are supplied by the screen. */
  function ruleText(rule, labelOf, valueText) {
    const t = `${labelOf(rule.field)} ${OP_LABEL[rule.op] || rule.op}`;
    if (!needsValue(rule.op)) return t;
    return `${t} ${valueText(rule.field, rule.value)}`;
  }

  /** The empty working copy of a list's settings. */
  const blankConfig = (columns = []) => ({ match: 'ALL', rules: [], sort: null, columns, groupBy: null, mode: 'list', show: {} });
  const sameConfig = (a, b) => JSON.stringify(norm(a)) === JSON.stringify(norm(b));
  const norm = (c) => ({ match: c?.match || 'ALL', rules: (c?.rules || []).filter(usable).map(({ field, op, value }) => ({ field, op, value: needsValue(op) ? value : null })), sort: c?.sort || null, columns: c?.columns || [], groupBy: c?.groupBy || null, mode: c?.mode || 'list', show: c?.show || {} });

  return { PAGE_SIZE, TYPE_OF_CUSTOM, OPS, OP_LABEL, needsValue, defaultOp, usable, matchRule, filterRows, sortRows, page, encodeCursor, decodeCursor, resolveDate, addDays, isoOf, ruleText, blankConfig, sameConfig, isEmptyVal };
})();
