import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { Input } from '@deepseek-ai/dsh-client-ui-primitives'
import { apply } from './client.tsx'
import {
  guardImeEnter,
  IME_KEYCODE,
  renderInput,
  renderSelect,
  zhihuQueryKeyDown,
} from './client-host-ui.tsx'

function MockSelect() { return null }
function MockButton() { return null }
function MockInput() { return null }

function reactKey(partial: {
  key?: string
  isComposing?: boolean
  keyCode?: number
  nativeIsComposing?: boolean
  nativeKeyCode?: number
}) {
  const prevented: string[] = []
  return {
    key: partial.key,
    isComposing: partial.isComposing,
    keyCode: partial.keyCode,
    nativeEvent: { isComposing: partial.nativeIsComposing, keyCode: partial.nativeKeyCode },
    preventDefault() { prevented.push('default') },
    stopPropagation() { prevented.push('stop') },
    prevented,
  }
}

describe('public zhihu host compatibility', () => {
  it('renders the official Input with value-based callbacks', () => {
    const onChange = vi.fn()
    const native = renderInput({
      value: '港口',
      type: 'password',
      onChange,
      'aria-label': '密钥',
    }) as { type: unknown; props: { value?: string; type?: string; onChange(event: unknown): void } }
    expect(native.type).toBe(Input)
    expect(native.props.value).toBe('港口')
    expect(native.props.type).toBe('password')
    // The plugin's own callback speaks values, so the adapter unwraps the DOM
    // event here instead of letting a call site read event.target.
    native.props.onChange({ target: { value: '港口新区' } })
    expect(onChange).toHaveBeenCalledWith('港口新区')
    const html = renderToStaticMarkup(native as never)
    expect(html).toContain('<input')
    expect(html).toContain('type="password"')
    expect(html).toContain('aria-label="密钥"')
  })

  it('renders the platform select with the shared class, label, state and callback', () => {
    const onChange = vi.fn()
    const select = renderSelect({ id: 'feature', value: 'search', disabled: true, onChange,
      'aria-label': 'Feature', options: [{ value: 'search', label: 'Search' }] })
    expect(select.type).toBe('select')
    expect(select.props).toMatchObject({ id: 'feature', value: 'search', disabled: true,
      className: 'dsh-ui-select', 'aria-label': 'Feature' })
    select.props.onChange({ target: { value: 'ask' } })
    expect(onChange).toHaveBeenCalledWith('ask')
  })

  it('query consumer ignores synthetic isComposing and blocks native IME Enter/229', () => {
    const searches: string[] = []
    const lying = reactKey({ key: 'Enter', isComposing: true, keyCode: 13, nativeIsComposing: false, nativeKeyCode: 13 })
    zhihuQueryKeyDown(lying, { disabled: false, search: () => searches.push('go') })
    expect(searches).toEqual(['go'])

    const composing = reactKey({ key: 'Enter', nativeIsComposing: true, nativeKeyCode: 13 })
    zhihuQueryKeyDown(composing, { disabled: false, search: () => searches.push('go') })
    expect(searches).toEqual(['go'])
    expect(composing.prevented).toContain('default')

    const ime229 = reactKey({ key: 'Enter', nativeKeyCode: IME_KEYCODE })
    zhihuQueryKeyDown(ime229, { disabled: false, search: () => searches.push('go') })
    expect(searches).toEqual(['go'])
    expect(guardImeEnter(ime229)).toBe(true)

    const normal = reactKey({ key: 'Enter', nativeIsComposing: false, nativeKeyCode: 13 })
    zhihuQueryKeyDown(normal, { disabled: false, search: () => searches.push('go') })
    expect(searches).toEqual(['go', 'go'])
  })

  it('registers the package settings page using injected official controls', () => {
    const renders: Array<(props: unknown) => { props: Record<string, unknown> }> = []
    const injected: string[] = []
    const registrations: unknown[] = []
    const disposers: Array<() => void> = []
    let slotDisposed = false
    const credentials = {
      describe: async () => ({ ok: true as const, value: {} }),
      set: async () => ({ ok: true as const, value: undefined }),
      unset: async () => ({ ok: true as const, value: undefined }),
    }
    const ctx = {
      effect(fn: () => (() => void) | void) { const off = fn(); if (off) disposers.push(off) },
      slots: {
        inject(key: string, callback: () => unknown) {
          injected.push(key)
          callback()
          return () => { slotDisposed = true }
        },
        register(spec: unknown, render: unknown) {
          registrations.push(spec)
          renders.push(render as (typeof renders)[number])
          return () => {}
        },
      },
      connection: { rpc: { call: async () => ({}) } },
      remote: { credentials },
    }
    apply(ctx as never)
    expect(injected).toEqual(['settings.section', 'settings.section.icon'])
    expect(registrations).toHaveLength(2)
    expect(registrations[0]).toMatchObject({ name: 'settings.section', id: 'zhihu', order: 160 })
    // The nav icon shares the section's id/order seat.
    expect(registrations[1]).toMatchObject({ name: 'settings.section.icon', id: 'zhihu', order: 160 })
    // The section label is a thunk that follows the host locale.
    expect((registrations[0] as { label(): string }).label()).toBe('知乎')
    expect(renders).toHaveLength(2)
    // The icon render receives owner props only and is the official question glyph.
    const iconElement = renders[1]!({ size: 18, active: true })
    expect(iconElement.props['data-icon']).toBe('question')
    expect(iconElement.props['aria-hidden']).toBe('true')
    const standalone = renders[0]!({ view: 'page' })
    const html = renderToStaticMarkup(standalone as never)
    expect(html).toContain('zhihu-settings-embed')
    expect(html).toContain('知乎凭证设置')
    // The page is mounted on the shared contract, not on a private palette.
    expect(html).toContain('dsh-ui-stack')
    // SSR runs no effects, so the scope is unread and the knowledge tab —
    // gated on the full scope — is not in the initial markup.
    for (const label of ['设置', '用量', '测试']) expect(html).toContain(label)
    expect(html).not.toContain('知识库')
    expect(html).not.toContain('可用能力')
    expect(html).not.toContain('zhihu-open')
    expect(html).not.toContain('zhihu-dock')
    const hosted = renders[0]!({ owner: { Select: MockSelect, Button: MockButton, Input: MockInput } })
    expect(hosted.props).not.toHaveProperty('Select')
    expect(hosted.props).not.toHaveProperty('Button')
    expect(hosted.props).not.toHaveProperty('Input')
    expect(renderToStaticMarkup(hosted as never)).toBe(html)
    for (const dispose of disposers) dispose()
    expect(slotDisposed).toBe(true)
  })
})
