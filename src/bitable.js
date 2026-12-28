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

async function verify(api, ids, rows) {
  if (ids.length !== rows.length || new Set(ids).size !== ids.length || ids.some(id => !validId(id, 'rec'))) invalid('expected one distinct record ID per row');
  const result = await api('/records/batch_get', { record_ids: ids });
  if (!Array.isArray(result.records)) invalid('record readback unavailable');
  const records = new Map(result.records.map(r => [r.record_id, r.fields]));
  const differences = [];
  ids.forEach((id, i) => {
    const fields = records.get(id);
    const mismatch = Object.keys(rows[i]).filter(key => !fields || !Object.hasOwn(fields, key) || !equalCell(fields[key], rows[i][key]));
    if (mismatch.length) differences.push({ recordId: id, fields: mismatch });
  });
  return { status: differences.length ? 'mismatch' : 'verified', recordIds: ids, differences };
}

export function createBitable(bridge, { send = fetch, env = process.env } = {}) {
  const plans = new Map();
  return async (args, { agent, signal }) => {
    const { tabId, op, records, previewId } = args;
    const token = env.DSH_CHROME_USE_FEISHU_USER_ACCESS_TOKEN;
    if (!token) invalid('configure DSH_CHROME_USE_FEISHU_USER_ACCESS_TOKEN on the host, never in chat');
    if (!agent?.id) invalid('agent identity required');
    if (records) checkRows(records);
    for (const [id, plan] of plans) if (plan.expires <= Date.now()) plans.delete(id);
    const target = async () => targetOf((await bridge.call('bitable_target', { tabId }, agent.id, signal)).url);
    const current = await target();
    const binding = JSON.stringify([agent.id, tabId, current]);
    const plan = plans.get(previewId);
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
      const data = await api(`/records/search?${params}`, current.view ? { view_id: current.view } : {});
      if (!Array.isArray(data.items) || (data.has_more && !data.page_token)) invalid('incomplete record page');
      return { records: data.items, hasMore: !!data.has_more, pageToken: data.page_token };
    }
    if (op === 'verify') return verify(api, args.recordIds, records);
    const fields = new Map();
    let page = '';
    for (let i = 0; i < 10; i++) {
      const data = await api(`/fields?page_size=100${page}`);
      for (const f of data.items) fields.set(f.field_name, f);
      if (!data.has_more) break;
      if (!data.page_token || i === 9) invalid('incomplete field metadata');
      page = `&page_token=${encodeURIComponent(data.page_token)}`;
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
      columns.set(key, [field.field_id, field.type]);
    }
    const schema = JSON.stringify([...columns]);
    if (op === 'apply') {
      if (schema !== plan.schema || app !== plan.app || JSON.stringify([agent.id, tabId, await target()]) !== binding ||
          plans.get(previewId) !== plan || plan.expires <= Date.now()) invalid('preview changed or expired');
      signal.throwIfAborted();
      plans.delete(previewId);
      let ids;
      try {
        const result = await api(`/records/batch_create?client_token=${previewId}`, { records: plan.rows.map(fields => ({ fields })) });
        ids = result.records.map(record => record.record_id);
        return await verify(api, ids, plan.rows);
      } catch {
        return { status: ids ? 'unverified' : 'unknown', recordIds: ids, actionSent: true, note: 'Do not replay. Inspect records before any further write.' };
      }
    }
    if (plans.size >= 32) invalid('too many active previews');
    const id = randomUUID();
    const expires = Date.now() + 60000;
    plans.set(id, { binding, app, schema, rows: structuredClone(records), expires });
    const timer = setTimeout(() => plans.delete(id), 60000);
    timer.unref();
    return { status: 'preview', previewId: id, expires, tableId: current.table, count: records.length, records,
      note: 'Append to the underlying table, not just the view. Check for duplicates and obtain explicit approval before apply.' };
  };
}
