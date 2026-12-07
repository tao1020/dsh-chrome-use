import { normalizeServerHost } from '../extension/host.js';
import { parsePort } from '../extension/protocol.js';

// Environment contract for the bridge. Kept out of the plugin entry so the
// standalone runner can use the same rules without loading the Cordis plugin.
export function bridgeOptions(env, baseStateDir) {
  const configured = env?.DSH_CHROME_USE_PORT?.trim();
  const options = configured ? { port: parsePort(configured), baseStateDir } : { auto: true, baseStateDir };
  const name = env?.DSH_CHROME_USE_NAME?.trim().slice(0, 40);
  const bindHost = env?.DSH_CHROME_USE_BIND_HOST?.trim();
  const withHost = bindHost ? { ...options, bindHost: normalizeServerHost(bindHost) } : options;
  // The remembered/default port is a loopback port, so it cannot describe a
  // network address; that needs the port spelled out as well.
  if (bindHost && !configured) throw new Error('DSH_CHROME_USE_BIND_HOST needs DSH_CHROME_USE_PORT; the default remembered port is loopback-only');
  return name ? { ...withHost, name } : withHost;
}
