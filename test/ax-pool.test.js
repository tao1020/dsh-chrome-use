import test from 'node:test';
import assert from 'node:assert/strict';
import { AxPool, axRecord } from '../extension/ax-pool.js';
import { originallyUnique, RebindCandidates } from '../extension/reference-safety.js';

test('columns preserve page and find identities, masks, properties, and never retain input fields', () => {
  const pool = new AxPool(20000);
  const scrub = name => name?.replaceAll('echo', '••••');
  let units = 0;
  const expected = [];
  for (let i = 0; i < 3200; i++) {
    const role = i % 4 ? 'button' : 'checkbox';
    const name = i % 5 ? 'x'.repeat(1024) + i : `echo${i}`;
    const frameId = i % 50 ? undefined : `frame${i}`;
    const flags = [{ disabled: false }, { checked: 'mixed', disabled: true }, { selected: true, expanded: false, required: false }, {}][i % 4];
    const node = { frameId, backendDOMNodeId: i + 1, role: { value: role }, name: { value: name }, value: { value: 'not-for-storage' },
      properties: Object.entries(flags).map(([name, value]) => ({ name, value: { value } })) };
    if (i % 7 === 0) node.properties.push({ name: 'value', value: { value: 'not-for-storage' } });
    pool.add(node, scrub);
    const displayName = scrub(name) === name ? undefined : scrub(name);
    units += name.length + role.length + (frameId?.length ?? 0) + (displayName?.length ?? 0);
    const row = { frameId, backendNodeId: i + 1, role, name, displayName, flags: Object.keys(flags).length ? flags : undefined };
    assert.deepEqual(axRecord(node, scrub), row);
    expected.push(row);
    node.name.value = 'renamed';
    if (node.properties.length) node.properties[0].value.value = 'mutated';
  }
  pool.seal();
  assert.equal(pool.textUnits, units);
  assert.equal(pool.length, expected.length);
  assert.equal(pool.ids.length, expected.length);
  for (let i = 0; i < pool.length; i++) assert.deepEqual(pool.at(i), expected[i]);
  assert.doesNotMatch(JSON.stringify(pool), /not-for-storage|mutated|renamed/);
});

test('labels outside a requested page still prevent ambiguous rebinding', () => {
  const pool = new AxPool(4100);
  const label = 'X'.repeat(1200);
  for (let i = 0; i < 4100; i++) pool.add({ backendDOMNodeId: i + 1, name: { value: label + (i % 4099) }, role: { value: 'button' } });
  pool.seal();
  const snapshot = { pool, id: 'current', expiresAt: Date.now() + 60000 };
  const candidates = new RebindCandidates();
  candidates.add(pool.at(0));
  candidates.add(pool.at(1));
  pool.countCandidates(candidates);
  for (const i of [0, 1]) {
    const row = { ...pool.at(i), source: snapshot.id };
    assert.equal(candidates.unique(row), i === 1);
    assert.equal(originallyUnique(row, snapshot), i === 1);
    assert.equal(originallyUnique(row, { ...snapshot, id: 'other' }), false);
  }
});
