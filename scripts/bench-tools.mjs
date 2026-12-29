// Offline only. Run under DSH's Electron Node runtime for ASAR access.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const host = createRequire(resolve(process.env.DSH_INSTALL_DIR, 'package.json'));
const { NativeToolRegistry, ToolStep } = host('@deepseek-ai/dsh-tools/pipeline');
const { projectToolSchema } = host('@deepseek-ai/dsh-tools');
const { renderToolsSdk } = host('@deepseek-ai/dsh-tool-registry-ptc');
const { apply } = await import(process.argv[2] ? pathToFileURL(resolve(process.argv[2], 'src/index.js')).href : '../src/index.js');
const dir = process.env.DSH_BENCH_TOKENIZER_DIR;
const tokenizer = dir && createRequire(resolve(dir, 'package.json'))('js-tiktoken').getEncoding('o200k_base');
delete process.env.DSH_CHROME_USE_ALLOWED_ACTIONS;
const agent = { id: 'test' };
const signal = new AbortController().signal;
async function catalog(mode) {
  process.env.DSH_CHROME_USE_TOOL_MODE = mode;
  const tools = new NativeToolRegistry();
  await apply({ tools, effect: async () => {}, inject: () => {} });
  return tools;
}
function measure(step) {
  const schemas = step.declarations.map(tool => projectToolSchema(tool, true));
  // Like PtcToolRegistry.renderSdk, add the output omitted by native projection.
  const sdk = renderToolsSdk(schemas.map((schema, i) => ({ ...schema, output: step.declarations[i].output.schema })));
  const bindings = [...sdk.matchAll(/^tools\.(chrome_\w+): /gm)].map(match => match[1]);
  assert.deepEqual(bindings.sort(), schemas.map(schema => schema.name).sort());
  if (bindings.includes('chrome_load_tools')) assert.match(sdk, /requested: string\[\]/);
  const json = JSON.stringify(schemas);
  return { count: step.declarations.length, bytes: Buffer.byteLength(json), tokens: tokenizer?.encode(json).length ?? null };
}
const full = ToolStep.capture(await catalog('static'), agent);
const tools = await catalog('tiered');
const initial = ToolStep.capture(tools, agent);
const loader = tools.get('chrome_load_tools', agent);
const report = { host: host('./package.json').version, static: measure(full), initial: measure(initial) };
if (loader) {
  const other = { id: agent.id };
  assert.equal(tools.get('chrome_batch', agent), undefined);
  await loader.execute({ tools: ['batch', 'fill_many', 'select'] }, { agent, signal });
  const next = ToolStep.capture(tools, agent);
  const batch = tools.get('chrome_batch', agent);
  assert.ok(batch && next.declares(batch) && !initial.declares(batch));
  assert.equal(tools.get('chrome_batch', other), undefined);
  assert.deepEqual(measure(ToolStep.capture(tools, other)), report.initial);
  report.afterThree = measure(next);
  await loader.execute({ tools: loader.parameters.properties.tools.items.enum }, { agent, signal });
  const all = ToolStep.capture(tools, agent);
  for (const tool of full.declarations) {
    const loaded = tools.get(tool.name, agent);
    assert.ok(all.declares(loaded));
    assert.deepEqual(projectToolSchema(loaded, true), projectToolSchema(tool, true));
  }
  report.all = measure(all);
}
console.log(JSON.stringify(report));
