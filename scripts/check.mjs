import { readdir, readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { describeConflict, findRepositoryConflictMarkers } from './conflict-markers.mjs';

const conflicts = await findRepositoryConflictMarkers();
for (const conflict of conflicts) console.error(describeConflict(conflict));
assert.equal(conflicts.length, 0, `发现 ${conflicts.length} 处合并冲突标记`);
for (const directory of ['src', 'extension', 'scripts', 'test']) {
  for (const file of await readdir(directory)) {
    if (!/\.m?js$/.test(file)) continue;
    const result = spawnSync(process.execPath, ['--check', `${directory}/${file}`], { stdio: 'inherit' });
    assert.equal(result.status, 0, `${directory}/${file} syntax`);
  }
}
const buildCheck = spawnSync(process.execPath, ['scripts/build-client.mjs', '--check'], { stdio: 'inherit' });
assert.equal(buildCheck.status, 0, 'src/client.js is in sync with its sources and package version');
const pkg = JSON.parse(await readFile('package.json', 'utf8'));
const manifest = JSON.parse(await readFile('extension/manifest.json', 'utf8'));
assert.equal(manifest.version, pkg.version);
assert.equal(manifest.manifest_version, 3);
assert.deepEqual(manifest.permissions, ['debugger', 'tabs', 'tabGroups', 'storage', 'alarms', 'downloads', 'webNavigation', 'contextMenus', 'offscreen', 'clipboardWrite', 'clipboardRead']);
assert.equal(manifest.host_permissions, undefined);
assert.equal(manifest.content_scripts, undefined);
// CSP cannot express address ranges, so the allowed host is enforced in the popup
// and by the bridge bind address; keep the rest of the policy locked down.
assert.equal(manifest.content_security_policy.extension_pages, "script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; connect-src 'self' ws:");
assert.equal(manifest.web_accessible_resources, undefined);
const wasmBytes = await readFile('extension/core.wasm');
assert.doesNotMatch(wasmBytes.toString('latin1'), /(?:\/Users\/|\/home\/|[A-Za-z]:\\Users\\|\.rustup[\\/])/i,
  'Rebuild core.wasm with local paths remapped');
const wasm = new WebAssembly.Module(wasmBytes);
assert.deepEqual(WebAssembly.Module.imports(wasm), [], 'The packaged Wasm module must be self-contained');
const core = new WebAssembly.Instance(wasm).exports;
assert.equal(core.core_abi(), 1);
assert.equal(core.reserve.length, 1);
assert.equal(core.mask.length, 5);
assert.equal(core.match_rows.length, 3);
assert.ok(pkg.dsh.bundle.patch);
assert.equal(pkg.engines.dsh, pkg.dsh.engines.dsh, '顶层 engines.dsh 必须与 dsh.engines.dsh 一致');
// A tracked node_modules (usually a local symlink) breaks the publishing jobs:
// npm ci deletes it and the following `git diff --exit-code` then fails the run.
const trackedModules = spawnSync('git', ['ls-files', '--error-unmatch', 'node_modules'], { encoding: 'utf8' });
assert.notEqual(trackedModules.status, 0, 'node_modules 不能提交进仓库（CI 跑 npm ci 后会把它删掉，发布任务因此失败）');
console.log('Conflict markers, JavaScript syntax, generated client, package and extension manifest checks passed.');
