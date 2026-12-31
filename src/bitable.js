import { randomUUID } from 'node:crypto';

const invalid = message => { throw new Error(`BITABLE: ${message}`); };
const validId = (id, prefix = '') => typeof id === 'string' && id.startsWith(prefix) && /^[A-Za-z0-9]{1,128}$/.test(id);

function targetOf(address) {
  const url = new URL(address);
  const path = /^\/(base|wiki)\/([A-Za-z0-9]{1,128})\/?$/.exec(url.pathname);
  const table = url.searchParams.get('table');
  const view = url.searchParams.get('view');
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.feishu.cn') || url.port || url.username || url.password ||
      !path || !validId(table, 'tbl') || (view !== null && !validId(view, 'vew')) ||
      ['table', 'view'].some(key => url.searchParams.getAll(key).length > 1)) invalid('open a Feishu Base/wiki URL with one table');
  return { origin: url.origin, kind: path[1], node: path[2], table, view };
}

async function request(send, token, signal, path, data) {
  const options = { redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } };
  if (data) Object.assign(options, { method: 'POST', body: JSON.stringify(data) });
  let response, json;
  try {
    response = await send(`https://open.feishu.cn/open-apis/${path}`, options);
    if (response.ok) {
      const chunks = [];
      let bytes = 0;
      for await (const chunk of response.body) {
        bytes += chunk.length;
        if (bytes > 2_000_000) invalid('response too large');
        chunks.push(chunk);
      }
      json = JSON.parse(Buffer.concat(chunks).toString());
    }
  } catch { invalid('API request failed or response too large; check connectivity and page size'); }
  if (!response.ok || json?.code !== 0 || !json.data) invalid(`Feishu HTTP ${response.status}, code ${Number(json?.code)}; check user authorization and permissions`);
  return json.data;
}

function checkRows(rows) {
  if (Buffer.byteLength(JSON.stringify(rows)) > 128000) invalid('batch exceeds 128 KB');
  for (const fields of rows) {
    const entries = Object.entries(fields);
    if (!entries.length || entries.length > 100 || entries.some(([key, value]) => !key.trim() || key.length > 256 ||
        !['string', 'boolean'].includes(typeof value) && !Number.isFinite(value))) invalid('use 1–100 named scalar fields per record');
  }
}

function equalCell(actual, expected) {
  if (actual === expected) return true;
  // batch_get can return a rich-text array for a plain text field.
  return typeof expected === 'string' && Array.isArray(actual) && actual.every(v => v?.type === 'text' && typeof v.text === 'string') &&
    actual.map(v => v.text).join('') === expected;
}

function describeField({ field_id: fieldId, field_name: field, type, ui_type: uiType, is_primary: isPrimary, property }) {
  const safe = {};
  // Avoid returning external data-source configuration or embedded URLs.
  for (const key of ['formula_expression', 'table_id', 'table_name', 'back_field_name', 'back_field_id',
    'multiple', 'formatter', 'date_formatter', 'auto_fill']) {
    const value = property?.[key];
    if (typeof value === 'string') safe[key] = /https?:\/\//i.test(value) ? '[redacted URL]' : value;
    else if (typeof value === 'boolean') safe[key] = value;
  }
  if (Array.isArray(property?.options)) safe.options = property.options.map(({ id, name }) => ({ id, name }));
  return { fieldId, field, type, uiType, isPrimary, property: safe };
}

function searchFilter(filter) {
  if (!['and', 'or'].includes(filter?.conjunction) || !Array.isArray(filter.conditions) ||
      !filter.conditions.length || filter.conditions.length > 50 || Buffer.byteLength(JSON.stringify(filter)) > 128000) invalid('invalid filter');
  const operators = ['is', 'isNot', 'contains', 'doesNotContain', 'isEmpty', 'isNotEmpty',
    'isGreater', 'isGreaterEqual', 'isLess', 'isLessEqual'];
  const conditions = filter.conditions.map(({ field, operator, value = [] }) => {
    const empty = operator === 'isEmpty' || operator === 'isNotEmpty';
    if (typeof field !== 'string' || !field.trim() || field.length > 256 || !operators.includes(operator) ||
        !Array.isArray(value) || value.length > 50 || empty !== (value.length === 0) ||
        value.some(v => typeof v !== 'string' || !v.trim())) invalid('invalid filter condition');
    return { field_name: field, operator, value };
  });
  return { conjunction: filter.conjunction, conditions };
}

function checkIds(ids, rows) {
  if (!Array.isArray(ids) || ids.length !== rows.length || new Set(ids).size !== ids.length ||
      ids.some(id => !validId(id, 'rec'))) invalid('expected one distinct record ID per row');
}

async function readById(api, ids) {
  const result = await api('/records/batch_get', { record_ids: ids });
  const records = new Map();
  if (!Array.isArray(result.records)) invalid('record readback unavailable');
  for (const { record_id: id, fields } of result.records) {
    if (!ids.includes(id) || records.has(id) || !fields || typeof fields !== 'object' || Array.isArray(fields)) invalid('invalid record readback');
    records.set(id, fields);
  }
  return records;
}

async function snapshot(api, ids, rows) {
  const records = await readById(api, ids);
  if (records.size !== ids.length) invalid('update record missing or inaccessible');
  const before = rows.map((row, i) => {
    const fields = records.get(ids[i]);
    return Object.fromEntries(Object.keys(row).map(key => [key, Object.hasOwn(fields, key) ? fields[key] : null]));
  });
  if (Buffer.byteLength(JSON.stringify(before)) > 128000) invalid('old values exceed 128 KB; reduce batch size');
  return before;
}

async function verify(api, ids, rows) {
  checkIds(ids, rows);
  const records = await readById(api, ids);
  const differences = [];
  ids.forEach((id, i) => {
    const fields = records.get(id);
    const mismatch = Object.keys(rows[i]).filter(key => !fields || !Object.hasOwn(fields, key) || !equalCell(fields[key], rows[i][key]));
    if (mismatch.length) differences.push({ recordId: id, fields: mismatch });
  });
  return { status: differences.length ? 'mismatch' : 'verified', recordIds: ids, differences };
}

async function dispatch(api, plan, previewId) {
  const { rows, recordIds } = plan;
  let ids = recordIds;
  let acknowledged;
  let partial = false;
  try {
    const endpoint = recordIds ? '/records/batch_update' : `/records/batch_create?client_token=${previewId}`;
    const records = rows.map((fields, i) => recordIds ? { record_id: ids[i], fields } : { fields });
    const result = await api(endpoint, { records });
    acknowledged = result.records.map(record => record.record_id);
    ids ??= acknowledged;
    partial = !!recordIds && (acknowledged.length !== ids.length || !ids.every(id => acknowledged.includes(id)));
    const readback = await verify(api, ids, rows);
    if (partial) {
      return { ...readback, status: 'partial', readbackStatus: readback.status, acknowledged, actionSent: true,
        note: 'Incomplete update acknowledgment. Do not replay; inspect each record.' };
    }
    return readback;
  } catch {
    return { status: partial ? 'partial' : acknowledged ? 'unverified' : 'unknown', recordIds: ids, acknowledged, actionSent: true,
      note: 'Do not replay. Inspect records before any further write.' };
  }
}

export function createBitable(bridge, { send = fetch, env = process.env } = {}) {
  const plans = new Map();
  const updating = new Set();
  return async (args, { agent, signal }) => {
    const { tabId, op, records, previewId } = args;
    const token = env.DSH_CHROME_USE_FEISHU_USER_ACCESS_TOKEN;
    if (!token) invalid('configure DSH_CHROME_USE_FEISHU_USER_ACCESS_TOKEN on the host, never in chat');
    if (!agent?.id) invalid('agent identity required');
    if (records) checkRows(records);
    if (op === 'preview' && args.recordIds !== undefined) checkIds(args.recordIds, records);
    for (const [id, plan] of plans) if (plan.expires <= Date.now()) plans.delete(id);
    const target = async () => targetOf((await bridge.call('bitable_target', { tabId }, agent.id, signal)).url);
    const current = await target();
    const binding = JSON.stringify([agent.id, tabId, current]);
    const plan = op === 'apply' ? plans.get(previewId) : undefined;
    if (op === 'apply' && plan?.binding !== binding) invalid('missing, expired, consumed or wrong-target preview');
    const call = (path, body) => request(send, token, signal, path, body);
    let app = current.node;
    if (current.kind === 'wiki') {
      const { node } = await call(`wiki/v2/spaces/get_node?token=${app}`);
      if (node?.obj_type !== 'bitable' || !validId(node.obj_token)) invalid('wiki node is not a Base');
      app = node.obj_token;
    }
    const api = (suffix, body) => call(`bitable/v1/apps/${app}/tables/${current.table}${suffix}`, body);
    if (op === 'read') {
      const params = new URLSearchParams({ page_size: args.limit ?? 20 });
      if (args.pageToken) params.set('page_token', args.pageToken);
      // Feishu ignores view_id with explicit filters; never imply a view intersection.
      const filtered = args.filter !== undefined;
      if (filtered) params.set('user_id_type', 'open_id');
      const body = filtered ? { filter: searchFilter(args.filter) } : current.view ? { view_id: current.view } : {};
      const data = await api(`/records/search?${params}`, body);
      if (!Array.isArray(data.items) || (data.has_more && !data.page_token)) invalid('incomplete record page');
      return { scope: current.view && !filtered ? 'view' : 'table', records: data.items, hasMore: !!data.has_more, pageToken: data.page_token };
    }
    if (op === 'verify') return verify(api, args.recordIds, records);
    const fields = new Map();
    let page = '';
    for (let i = 0; i < 10; i++) {
      const data = await api(`/fields?page_size=100${page}`);
      if (!Array.isArray(data.items)) invalid('invalid field metadata');
      for (const f of data.items) {
        if (!f?.field_name || fields.has(f.field_name)) invalid('invalid or duplicate field metadata');
        fields.set(f.field_name, f);
      }
      if (!data.has_more) break;
      if (!data.page_token || i === 9) invalid('incomplete field metadata');
      page = `&page_token=${encodeURIComponent(data.page_token)}`;
    }
    if (op === 'fields') {
      return { tableId: current.table, fields: [...fields.values()].map(describeField) };
    }
    if (op === 'locate') {
      const field = fields.get(args.field);
      if (!field || !validId(args.recordId, 'rec')) invalid('unknown field or invalid record ID');
      const result = await api('/records/batch_get', { record_ids: [args.recordId], with_shared_url: true });
      const record = result.records?.[0];
      if (record?.record_id !== args.recordId || !record.fields) invalid('record not found');
      return { tableId: current.table, recordId: args.recordId, fieldId: field.field_id, field: args.field, recordUrl: record.record_url,
        value: Object.hasOwn(record.fields, args.field) ? record.fields[args.field] : null };
    }
    const columns = new Map();
    for (const row of plan?.rows ?? records) for (const [key, value] of Object.entries(row)) {
      const field = fields.get(key);
      const expected = { 1: 'string', 2: 'number', 3: 'string', 5: 'number', 7: 'boolean' }[field?.type];
      if (!validId(field?.field_id, 'fld') || typeof value !== expected ||
          (field.type === 5 && !Number.isSafeInteger(value)) ||
          (field.type === 3 && !field.property?.options?.some(o => o.name === value))) invalid('unknown field, unsupported type or invalid value');
      columns.set(key, [field.field_id, field.type, field.type === 3 ? field.property.options : null]);
    }
    const schema = JSON.stringify([...columns]);
    if (op === 'apply') {
      if (schema !== plan.schema || app !== plan.app) invalid('preview changed or expired');
      const { keys } = plan;
      if (keys.some(key => updating.has(key))) invalid('update already in progress; inspect records');
      keys.forEach(key => updating.add(key));
      try {
        if (plan.recordIds) {
          const latest = await snapshot(api, plan.recordIds, plan.rows);
          if (JSON.stringify(latest) !== JSON.stringify(plan.before)) {
            plans.delete(previewId);
            invalid('old values changed; preview again');
          }
        }
        if (JSON.stringify([agent.id, tabId, await target()]) !== binding ||
            plans.get(previewId) !== plan || plan.expires <= Date.now()) invalid('preview changed or expired');
        signal.throwIfAborted();
        plans.delete(previewId);
        // A second approved snapshot must not replay a write whose outcome is uncertain.
        for (const [id, other] of plans) if (other.keys.some(key => keys.includes(key))) plans.delete(id);
        return await dispatch(api, plan, previewId);
      } finally {
        keys.forEach(key => updating.delete(key));
      }
    }
    const recordIds = args.recordIds;
    const keys = recordIds?.map(id => `${app}/${current.table}/${id}`) ?? [];
    const before = recordIds ? await snapshot(api, recordIds, records) : undefined;
    if (keys.some(key => updating.has(key))) invalid('update already in progress; inspect records');
    if (plans.size >= 32) invalid('too many active previews');
    const id = randomUUID();
    const expires = Date.now() + 60000;
    plans.set(id, { binding, app, schema, keys, ...structuredClone({ rows: records, recordIds, before }), expires });
    const timer = setTimeout(() => plans.delete(id), 60000);
    timer.unref();
    return { status: 'preview', previewId: id, expires, tableId: current.table, count: records.length, records,
      operation: recordIds ? 'update' : 'append', recordIds, before,
      note: recordIds ? 'Update the listed records in the underlying table. Review old and new values and obtain explicit approval before apply.' :
        'Append to the underlying table, not just the view. Check for duplicates and obtain explicit approval before apply.' };
  };
}
