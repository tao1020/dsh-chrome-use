// Wrapped by scripts/build-client.mjs for the Harness browser module loader.
const React = require('react');
const { createElement: h, useState, useEffect, useRef } = React;

/*
 * The settings page borrows the Harness design tokens (--dsw-*) instead of
 * hard-coded colours: they already flip with body[data-ds-dark-theme], so one
 * sheet covers both themes. Hover, focus and state rules live here rather than
 * in inline objects, which is what made the first version look like raw HTML.
 */
const SETTINGS_CSS_ID = 'dsh-chrome-use-settings-css';
const SETTINGS_CSS = `
.dcu-root {
  display: flex;
  flex-direction: column;
  gap: 24px;
  width: 100%;
  min-width: 0;
  padding: 8px 0 4px;
  color: var(--dsw-alias-label-primary, #0f1115);
  font-family: var(--dsw-font-family, inherit);
}

.dcu-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: -4px;
}

.dcu-titles {
  min-width: 0;
}

.dcu-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.dcu-title {
  margin: 0;
  font-size: 18px;
  line-height: 28px;
  font-weight: 500;
}

.dcu-version {
  flex: none;
  padding: 1px 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #0f1115) 5%, transparent);
  color: var(--dsw-alias-label-tertiary, rgba(15, 17, 21, 0.5));
  font-family: var(--ds-font-family-code, ui-monospace, monospace);
  font-size: 11px;
  line-height: 16px;
  letter-spacing: 0.02em;
}

.dcu-lede {
  margin: 2px 0 0;
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-tertiary, rgba(15, 17, 21, 0.5));
}

.dcu-star {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  border-radius: var(--dsw-radius-sm, 8px);
  box-shadow: inset 0 0 0 0.5px var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.1));
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary, rgba(15, 17, 21, 0.65));
  text-decoration: none;
  white-space: nowrap;
  transition: background-color 0.1s ease, color 0.1s ease;
}

.dcu-star:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(38, 49, 72, 0.06));
  color: var(--dsw-alias-label-primary, #0f1115);
}

.dcu-star:focus-visible {
  outline: 2px solid var(--dsw-alias-link, #4176e6);
  outline-offset: 2px;
}

.dcu-group {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

.dcu-group-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.dcu-step {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  box-sizing: border-box;
  border-radius: 50%;
  border: 0.5px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.12));
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #0f1115) 4%, transparent);
  font-size: 11px;
  line-height: 1;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-secondary, rgba(15, 17, 21, 0.65));
}

.dcu-group-title {
  margin: 0;
  font-size: 13px;
  line-height: 22px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary, #0f1115);
}

.dcu-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  padding: 14px 16px;
  box-sizing: border-box;
  border: 0.5px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l4, rgba(0, 0, 0, 0.16)));
  border-radius: var(--dsw-radius-lg, 16px);
  background: var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-2, #fff));
}

.dcu-body {
  margin: 0;
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-secondary, rgba(15, 17, 21, 0.7));
}

.dcu-note {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary, rgba(15, 17, 21, 0.5));
}

.dcu-mono {
  font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-variant-numeric: tabular-nums;
}

.dcu-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.dcu-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 36px;
  padding: 0 14px;
  box-sizing: border-box;
  border: none;
  border-radius: var(--dsw-radius-md, 12px);
  background: transparent;
  color: var(--dsw-alias-label-primary, #0f1115);
  font-family: inherit;
  font-size: 14px;
  line-height: 22px;
  text-decoration: none;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.1s ease;
}

.dcu-btn:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}

.dcu-btn:focus-visible,
.dcu-root a:focus-visible {
  outline: 2px solid var(--dsw-alias-link, #4176e6);
  outline-offset: 2px;
}

.dcu-btn-sm {
  height: 28px;
  padding: 0 10px;
  border-radius: var(--dsw-radius-sm, 8px);
  font-size: 12px;
  line-height: 18px;
}

.dcu-btn-primary {
  background: var(--dsw-alias-button-primary-fill, #0f1115);
  color: var(--dsw-alias-label-primary-foreground, #fff);
}

.dcu-btn-primary:hover:not(:disabled) {
  background: var(--dsw-alias-button-primary-hover, #35363a);
}

.dcu-btn-outline {
  box-shadow: inset 0 0 0 0.5px var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.12));
}

.dcu-btn-outline:hover:not(:disabled),
.dcu-btn-ghost:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, rgba(38, 49, 72, 0.06));
}

.dcu-btn-ghost:active:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-active, rgba(38, 49, 72, 0.1));
}

.dcu-status {
  --dcu-dot: var(--dsw-alias-label-tertiary, rgba(15, 17, 21, 0.45));
  --dcu-dot-ring: transparent;
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.dcu-status[data-state='on'] {
  --dcu-dot: var(--dsw-alias-state-success-primary, #22c55e);
  --dcu-dot-ring: var(--dsw-alias-state-success-tertiary, rgba(34, 197, 94, 0.16));
}

.dcu-status[data-state='wait'] {
  --dcu-dot: var(--dsw-alias-state-warn-primary, #f59e0b);
  --dcu-dot-ring: var(--dsw-alias-state-warn-tertiary, rgba(245, 158, 11, 0.16));
}

.dcu-status[data-state='fail'] {
  --dcu-dot: var(--dsw-alias-state-error-primary, #ec1313);
  --dcu-dot-ring: transparent;
}

.dcu-dot {
  flex: none;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--dcu-dot);
  box-shadow: 0 0 0 4px var(--dcu-dot-ring);
}

.dcu-status[data-state='wait'] .dcu-dot {
  animation: dcu-pulse 1.8s ease-in-out infinite;
}

@keyframes dcu-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.45; }
}

.dcu-status-text {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.dcu-status-value {
  margin: 0;
  font-size: 14px;
  line-height: 22px;
  font-weight: 500;
}

.dcu-status-hint {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary, rgba(15, 17, 21, 0.5));
}

.dcu-status .dcu-btn {
  margin-left: auto;
}

.dcu-meta {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  margin: 0;
  padding-top: 12px;
  border-top: 0.5px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.1));
}

.dcu-meta-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.dcu-meta-term {
  font-size: 11px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary, rgba(15, 17, 21, 0.5));
}

.dcu-meta-value {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dcu-code {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  box-sizing: border-box;
  border-radius: var(--dsw-radius-md, 12px);
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #0f1115) 4%, transparent);
  animation: dcu-in 0.16s ease-out;
}

@keyframes dcu-in {
  from { opacity: 0; transform: translateY(-2px); }
  to { opacity: 1; transform: none; }
}

.dcu-code-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.dcu-code-label {
  font-size: 11px;
  line-height: 16px;
  letter-spacing: 0.04em;
  color: var(--dsw-alias-label-tertiary, rgba(15, 17, 21, 0.5));
}

.dcu-code-value {
  font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 26px;
  line-height: 34px;
  font-weight: 600;
  letter-spacing: 0.12em;
  font-variant-numeric: tabular-nums;
  user-select: all;
}

.dcu-code-foot {
  display: flex;
  align-items: center;
  gap: 10px;
}

.dcu-progress {
  flex: 1;
  min-width: 40px;
  height: 3px;
  border-radius: 2px;
  overflow: hidden;
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #0f1115) 10%, transparent);
}

.dcu-progress > span {
  display: block;
  height: 100%;
  border-radius: 2px;
  background: var(--dsw-alias-label-secondary, rgba(15, 17, 21, 0.55));
  transition: width 0.9s linear;
}

.dcu-countdown {
  font-size: 12px;
  line-height: 18px;
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-tertiary, rgba(15, 17, 21, 0.5));
}

.dcu-code[data-expired='true'] .dcu-code-value {
  color: var(--dsw-alias-label-tertiary, rgba(15, 17, 21, 0.5));
  text-decoration: line-through;
}

.dcu-alert {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-state-error-primary, #ec1313);
}

.dcu-update-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.dcu-update-text {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.dcu-footnote {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary, rgba(15, 17, 21, 0.5));
}

.dcu-footnote a {
  color: var(--dsw-alias-link, #4176e6);
  text-decoration: none;
  text-underline-offset: 2px;
}

.dcu-footnote a:hover {
  text-decoration: underline;
}

.dcu-details {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary, rgba(15, 17, 21, 0.5));
}

.dcu-details summary {
  width: fit-content;
  cursor: pointer;
  border-radius: 4px;
}

.dcu-details summary:focus-visible {
  outline: 2px solid var(--dsw-alias-link, #4176e6);
  outline-offset: 2px;
}

.dcu-details p {
  margin: 6px 0 0;
}

@media (max-width: 560px) {
  .dcu-head {
    flex-direction: column;
    gap: 8px;
  }

  .dcu-meta {
    grid-template-columns: minmax(0, 1fr);
    gap: 6px;
  }

  .dcu-update-row {
    flex-direction: column;
  }
}

@media (prefers-reduced-motion: reduce) {
  .dcu-code,
  .dcu-status[data-state='wait'] .dcu-dot {
    animation: none;
  }

  .dcu-progress > span {
    transition: none;
  }
}
`;

/** Install the sheet once, and refresh its text when a reload ships new CSS. */
function ensureSettingsStyles() {
  if (typeof document === 'undefined' || !document.head) return;
  let sheet = document.getElementById(SETTINGS_CSS_ID);
  if (!sheet) {
    sheet = document.createElement('style');
    sheet.id = SETTINGS_CSS_ID;
    document.head.appendChild(sheet);
  }
  if (sheet.textContent !== SETTINGS_CSS) sheet.textContent = SETTINGS_CSS;
}

const classNames = (...names) => names.filter(Boolean).join(' ');

/** One titled block; `step` draws the onboarding number beside the heading. */
function SettingsGroup({ section, step, title, children }) {
  return h('section', { className: 'dcu-group', 'data-section': section },
    h('div', { className: 'dcu-group-head' },
      step ? h('span', { className: 'dcu-step', 'aria-hidden': 'true' }, String(step)) : null,
      h('h3', { className: 'dcu-group-title' }, title)),
    children);
}

/** An action row: `kind` picks the visible weight, `tag` picks a button or a link. */
function actionRow(kind, size, items) {
  return h('div', { className: 'dcu-actions' }, items.map(({ tag, ...props }) => h(tag === 'a' ? 'a' : 'button', {
    ...props,
    className: classNames('dcu-btn', kind && `dcu-btn-${kind}`, size && `dcu-btn-${size}`),
  })));
}

function StatusPage({ read, pair }) {
  const [state, setState] = useState({ loading: true });
  const [pairing, setPairing] = useState({});
  const [update, setUpdate] = useState({});
  const [now, setNow] = useState(() => Date.now());
  const alive = useRef(true);
  const generation = useRef(0);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  ensureSettingsStyles();
  async function checkUpdates() {
    setUpdate({ loading: true });
    try { const result = await checkRelease(packageVersion); if (alive.current) setUpdate(result); }
    catch (error) { if (alive.current) setUpdate({ message: error.message }); }
  }
  const link = (url, text) => h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, text);
  async function refresh() {
    const id = ++generation.current;
    setState(previous => ({ ...previous, loading: true }));
    let timer;
    try {
      const result = await Promise.race([read(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('查询超时，请确认 Harness 服务正常后重试。')), 5000); })]);
      if (!result.ok) {
        const failure = result.error ?? {};
        throw new Error(`无法读取连接状态：[${failure.code ?? 'unknown'}] ${failure.message ?? 'Harness 拒绝了查询'}`);
      }
      const value = parseStatus(result.value);
      if (id === generation.current) setState({ value });
      if (value.connected && alive.current) setPairing({});
    } catch (error) {
      if (id === generation.current) setState(previous => ({ ...previous, loading: false, error: error.message }));
    } finally { clearTimeout(timer); }
  }
  useEffect(() => { refresh(); return () => { generation.current++; }; }, [read]);
  async function requestPairing() {
    setPairing({ loading: true });
    try {
      const result = await pair();
      if (!result) throw new Error('Harness 没有返回配对结果');
      if (!result.ok) {
        const failure = result.error ?? {};
        throw new Error(`[${failure.code ?? 'unknown'}] ${failure.message ?? 'Harness 拒绝了配对请求'}`);
      }
      const value = parsePairing(result.value);
      const stamp = Date.now();
      if (!alive.current) return;
      setNow(stamp);
      const lifetime = Math.max(1, value.expiresInSeconds) * 1000;
      setPairing({ code: value.pairingCode ?? value.code, pairingCode: value.pairingCode, legacyCode: value.code, port: value.port, expiresAt: stamp + lifetime, lifetime });
    } catch (error) {
      if (!alive.current) return;
      const message = String(error && error.message ? error.message : error);
      setPairing({ error: message.includes('ALREADY_CONNECTED') ? 'Chrome 已连接，无需新的配对码。如需重新配对，请先在扩展弹窗中点击“断开全部连接”。' : message.includes('BRIDGE_STOPPED') ? 'Harness 插件已停止，请重启 Harness 后再试。' : `生成配对码失败：${message}` });
    }
  }
  async function copyCode() {
    try { await navigator.clipboard.writeText(pairing.code); setPairing(previous => ({ ...previous, copied: true })); }
    catch (error) { setPairing(previous => ({ ...previous, error: '复制失败，请手动抄写配对码。' })); }
  }
  useEffect(() => {
    if (!pairing.expiresAt) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [pairing.expiresAt]);
  // Poll the connection while a code is live so the page flips to "connected" without a manual refresh.
  useEffect(() => {
    if (!pairing.expiresAt || state.value && state.value.connected) return;
    const timer = setInterval(() => { if (Date.now() < pairing.expiresAt) refresh(); }, 2500);
    return () => clearInterval(timer);
  }, [pairing.expiresAt, state.value && state.value.connected]);
  const value = state.value;
  const connected = Boolean(value && value.connected);
  const remaining = pairing.expiresAt ? Math.max(0, Math.ceil((pairing.expiresAt - now) / 1000)) : 0;
  const expired = Boolean(pairing.expiresAt) && remaining === 0;
  const countdown = `${String(Math.floor(remaining / 60)).padStart(2, '0')}:${String(remaining % 60).padStart(2, '0')}`;
  const waiting = Boolean(pairing.expiresAt) && !expired && !connected;

  // State line: one sentence for what the page just learned, one for what to do.
  // A live code means the page is polling for the extension: that is waiting,
  // not offline, so the dot turns amber instead of grey.
  const stateName = state.loading && !value ? 'wait' : state.error && !value ? 'fail' : connected ? 'on' : waiting ? 'wait' : 'off';
  const statusValue = state.loading && !value ? '正在查询 Chrome 连接…'
    : state.error && !value ? '无法读取连接状态'
      : connected ? '已连接 Chrome'
        : '未连接 Chrome';
  const statusHint = state.error && !value ? state.error
    : state.loading && !value ? '正在等待 Harness 返回扩展状态。'
      : connected ? `扩展已连上本机端口 ${value?.port ?? '—'}，可以直接读取标签页。`
        : waiting ? '正在等待扩展连接，配对成功后本页会自动更新。'
          : '完成下面的两步即可连接，或点右侧按钮重新查询。';

  const statusBlock = h(SettingsGroup, { key: 'status', section: 'status', title: '连接状态' },
    h('div', { className: 'dcu-card' },
      h('div', { className: 'dcu-status', 'data-state': stateName },
        h('span', { className: 'dcu-dot', 'aria-hidden': 'true' }),
        h('div', { className: 'dcu-status-text' },
          h('p', { className: 'dcu-status-value', role: 'status' }, statusValue),
          h('p', { className: 'dcu-status-hint' }, statusHint)),
        h('button', { className: 'dcu-btn dcu-btn-sm dcu-btn-outline', onClick: refresh, disabled: state.loading },
          state.loading ? '刷新中…' : '刷新状态')),
      value && h('dl', { className: 'dcu-meta' },
        h('div', { className: 'dcu-meta-cell' },
          h('dt', { className: 'dcu-meta-term' }, '扩展版本'),
          h('dd', { className: 'dcu-meta-value dcu-mono' }, value.extensionVersion || '未知')),
        h('div', { className: 'dcu-meta-cell' },
          h('dt', { className: 'dcu-meta-term' }, '调试中的标签页'),
          h('dd', { className: 'dcu-meta-value dcu-mono' }, String(value.tabCount))),
        h('div', { className: 'dcu-meta-cell' },
          h('dt', { className: 'dcu-meta-term' }, '本机端口'),
          h('dd', { className: 'dcu-meta-value dcu-mono' }, value.port ? String(value.port) : '—')))),
    connected && h('p', { className: 'dcu-note' }, '需要重新配对时，先在扩展弹窗点“断开全部连接”，再回到这里生成新配对码。'));

  // The number is onboarding only: once Chrome is connected there is no second
  // step on this page, so a "1" beside the heading would promise one.
  const installBlock = h(SettingsGroup, { key: 'install', section: 'install', step: connected ? 0 : 1, title: '安装 Chrome 扩展' },
    h('div', { className: 'dcu-card' },
      h('p', { className: 'dcu-body' }, '从 Chrome 应用商店安装。之后的版本由 Chrome 自动更新，不用下载文件，也不用开启开发者模式。'),
      actionRow('outline', null, [
        { tag: 'a', href: storeUrl, target: '_blank', rel: 'noopener noreferrer', children: '打开 Chrome 应用商店' },
      ])));

  const prettyCode = pairing.code && /^[A-Za-z0-9]{8}$/.test(pairing.code)
    ? `${pairing.code.slice(0, 4)} ${pairing.code.slice(4)}`
    : pairing.code;
  const progress = pairing.expiresAt && pairing.lifetime
    ? Math.max(0, Math.min(100, (remaining * 1000 / pairing.lifetime) * 100))
    : 0;

  const pairBlock = h(SettingsGroup, { key: 'pair', section: 'pair', step: 2, title: '配对 Chrome 扩展' },
    h('div', { className: 'dcu-card' },
      h('p', { className: 'dcu-body' }, '生成 8 位配对码，在 Chrome 工具栏打开扩展粘贴即可。配对码自带端口，10 分钟内有效；重新生成会让旧码立即失效。'),
      !pairing.code && actionRow('primary', null, [
        { onClick: requestPairing, disabled: pairing.loading, children: pairing.loading ? '正在生成…' : '生成配对码' },
      ]),
      pairing.error && h('p', { className: 'dcu-alert', role: 'alert' }, pairing.error),
      pairing.code && h('div', { className: 'dcu-code', 'data-expired': String(expired) },
        h('div', { className: 'dcu-code-head' },
          h('span', { className: 'dcu-code-label' }, '配对码'),
          h('button', { className: 'dcu-btn dcu-btn-sm dcu-btn-ghost', onClick: copyCode, disabled: expired },
            pairing.copied ? '已复制' : '复制')),
        h('code', { className: 'dcu-code-value', 'aria-label': '配对码' }, prettyCode),
        h('div', { className: 'dcu-code-foot' },
          h('span', { className: 'dcu-progress', role: 'presentation' }, h('span', { style: { width: `${progress}%` } })),
          h('span', { className: 'dcu-countdown' }, expired ? '已过期' : `剩余 ${countdown}`),
          h('button', { className: 'dcu-btn dcu-btn-sm dcu-btn-ghost', onClick: requestPairing, disabled: pairing.loading },
            expired ? '重新生成' : '换一个'))),
      expired && h('p', { className: 'dcu-note', role: 'status' }, '配对码已过期，点“重新生成”拿一个新的。'),
      pairing.pairingCode && pairing.port === 18791 && h('details', { className: 'dcu-details' },
        h('summary', null, '旧版扩展（仅 18791 可用）'),
        h('p', null, `旧版扩展只认纯数字兼容码，并且固定走 18791：${pairing.legacyCode}`)),
      h('p', { className: 'dcu-note' }, '按钮不可用时，也可以在对话里让 Harness 调用 chrome_pair，拿到的是同一种临时码。')));

  const updateBlock = h(SettingsGroup, { key: 'update', section: 'update', title: '版本更新' },
    h('div', { className: 'dcu-card' },
      h('div', { className: 'dcu-update-row' },
        h('div', { className: 'dcu-update-text' },
          h('p', { className: 'dcu-body' }, '当前 Harness 插件版本 ', h('span', { className: 'dcu-mono' }, packageVersion)),
          h('p', { className: 'dcu-note', role: 'status' }, update.message || '检查时向 GitHub 查询最新正式 Release，只发送一次版本查询。')),
        h('button', { className: 'dcu-btn dcu-btn-sm dcu-btn-outline', onClick: checkUpdates, disabled: update.loading },
          update.loading ? '正在检查…' : '检查更新')),
      h('p', { className: 'dcu-footnote' },
        'Chrome 扩展跟商店自动更新，也可以在 chrome://extensions 手动检查；Harness 插件从插件管理入口更新。',
        ' ',
        link(releasesUrl, '发布记录'))));

  const blocks = { status: statusBlock, pair: pairBlock, install: installBlock, update: updateBlock };
  return h('section', { className: 'dcu-root', 'aria-label': 'dsh-chrome-use' },
    h('header', { className: 'dcu-head' },
      h('div', { className: 'dcu-titles' },
        h('div', { className: 'dcu-title-row' },
          h('h2', { className: 'dcu-title' }, 'dsh-chrome-use'),
          h('span', { className: 'dcu-version', title: '当前 Harness 插件版本' }, `v${packageVersion}`)),
        h('p', { className: 'dcu-lede' }, '让 Harness 直接读写你正在浏览的 Chrome 标签页')),
      h('a', { className: 'dcu-star', href: repositoryUrl, target: '_blank', rel: 'noopener noreferrer' }, 'Star 项目 ⭐')),
    settingsSectionOrder(connected).map(key => blocks[key]));
}
// The @ source remembers what the menu showed so serialize() still has the
// title and URL after the pick, and can recover them after a draft reload.
const knownTabs = new Map();
let mentionCache = { at: 0, value: undefined };
let mentionInflight;

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('查询超时，请确认 Harness 服务正常后重试。')), ms); }),
  ]).finally(() => clearTimeout(timer));
}

async function listTabs(scope) {
  if (mentionCache.value && Date.now() - mentionCache.at < MENTION_TTL_MS) return mentionCache.value;
  if (mentionInflight) return mentionInflight;
  mentionInflight = (async () => {
    try {
      const result = await scope.remote.chromeUseStatus.list();
      if (!result) throw new Error('Harness 没有返回标签页列表');
      if (!result.ok) {
        const failure = result.error ?? {};
        throw new Error(`[${failure.code ?? 'unknown'}] ${failure.message ?? 'Harness 拒绝了标签页查询'}`);
      }
      const value = parseTabs(result.value);
      mentionCache = { at: Date.now(), value };
      for (const tab of value.tabs) knownTabs.set(tab.tabId, { tabId: tab.tabId, title: tab.title, url: tab.url });
      return value;
    } finally { mentionInflight = undefined; }
  })();
  return mentionInflight;
}

function createMentionSource(scope) {
  return {
    trigger: '@',
    name: MENTION_SOURCE,
    order: 50,
    async candidates(_session, req) {
      try {
        return mentionCandidates(await withTimeout(listTabs(scope), 6000), req?.query ?? '');
      } catch (error) {
        // The menu is not the place for a thrown error: one readable row instead.
        return [{ name: '无法读取 Chrome 标签页', description: String(error?.message ?? error), icon: 'session', value: JSON.stringify({ hint: 'disconnected' }) }];
      }
    },
    onPick(pick) {
      let payload = {};
      try { payload = JSON.parse(String(pick?.candidate?.value ?? '{}')) ?? {}; } catch {}
      if (payload && typeof payload.hint === 'string') {
        if (payload.hint === 'more') return 'handled';
        return { text: typeof payload.text === 'string' && payload.text ? payload.text : mentionHintText(payload.hint) };
      }
      const tabId = Number(payload?.tabId);
      if (!Number.isSafeInteger(tabId) || tabId < 1) return undefined;
      const tab = { tabId, title: String(payload.title ?? ''), url: String(payload.url ?? '') };
      knownTabs.set(tabId, tab);
      return { insert: { source: MENTION_SOURCE, ref: mentionRef(tabId), label: mentionLabel(tab), appearance: 'session', clipboardText: tab.url || mentionRef(tabId) } };
    },
    codec: {
      clipboardText(ref) {
        const tabId = parseMentionRef(ref);
        return (tabId === undefined ? undefined : knownTabs.get(tabId)?.url) || String(ref);
      },
      // The contract blocks the send when this rejects, so it always resolves.
      async serialize(ref) {
        const tabId = parseMentionRef(ref);
        if (tabId === undefined) return `[Chrome 标签页] ${String(ref)}`;
        try {
          let tab = knownTabs.get(tabId);
          if (!tab) {
            const value = await withTimeout(listTabs(scope), 4000);
            const found = value.tabs.find(candidate => candidate.tabId === tabId);
            if (found) {
              tab = { tabId: found.tabId, title: found.title, url: found.url };
              knownTabs.set(tabId, tab);
            }
          }
          return mentionSerializeText(tabId, tab);
        } catch {
          return mentionSerializeText(tabId, knownTabs.get(tabId));
        }
      },
    },
  };
}

module.exports.inject = ['slots', 'remote'];
module.exports.apply = function(ctx) {
  ctx.effect(async () => await ctx.remote.$mount(remote));
  ctx.inject(['remote.chromeUseStatus'], (scope) => {
    const read = () => scope.remote.chromeUseStatus.read();
    const pair = () => scope.remote.chromeUseStatus.pair();
    scope.slots.inject('settings.section', () => scope.slots.register({ name: 'settings.section', id: 'dsh-chrome-use', order: 30, label: () => 'dsh-chrome-use', inject: () => ({ read, pair }) }, StatusPage));
  });
  // The @ source is optional on purpose: a Harness without the input-trigger
  // service must still get the settings page, so this is a dynamic inject
  // rather than a module-level dependency.
  ctx.inject(['remote.chromeUseStatus', 'inputTriggers'], (scope) => {
    // Cordis exposes services as properties, and some client builds only answer
    // through ctx.get(); accept either so the menu is not silently empty.
    const triggers = scope.inputTriggers ?? (typeof scope.get === 'function' ? scope.get('inputTriggers') : undefined);
    if (!triggers || typeof triggers.registerSource !== 'function') return;
    ctx.effect(() => {
      try {
        return triggers.registerSource(createMentionSource(scope));
      } catch (error) {
        // A duplicate group name (another plugin already claims it) must not
        // take the settings page down with it.
        console.warn('dsh-chrome-use: @ tab source was not registered', error);
        return undefined;
      }
    }, 'dsh-chrome-use: @ tabs');
  });
};
