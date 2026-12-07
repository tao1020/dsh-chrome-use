import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { PORT } from '../extension/protocol.js';

export const FIXTURE_PORT = 18792;
export const PREFERENCE_FILE = 'port.json';

// A bridge port is a long-lived identity: the extension keeps its pairing
// token per port, so a port that moves on its own looks like a broken pairing.
export function isValidPort(value) {
  return Number.isSafeInteger(value) && value >= 1024 && value <= 65535 && value !== FIXTURE_PORT;
}

export function portStateDir(baseDir, port) {
  return port === PORT ? baseDir : join(baseDir, `port-${port}`);
}

export async function readPreferredPort(file) {
  try {
    const value = JSON.parse(await readFile(file, 'utf8'));
    return isValidPort(value?.port) ? value.port : undefined;
  } catch {
    return undefined;
  }
}

export async function writePreferredPort(file, port) {
  if (!isValidPort(port)) throw new Error(`INVALID_PORT: ${port}`);
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temporary, JSON.stringify({ port }), { mode: 0o600 });
  await rename(temporary, file);
}

export function preferencePath(baseDir) {
  return join(baseDir, PREFERENCE_FILE);
}
