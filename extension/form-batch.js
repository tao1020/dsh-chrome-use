// Serialized into the page by Runtime.callFunctionOn. Return statuses only,
// since a caller already has the values and the page may contain sensitive data.
export async function fillIndependentFields(values, ...elements) {
  if (new Set(elements).size !== elements.length) {
    return { completed: false, error: 'DUPLICATE_FIELD', fields: [] };
  }
  const invalid = elements.findIndex(element => !element.isConnected
    || element.matches(':disabled, [aria-disabled="true"]') || element.readOnly);
  if (invalid !== -1) {
    return { completed: false, error: 'FIELD_UNAVAILABLE', index: invalid, fields: [] };
  }

  const setters = elements.map(element => {
    if (element instanceof HTMLTextAreaElement) {
      return Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    }
    if (element instanceof HTMLInputElement && ['text', 'search', 'tel', 'url', 'email'].includes(element.type)
        && !element.multiple) {
      return Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    }
    return null;
  });
  if (setters.some(setter => !setter)) return { requiresTyping: true };
  const fields = elements.map((element, index) => {
    if (!element.isConnected || element.matches(':disabled, [aria-disabled="true"]') || element.readOnly) {
      return { index, status: 'unavailable' };
    }
    if (element.value !== values[index]) {
      setters[index].call(element, values[index]);
      element.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertReplacementText' }));
      element.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return { index, status: 'written' };
  });
  // Allow framework input handlers queued as microtasks to settle before reading.
  await Promise.resolve();
  for (const field of fields) {
    if (field.status !== 'written') continue;
    const element = elements[field.index];
    field.status = element.isConnected && element.value === values[field.index] ? 'filled' : 'unverified';
  }
  return { completed: fields.every(field => field.status === 'filled'), fields };
}
