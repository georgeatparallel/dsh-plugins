import { JSDOM } from 'jsdom'

// React detects input-event support when react-dom first evaluates. Node-environment
// specs need a document before that module loads; jsdom-environment specs already
// have one, and replacing it would split DOM objects from their global constructors.
if (typeof globalThis.window === 'undefined' || typeof globalThis.document === 'undefined') {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://dsh.test/' })
  for (const [key, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    Node: dom.window.Node,
  })) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }
}
Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, writable: true, value: true })
