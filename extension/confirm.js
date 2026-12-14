import { t, translateDocument } from './i18n.js';

translateDocument(document);
const params = new URLSearchParams(location.search);
const origin = params.get('origin') ?? t('confirmThisSite');
const nonce = params.get('nonce') ?? '';
document.getElementById('origin').textContent = origin;

async function answer(allow) {
  for (const button of document.querySelectorAll('button')) button.disabled = true;
  try {
    await chrome.runtime.sendMessage({ type: 'protected-site-answer', nonce, allow });
  } catch {
    // The background can be asleep or gone; the window still closes so the user
    // is not stuck, and the next action asks again.
  }
  window.close();
}

document.getElementById('allow').addEventListener('click', () => answer(true));
document.getElementById('deny').addEventListener('click', () => answer(false));
