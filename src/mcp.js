#!/usr/bin/env node
// Executable stdio MCP entry point for Codex, OpenCode and other MCP clients.
// It starts the same Bridge (port, pairing, tab leases, permissions) as the DSH
// plugin. stdout is reserved for MCP JSON-RPC; logs go to stderr.
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Bridge } from './bridge.js';
import { bridgeOptions } from './bridge-options.js';
import { createMcpServer, mcpOwner } from './mcp-server.js';

export { mcpOwner };

export function isMainEntry(metaUrl = import.meta.url, argv = process.argv) {
  const script = argv?.[1];
  if (!script) return false;
  try {
    return realpathSync(fileURLToPath(metaUrl)) === realpathSync(resolve(script));
  } catch {
    return false;
  }
}

export async function runCli({
  env = process.env,
  input = process.stdin,
  output = process.stdout,
  error = process.stderr,
  bridge: providedBridge,
  handleSignals = true,
  ...options
} = {}) {
  const baseDir = join(homedir(), '.dsh', 'dsh-chrome-use');
  const bridge = providedBridge ?? new Bridge(bridgeOptions(env, baseDir));
  const ownsBridgeStart = !providedBridge;
  if (ownsBridgeStart) {
    try {
      await bridge.start();
    } catch (startError) {
      try { await bridge.stop(); } catch { /* best effort */ }
      throw startError;
    }
  }

  let server;
  try {
    const owner = options.owner ?? mcpOwner(env);
    server = createMcpServer({
      ...options,
      bridge,
      env,
      input,
      output,
      error,
      stateDir: options.stateDir ?? baseDir,
      owner,
    });
    const stop = reason => { void server.close(reason).catch(() => {}); };
    const onSigint = () => stop('SIGINT');
    const onSigterm = () => stop('SIGTERM');
    if (handleSignals) {
      process.once('SIGINT', onSigint);
      process.once('SIGTERM', onSigterm);
    }
    try {
      await server.serve();
    } finally {
      if (handleSignals) {
        process.off('SIGINT', onSigint);
        process.off('SIGTERM', onSigterm);
      }
      try { await server.close('CLI_EXIT'); } catch { /* close is best effort here */ }
    }
  } catch (error) {
    if (server) {
      try { await server.close('CLI_ERROR'); } catch { /* best effort */ }
    } else if (typeof bridge.stop === 'function') {
      try { await bridge.stop(); } catch { /* best effort */ }
    }
    throw error;
  }
}

if (isMainEntry()) {
  runCli().then(
    () => { process.exit(0); },
    error => {
      try {
        process.stderr.write(`dsh-chrome-use-mcp: ${error?.message ?? error}\n`);
      } catch { /* ignore */ }
      process.exitCode = 1;
    },
  );
}
