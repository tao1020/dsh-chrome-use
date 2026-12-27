// Serialized into a private, main-frame world. Never expose a callable binding
// to site scripts. Guard and dispatch in the same task, not in two RPCs.
export function workflowPage({ op, step, value, route, token, expiresAt = Date.now() + 300000 }) {
  const key = '__dshDemo';
  const current = location.origin + location.pathname;
  const label = el => (el.getAttribute('aria-label') || el.innerText || '').trim().replace(/\s+/g, ' ');
  const sensitive = /pass(word|code)?|secret|token|card|otp|one.time|cvv|credential|auth|密码|验证码|密钥|信用卡/i;
  function eligible(el, action) {
    if (!el || el.matches(':disabled,[aria-disabled=true]') || el.closest('[inert],[hidden],[aria-hidden=true]') ||
        !el.getClientRects().length || getComputedStyle(el).visibility !== 'visible') return false;
    if (sensitive.test([el.id, el.name, el.autocomplete, el.placeholder, el.getAttribute('aria-label')].join(' '))) return false;
    if (action === 'fill') return !el.readOnly && (el instanceof HTMLTextAreaElement ||
      (el instanceof HTMLInputElement && ['text', 'search'].includes(el.type)));
    if (action === 'select') return el instanceof HTMLSelectElement && !el.multiple;
    return el.matches('button,[role=button],[role=tab]') && !el.closest('a,form,[contenteditable]') && !el.form &&
      !/delete|remove|submit|publish|send|pay|buy|purchase|confirm|order|transfer|approve|sign.?in|log.?in|save|删除|移除|提交|发送|购买|支付|确认|下单|转账|审批|发布|登录|保存/i.test([label(el), el.id, el.name, el.title].join(' '));
  }
  const unique = selector => {
    const nodes = document.querySelectorAll(selector);
    return nodes.length === 1 ? nodes[0] : null;
  };
  function describe(el, action) {
    if (!eligible(el, action)) return;
    const tag = el.localName;
    const name = action === 'click' ? label(el) : '';
    if (action === 'click' && (!name || name.length > 80 || /@|\d{6}/.test(name))) return;
    for (const attr of ['data-testid', 'id', 'name', 'aria-label']) {
      const id = el.getAttribute(attr);
      if (!id || !/^[\p{L}\d ._:-]{1,64}$/u.test(id) || /\d{6}|[A-Za-z\d]{28}/.test(id)) continue;
      const selector = `${tag}[${attr}="${id}"]`;
      if (unique(selector) === el) return { action, selector, ...(name && { name }) };
    }
    if (name) {
      const selector = el.getAttribute('role') === 'tab' ? '[role=tab]' : 'button,[role=button]';
      if (Array.from(document.querySelectorAll(selector)).filter(n => label(n) === name).length === 1) return { action, selector, name };
    }
  }
  if (op === 'start') {
    if (Date.now() >= expiresAt) return { status: 'expired' };
    if (globalThis[key]?.expiresAt <= Date.now()) globalThis[key].clear();
    if (globalThis[key]) return { status: 'busy' };
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed!important;top:8px!important;right:8px!important;z-index:2147483647!important;display:block!important';
    const root = box.attachShadow({ mode: 'closed' });
    const button = document.createElement('button');
    button.textContent = 'Chrome Use · 开始录制（仅步骤，不含输入值）';
    button.style.cssText = 'padding:10px;background:#123;color:white;border:2px solid #8ad;border-radius:8px;cursor:pointer';
    root.append(button);
    document.documentElement.append(box);
    const controller = new AbortController();
    const state = globalThis[key] = { token, expiresAt, route: current, steps: [], skipped: 0, active: false };
    const stop = () => {
      state.active = false;
      controller.abort();
      box.remove();
    };
    state.clear = () => { stop(); clearTimeout(state.timer); delete globalThis[key]; };
    state.timer = setTimeout(state.clear, expiresAt - Date.now());
    addEventListener('pagehide', state.clear, { once: true, signal: controller.signal });
    const record = event => {
      if (Date.now() >= expiresAt) return state.clear();
      if (!event.isTrusted || !state.active || event.target === box) return;
      if (!box.isConnected || current !== location.origin + location.pathname) { state.skipped++; stop(); return; }
      const click = event.type === 'click';
      const el = click ? event.target.closest('button,[role=button],[role=tab],a') : event.target;
      if (click && !el) return;
      const item = describe(el, click ? 'click' : el.localName === 'select' ? 'select' : 'fill');
      if (!item) state.skipped++;
      else {
        if (!click) item.param = `field${state.steps.length + 1}`;
        state.steps.push(item);
      }
      button.textContent = `Chrome Use · 停止录制 (${state.steps.length} 步，跳过 ${state.skipped})`;
      if (state.steps.length >= 50) stop();
    };
    button.onclick = event => {
      if (Date.now() >= expiresAt) return state.clear();
      if (!event.isTrusted) return;
      if (state.active) return stop();
      state.active = true;
      button.textContent = 'Chrome Use · 停止录制';
      for (const type of ['click', 'change']) document.addEventListener(type, record, { capture: true, signal: controller.signal });
    };
    return { status: 'awaiting_user', route: current };
  }
  if (op === 'stop' || op === 'cancel') {
    const state = globalThis[key];
    if (!state || state.token !== token) return { status: 'expired' };
    state.clear();
    if (Date.now() >= state.expiresAt) return { status: 'expired' };
    return op === 'cancel' ? { status: 'canceled' } : { status: 'recorded', route: state.route, steps: state.steps, skipped: state.skipped };
  }
  if (route !== current) return { status: 'wrong_page' };
  if (op === 'route') return { status: 'ready' };
  const { selector, action, name, expect } = step;
  const present = () => !!expect && !!unique(expect)?.getClientRects().length;
  if (op === 'verify') return { status: present() ? 'verified' : 'unknown' };
  const nodes = Array.from(document.querySelectorAll(selector)).filter(el => !name || label(el) === name);
  if (nodes.length !== 1) return { status: nodes.length ? 'ambiguous' : 'missing' };
  const el = nodes[0];
  if (!eligible(el, action)) return { status: 'blocked' };
  if (expect && present()) return { status: 'already_present' };
  if (op === 'check') return { status: 'ready' };
  if (op !== 'perform') return { status: 'blocked' };
  if (action === 'click') { el.click(); return { status: 'dispatched' }; }
  if (typeof value !== 'string') return { status: 'missing_value' };
  if (action === 'select' && !Array.from(el.options).some(o => o.value === value && !o.disabled)) return { status: 'invalid_option' };
  el.value = value;
  for (const type of ['input', 'change']) el.dispatchEvent(new Event(type, { bubbles: true, composed: true }));
  return { status: el.isConnected && el.value === value ? 'verified' : 'unknown' };
}

export async function isolatedPage(cdp, fn, args, origin) {
  const { frameTree: { frame } } = await cdp('Page.getFrameTree');
  if (new URL(frame.url).origin !== origin) throw new Error('PAGE_CHANGED: check the target again');
  const { executionContextId } = await cdp('Page.createIsolatedWorld', { frameId: frame.id, worldName: 'chrome-use-workbench' });
  const result = await cdp('Runtime.evaluate', {
    expression: `location.origin === ${JSON.stringify(origin)} ? (${fn})(${JSON.stringify(args)}) : null`,
    contextId: executionContextId, returnByValue: true, awaitPromise: true,
  });
  if (result.exceptionDetails || !result.result?.value) throw new Error('WORKBENCH_FAILED: page changed or selector invalid; inspect before continuing');
  return result.result.value;
}
