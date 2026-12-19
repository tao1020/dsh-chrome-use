// A budget lives for one call, not across different chats or page sessions.
// Never retain arguments of executed writes or infer progress from elapsed time.
export function planBudget({ outputBytes, noProgress }) {
  const encoder = outputBytes && new TextEncoder();
  let bytes = 0;
  let previous;
  let repeat = 0;
  return {
    exceeds(row) {
      if (!encoder) return false;
      bytes += encoder.encode(JSON.stringify(row)).length + (bytes ? 1 : 0);
      // Reserve the largest ordinary result envelope including stop metadata.
      return bytes + 128 > outputBytes;
    },
    stalled(step, row) {
      if (!noProgress) return false;
      if (!row.skipped && !['assert', 'wait'].includes(step.action)) {
        previous = undefined;
        repeat = 0;
        return false;
      }
      const { waitedMs, ...stable } = row;
      const key = JSON.stringify([row.skipped ? step.when : step, stable]);
      repeat = previous === key ? repeat + 1 : 1;
      previous = key;
      return repeat >= noProgress;
    },
  };
}
