import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { workflow } from '../src/workflows.js';
import { receipts } from '../src/receipts.js';
import { validateArgs } from '../extension/protocol.js';

const route = 'https://example.test/demo';
const steps = [{ action: 'click', selector: '#show', name: 'Show', expect: '#dialog' }, { action: 'fill', selector: '#q', param: 'q' }];
async function fixture(t, opts = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'workflows-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const writes = [];
  const context = { dir, signal: new AbortController().signal, permit() {}, async call(action, raw) {
    const args = validateArgs(`chrome_${action}`, raw);
    if (args.op === 'perform') {
      writes.push(args.step.action);
      if (opts.lost && args.step.action === 'click') throw new Error('BROWSER_DISCONNECTED');
      return { status: args.step.action === 'click' ? 'dispatched' : 'verified' };
    }
    if (args.op === 'verify') return { status: opts.hidden ? 'unknown' : 'verified' };
    return { status: 'ready' };
  } };
  const run = args => workflow(validateArgs('chrome_workflow', { tabId: 1, ...args }), context);
  const { workflowId } = await run({ op: 'save', steps, route });
  const { receiptId } = await run({ op: 'preview', workflowId });
  const input = { receiptId, params: [{ key: 'q', value: 'must-not-land-on-disk' }] };
  return { run, context, writes, dir, input };
}

test('lost response remains unknown until a fresh check, then continues exactly at the next step', async t => {
  const opts = { lost: true, hidden: true };
  const { run, writes, input, dir } = await fixture(t, opts);
  const first = await run({ op: 'run', ...input });
  assert.deepEqual(first.steps.map(s => s.status), ['unknown', 'not_attempted']);
  assert.equal((await run({ op: 'resume', ...input })).status, 'unknown');
  opts.hidden = false;
  assert.equal((await run({ op: 'resume', ...input })).status, 'verified');
  assert.equal((await run({ op: 'run', ...input })).status, 'verified');
  assert.deepEqual(writes, ['click', 'fill']);
  assert.equal((await receipts(dir)).receipts[0].status, 'verified');
  for (const f of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (f.isFile()) assert.doesNotMatch(await readFile(join(f.parentPath, f.name), 'utf8'), /must-not-land/);
  }
});

test('exclusive marker prevents concurrent retries from replaying writes', async t => {
  const { run, writes, input } = await fixture(t);
  await Promise.all([run({ op: 'run', ...input }), run({ op: 'run', ...input })]);
  assert.deepEqual(writes, ['click', 'fill']);
});

test('workflow validates all permissions, params, route, identity and tab before dispatch', async t => {
  const { run, context, writes, input, dir } = await fixture(t);
  await assert.rejects(run({ op: 'run', receiptId: input.receiptId }), /MISSING_ARGUMENT/);
  await assert.rejects(run({ op: 'run', ...input, tabId: 9 }), /MISMATCH/);
  await assert.rejects(run({ op: 'save', steps, route: route + '?secret' }), /canonical/);
  await assert.rejects(receipts(dir, '../secret'), /UUID/);
  context.permit = name => { if (name === 'fill') throw new Error('disabled'); };
  await assert.rejects(run({ op: 'run', ...input }), /disabled/);
  assert.deepEqual(writes, []);
});
