import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

// The reserved fixture port, kept in sync with FIXTURE_PORT in src/port-selector.js.
export const FIXTURE_PORT = 18792;
export const FIXTURE_HOST = '127.0.0.1';

const html = await readFile(new URL('../test/fixtures/page.html', import.meta.url));
const editors = await readFile(new URL('../test/fixtures/editors.html', import.meta.url));
const iframe = '<!doctype html><title>iframe</title><button id="inside">iframe 内按钮</button><p id="iframe-result">iframe：未点击</p><script>document.querySelector("#inside").onclick = () => { document.querySelector("#iframe-result").textContent = "iframe：已点击"; };</script>';
const iframePage = '<!doctype html><title>iframe 测试页</title><h1>同源 iframe</h1><iframe src="/iframe" title="测试 iframe"></iframe><p><a href="/">返回测试页</a></p>';
// Password managers inject their own chrome-extension:// frames into forms with a
// password field, and Chrome then refuses to attach the debugger to that tab.
const formsPage = '<!doctype html><title>表单测试页（含密码框）</title><h1>表单测试页</h1><label for="user">用户名</label><input id="user" autocomplete="off"><label for="pw">密码</label><input id="pw" type="password" value="fixture-only"><p id="form-note">含密码框的页面可能被 Chrome 拒绝调试，用于验证错误提示。</p><p><a href="/">返回测试页</a></p>';

// Both the CLI and scripts/integration.mjs use this server. The start function
// resolves with the address it actually bound, so port 0 can pick a free port
// on a machine that already runs a fixture on the reserved one.
export function start(port = FIXTURE_PORT, host = FIXTURE_HOST) {
  let boundPort = port;
  const server = createServer((req, res) => {
    if (req.headers.host !== `${host}:${boundPort}`) { res.writeHead(403); res.end(); return; }
    res.setHeader('Cache-Control', 'no-store');
    const url = new URL(req.url, `http://${host}:${boundPort}`);
    if (url.pathname === '/expected-error') { res.writeHead(503); res.end('intentional test error'); return; }
    if (url.pathname === '/json') {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ ok: true, source: 'fixture', ...(url.searchParams.get('case') === 'click-expectation' && { message: '本机测试😀' }) }));
      return;
    }
    if (url.pathname === '/slow') {
      const ms = Math.min(Math.max(Number(url.searchParams.get('ms')) || 500, 0), 5000);
      setTimeout(() => { res.setHeader('Content-Type', 'text/plain; charset=utf-8'); res.end(`slow response after ${ms}ms`); }, ms);
      return;
    }
    if (url.pathname === '/download') {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="dsh-fixture.txt"');
      res.end('fixture download file\n');
      return;
    }
    if (url.pathname === '/iframe') { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(iframe); return; }
    if (url.pathname === '/frame') { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(iframePage); return; }
    if (url.pathname === '/forms') { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(formsPage); return; }
    if (url.pathname === '/editors') { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(editors); return; }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(url.pathname === '/second' ? '<!doctype html><title>Second test page</title><h1>第二页</h1><a href="/">返回测试页</a>' : html);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      boundPort = server.address().port;
      const origin = `http://${host}:${boundPort}`;
      const close = () => new Promise(done => {
        // Chrome keeps connections alive, and server.close() alone would wait
        // for them until the test's own timeout.
        server.closeAllConnections?.();
        server.close(() => done());
      });
      resolve({ server, host, port: boundPort, origin, close });
    });
  });
}

export function log(origin) {
  console.log(`Fixture: ${origin}/`);
}

// `node scripts/fixture.mjs` keeps working exactly as before.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { origin, close } = await start();
  log(origin);
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => close().then(() => process.exit(0)));
}
