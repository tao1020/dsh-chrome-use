// Limits on retained rows and UTF-16 code units, not a V8 heap estimate.
// Reserve child rows too: the position index grows as frames are paged.
const MAX_OFFSET = 100000;
const MAX_ROWS = 200000;
const MAX_TEXT = 16 * 1024 * 1024;

export function clearSnapshot(state) {
  clearTimeout(state.snapshotTimer);
  state.snapshotTimer = null;
  state.snapshot = null;
}

// Do not evict another chat's valid cursor. A caller denied admission can
// still request a live slice using the existing offset-only protocol.
function retain(attached, state, snapshot) {
  const now = Date.now();
  if (snapshot.total > MAX_OFFSET + 1 || snapshot.expiresAt <= now) return false;
  let rows = snapshot.total;
  let text = snapshot.textUnits;
  for (const tab of attached.values()) {
    if (!tab.snapshot) continue;
    if (tab.snapshot.expiresAt <= now) {
      clearSnapshot(tab);
      continue;
    }
    rows += tab.snapshot.total;
    text += tab.snapshot.textUnits;
  }
  if (rows > MAX_ROWS || text > MAX_TEXT) return false;
  state.snapshot = snapshot;
  state.snapshotTimer = setTimeout(() => {
    if (state.snapshot === snapshot) clearSnapshot(state);
  }, snapshot.expiresAt - now);
  state.snapshotTimer.unref?.();
  return true;
}

export function pagination(attached, state, snapshot, end, continuing) {
  if (end >= snapshot.total) return { truncated: false };
  if (end > MAX_OFFSET) return { truncated: true, paginationNote: 'Offset limit reached. Narrow the region or use chrome_find; more rows remain.' };
  if (continuing || retain(attached, state, snapshot)) {
    return { truncated: true, snapshotId: snapshot.id, nextOffset: end };
  }
  return { truncated: true, nextOffset: end, paginationNote: 'Cache limit reached. For a live read, use nextOffset as offset with the same scope and no snapshotId. Rows may move and previous refs may expire.' };
}
