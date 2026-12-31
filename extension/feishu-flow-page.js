// Serialized for Runtime.evaluate. Keep helpers local; never execute page code or replay a save.
export async function feishuFlowPage(args) {
  const { op, time, expected, startTime, limit = 20 } = args;
  const fail = code => ({ ok: false, code, error: code });
  const visible = el => el?.isConnected && el.getClientRects().length &&
    !el.closest('[hidden],[inert],[aria-hidden="true"]') && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const all = (selector, root = document) => [...root.querySelectorAll(selector)].filter(visible);
  const only = items => items.length === 1 ? items[0] : null;
  const text = el => (el?.innerText ?? el?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const buttons = (label, root) => all('button', root).filter(el => text(el) === label);
  const actionable = el => visible(el) && !el.closest('[disabled],[aria-disabled="true"],a,form,[contenteditable="true"]');
  const href = args.url;
  if (!href || location.href !== href) return fail('page_changed');
  const url = new URL(href);
  const table = url.searchParams.get('table');
  if (url.protocol !== 'https:' || !/(^|\.)feishu\.cn$/.test(url.hostname) || url.port || url.username || url.password ||
      !/^\/(wiki|base)\/[\w-]+\/?$/.test(url.pathname) || url.searchParams.getAll('table').length > 1) return fail('unsupported_url');
  const safe = () => window === top && location.href === href &&
    !all('input[type="password"],iframe[src*="captcha"],[role="alertdialog"],[aria-modal="true"]').length;
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const deadline = Date.now() + (op === 'apply' || op === 'commit' ? 4500 : 9500);
  async function wait(get, ms = 2400) {
    const end = Math.min(deadline, Date.now() + ms);
    while (safe() && Date.now() < end) {
      const value = get();
      if (value) return value;
      await sleep(100);
    }
    return null;
  }
  const cell = '.bitable-automation-flow-log-table-cell.bitable-automation-flow-log-table-startTime';
  const header = '.bitable-automation-flow-log-collapse-step-header-container';
  const timestamp = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
  function rows() {
    return all(cell).filter(el => timestamp.test(text(el))).map(el => {
      // Some releases use divs, not table rows. Stop before crossing a second timestamp.
      let row = el.parentElement;
      for (let i = 0; row && row !== document.body && i < 6; i++, row = row.parentElement) {
        if (only(all(cell, row)) !== el) break;
        const states = text(row).match(/运行失败|运行成功|运行中|已取消/g);
        if (states?.length === 1 && buttons('详情', row).length) {
          return { startTime: text(el), status: states[0], detail: only(buttons('详情', row)) };
        }
      }
      return { startTime: text(el), status: 'unknown' };
    });
  }
  // Raw error text can contain webhook URLs, recipient IDs and message payloads.
  function reason(step) {
    const root = step.parentElement;
    if (!root || root === document.body || all(header, root).some(el => el !== step)) return null;
    const body = text(root);
    if (!/接口返回错误|错误原因|失败原因/.test(body)) return null;
    const code = body.match(/\bcode["']?\s*[:：]\s*["']?(-?\d{1,10})\b/i)?.[1];
    return { code: code ? Number(code) : null,
      message: /chat rate limit/i.test(body) ? 'chat rate limit' : '错误详情已隐藏' };
  }
  const logPanel = () => all(cell + ',' + header + ',[class*="bitable-automation-flow-log-table"],[class*="bitable-automation-flow-log-panel"]').length > 0;
  async function logs() {
    if (startTime != null && !timestamp.test(startTime) && !/^\d{4}-\d{2}-\d{2}$/.test(startTime)) return fail('invalid_start_time');
    if (!logPanel()) {
      const open = await wait(() => only(buttons('运行日志')));
      if (!safe() || !actionable(open) || logPanel()) return fail('logs_unavailable');
      open.click();
    }
    const records = await wait(() => {
      const current = rows();
      return current.length && current;
    });
    if (!records) return fail('logs_not_loaded');
    const matching = records.filter(row => !startTime || row.startTime.startsWith(startTime));
    if (op === 'logs') return { ok: true, logs: matching.slice(0, Math.min(100, limit)).map(({ startTime, status }) => ({ startTime, status })) };
    const failures = matching.filter(row => row.status === '运行失败');
    const run = startTime ? only(failures) : failures.sort((a, b) => b.startTime.localeCompare(a.startTime))[0];
    if (!run || matching.filter(row => row.startTime === run.startTime).length !== 1) return fail('failure_not_unique');
    if (!safe() || all(header).length || !actionable(run.detail)) return fail('detail_unavailable');
    run.detail.click();
    const branch = /多分支[（(]Switch[）)]/;
    const message = /发送飞书群消息/;
    const seen = new Set();
    const choose = () => {
      const steps = all(header);
      const failed = steps.filter(el => !seen.has(el) && (/失败|错误/.test(text(el)) || all('[class*="fail"],[class*="error"]', el).length));
      const leaf = only(failed.filter(el => !branch.test(text(el))));
      if (leaf) return leaf;
      const unopened = steps.filter(el => !seen.has(el) && branch.test(text(el)) && el.getAttribute('aria-expanded') !== 'true');
      if (unopened.length) return only(unopened);
      // Some builds render status only as an icon. Expand a unique log header,
      // not a canvas action, and require error evidence inside that step below.
      return only(steps.filter(el => !seen.has(el) && text(el) === '发送飞书群消息' &&
        !el.querySelector('[class*="success"],[aria-label*="成功"]')));
    };
    for (let i = 0; i < 6; i++) {
      const step = await wait(() => {
        const el = choose();
        return el && !seen.has(el) && el;
      });
      if (!step || !safe() || !actionable(step) || step.closest('button') || step.querySelector('button,a')) break;
      seen.add(step);
      if (branch.test(text(step))) {
        if (step.getAttribute('aria-expanded') === 'true') break;
        step.click();
        continue;
      }
      if (!reason(step) && step.getAttribute('aria-expanded') !== 'true') step.click();
      const error = await wait(() => reason(step));
      if (error) return { ok: true, startTime: run.startTime, status: run.status,
        step: message.test(text(step)) ? '发送飞书群消息' : '失败节点', error };
      break;
    }
    return fail('failure_reason_unavailable');
  }
  if (!safe()) return fail('page_blocked');
  const flowId = /^wkf[\w-]+$/;
  const redact = value => value.replace(/(?:https?:\/\/|www\.)\S+|\S+@\S+|[\w-]{20,}|\b1\d{10}\b/gi, '[隐藏]')
    .replace(/(?:token|secret|password|webhook|密钥|密码|授权|Bearer).*/i, '[隐藏]').slice(0, 240);
  if (op === 'list') {
    const flows = new Map();
    for (const el of all('a[href],[data-table-id],[data-workflow-id]')) {
      if (el.href && !/^https:\/\//.test(el.href)) continue;
      const link = el.href ? new URL(el.href) : null;
      if (link && (link.origin !== url.origin || link.pathname !== url.pathname)) continue;
      const id = link ? link.searchParams.get('table') : el.getAttribute('data-table-id') || el.getAttribute('data-workflow-id');
      if (flowId.test(id)) flows.set(id, { table: id, name: redact(text(el)), current: id === table });
      if (flows.size >= 100) break;
    }
    if (flowId.test(table) && !flows.has(table)) flows.set(table, { table, current: true });
    return { ok: true, flows: [...flows.values()] };
  }
  if (!flowId.test(table)) return fail('not_workflow');
  if (op === 'logs' || op === 'diagnose') return logs();
  if (!['inspect', 'preview', 'apply', 'commit', 'verify'].includes(op)) return fail('unknown_operation');
  const titleSelector = '.bitable-workflow-builder-canvas-engine-step-node-content-top-main-title';
  const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  const inputSelector = 'input[placeholder="hh:mm"]';
  const stateKey = Symbol.for('dsh.feishu.daily.pending');
  const pending = globalThis[stateKey];
  if (op === 'commit' || op === 'apply') delete globalThis[stateKey];
  if (op !== 'inspect' && (typeof time !== 'string' || !clock.test(time))) return fail('invalid_time');
  if (logPanel()) {
    if (op === 'verify' || op === 'commit') return fail('logs_open');
    const close = only(all('button[aria-label="关闭运行日志"],button[title="关闭运行日志"],button[aria-label="关闭"]').filter(el =>
      el.closest('[class*="bitable-automation-flow-log-panel"],[class*="bitable-automation-flow-log-drawer"]') && /^(关闭运行日志|关闭)?$/.test(text(el))));
    if (!safe() || !actionable(close)) return fail('close_logs_manually');
    close.click();
    if (!await wait(() => !logPanel())) return fail('logs_open');
  }
  function snapshot() {
    const titles = all(titleSelector);
    const nodes = titles.map(el => {
      const description = text(only(all('[class*="main-descWrapper"]', el.parentElement)));
      const conditions = all('[class*="condition"]', el.parentElement).filter(node => !node.querySelector('[class*="condition"]')).map(text).filter(Boolean);
      return { title: text(el), description, conditions };
    });
    const timers = titles.filter(el => text(el) === '定时触发');
    const trigger = only(timers);
    const index = titles.indexOf(trigger);
    const match = nodes[index]?.description.match(/^(\d{4}-\d{2}-\d{2})\s*(\d{2}:\d{2})\s*每天重复$/);
    const bar = only(all('[class*="workflow-builder-header"],[class*="workflow-builder-topbar"],[class*="workflow-builder-toolbar"]').filter(el =>
      !el.parentElement.closest('[class*="workflow-builder-header"],[class*="workflow-builder-topbar"],[class*="workflow-builder-toolbar"]')));
    const status = text(bar);
    const indicator = label => status === label || all('[role="status"],[class*="status"]', bar).some(el => text(el) === label);
    const enabled = !!bar && !/未启用|未开启|停用|禁用|已关闭/.test(status) &&
      (indicator('已启用') || indicator('已开启') || !!only(all('[role="switch"][aria-checked="true"][aria-label="启用工作流"]', bar)));
    const dirty = /草稿|未保存|未发布|待发布|保存中|未生效|有修改/.test(status + ' ' + text(document.body)) || buttons('保存并启用').some(actionable);
    return { nodes, index, trigger, enabled, dirty, bar, date: match?.[1], current: match?.[2] };
  }
  if (!await wait(() => all(titleSelector).length && (op === 'inspect' || snapshot().current), 4000)) return fail('canvas_unavailable');
  if (op !== 'commit') await sleep(150);
  if (!safe() || logPanel()) return fail('page_changed');
  let s = snapshot();
  if (op === 'inspect') return { ok: true, table, enabled: s.enabled || null, dirty: s.dirty, time: s.current ?? null,
    nodes: s.nodes.slice(0, 100).map(node => ({ title: redact(node.title), description: redact(node.description),
      conditions: node.conditions.slice(0, 20).map(redact) })) };
  if (!s.enabled || !clock.test(s.current) || !s.nodes.length || s.nodes.length > 100) return fail('daily_enabled_flow_required');
  const saveButton = () => only(buttons('保存并启用'));
  const clean = state => !state.dirty && buttons('保存并启用').length <= 1 &&
    ((state.bar.contains(saveButton()) && saveButton()?.matches(':disabled,[aria-disabled="true"]')) || only(all('[role="status"],[class*="status"]', state.bar).filter(el => /^(已保存|已发布)$/.test(text(el)))) !== null);
  const binding = state => JSON.stringify([table, state.date, state.index, state.nodes.map((node, i) =>
    [node.title, i === state.index ? '每天重复' : node.description, node.conditions])]);
  const signature = binding(s);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(signature));
  const fingerprint = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
  const proof = { table, fingerprint, date: s.date, repeat: '每天重复', index: s.index, before: s.current, after: time };
  const same = state => safe() && !logPanel() && state.enabled && binding(state) === signature;
  const fresh = snapshot();
  if (!same(fresh) || fresh.current !== s.current || fresh.trigger !== s.trigger) return fail('flow_changed');
  s = fresh;
  if (op === 'verify' || op === 'commit') proof.before = expected?.before;
  if (op !== 'preview' && (!clock.test(proof.before) || !Object.keys(proof).every(k => proof[k] === expected?.[k]))) return fail('preview_mismatch');
  if (op === 'verify') return { ok: true, verified: s.current === time && clean(s), time: s.current };
  if (proof.before === time) return fail('unchanged_time');
  const valid = el => actionable(el) && !el.readOnly && !el.matches(':disabled,[aria-invalid="true"]') && el.validity.valid;
  if (op === 'commit') {
    const input = only(all(inputSelector));
    const save = saveButton();
    if (!pending || pending.href !== href || pending.proof !== JSON.stringify(proof) || pending.input !== input ||
        !valid(input) || input.value !== time || ![time, proof.before].includes(s.current) || !actionable(save) ||
        pending.save !== save || !s.bar.contains(save) || !same(snapshot()) || Date.now() >= deadline) return fail('save_blocked');
    save.click();
    return { ok: true, dispatched: true };
  }
  if (!clean(s) || all(inputSelector).length) return fail('draft_or_editor_open');
  if (op === 'preview') return { ok: true, before: s.current, after: time, expected: proof };
  if (Date.now() >= deadline || !actionable(s.trigger) || s.trigger.closest('button')) return fail('trigger_unavailable');
  s.trigger.click();
  const input = await wait(() => only(all(inputSelector)));
  const ready = () => {
    const state = snapshot();
    return Date.now() < deadline && same(state) && clean(state) && state.current === proof.before && valid(input) && input.value === proof.before &&
      only(all(inputSelector)) === input && text(input.closest('[class*="workflow"],[role="dialog"]')).includes('设置触发时间');
  };
  if (!input || !ready()) return fail('editor_mismatch');
  input.focus();
  if (!ready()) return fail('editor_changed');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, time);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  if (!safe() || !valid(input) || input.value !== time) return fail('fill_rejected');
  input.dispatchEvent(new Event('change', { bubbles: true }));
  input.blur();
  if (!await wait(() => actionable(saveButton())) || !same(snapshot()) || !valid(input) || input.value !== time) return fail('fill_unconfirmed');
  globalThis[stateKey] = { href, input, save: saveButton(), proof: JSON.stringify(proof) };
  return { ok: true, filled: true, dispatched: false };
}
