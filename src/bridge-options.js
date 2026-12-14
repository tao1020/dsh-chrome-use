import { normalizeServerHost } from '../extension/host.js';
import { parsePort } from '../extension/protocol.js';

function publishedHost(entry, port) {
  // A bare IPv6 literal has no port. Only [IPv6]:port is unambiguous.
  const match = /^(\[[^\]]+\]|[^:]+):(\d+)$/.exec(entry);
  if (match && match[2] !== String(port)) {
    throw new Error('DSH_CHROME_USE_PUBLIC_HOST port must match DSH_CHROME_USE_PORT because the pairing code carries that port');
  }
  try {
    return normalizeServerHost(match ? match[1] : entry);
  } catch (error) {
    throw new Error(`DSH_CHROME_USE_PUBLIC_HOST: ${error.message}`, { cause: error });
  }
}

// Environment contract for the bridge. Kept out of the plugin entry so the
// standalone runner can use the same rules without loading the Cordis plugin.
export function bridgeOptions(env, baseStateDir) {
  const configured = env?.DSH_CHROME_USE_PORT?.trim();
  const options = configured ? { port: parsePort(configured), baseStateDir } : { auto: true, baseStateDir };
  const name = env?.DSH_CHROME_USE_NAME?.trim().slice(0, 40);
  const bindHost = env?.DSH_CHROME_USE_BIND_HOST?.trim();
  if (bindHost) options.bindHost = normalizeServerHost(bindHost);
  // The remembered/default port is a loopback port, so it cannot describe a
  // network address; that needs the port spelled out as well.
  if (bindHost && !configured) throw new Error('DSH_CHROME_USE_BIND_HOST needs DSH_CHROME_USE_PORT; the default remembered port is loopback-only');
  const hosts = (env?.DSH_CHROME_USE_PUBLIC_HOST ?? '').split(',').map(value => value.trim()).filter(Boolean);
  if (hosts.length) {
    if (!configured) throw new Error('DSH_CHROME_USE_PUBLIC_HOST needs DSH_CHROME_USE_PORT');
    options.publicHosts = hosts.map(host => publishedHost(host, options.port));
  }
  return name ? { ...options, name } : options;
}
