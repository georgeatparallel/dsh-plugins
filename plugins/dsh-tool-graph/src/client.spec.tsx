/** @vitest-environment jsdom */
import { act } from 'react'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply, inject, ToolGraphNode, type ToolGraphProps } from './client.tsx'
import type { RootSnap, type RootSnapNode } from './run.ts'
import type { ToolBlock } from './project.ts'

describe('tool-call slot', () => {
  it('injects locale and slots and replaces only the tool-call chat node', () => {
    expect([...inject]).toEqual(['slots', 'locale'])
    const registrations: Array<Record<string, unknown>> = []
    const effects: Array<() => void> = []
    const documentNodes: Array<{ attrs: Map<string, string>; textContent: string; remove(): void }> = []
    vi.stubGlobal('document', {
      head: { appendChild(node: (typeof documentNodes)[number]) { documentNodes.push(node) } },
      createElement() {
        return {
          attrs: new Map<string, string>(),
          textContent: '',
          setAttribute(key: string, value: string) { this.attrs.set(key, value) },
          remove() {
            const index = documentNodes.indexOf(this as never)
            if (index >= 0) documentNodes.splice(index, 1)
          },
        }
      },
    })
    apply({
      effect(run: () => (() => void) | void) {
        const dispose = run()
        if (typeof dispose === 'function') effects.push(dispose)
      },
      slots: {
        inject(_name: string, callback: () => unknown) { return callback() },
        register(spec: Record<string, unknown>) { registrations.push(spec); return () => {} },
      },
      locale: { getSnapshot: () => ({ active: 'zh' }), subscribe: () => () => {} },
    } as never)
    expect(registrations).toEqual([{ name: 'conversation.chat.node', key: 'tool-call', priority: -10 }])
    expect(registrations.some(spec => spec.name === 'conversation.chat.flow' || spec.name === 'conversation.view')).toBe(false)
    expect(documentNodes[0]?.attrs.get('data-plugin')).toBe('@klarkxy/dsh-tool-graph')
    for (const dispose of effects) dispose()
    expect(documentNodes).toHaveLength(0)
    vi.unstubAllGlobals()
  })
})

function settled(id: string, name: string, start: number, end: number, step: number, args: Record<string, unknown> = {}, result = ''): ToolBlock {
  return {
    kind: 'tool-result', callId: id, turn: 1, step,
    call: { name, argsRaw: JSON.stringify(args) }, callTime: start, time: end,
    content: result ? [{ type: 'text', text: result }] : [],
  }
}

function node(key: string, root: ToolBlock): RootSnapNode & { key: string } {
  return {
    key,
    kind: 'tool-call',
    location: { kind: 'step', turn: { turn: 1 }, step: { step: 1 } },
    data: { root },
  }
}

function snapFor(entries: Array<RootSnapNode & { key: string }>): RootSnap {
  return {
    order: entries.map(entry => entry.key),
    nodes: { get: key => entries.find(entry => entry.key === key) },
  }
}

function chat(snap: RootSnap): ToolGraphProps['useChat'] {
  return selector => selector(snap)
}

function render(props: ToolGraphProps): { root: Root; element: HTMLElement } {
  const element = document.createElement('div')
  document.body.appendChild(element)
  const root = createRoot(element)
  act(() => { root.render(<ToolGraphNode {...props} />) })
  return { root, element }
}

const zhLocale = { getSnapshot: () => ({ active: 'zh-CN' }), subscribe: () => () => {} }

describe('run trajectory rendering', () => {
  let mounted: Root | undefined
  afterEach(() => {
    act(() => mounted?.unmount())
    document.body.innerHTML = ''
    mounted = undefined
  })

  function threeNodeSnap() {
    const a = node('a', settled('ga', 'grep', 0, 20, 1, { pattern: 'alpha' }))
    const b = node('b', settled('gb', 'grep', 5, 25, 1, { pattern: 'beta' }))
    const c = node('c', settled('rd', 'read', 30, 40, 2, { path: 'src/a.ts' }))
    return { entries: [a, b, c], snap: snapFor([a, b, c]) }
  }

  it('renders a contiguous run once: parallel roots on lanes 1 and 2, the next step on lane 0', () => {
    const { entries, snap } = threeNodeSnap()
    const view = render({ node: entries[0]!, useChat: chat(snap), locale: zhLocale, cwd: 'C:/repo' })
    mounted = view.root
    const lane = (id: string) => view.element.querySelector(`[data-call-id="${id}"]`)?.getAttribute('data-lane')
    expect(view.element.querySelectorAll('.tgr-row')).toHaveLength(3)
    expect(lane('ga')).toBe('1')
    expect(lane('gb')).toBe('2')
    expect(lane('rd')).toBe('0')
    expect(view.element.querySelectorAll('.tgr-parallel')).toHaveLength(1)
    expect(view.element.querySelector('.tgr-parallel')?.textContent).toBe('并行 ×2')
    expect(view.element.querySelector('.tgr-toggle')).toBeNull()
    expect(view.element.querySelector('[data-chat-anchor-key="call:ga"]')).not.toBeNull()
  })

  it('renders nothing for a follower key', () => {
    const { entries, snap } = threeNodeSnap()
    const view = render({ node: entries[1]!, useChat: chat(snap), locale: zhLocale })
    mounted = view.root
    expect(view.element.innerHTML).toBe('')
  })

  it('expands an edit into human-readable red and green diff lines', () => {
    const edit = node('edit-node', settled('ed', 'edit', 0, 10, 1, {
      path: 'src/a.ts', old_string: 'old line', new_string: 'new line',
    }))
    const view = render({ node: edit, useChat: chat(snapFor([edit])), locale: zhLocale })
    mounted = view.root
    act(() => { (view.element.querySelector('[data-call-id="ed"]') as HTMLButtonElement).click() })
    expect(view.element.querySelector('.tgr-line-remove')?.textContent).toBe('- old line')
    expect(view.element.querySelector('.tgr-line-add')?.textContent).toBe('+ new line')
    expect(view.element.querySelector('[data-call-id="ed"]')?.getAttribute('aria-expanded')).toBe('true')
  })

  it('expands bash into a prefixed command and output, clamped to twelve lines until asked', () => {
    const output = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join('\n')
    const bash = node('bash-node', settled('sh', 'bash', 0, 10, 1, {
      command: 'pnpm test', description: 'Run the tests',
    }, output))
    const view = render({ node: bash, useChat: chat(snapFor([bash])), locale: zhLocale })
    mounted = view.root
    act(() => { (view.element.querySelector('[data-call-id="sh"]') as HTMLButtonElement).click() })
    expect(view.element.querySelector('.tgr-detail')?.textContent).toContain('$ pnpm test')
    const outputBlock = view.element.querySelectorAll('.tgr-block')[1]
    expect(outputBlock?.querySelectorAll('div')).toHaveLength(12)
    const more = view.element.querySelector('.tgr-more') as HTMLButtonElement
    expect(more.textContent).toBe('显示全部（20 行）')
    act(() => { more.click() })
    expect(view.element.querySelectorAll('.tgr-block')[1]?.querySelectorAll('div')).toHaveLength(20)
    expect(view.element.querySelector('.tgr-more')?.textContent).toBe('收起')
  })

  it('shows generic arguments as key/value rows and objects as blocks', () => {
    const custom = node('custom-node', settled('cu', 'custom_tool', 0, 10, 1, {
      mode: 'fast', count: 2, options: { deep: true },
    }, '{"ok":true}'))
    const view = render({ node: custom, useChat: chat(snapFor([custom])), locale: zhLocale })
    mounted = view.root
    act(() => { (view.element.querySelector('[data-call-id="cu"]') as HTMLButtonElement).click() })
    expect(view.element.querySelector('.tgr-kv')?.textContent).toContain('mode')
    expect(view.element.querySelector('.tgr-kv')?.textContent).toContain('fast')
    expect(view.element.querySelector('.tgr-detail')?.textContent).toContain('"deep": true')
    expect(view.element.querySelector('.tgr-detail')?.textContent).toContain('"ok": true')
  })
})
