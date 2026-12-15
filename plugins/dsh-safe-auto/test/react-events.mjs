/** Native DOM event helpers for the plain node:test client specs. */

function writeValue(element, value) {
  const view = element.ownerDocument.defaultView;
  const prototype = element instanceof view.HTMLInputElement
    ? view.HTMLInputElement.prototype
    : element instanceof view.HTMLTextAreaElement
      ? view.HTMLTextAreaElement.prototype
      : view.HTMLSelectElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  if (setter === undefined) element.value = value;
  else setter.call(element, value);
}

/** Set a control value through its native setter, then dispatch the event React listens to. */
export function change(element, init = {}) {
  if (init.target?.value !== undefined) writeValue(element, init.target.value);
  const view = element.ownerDocument.defaultView;
  const type = element instanceof view.HTMLSelectElement ? 'change' : 'input';
  element.dispatchEvent(new view.Event(type, { bubbles: true }));
}
