/** Native DOM event helpers for React client specs. */

type TextControl = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement

export interface ChangeInit {
  readonly target?: { readonly value?: string }
}

function viewOf(element: Element): typeof window {
  const view = element.ownerDocument.defaultView
  if (view === null) throw new Error('element has no owner window')
  return view as typeof window
}

function writeValue(element: TextControl, value: string): void {
  const view = viewOf(element)
  const prototype = element instanceof view.HTMLInputElement
    ? view.HTMLInputElement.prototype
    : element instanceof view.HTMLTextAreaElement
      ? view.HTMLTextAreaElement.prototype
      : view.HTMLSelectElement.prototype
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set
  if (setter === undefined) element.value = value
  else setter.call(element, value)
}

/** Set a control value through its native setter, then dispatch the event React listens to. */
export function change(element: TextControl, init: ChangeInit = {}): void {
  if (init.target?.value !== undefined) writeValue(element, init.target.value)
  const view = viewOf(element)
  const type = element instanceof view.HTMLSelectElement ? 'change' : 'input'
  element.dispatchEvent(new view.Event(type, { bubbles: true }))
}

/** Dispatch the bubbling focus event backed by React's onBlur. */
export function blur(element: Element, init: FocusEventInit = {}): void {
  const view = viewOf(element)
  element.dispatchEvent(new view.FocusEvent('focusout', { bubbles: true, ...init }))
}

/** Dispatch a bubbling cancellable keydown. */
export function keyDown(element: Element, init: KeyboardEventInit = {}): void {
  const view = viewOf(element)
  element.dispatchEvent(new view.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
}

function dragEvent(element: Element, type: 'dragstart' | 'drop', init: { readonly dataTransfer?: unknown }): void {
  const view = viewOf(element)
  const event = new view.Event(type, { bubbles: true, cancelable: true })
  if (init.dataTransfer !== undefined) Object.defineProperty(event, 'dataTransfer', { value: init.dataTransfer })
  element.dispatchEvent(event)
}

export function dragStart(element: Element, init: { readonly dataTransfer?: unknown } = {}): void {
  dragEvent(element, 'dragstart', init)
}

export function drop(element: Element, init: { readonly dataTransfer?: unknown } = {}): void {
  dragEvent(element, 'drop', init)
}
