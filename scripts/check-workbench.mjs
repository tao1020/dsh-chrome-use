import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { workbench } from '../src/workbench.js';

// End-to-end only on the integration runner's localhost fixture and temporary profile.
export async function checkWorkbench({ action, pageEval, driverEval, tabId, stateDir }) {
  const context = { bridge: { call: action }, stateDir, owner: 'integration' };
  const tool = (name, args) => workbench(name, { tabId, ...args }, context);
  const recipe = args => tool('workflow', args);
  await action('activate', { tabId });
  await pageEval(`(() => {
    const button = document.createElement('button');
    button.id = 'show'; button.textContent = 'Show panel';
    const panel = document.createElement('div'); panel.id = 'panel'; panel.hidden = true;
    panel.textContent = 'Panel ready'; panel.style.cssText = 'background:#2af;height:120px';
    window.showCount = 0;
    button.onclick = () => { window.showCount++; panel.hidden = false; };
    document.body.replaceChildren(button, panel); scrollTo(0,0); return true;
  })()`);
  const start = await recipe({ op: 'start' });
  assert.equal(start.status, 'awaiting_user');
  const clickAt = async expression => {
    const { x, y } = await pageEval(`(() => { const r=(${expression}).getBoundingClientRect(); return { x:r.x+r.width/2,y:r.y+r.height/2 }; })()`);
    const method = 'Input.dispatchMouseEvent';
    await assert.rejects(action('cdp', { tabId, method, params: { type: 'mousePressed', x, y, button: 'left', clickCount: 1 } }), /RECORDING_ACTIVE/);
    // Only the temporary integration driver simulates the human's trusted input.
    for (const type of ['mousePressed','mouseReleased']) {
      const params = { type, x, y, button: 'left', clickCount: 1 };
      await driverEval(`globalThis.__dshIntegration.command(${tabId}, '${method}', ${JSON.stringify(params)}, new AbortController().signal)`);
    }
  };
  await clickAt('document.documentElement.lastElementChild');
  await clickAt('document.querySelector("#show")');
  const recorded = await recipe({ op: 'stop', token: start.token });
  assert.equal(recorded.saved, true, JSON.stringify(recorded));
  assert.equal(recorded.steps.length, 1);
  assert.equal(recorded.steps[0].name, 'Show panel');
  const preview = await recipe({ op: 'preview', workflowId: recorded.workflowId });
  for (const op of ['run', 'resume']) assert.equal((await recipe({ op, receiptId: preview.receiptId })).status, 'dispatched');
  assert.equal(await pageEval('window.showCount'), 2);
  const receipt = await workbench('receipt', { receiptId: preview.receiptId }, context);
  assert.equal(receipt.steps.length, 1);
  console.log('integration ok: real user events recorded, replayed once; resume did not repeat');

  await pageEval(`(() => {
    const table = document.createElement('table'); table.id='data';
    table.createTHead().insertRow().insertCell().textContent='Id';
    const cell = table.createTBody().insertRow().insertCell(); cell.textContent='001';
    const next = document.createElement('button'); next.id='next'; next.textContent='Next';
    next.onclick=()=>{cell.textContent='002';next.disabled=true};
    document.body.replaceChildren(table,next); return true;
  })()`);
  const data = await tool('table_export', { selector: '#data', next: '#next', expectedRows: 2, keyColumn: 0, format: 'json' });
  assert.equal(data.status, 'ok', JSON.stringify(data));
  assert.deepEqual(JSON.parse(await readFile(data.path,'utf8')).rows, [['001'],['002']]);
  await pageEval(`(() => {
    const box = document.createElement('div'); box.id='box'; box.style='height:80px;overflow:auto';
    const grid = document.createElement('div'); grid.role='grid'; grid.style='height:200px';
    const row = document.createElement('div'); row.role='row';
    const cell = document.createElement('div'); cell.role='gridcell'; cell.textContent='0';
    row.append(cell); grid.append(row); box.append(grid); document.body.replaceChildren(box);
    box.onscroll=()=>{cell.textContent=String(box.scrollTop)}; return true;
  })()`);
  const virtual = await tool('table_export', { selector: '[role=grid]', scroller: '#box', expectedRows: 3, keyColumn: 0, format: 'xlsx' });
  assert.equal(virtual.status, 'ok', JSON.stringify(virtual));
  assert.equal(await pageEval('document.querySelector("#box").scrollTop'), 0);
  console.log('integration ok: table pagination, virtual ARIA grid and scroll restoration');

  await pageEval(`(() => {
    const button = document.createElement('button'); button.textContent='Show details';
    const details = document.createElement('div'); details.style='height:160px;background:#036';
    details.textContent='Verified panel'; window.taps=0;
    button.onclick=()=>{ window.taps++; document.body.append(details); };
    document.body.replaceChildren(button); scrollTo(0,0); return true;
  })()`);
  const before = await tool('checkpoint', {});
  const { ref } = (await action('find', { tabId, role: 'button', name: 'Show details' })).elements[0];
  const result = await tool('action_diff', { action: 'click', ref, expect: { textContains: 'Verified panel' } });
  assert.equal(result.passed, true, JSON.stringify(result.errors));
  assert.equal(await pageEval('window.taps'), 1);
  assert.equal((await workbench('receipt', { receiptId: result.receiptId }, context)).status, 'dispatched');
  const after = await tool('checkpoint', {});
  const comparison = await workbench('compare', { baselineId: before.checkpointId, candidateId: after.checkpointId }, context);
  assert.equal(comparison.verdict, 'not_evaluated');
  assert.equal(comparison.changed, true);
  const report = await tool('test_report', { name: 'Missing element', expect: { textContains: 'not present' } });
  assert.equal(report.passed, false);
  console.log('integration ok: frontend click once, action receipt, saved baselines, expected failure');
}
