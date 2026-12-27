// Native-shape tool definitions for the diagnostics tools. Shape validation is
// done by extension/protocol.js validateArgs(); cross-field rules for the
// diagnostics-only arguments live in src/diagnostics.js.

const tabId = { type: 'integer', minimum: 1, description: 'Claimed tab ID.' };
const checkpointId = { type: 'string', maxLength: 80, allowEmpty: false, description: 'ID returned by chrome_checkpoint.' };
const fullPage = { type: 'boolean', description: 'Capture the full page instead of the viewport.' };
const settleMs = { type: 'integer', minimum: 0, maximum: 5000, description: 'Stability wait budget in ms; default 1200. 0 skips the wait.' };
const label = { type: 'string', maxLength: 120, allowEmpty: true, description: 'Short label for this checkpoint or report.' };
const threshold = { type: 'number', minimum: 0, maximum: 255, description: 'Per-channel pixel tolerance (0-255); default 8.' };
const ignoreRegions = {
  type: 'array',
  maxItems: 20,
  description: 'Pixel rectangles excluded from the pixel diff (clamped to the image).',
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['x', 'y', 'width', 'height'],
    properties: {
      x: { type: 'integer', minimum: 0, maximum: 20000 },
      y: { type: 'integer', minimum: 0, maximum: 20000 },
      width: { type: 'integer', minimum: 1, maximum: 20000 },
      height: { type: 'integer', minimum: 1, maximum: 20000 },
    },
  },
};
const expect = {
  type: 'object',
  additionalProperties: false,
  description: 'Optional assertions. Without expectations the run is reported as not evaluated, not as a pass.',
  properties: {
    urlContains: { type: 'string', maxLength: 2048, allowEmpty: false },
    titleContains: { type: 'string', maxLength: 500, allowEmpty: false },
    textContains: { type: 'string', maxLength: 500, allowEmpty: false },
    noConsoleErrors: { type: 'boolean' },
    noFailedRequests: { type: 'boolean' },
    noChallenge: { type: 'boolean' },
    minInteractive: { type: 'integer', minimum: 0, maximum: 10000 },
    maxChangedElements: { type: 'integer', minimum: 0, maximum: 10000 },
    maxPixelDiffRatio: { type: 'number', minimum: 0, maximum: 1 },
  },
};
const ref = { type: 'string', maxLength: 100, allowEmpty: false, description: 'Element ref from a fresh chrome_snapshot; ref targets are refreshed before acting.' };
const selector = { type: 'string', maxLength: 500, allowEmpty: false, description: 'CSS selector in the top-level page.' };
const actionProperties = {
  ref,
  selector,
  x: { type: 'integer', minimum: 0, maximum: 100000 },
  y: { type: 'integer', minimum: 0, maximum: 100000 },
  text: { type: 'string', maxLength: 10000, allowEmpty: true, description: 'Text for fill; this module does not persist it in its artifacts.' },
  value: { type: 'string', maxLength: 1000, allowEmpty: true, description: 'Option value or label for select.' },
  mode: { type: 'string', enum: ['auto', 'trusted'], description: 'Click mode.' },
  button: { type: 'string', enum: ['left', 'right', 'middle'], description: 'Click button; default left.' },
  count: { type: 'integer', minimum: 1, maximum: 1, description: 'Fixed to 1: multi-clicks are intentionally unsupported.' },
};

export const diagnosticsTools = [
  {
    name: 'chrome_checkpoint',
    description: 'Save a local diagnostic checkpoint for a claimed tab: PNG screenshot, sanitized DOM and AX, URL/title, layout and interactive elements, network and console summary. Waits briefly for network/DOM stability. Writes only inside the host-provided private session directory. URL query strings and common secret patterns are removed on a best-effort basis; screenshots are raw page pixels and other page content may still be sensitive, so review artifacts before sharing. Returns a checkpointId and file paths (not raw page content).',
    parameters: { type: 'object', properties: { tabId, fullPage, settleMs, label }, required: ['tabId'], additionalProperties: false },
  },
  {
    name: 'chrome_compare',
    description: 'Compare saved checkpoints (baselineId + candidateId, no browser calls), compare a saved baseline with the claimed tab (baselineId + tabId), or diagnose the claimed tab alone (tabId only). Produces local before/after/diff PNGs, structured DOM/AX/URL/layout/network/console diffs, optional expectations, saved evidence and a script-free HTML report under the private session directory. Expectation failures return passed=false with the report saved; without expectations the verdict is not_evaluated rather than pass. Does not click/fill/hover/select.',
    parameters: { type: 'object', properties: { tabId, baselineId: checkpointId, candidateId: checkpointId, ignoreRegions, expect, threshold, settleMs, fullPage, label }, required: [], additionalProperties: false },
  },
  {
    name: 'chrome_action_diff',
    description: 'Capture before, run exactly one single click/fill/hover/select once (never retried), wait for stability, capture after, then diff pixels, DOM, AX, URL, layout, network and console and save evidence plus a script-free HTML report. Ref targets are checked against a fresh AX snapshot before dispatch; multi-click is unsupported. Optional baselineId uses that saved checkpoint as the before image. An action error or unknown outcome still saves the failure report and returns passed=false. Fill text is not written into this module\'s summary/report artifacts; its error text is scrubbed on a best-effort basis. Pattern redaction is not a guarantee for free-form content or screenshots.',
    parameters: { type: 'object', properties: { tabId, action: { type: 'string', enum: ['click', 'fill', 'hover', 'select'] }, ...actionProperties, baselineId: checkpointId, ignoreRegions, expect, threshold, settleMs, fullPage, label }, required: ['tabId', 'action'], additionalProperties: false },
  },
  {
    name: 'chrome_test_report',
    description: 'Run a named single-page diagnostic or regression check on a claimed tab with optional one-shot click/fill/hover/select and optional expectations, and save PNG/DOM/AX evidence plus a script-free HTML report. Without action it captures the current page (or compares against baselineId); with action it runs once and diffs before/after (or baseline/after). Without expectations the verdict is not_evaluated, not pass. Same best-effort redaction, path and budget limits as chrome_action_diff.',
    parameters: { type: 'object', properties: { tabId, name: label, baselineId: checkpointId, action: { type: 'object', additionalProperties: false, required: ['type'], properties: { type: { type: 'string', enum: ['click', 'fill', 'hover', 'select'] }, ...actionProperties } }, ignoreRegions, expect, threshold, settleMs, fullPage }, required: ['tabId'], additionalProperties: false },
  },
];
