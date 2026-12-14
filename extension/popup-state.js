// The popup can hold several harness connections, so the pairing form is never
// hidden: a user with one connection may want to add a second. Keep the view
// model pure so the states are testable without a DOM.
export function popupState({ connections = [], reconnecting = false } = {}, t = key => key) {
  const rows = connections.map(connection => connectionRow(connection, t));
  const connectedCount = rows.filter(row => row.connected).length;
  const connected = connectedCount > 0;
  const paired = rows.length > 0;
  return {
    connected,
    paired,
    connectedCount,
    reconnecting: Boolean(reconnecting) && !connected,
    statusText: connected
      ? t('statusConnected', [String(connectedCount)])
      : reconnecting
        ? t('statusWaiting')
        : paired
          ? t('statusPaired')
          : t('statusUnpaired'),
    connections: rows,
  };
}

export function connectionRow({ port, host = null, connected = false, version = null, name = null, error = '' } = {}, t = key => key) {
  const state = connected ? 'connected' : error ? 'error' : 'saved';
  // A non-default host is the interesting part of the row: without it two
  // connections on the same port look identical.
  const remote = host && host !== '127.0.0.1' && host !== 'localhost';
  const address = remote ? (host.includes(':') ? `[${host}]` : host) : null;
  const endpoint = address ? `${address}:${port}` : String(port);
  return {
    port,
    host: host || null,
    name: name || null,
    state,
    connected: Boolean(connected),
    // A harness may name itself when it connects; the port stays visible so the
    // popup still tells the user exactly which bridge the row refers to.
    title: name ? `${name} · ${endpoint}` : address ? endpoint : t('portTitle', [String(port)]),
    meta: connected
      ? version ? t('metaConnectedVersion', [version]) : t('metaConnected')
      : error
        ? t('metaDisconnected')
        : t('metaSaved'),
    error: error || '',
    hint: error ? t('harnessHint') : '',
    canConnect: !connected,
    canForget: true,
  };
}
