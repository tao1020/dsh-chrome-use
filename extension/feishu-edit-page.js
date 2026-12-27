// Executed in a main-frame isolated world. No editor internals, clipboard
// permissions or page-provided code. An invocation dispatches at most once;
// all asynchronous work after dispatch is strictly observation.
export async function feishuEditPage(input) {
  const { step, url, target, title } = input;
  const samePage = () => location.origin + location.pathname.replace(/\/+$/, '') === url;
  const visible = el => el?.isConnected && el.getClientRects().length &&
    !el.closest('[hidden],[inert],[aria-hidden="true"]') && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const all = (root, selector) => [...root.querySelectorAll(selector)].filter(visible);
  const only = nodes => nodes.length === 1 ? nodes[0] : null;
  const text = el => (el?.textContent ?? '').replace(/[\u200B\uFEFF]/g, '').replace(/\u00a0/g, ' ');
  const clean = el => text(el).replace(/\s+/g, ' ').trim();
  const blocked = reason => ({ blocked: reason, sent: false });
  if (!samePage() || window !== top || all(document, '[role="dialog"][aria-modal="true"],input[type="password"],iframe[src*="captcha"]').length) {
    return blocked('page_changed_or_blocked');
  }

  if (['home', 'menu', 'create', 'entries'].includes(step)) {
    const tree = only(all(document, '#workspace-personal-tree'));
    if (!tree) return blocked('personal_tree_missing');
    const tokens = [];
    for (const node of all(tree, '.workspace-tree-view-node[data-node-uid]')) {
      const uid = new URLSearchParams(node.getAttribute('data-node-uid'));
      // Accept only explicitly marked root children, not nested wiki links.
      if (uid.get('rootNodeId') === 'PERSONAL' && uid.get('level') === '1' && uid.get('wikiToken')) tokens.push(uid.get('wikiToken'));
    }
    if (step === 'entries') return { tokens };
    const button = only(all(document, '[data-root-drag-id="PERSONAL"] .personal-tree-trigger-group .workspace-area-root-create-btn'));
    if (!button || button.closest('[disabled],[aria-disabled="true"]')) return blocked('personal_create_unavailable');
    const items = all(document, '[role="menuitem"]').filter(el => /^(文档|Docs?|Document)$/i.test(clean(el)));
    if (step === 'create') {
      if (!items.length) return { waiting: true };
      const item = only(items);
      const menu = item?.closest('[role="menu"]');
      const controls = button.getAttribute('aria-controls');
      if (!menu || (controls && !document.getElementById(controls)?.contains(item)) ||
          item.closest('[disabled],[aria-disabled="true"]') || !document.hasFocus() ||
          menu.querySelector('[role="menuitem"][aria-expanded="true"]')) return blocked('ambiguous_menu');
      item.click();
      return { sent: true, tokens };
    }
    if (items.length) return blocked('close_existing_menu');
    if (step === 'menu') {
      if (!document.hasFocus()) return blocked('document_not_focused');
      button.click();
    }
    return { ready: true };
  }

  const root = only(all(document, '.page-main-item.editor .editor-container, .docx-editor [data-docx-body]'));
  if (!root || root.closest('[aria-readonly="true"],[data-readonly="true"]')) return blocked('editor_unavailable');
  const blocks = () => [...root.querySelectorAll('[data-block-id]')].filter(el => {
    if (['page', 'back_ref_list'].includes(el.dataset.blockType)) return false;
    for (let p = el.parentElement; p && p !== root; p = p.parentElement) {
      if (p.hasAttribute('data-block-id') && p.dataset.blockType !== 'page') return false;
    }
    return true;
  });
  const titleLine = () => only(all(document, '.page-main-item.editor .page-title .ace-line, .page-main-item.editor .docx-title-block .ace-line, .page-main-item.editor [data-docx-title] .ace-line'));
  if (step === 'verifyTitle') return { matches: Boolean(titleLine()) && text(titleLine()) === title };
  const list = blocks();
  if (step === 'ready') return { ready: Boolean(titleLine() && list.length && document.readyState !== 'loading') };
  const fresh = step === 'title' || step === 'initial';
  const node = fresh ? only(list) : only(list.filter(el => el.dataset.blockId === target.id));
  if (!node || !visible(node) || !['paragraph', 'text'].includes(node.dataset.blockType) || !node.dataset.recordId) return blocked('target_not_rendered');
  const index = list.indexOf(node);
  const neighbor = el => el && ({ id: el.dataset.blockId, record: el.dataset.recordId, type: el.dataset.blockType,
    text: text(el), links: [...el.querySelectorAll('a[href]')].map(link => [text(link), link.href]) });
  const context = () => JSON.stringify([neighbor(list[index - 1]), neighbor(node), neighbor(list[index + 1])]);
  const stamp = context();
  if (fresh) {
    if (text(node) || !titleLine() || text(titleLine()) !== (step === 'title' ? '' : title)) return blocked('not_new_blank_document');
  } else {
    if (node.dataset.recordId !== target.record || list.filter(el => el.dataset.recordId === target.record).length !== 1 || text(node) !== target.text ||
        (list[index - 1]?.dataset.recordId ?? null) !== target.previous || (list[index + 1]?.dataset.recordId ?? null) !== target.next ||
        (input.stamp && input.stamp !== stamp)) return blocked('block_changed');
  }
  const line = step === 'title' ? titleLine() : only(all(node, '.ace-line'));
  const area = line?.closest('[contenteditable="true"]');
  if (!area || !line.isContentEditable || !visible(area) || line.closest('[aria-readonly="true"],[aria-disabled="true"]') ||
      line.querySelector('[contenteditable="false"],img,iframe,button,input,textarea') ||
      (step !== 'title' && text(line) !== text(node))) return blocked('not_editable_plain_line');
  if (step === 'probe') return { stamp };
  if (!['title', 'initial', 'replace', 'insertAfter', 'append'].includes(step)) return blocked('unknown_step');
  if (!document.hasFocus() || document.visibilityState !== 'visible') return blocked('document_not_focused');

  const saveState = () => {
    const indicator = only(all(document, '[data-save-status],.docs-save-status,.suite-docs-save-status,[data-testid="save-status"]')
      .filter(el => !root.contains(el) && !el.isContentEditable));
    const label = indicator?.dataset.saveStatus || clean(indicator) || indicator?.getAttribute('aria-label') || '';
    if (/^(保存中|同步中|正在保存|正在同步|saving|syncing)[.…。]*$/i.test(label)) return 'busy';
    if (/^(已保存|已同步|已保存至云端|已同步至云端|saved|synced|all changes saved)$/i.test(label)) return 'saved';
    return label ? 'other' : 'absent';
  };
  if (['busy', 'other'].includes(saveState())) return blocked('save_not_idle');
  const clipboardData = new DataTransfer();
  const after = step === 'append' || step === 'insertAfter';
  clipboardData.setData('text/plain', step === 'title' ? title : (after && text(node) ? '\n' : '') + input.text);
  if (step !== 'title') clipboardData.setData('text/html', (after && text(node) ? '<p><br></p>' : '') + input.html);
  area.focus({ preventScroll: true });
  const selection = document.getSelection();
  const range = document.createRange();
  range.selectNodeContents(line);
  if (step !== 'replace') range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
  const live = blocks();
  if (document.activeElement !== area || !document.hasFocus() || !samePage() || !line.isConnected || !line.isContentEditable ||
      !visible(line) || list.length !== live.length || live.some((el, i) => el !== list[i]) || context() !== stamp ||
      (fresh && (!titleLine() || text(titleLine()) !== (step === 'title' ? '' : title))) ||
      line.closest('[contenteditable]') !== area || (step === 'title' ? line !== titleLine() : !node.contains(line)) ||
      selection.rangeCount !== 1 || !line.contains(selection.anchorNode) || !line.contains(selection.focusNode) ||
      selection.getRangeAt(0).compareBoundaryPoints(Range.START_TO_START, range) !== 0 ||
      selection.getRangeAt(0).compareBoundaryPoints(Range.END_TO_END, range) !== 0 ||
      (step === 'replace' ? selection.toString().replace(/[\u200B\uFEFF]/g, '') !== target.text : !selection.isCollapsed)) {
    return blocked('focus_or_selection_changed');
  }
  let busy = false, saved = false;
  const observe = () => {
    const state = saveState();
    if (state === 'busy') busy = true;
    saved = busy && state === 'saved';
  };
  const observer = new MutationObserver(observe);
  try {
    observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['data-save-status', 'aria-label'] });
    const handled = !line.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true, composed: true }));
    observe();
    const until = performance.now() + 2600;
    while (handled && !saved && samePage() && performance.now() < until) await new Promise(resolve => setTimeout(resolve, 80));
    return { sent: true, handled, saved: samePage() && saved, titleMatches: step !== 'title' || text(titleLine()) === title };
  } finally { observer.disconnect(); }
}
