// Chrome resolves messages from _locales/<browser UI language>, falling back to
// default_locale in the manifest (en). Keep the fallback parameter for callers
// that run outside an extension context, such as the Node tests.
export function t(key, substitutions, fallback = key) {
  try {
    const message = globalThis.chrome?.i18n?.getMessage?.(key, substitutions);
    return message || fallback;
  } catch {
    return fallback;
  }
}

// Translate the static markup in an extension page. Attributes that cannot be
// replaced through textContent use their own data-i18n-* attribute.
export function translateDocument(root = document) {
  for (const element of root.querySelectorAll('[data-i18n]')) {
    element.textContent = t(element.dataset.i18n);
  }
  for (const element of root.querySelectorAll('[data-i18n-aria-label]')) {
    element.setAttribute('aria-label', t(element.dataset.i18nAriaLabel));
  }
  for (const element of root.querySelectorAll('[data-i18n-placeholder]')) {
    element.setAttribute('placeholder', t(element.dataset.i18nPlaceholder));
  }
  for (const element of root.querySelectorAll('[data-i18n-title]')) {
    element.setAttribute('title', t(element.dataset.i18nTitle));
  }
  try {
    const language = globalThis.chrome?.i18n?.getUILanguage?.();
    if (language) document.documentElement.lang = language;
  } catch {
    // Outside the extension document there is nothing to update.
  }
}
