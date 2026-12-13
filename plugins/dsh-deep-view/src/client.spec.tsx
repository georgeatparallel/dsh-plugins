import { describe, expect, it, vi } from 'vitest'
import { apply, inject, readToolCall, readWidgetCall, viewT } from './client.tsx'
import { uiEn, uiZh } from './copy.ts'
import { DEEP_VIEW_FENCE_LANGUAGES, DEEP_VIEW_HTML_FENCE_LANGUAGES } from './parser.ts'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Button: (props: Record<string, unknown>) => <button {...props} />,
  MarkdownText: ({ text }: { text: string }) => <div data-markdown>{text}</div>,
  JsonBlock: ({ payload, label }: { payload: unknown; label: string }) => <pre data-json={label}>{JSON.stringify(payload)}</pre>,
}))
const argsView = (fields: Record<string, unknown>) => ({
  has: (key: string) => key in fields,
  complete: (key: string) => key in fields,
  text: (key: string) => typeof fields[key] === 'string' ? fields[key] as string : undefined,
  value: (key: string) => fields[key] !== undefined && typeof fields[key] !== 'string' ? fields[key] : undefined,
})
const interactiveView = { type: 'options', id: 'pick', options: [{ label: 'One' }, { label: 'Two' }] }
describe('tool.call.toolview contract', () => {
  it('reads the persisted presentationMeta (including synchronous ask_view answer) from a settled result block', () => {
    const read = readToolCall({ phase: 'result', block: {
      callId: 'call-1', kind: 'tool-result', meta: {
        owner: 'dsh-deep-view',
        viewId: 'view-1',
        title: 'Choose',
        view: interactiveView,
        interactive: true,
        awaitReply: true,
        revision: 1,
        answer: { id: 'view-1', action: 'pick', values: { selected: ['Two'] }, revision: 1 },
      },
    } })
    expect(read.presentation).toMatchObject({
      owner: 'dsh-deep-view',
      viewId: 'view-1',
      interactive: true,
      awaitReply: true,
      answer: { id: 'view-1', action: 'pick', values: { selected: ['Two'] }, revision: 1 },
    })
    expect(read.isError).toBe(false)
  })
  it('rejects foreign or malformed meta and result errors', () => {
    const foreign = readToolCall({ phase: 'result', block: { callId: 'c', kind: 'tool-result', meta: { owner: 'other' } } })
    expect(foreign.presentation).toBeUndefined()
    const broken = readToolCall({ phase: 'result', block: { callId: 'c', kind: 'tool-result', meta: { owner: 'dsh-deep-view', view: { type: 'nope' } } } })
    expect(broken.isError).toBe(true)
    expect(readToolCall({ phase: 'result', block: { callId: 'c', kind: 'tool-result', isError: true } }).isError).toBe(true)
  })
  it('waits for a view field still streaming during preparing', () => {
    const open = argsView({ title: 'Pick' })
    expect(readToolCall({ phase: 'preparing', block: { callId: 'c', args: { ...open, complete: () => false } } }).viewReady).toBe(false)
    expect(readToolCall({ phase: 'start', block: { callId: 'c', args: argsView({ title: 'Pick', view: interactiveView }) } }).view).toEqual(interactiveView)
  })
  it('compiles a Deep View Lang view argument while the call is still running', () => {
    const source = 'title = "Continue?"\nroot = Stack([q, Submit("Go")])\nq = Choice("Next step?", ["Continue", "Stop"], {id: "next"})'
    const read = readToolCall({ phase: 'start', block: { callId: 'c', args: argsView({ view: source }) } })
    expect(read.title).toBe('Continue?')
    expect(read.view).toMatchObject({ type: 'stack' })
    expect(read.invalid).toBeUndefined()
    expect(readToolCall({ phase: 'start', block: { callId: 'c', args: argsView({ title: 'Own title', view: source }) } }).title).toBe('Own title')
    expect(readToolCall({ phase: 'start', block: { callId: 'c', args: argsView({ view: 'root = Nope(' }) } }).invalid).toBeTypeOf('string')
    expect(readToolCall({ phase: 'result', block: { callId: 'c', kind: 'tool-result', meta: null, args: argsView({ view: source }) } }).view).toBe(source)
    expect(readToolCall({ phase: 'start', block: { callId: 'c', name: 'show_view', args: argsView({ view: 'root = Nope(', view_id: 'v1' }) } }).invalid).toBeUndefined()
    expect(readToolCall({ phase: 'start', block: { callId: 'c', name: 'ask_view', args: argsView({ view: source, view_id: 'v1' }) } }).view).toMatchObject({ type: 'stack' })
  })
  it('marks a settled show_widget result without a card and without text as failed', () => {
    expect(readWidgetCall({ phase: 'result', block: { callId: 'c', kind: 'tool-result', isError: true, error: { name: 'Error', code: 'boom' } } }))
      .toMatchObject({ shown: false, failed: true })
    expect(readWidgetCall({ phase: 'result', block: { callId: 'c', kind: 'tool-result', meta: { owner: 'deep-view/widget', html: '<p>x</p>' } } }))
      .toMatchObject({ shown: true, failed: false })
    // A call still in flight is not a failure yet.
    expect(readWidgetCall({ phase: 'start', block: { callId: 'c', args: argsView({ html: '<p>x</p>' }) } }))
      .toMatchObject({ shown: false, failed: false })
  })
  it('registers live tool cards, all Deep View markdown fence aliases, an activity dock and the settled-reply surface', () => {
    const registrations: Record<string, unknown>[] = []
    const slots: string[] = []
    const provided: string[] = []
    const ctx = {
      effect(run: () => unknown) { run() },
      provide(name: string) { provided.push(name) },
      slots: { inject(key: string, fn: () => unknown) { slots.push(key); fn(); return () => {} }, register(spec: Record<string, unknown>) { registrations.push(spec); return () => {} } },
      locale: { register: () => () => {} }, connection: { rpc: { call: async () => ({ ok: true, value: null }) } },
    }
    apply(ctx as never)
    expect([...inject]).toEqual(['slots', 'connection', 'locale'])
    expect(slots).toEqual([
      'tool.call.toolview',
      'tool.call.toolview',
      'tool.call.toolview',
      'tool.call.toolview',
      ...[...DEEP_VIEW_FENCE_LANGUAGES, ...DEEP_VIEW_HTML_FENCE_LANGUAGES].map(() => 'conversation.chat.markdown.fence'),
      'conversation.chat.text-interaction',
      'conversation.input.dock',
      'conversation.chat.turnTail',
    ])
    expect(registrations[0]).toMatchObject({ name: 'tool.call.toolview', key: 'show_view', locale: 'deep-view' })
    expect(registrations[1]).toMatchObject({ name: 'tool.call.toolview', key: 'ask_view', locale: 'deep-view' })
    expect(registrations[2]).toMatchObject({ name: 'tool.call.toolview', key: 'show_canvas', locale: 'deep-view' })
    expect(registrations[3]).toMatchObject({ name: 'tool.call.toolview', key: 'show_widget', locale: 'deep-view' })
    const fenceKeys = registrations
      .filter(spec => spec.name === 'conversation.chat.markdown.fence')
      .map(spec => spec.key)
    expect(fenceKeys).toEqual([...DEEP_VIEW_FENCE_LANGUAGES, ...DEEP_VIEW_HTML_FENCE_LANGUAGES])
    expect(fenceKeys).toContain('deepui-html')
    for (const alias of ['deepui', 'deep-ui', 'deep_ui', 'deepview', 'deep-view', 'deep_view']) {
      expect(fenceKeys).toContain(alias)
    }
    expect(registrations.at(-2)).toMatchObject({ name: 'conversation.input.dock', id: 'deep-view', locale: 'deep-view' })
    expect(registrations.at(-1)).toMatchObject({ name: 'conversation.chat.turnTail', id: 'deep-view', locale: 'deep-view' })
    expect(registrations.find(spec => spec.name === 'conversation.chat.text-interaction')).toMatchObject({ key: 'deep-view-followup', locale: 'deep-view' })
    // Plugin-drawn chats read the same card through this client service.
    expect(provided).toEqual(['dshDeepView'])
  })

  it('admits selected reply text through the host gesture registry', () => {
    type Definition = { id: string; onInteraction(request: { trigger: string; hasSelection: boolean; readText(): string | null; open(): void }): void }
    const registered: Definition[] = []
    const injected: string[][] = []
    const ctx = {
      effect(run: () => unknown) { run() },
      provide() {},
      inject(deps: string[], callback: (scope: unknown) => void) {
        injected.push(deps)
        callback({
          effect(run: () => unknown) { run() },
          uiConversation: { interactions: { register(definition: Definition) { registered.push(definition); return () => {} } } },
        })
      },
      slots: { inject() { return () => {} }, register() { return () => {} } },
      locale: { register: () => () => {} }, connection: { rpc: { call: async () => ({ ok: true, value: null }) } },
    }
    apply(ctx as never)
    expect(injected).toContainEqual(['uiConversation'])
    expect(registered.map(definition => definition.id)).toEqual(['deep-view-followup'])
    const opened: string[] = []
    const gesture = (trigger: string, text: string | null) => ({ trigger, hasSelection: text !== null, readText: () => text, open: () => { opened.push(trigger) } })
    registered[0]!.onInteraction(gesture('selection', 'text'))
    registered[0]!.onInteraction(gesture('contextmenu', 'text'))
    registered[0]!.onInteraction(gesture('contextmenu', null))
    registered[0]!.onInteraction(gesture('selection', '   '))
    registered[0]!.onInteraction(gesture('pointer', 'text'))
    expect(opened).toEqual(['selection', 'contextmenu'])
  })

  it('maps every follow-up template onto the plugin locale in both languages', () => {
    const localized = (table: Record<string, string>) => (key: string, params?: Record<string, unknown>) =>
      (table[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(params?.[name] ?? '{' + name + '}'))
    const zh = viewT(localized(uiZh as Record<string, string>))
    const en = viewT(localized(uiEn as Record<string, string>))
    const params = { label: 'API 网关', title: '请求调用链', detail: '鉴权与限流' }
    expect(zh('About {label} in {title} ({detail}):', params)).toBe('关于 请求调用链 中的 API 网关（鉴权与限流）：')
    expect(en('About {label} in {title} ({detail}):', params)).toBe('About API 网关 in 请求调用链 (鉴权与限流): ')
    const mapped: string[] = []
    const record = (key: string) => { mapped.push(key); return key }
    for (const key of ['About {label} in {title}:', 'About {label} ({detail}):', 'About {label}:', 'Ask this', 'Ask about {label}']) viewT(record)(key, params)
    expect(mapped).toEqual(['followupTitle', 'followupDetail', 'followupPlain', 'askThis', 'askAbout'])
    for (const key of mapped) {
      expect(uiZh).toHaveProperty(key)
      expect(uiEn).toHaveProperty(key)
    }
  })
})
