import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, rename, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const target = process.argv[2] ?? 'all';
if (!['all', 'native', 'wasm'].includes(target)) throw new Error('usage: node scripts/build-rust.mjs [native|wasm]');

async function build(dir, flags, library, output) {
  const destination = join(root, output);
  const artifacts = join(root, dir, 'target');
  const cwd = join(root, dir);
  const env = { ...process.env };
  if (dir === 'wasm') {
    // Rust can embed the local standard-library path in panic messages even
    // with debug symbols stripped. Keep the shipped module reproducible.
    const sysroot = execFileSync('rustc', ['--print', 'sysroot'], { cwd, encoding: 'utf8' }).trim();
    // With rust-src installed rustc translates /rustc/<commit> to a local
    // source tree. Map it back so a minimal CI toolchain emits the same bytes.
    const version = execFileSync('rustc', ['-vV'], { cwd, encoding: 'utf8' });
    const commit = version.match(/^commit-hash: ([a-f0-9]{40})$/m)?.[1];
    if (!commit) throw new Error('Wasm build requires a rustc with a known commit hash');
    const prior = env.CARGO_ENCODED_RUSTFLAGS?.split('\x1f') ?? env.RUSTFLAGS?.trim().split(/\s+/) ?? [];
    env.CARGO_ENCODED_RUSTFLAGS = [...prior.filter(Boolean), `--remap-path-prefix=${sysroot}=/rust`,
      `--remap-path-prefix=${join(sysroot, 'lib/rustlib/src/rust')}=/rustc/${commit}`,
      `--remap-path-prefix=${cwd}=/wasm`].join('\x1f');
  }
  execFileSync('cargo', ['build', '--locked', '--release', '--target-dir', artifacts, ...flags], {
    cwd, env, stdio: 'inherit',
  });
  // Never truncate a dynamic library mmap'ed by a running DSH process.
  const tmp = `${destination}.${process.pid}.tmp`;
  await copyFile(join(artifacts, library), tmp);
  await rename(tmp, destination);
  console.log(`${output}: ${(await stat(destination)).size} bytes`);
}

if (target !== 'native') {
  const arch = 'wasm32-unknown-unknown';
  await build('wasm', ['--target', arch], `${arch}/release/chrome_use_core.wasm`, 'extension/core.wasm');
}
if (target !== 'wasm') {
  await mkdir(join(root, 'native/bin'), { recursive: true });
  const lib = process.platform === 'win32' ? 'chrome_use_native.dll' : `libchrome_use_native.${process.platform === 'darwin' ? 'dylib' : 'so'}`;
  await build('native', [], `release/${lib}`, `native/bin/core-${process.platform}-${process.arch}.node`);
}
