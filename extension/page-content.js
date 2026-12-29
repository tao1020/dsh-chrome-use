// Page-side extraction source. These strings are evaluated inside the page, so
// they must stay self-contained: no imports and no variables from this module.
// The Markdown form is deliberately approximate; readability-style
// main-content detection and boilerplate removal are out of scope.

export const textExpression = limit => `(() => {
  let text = '';
  let hasBody = false;
  const limit = ${limit};
  const walk = (doc, depth) => {
    if (!doc || depth > 2 || text.length >= limit) return;
    const body = doc.body;
    if (body) {
      if (hasBody) text += '\\n';
      hasBody = true;
      text += String(body.innerText ?? '').slice(0, limit - text.length);
    }
    for (const frame of doc.querySelectorAll('iframe')) {
      if (text.length >= limit) break;
      try { const inner = frame.contentDocument; if (inner) walk(inner, depth + 1); } catch {}
    }
  };
  walk(document, 0);
  return text;
})()`;

export const MARKDOWN_FN = String.raw`function(root, maxChars = 100001, metadata = false, complete = false, protectedInput = false) {
  const skip = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'CANVAS', 'IFRAME', 'HEAD', 'META', 'LINK']);
  const blocks = new Set(['DIV', 'SECTION', 'ARTICLE', 'MAIN', 'HEADER', 'FOOTER', 'ASIDE', 'FORM', 'FIELDSET', 'FIGURE', 'DETAILS', 'SUMMARY']);
  const clean = value => String(value ?? '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  const visible = element => {
    // Per-frame documents carry their own view; fall back to the global view
    // when a detached tree has none, and assume visible when it cannot be read.
    const view = (element.ownerDocument && element.ownerDocument.defaultView) || (typeof getComputedStyle === 'function' ? globalThis : null);
    if (!view || typeof view.getComputedStyle !== 'function') return true;
    const style = view.getComputedStyle(element);
    return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) !== 0;
  };
  const absolute = value => { try { return new URL(value, location.href).href; } catch { return ''; } };
  let visited = 0;
  let stopped = false;
  // Keep room for formatting and whitespace normalization at the boundary.
  const limit = maxChars + 256;
  const bound = (value, available) => {
    if (value.length <= available) return value;
    stopped = true;
    return value.slice(0, /[\uD800-\uDBFF]/.test(value[available - 1]) ? available - 1 : available);
  };
  const walk = (node, available, depth) => {
    if (++visited > 20000 || depth > 512 || available <= 0) { stopped = true; return ''; }
    if (node.nodeType === 3) {
      const text = String(node.nodeValue ?? '');
      if (text.length <= available) return text;
      return bound(text.replace(/[^\S\n]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/^[\t ]+(?=[\r\n]*$)/, ' '), available);
    }
    if (node.nodeType !== 1) return '';
    const tag = node.tagName;
    if (tag === 'IFRAME') {
      try { const doc = node.contentDocument; return doc && doc.body ? walk(doc.body, available, depth + 1) : ''; } catch { return ''; }
    }
    if (skip.has(tag) || !visible(node)) return '';
    const inner = () => {
      let output = '';
      // Inspect only the new fragment. Reading the accumulated string's tail
      // after each append can force V8 to flatten every prefix of a long page.
      let breaks = 0;
      for (const child of node.childNodes) {
        if (output.length >= available || visited >= 20000) { stopped = true; break; }
        const fragment = walk(child, available - output.length, depth + 1).replace(/\n{3,}/g, '\n\n');
        const joined = breaks === 2 ? fragment.replace(/^\n+/, '') : breaks === 1 ? fragment.replace(/^\n{2,}/, '\n') : fragment;
        const piece = bound(joined, available - output.length);
        if (!piece) continue;
        breaks = piece === '\n' ? breaks + 1 : piece.endsWith('\n\n') ? 2 : piece.endsWith('\n') ? 1 : 0;
        output += piece;
      }
      return output;
    };
    if (/^H[1-6]$/.test(tag)) return '\n\n' + '#'.repeat(Number(tag[1])) + ' ' + clean(inner()) + '\n\n';
    if (tag === 'PRE') {
      const code = String(node.innerText ?? '');
      // An internal cut followed by a closing fence cannot be repaired by
      // worker-side lookahead. Never put a protected value in the page script.
      if (!complete && protectedInput && code.length > 5000) {
        stopped = true;
        return '\n\n[Long code block omitted; use chrome_content with contentId=new]\n\n';
      }
      return '\n\n~~~\n' + bound(code, complete ? available : 5000) + '\n~~~\n\n';
    }
    if (blocks.has(tag) || tag === 'P' || tag === 'BLOCKQUOTE' || tag === 'TABLE' || tag === 'UL' || tag === 'OL' || tag === 'DL') return '\n\n' + inner() + '\n\n';
    if (tag === 'BR') return '\n';
    if (tag === 'HR') return '\n\n---\n\n';
    if (tag === 'LI') return '\n- ' + clean(inner());
    if (tag === 'DT') return '\n\n**' + clean(inner()) + '**\n';
    if (tag === 'DD') return ': ' + clean(inner());
    if (tag === 'A') {
      const text = clean(inner());
      const href = absolute(node.getAttribute('href') || '');
      return text && href && !href.startsWith('javascript:') ? '[' + text + '](' + href + ')' : text;
    }
    if (tag === 'IMG') {
      const alt = clean(node.getAttribute('alt') || '');
      const src = node.getAttribute('src') || '';
      return src && !src.startsWith('data:') ? '![' + alt + '](' + absolute(src) + ')' : alt ? '[' + alt + ']' : '';
    }
    if (tag === 'BUTTON') return ' [button: ' + (clean(inner()) || clean(node.getAttribute('aria-label') || '')) + '] ';
    if (tag === 'INPUT') {
      const label = clean(node.getAttribute('aria-label') || node.getAttribute('placeholder') || (node.type === 'password' ? '' : node.value) || '');
      return label ? ' [input(' + (node.type || 'text') + '): ' + label + '] ' : '';
    }
    if (tag === 'TEXTAREA') {
      const label = clean(node.getAttribute('aria-label') || node.getAttribute('placeholder') || '');
      return ' [textarea' + (label ? ': ' + label : '') + '] ';
    }
    if (tag === 'TR') return '\n|' + inner();
    if (tag === 'TD' || tag === 'TH') return ' ' + clean(inner()) + ' |';
    if (tag === 'STRONG' || tag === 'B') return '**' + clean(inner()) + '**';
    if (tag === 'EM' || tag === 'I') return '_' + clean(inner()) + '_';
    return inner();
  };
  const body = root || document.body;
  const rendered = body ? walk(body, limit, 0).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim() : '';
  const cut = rendered.length > maxChars && /[\uD800-\uDBFF]/.test(rendered[maxChars - 1]) ? maxChars - 1 : maxChars;
  const value = rendered.slice(0, cut);
  return metadata ? { value, chars: rendered.length, truncated: stopped || rendered.length > maxChars, ...(!stopped ? {} : { charsExact: false }) } : value;
}`;

// Bot checks and captchas are a user-only step: synthesized input would not
// solve them, so report the condition instead of retrying.
export const CHALLENGE_FN = String.raw`function() {
  const title = String(document.title || '');
  const text = String((document.body && document.body.innerText) || '').slice(0, 20000);
  const signals = [];
  const has = selector => { try { return Boolean(document.querySelector(selector)); } catch { return false; } };
  let type = '';
  if (/just a moment|attention required/i.test(title) || /checking your browser before accessing|enable javascript and cookies to continue|cf_chl_opt/i.test(text) || has('#challenge-form')) {
    type = 'cloudflare-challenge';
    signals.push('Cloudflare interstitial');
  }
  if (has('.g-recaptcha') || has('iframe[src*="recaptcha"]') || has('script[src*="recaptcha"]')) { type = type || 'recaptcha'; signals.push('reCAPTCHA'); }
  if (has('.h-captcha') || has('iframe[src*="hcaptcha"]')) { type = type || 'hcaptcha'; signals.push('hCaptcha'); }
  if (has('.cf-turnstile') || has('iframe[src*="challenges.cloudflare.com"]')) { type = type || 'turnstile'; signals.push('Turnstile'); }
  if (!type && /verify you are human|are you a robot|complete the captcha|solve the challenge/i.test(text)) { type = 'unknown-check'; signals.push('human verification text'); }
  return type ? { type, signals, title: title.slice(0, 200) } : null;
}`;

// A selector lookup that also walks open shadow roots, so pages built from web
// components can be read and scraped without a special mode. deep=false keeps
// only the cheap document-root query, for callers that poll and can afford to
// miss a shadow root until their next deep pass.
export const DEEP_SELECTOR_HELPER = String.raw`function* openShadowRoots(root) {
  // Preserve first-level precedence and share one scan budget across all depths.
  const roots = [root];
  let seen = 0;
  for (const current of roots) {
    for (const element of current.querySelectorAll('*')) {
      if (++seen > 20000) return;
      const shadow = element.shadowRoot;
      if (!shadow) continue;
      yield shadow;
      roots.push(shadow);
    }
  }
}
const queryDeep = (root, selector, deep = true, strict = false, shadows = openShadowRoots) => {
  try {
    const direct = root.querySelector(selector);
    if (direct || !deep) return direct;
    for (const shadow of shadows(root)) {
      const hit = shadow.querySelector(selector);
      if (hit) return hit;
    }
  } catch (error) { if (strict) throw error; }
  return null;
};
const queryDeepAll = (root, selector, limit = 200, deep = true) => {
  if (limit <= 0) return [];
  const found = new Set();
  const collect = scope => {
    for (const node of scope.querySelectorAll(selector)) {
      found.add(node);
      if (found.size >= limit) break;
    }
  };
  try { collect(root); } catch { return []; }
  if (deep && found.size < limit) {
    for (const shadow of openShadowRoots(root)) {
      try { collect(shadow); } catch { break; }
      if (found.size >= limit) break;
    }
  }
  return [...found];
};`;
