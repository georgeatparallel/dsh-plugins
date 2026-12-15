import { act } from 'react'
import { JSDOM } from 'jsdom'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ComposerActions, InputSnapshot } from './draft.ts'
import { WidgetCard, WidgetView } from './widget.tsx'
import { viewStyles } from './styles.ts'
import { themeStyles } from './theme-styles.ts'
import { richStyles } from './rich-styles.ts'

const dom = new JSDOM('<div id="root"></div>', { url: 'https://local.test' })
vi.stubGlobal('window', dom.window)
vi.stubGlobal('document', dom.window.document)
vi.stubGlobal('navigator', dom.window.navigator)
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
// react-dom latches isInputEventSupported while the module loads. A static
// import runs before these globals exist, canUseDOM stays false, and a range
// `input` event takes the IE polyfill path that never calls onChange.
let createRoot: typeof import('react-dom/client').createRoot
let createCards: typeof import('./client.tsx').createCards
beforeAll(async () => {
  createRoot = (await import('react-dom/client')).createRoot
  createCards = (await import('./client.tsx')).createCards
})
const t = (key: string) => key
const labels = { code: { copyLabel: 'Copy', copiedLabel: 'Copied' }, footnotes: 'Footnotes' }
const chartNode = { type: 'chart' as const, kind: 'line' as const, categories: ['A', 'B'], series: [{ name: 'One', values: [1, 2] }] }
afterEach(() => { document.body.innerHTML = '<div id="root"></div>' })

describe('widget interactions without a browser', () => {
  it('keeps local formulas editable in a display card exposed to plugin chats', async () => {
    const root = createRoot(document.getElementById('root')!)
    const Card = createCards(vi.fn(), undefined).Card
    const view = { type: 'stack' as const, children: [
      { type: 'number' as const, id: 'price', label: 'Price', value: 2 },
      { type: 'number' as const, id: 'count', label: 'Count', value: 5 },
      { type: 'metric' as const, label: 'Total', value: { '=': 'price * count' } },
    ] }
    await act(async () => root.render(<Card sessionId="s" callId="c" presentation={{ owner: 'dsh-deep-view', title: 'Budget', view, interactive: false, awaitReply: false }} />))
    const input = document.querySelector('input[type=number]')! as HTMLInputElement
    expect(input.disabled).toBe(false)
    expect(document.querySelector('.dvui-metric-value')!.textContent).toBe('10')
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!
    await act(async () => { setter.call(input, '3'); input.dispatchEvent(new dom.window.Event('input', { bubbles: true })) })
    expect(document.querySelector('.dvui-metric-value')!.textContent).toBe('15')
    await act(async () => root.unmount())
  })
  it('updates formula-backed metrics from local inputs', async () => {
    const root = createRoot(document.getElementById('root')!)
    const view = { type: 'stack' as const, children: [
      { type: 'slider' as const, id: 'count', label: 'Count', min: 0, max: 10, value: 2 },
      { type: 'metric' as const, label: 'Total', value: { '=': 'count * 3' } },
      { type: 'options' as const, id: 'pick', options: [{ label: 'One' }] },
    ] }
    await act(async () => root.render(<WidgetCard view={view} t={t} labels={labels} localOnly />))
    expect(document.body.textContent).toContain('6')
    const range = document.querySelector('input[type=range]')! as HTMLInputElement
    // React intercepts the native setter's change tracker; direct assignment
    // alone is ignored, so go through the prototype setter before dispatching.
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!
    await act(async () => { setter.call(range, '4'); range.dispatchEvent(new dom.window.Event('input', { bubbles: true })) })
    expect(document.body.textContent).toContain('12')
    expect((document.querySelector('input[type=range]')! as HTMLInputElement).disabled).toBe(false)
    expect(document.querySelector('button.dvui-option')).toBeNull()
    expect(document.querySelector('.dvui-option')!.getAttribute('role')).not.toBe('button')
    expect(document.body.textContent).toContain('Local preview only; this card does not send an answer.')
    await act(async () => root.unmount())
  })
  it('disables answer controls and gives honest local-only feedback without onSubmit', async () => {
    const root = createRoot(document.getElementById('root')!)
    await act(async () => root.render(<WidgetCard view={{ type: 'submit', id: 'answer', label: 'Send' }} localOnly t={t} labels={labels} />))
    expect(document.body.textContent).toContain('Local preview only; this card does not send an answer.')
    expect([...document.querySelectorAll('button')].every(button => (button as HTMLButtonElement).disabled)).toBe(true)
    await act(async () => root.unmount())
  })
  it('shows only the real fill action in fill-only mode', async () => {
    const root = createRoot(document.getElementById('root')!)
    const fillDraft = vi.fn()
    const onSubmit = vi.fn()
    const view = { type: 'stack' as const, children: [
      { type: 'input' as const, id: 'name', label: 'Name' },
      { type: 'options' as const, id: 'pick', options: [{ label: 'One' }] },
      { type: 'submit' as const, id: 'go' },
    ] }
    await act(async () => root.render(<WidgetCard view={view} t={t} labels={labels} onFillDraft={fillDraft} onSubmit={undefined} />))
    const labels_ = [...document.querySelectorAll('button')].map(button => button.textContent)
    expect(labels_).toContain('Fill composer')
    expect(labels_).not.toContain('Submit')
    expect(labels_).not.toContain('Confirm')
    expect(labels_).not.toContain('Cancel')
    // Picking an option enables its fill path without a fake Submit button.
    await act(async () => (document.querySelector('.dvui-option') as HTMLButtonElement).click())
    const fills = [...document.querySelectorAll('.dvui-actions button')].filter(button => button.textContent === 'Fill composer')
    await act(async () => (fills[0] as HTMLButtonElement).click())
    expect(fillDraft).toHaveBeenCalledWith('pick', { selected: ['One'], inputs: { name: '' } })
    expect(onSubmit).not.toHaveBeenCalled()
    await act(async () => root.unmount())
  })
  it('uses the task-specific label for a fill-only submit node', async () => {
    const root = createRoot(document.getElementById('root')!)
    const onFillDraft = vi.fn()
    await act(async () => root.render(<WidgetCard view={{ type: 'submit', id: 'plan', label: 'Use these assumptions' }} t={t} labels={labels} onFillDraft={onFillDraft} />))
    const button = [...document.querySelectorAll('button')].find(button => button.textContent === 'Use these assumptions')! as HTMLButtonElement
    await act(async () => button.click())
    expect(onFillDraft).toHaveBeenCalledWith('plan', {})
    await act(async () => root.unmount())
  })
  it('keeps direct submit when only onSubmit is given', async () => {
    const root = createRoot(document.getElementById('root')!)
    const onSubmit = vi.fn()
    await act(async () => root.render(<WidgetCard view={{ type: 'submit', id: 'go', label: 'Confirm' }} t={t} labels={labels} onSubmit={onSubmit} />))
    const confirm = [...document.querySelectorAll('button')].find(button => button.textContent === 'Confirm')! as HTMLButtonElement
    await act(async () => confirm.click())
    expect(onSubmit).toHaveBeenCalledWith('go', {})
    await act(async () => root.unmount())
  })
  it('right-aligns numeric table headers but not text headers', async () => {
    const root = createRoot(document.getElementById('root')!)
    await act(async () => root.render(<WidgetCard view={{ type: 'table', columns: [
      { key: 'team', label: 'Team' }, { key: 'count', label: 'Count' }, { key: 'growth', label: 'Growth' },
    ], rows: [['Core', 68, '+23.6%'], ['Edge', 47, '+20.5%']] }} t={t} labels={labels} />))
    const headers = [...document.querySelectorAll('.dvui-table thead th')]
    expect(headers[0]?.classList.contains('dvui-num')).toBe(false)
    expect(headers[1]?.classList.contains('dvui-num')).toBe(true)
    expect(headers[2]?.classList.contains('dvui-num')).toBe(true)
    await act(async () => root.unmount())
  })
  it('switches a chart to a table and back through its chart options', async () => {
    const root = createRoot(document.getElementById('root')!)
    await act(async () => root.render(<WidgetCard view={chartNode} t={t} labels={labels} />))
    await act(async () => (document.querySelector('.dvui-more') as HTMLButtonElement).click())
    await act(async () => [...document.querySelectorAll('[role=menuitem]')].find(button => button.textContent === 'View as table')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })))
    expect(document.querySelector('.dvui-table')).toBeTruthy()
    await act(async () => (document.querySelector('.dvui-more') as HTMLButtonElement).click())
    await act(async () => [...document.querySelectorAll('[role=menuitem]')].find(button => button.textContent === 'View as chart')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })))
    expect(document.querySelector('svg')).toBeTruthy()
    await act(async () => root.unmount())
  })
  it('renders a closed options view read-only with no action row and one local note', async () => {
    const root = createRoot(document.getElementById('root')!)
    const onSubmit = vi.fn()
    await act(async () => root.render(<WidgetCard view={{ type: 'options', id: 'go', options: [{ label: 'Confirm' }, { label: 'Cancel' }] }} t={t} labels={labels} onSubmit={onSubmit} closed localNote="This card expired." />))
    expect(document.querySelectorAll('.dvui-actions button').length).toBe(0)
    expect(document.querySelector('.dvui-view.dvui-closed')).toBeTruthy()
    expect(document.body.textContent!.split('This card expired.').length - 1).toBe(1)
    expect(onSubmit).not.toHaveBeenCalled()
    await act(async () => root.unmount())
  })
  it('renders no action row for a closed submit node', async () => {
    const root = createRoot(document.getElementById('root')!)
    await act(async () => root.render(<WidgetCard view={{ type: 'submit', id: 'plan', label: 'Send' }} t={t} labels={labels} onSubmit={vi.fn()} closed />))
    expect(document.querySelector('.dvui-actions')).toBeNull()
    await act(async () => root.unmount())
  })
  it('marks an embedded card and exports the embedded shell rule', async () => {
    const root = createRoot(document.getElementById('root')!)
    await act(async () => root.render(<WidgetCard view={{ type: 'submit', id: 'go', label: 'Send' }} t={t} labels={labels} embedded />))
    expect(document.querySelector('.dvui-view.dvui-embedded')).toBeTruthy()
    expect(viewStyles).toContain('.dvui-view.dvui-embedded')
    await act(async () => root.unmount())
  })
  it('enforces closed on a directly rendered WidgetView submit', async () => {
    const root = createRoot(document.getElementById('root')!)
    const onSubmit = vi.fn()
    const onFillDraft = vi.fn()
    await act(async () => root.render(<WidgetView view={{ type: 'submit', id: 'go', label: 'Send' }} t={t} labels={labels} onSubmit={onSubmit} onFillDraft={onFillDraft} closed registerChart={() => {}} refreshCharts={() => {}} />))
    expect(document.querySelectorAll('button').length).toBe(0)
    expect(onSubmit).not.toHaveBeenCalled()
    expect(onFillDraft).not.toHaveBeenCalled()
    await act(async () => root.unmount())
  })
  it('enforces closed on directly rendered WidgetView options', async () => {
    const root = createRoot(document.getElementById('root')!)
    const onSubmit = vi.fn()
    const onFillDraft = vi.fn()
    const view = { type: 'options' as const, id: 'pick', options: [{ label: 'One' }, { label: 'Two' }] }
    await act(async () => root.render(<WidgetView view={view} t={t} labels={labels} onSubmit={onSubmit} onFillDraft={onFillDraft} closed registerChart={() => {}} refreshCharts={() => {}} />))
    expect(document.querySelectorAll('.dvui-actions button').length).toBe(0)
    for (const option of document.querySelectorAll<HTMLElement>('.dvui-option')) {
      await act(async () => option.click())
    }
    expect(onSubmit).not.toHaveBeenCalled()
    expect(onFillDraft).not.toHaveBeenCalled()
    await act(async () => root.unmount())
  })
  it('restores the answer inputs on a closed card', async () => {
    const root = createRoot(document.getElementById('root')!)
    const view = { type: 'stack' as const, children: [
      { type: 'number' as const, id: 'price', label: 'Price', value: 2 },
      { type: 'metric' as const, label: 'Total', value: { '=': 'price * 5' } },
      { type: 'submit' as const, id: 'go', label: 'Send' },
    ] }
    const answer = { id: 'v', action: 'go', values: { inputs: { price: 3 } } }
    await act(async () => root.render(<WidgetCard view={view} t={t} labels={labels} closed answer={answer} />))
    expect(document.querySelector('.dvui-metric-value')!.textContent).toBe('15')
    expect((document.querySelector('input[type=number]') as HTMLInputElement).value).toBe('3')
    expect(document.querySelectorAll('button').length).toBe(0)
    await act(async () => root.unmount())
  })
  it('keeps default inputs on the same view without closed or settled', async () => {
    const root = createRoot(document.getElementById('root')!)
    const view = { type: 'stack' as const, children: [
      { type: 'number' as const, id: 'price', label: 'Price', value: 2 },
      { type: 'metric' as const, label: 'Total', value: { '=': 'price * 5' } },
      { type: 'submit' as const, id: 'go', label: 'Send' },
    ] }
    const answer = { id: 'v', action: 'go', values: { inputs: { price: 3 } } }
    await act(async () => root.render(<WidgetCard view={view} t={t} labels={labels} answer={answer} />))
    expect(document.querySelector('.dvui-metric-value')!.textContent).toBe('10')
    expect((document.querySelector('input[type=number]') as HTMLInputElement).value).toBe('2')
    await act(async () => root.unmount())
  })
  it('supports multi-select choice checkboxes with custom input and collapses settled cards by default', async () => {
    const root = createRoot(document.getElementById('root')!)
    const onSubmit = vi.fn()
    const view = { type: 'stack' as const, children: [
      { type: 'choice' as const, id: 'mods', label: 'Modules', multi: true, allowCustom: true, customPlaceholder: 'Other module', options: [{ label: 'Cache', value: 'cache' }, { label: 'Audit', value: 'audit' }], value: ['cache'] },
      { type: 'metric' as const, label: 'Count', value: { '=': 'count(mods)' } },
      { type: 'submit' as const, id: 'go', label: 'Apply' },
    ] }
    await act(async () => root.render(<WidgetCard title="Setup" view={view} t={t} labels={labels} onSubmit={onSubmit} />))
    expect(document.querySelector('.dvui-metric-value')!.textContent).toBe('1')
    const checkboxes = [...document.querySelectorAll('button[role=checkbox]')] as HTMLButtonElement[]
    await act(async () => checkboxes[1]!.click())
    expect(document.querySelector('.dvui-metric-value')!.textContent).toBe('2')
    const customInput = document.querySelector('input.dvui-custom-input') as HTMLInputElement
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!
    await act(async () => { setter.call(customInput, 'Tracing'); customInput.dispatchEvent(new dom.window.Event('input', { bubbles: true })) })
    expect(document.querySelector('.dvui-metric-value')!.textContent).toBe('3')
    await act(async () => (document.querySelector('button.dvui-submit') as HTMLButtonElement).click())
    expect(onSubmit).toHaveBeenCalledWith('go', { inputs: { mods: ['cache', 'audit', 'Tracing'] } })

    const answer = { id: 'v1', action: 'go', values: { inputs: { mods: ['cache', 'Tracing'] } } }
    await act(async () => root.render(<WidgetCard title="Setup" view={view} t={t} labels={labels} settled answer={answer} />))
    const bar = document.querySelector('button.dvui-settled-bar') as HTMLButtonElement
    expect(bar).toBeTruthy()
    expect(bar.getAttribute('aria-expanded')).toBe('false')
    expect(document.querySelector('.dvui-view.dvui-collapsed')).toBeTruthy()
    expect(bar.textContent).toContain('Setup')
    expect(bar.textContent).toContain('Cache, Tracing')
    await act(async () => bar.click())
    expect(bar.getAttribute('aria-expanded')).toBe('true')
    expect(document.querySelector('.dvui-view.dvui-collapsed')).toBeNull()
    await act(async () => root.unmount())
  })
  it('counts a metric up in whole units for an integer target and retargets from the shown value', async () => {
    // A deterministic frame pump: rAF callbacks are queued and flushed by hand,
    // and performance.now is frozen at the test's own clock.
    const callbacks = new Map<number, FrameRequestCallback>()
    let nextId = 0
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { nextId += 1; callbacks.set(nextId, callback); return nextId })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { callbacks.delete(id) })
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    let now = 1000
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
    const restore = () => {
      clock.mockRestore()
      vi.unstubAllGlobals()
      vi.stubGlobal('window', dom.window)
      vi.stubGlobal('document', dom.window.document)
      vi.stubGlobal('navigator', dom.window.navigator)
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    }
    try {
      const root = createRoot(document.getElementById('root')!)
      const card = (value: number) => <WidgetCard view={{ type: 'metric' as const, label: 'Total', value }} t={t} labels={labels} />
      const text = () => document.querySelector('.dvui-metric-value')!.textContent!
      const pump = async (ms: number) => {
        now += ms
        const batch = [...callbacks.values()]
        callbacks.clear()
        await act(async () => { for (const callback of batch) callback(now) })
      }
      await act(async () => root.render(card(100)))
      // 100ms into the 600ms count-up: eased ratio ≈ 0.42, and an integer
      // target must not gain fractional digits on the way.
      await pump(100)
      expect(text()).toBe('42')
      expect(text()).not.toContain('.')
      // Retarget mid-animation: the new run continues from 42 on screen, not
      // from the previous target or zero.
      await act(async () => root.render(card(200)))
      await pump(0)
      expect(text()).toBe('42')
      await pump(600)
      expect(text()).toBe('200')
      await act(async () => root.unmount())

      const zeroRoot = createRoot(document.getElementById('root')!)
      const rafBefore = nextId
      await act(async () => zeroRoot.render(card(0)))
      expect(nextId).toBe(rafBefore)
      expect(text()).toBe('0')
      await act(async () => zeroRoot.unmount())
    } finally {
      restore()
    }
  })
  it('lets the stylesheet own step rail colours and keeps untitled callouts frameless', async () => {
    const root = createRoot(document.getElementById('root')!)
    await act(async () => root.render(<WidgetCard view={{ type: 'steps', items: [
      { label: 'Done', status: 'done' }, { label: 'Now', status: 'active' }, { label: 'Next', status: 'pending' },
    ] }} t={t} labels={labels} />))
    const line = document.querySelector('.dvui-step-line') as HTMLElement
    expect(line.style.background).toBe('')
    expect(line.style.width).toBe('')
    expect(document.querySelector('.dvui-step[data-status=active] .dvui-step-line')).not.toBeNull()
    await act(async () => root.render(<WidgetCard view={{ type: 'callout', text: 'Note', tone: 'info' }} t={t} labels={labels} />))
    expect(document.querySelector('.dvui-view.dvui-bare-inline')).not.toBeNull()
    await act(async () => root.unmount())
  })
})

describe('streaming skeleton slots', () => {
  it('keys a node by its slot so a skeleton filling ahead of it does not move it', async () => {
    const root = createRoot(document.getElementById('root')!)
    const later = { type: 'metric' as const, label: '后到', value: 10 }
    const earlier = { type: 'metric' as const, label: '先到', value: 80 }
    await act(async () => root.render(<WidgetCard view={{ type: 'stack', children: [later] }} skeletons={[{ path: [], index: 0, shape: 'metric' }]} t={t} labels={labels} />))
    // The slot ahead of it is still a skeleton, so this node is drawn second.
    const before = document.querySelectorAll('.dvui-metric')[0]!
    await act(async () => root.render(<WidgetCard view={{ type: 'stack', children: [earlier, later] }} t={t} labels={labels} />))
    const after = document.querySelectorAll('.dvui-metric')
    expect(after).toHaveLength(2)
    // The node that was already on screen keeps its slot and its own element;
    // the node that filled the skeleton is the new one.
    expect(after[1]).toBe(before)
    expect(after[1]!.querySelector('.dvui-metric-label')!.textContent).toBe('后到')
    expect(after[0]).not.toBe(before)
    expect(after[0]!.querySelector('.dvui-metric-label')!.textContent).toBe('先到')
    await act(async () => root.unmount())
  })
})

describe('batch-two input and answer components', () => {
  // The widget layer's t() substitutes {name} params; the module-level stub does not.
  const tp = (key: string, params?: Record<string, unknown>) => key.replace(/\{(\w+)\}/g, (_, name) => String(params?.[name] ?? `{${name}}`))
  it('types into a local text input and submits it with the card inputs', async () => {
    const root = createRoot(document.getElementById('root')!)
    const onSubmit = vi.fn()
    const view = { type: 'stack' as const, children: [
      { type: 'input' as const, id: 'note', label: 'Note', value: 'ship it' },
      { type: 'metric' as const, label: 'Length', value: { '=': 'length(note)' } },
      { type: 'submit' as const, id: 'send', label: 'Send' },
    ] }
    await act(async () => root.render(<WidgetCard view={view} t={t} labels={labels} onSubmit={onSubmit} />))
    expect(document.querySelector('.dvui-metric-value')!.textContent).toBe('7')
    const input = document.querySelector('input.dvui-input')! as HTMLInputElement
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!
    await act(async () => { setter.call(input, 'ship fast'); input.dispatchEvent(new dom.window.Event('input', { bubbles: true })) })
    expect(document.querySelector('.dvui-metric-value')!.textContent).toBe('9')
    // Enter sends the card's own submit control, exactly as a form field does.
    await act(async () => input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(onSubmit).toHaveBeenCalledWith('send', { inputs: { note: 'ship fast' } })
    await act(async () => (document.querySelector('button.dvui-submit') as HTMLButtonElement).click())
    expect(onSubmit).toHaveBeenCalledTimes(2)
    await act(async () => root.unmount())
  })
})

describe('batch-two display components', () => {
  it('renders badges and a badge inside a table cell', async () => {
    const root = createRoot(document.getElementById('root')!)
    const view = { type: 'stack' as const, children: [
      { type: 'badge' as const, text: 'Live', tone: 'good' as const },
      { type: 'table' as const, columns: [{ key: 'k', label: 'K' }], rows: [[{ type: 'badge', text: 'OK', tone: 'good' }]] },
    ] }
    await act(async () => root.render(<WidgetCard view={view} t={t} labels={labels} />))
    const badges = [...document.querySelectorAll('.dvui-badge')].map(node => node.textContent)
    expect(badges).toEqual(['Live', 'OK'])
    expect(document.querySelector('.dvui-badge[data-tone=good]')).toBeTruthy()
    expect(document.querySelector('.dvui-table td .dvui-badge')!.textContent).toBe('OK')
    await act(async () => root.unmount())
  })
  it('draws the waterfall and histogram kinds', async () => {
    const root = createRoot(document.getElementById('root')!)
    const view = { type: 'stack' as const, children: [
      { type: 'chart' as const, kind: 'waterfall' as const, categories: ['Start', 'Up', 'Down'], series: [{ values: [100, 20, -35] }] },
      { type: 'chart' as const, kind: 'histogram' as const, categories: ['0-10', '10-20'], series: [{ values: [3, 7] }] },
    ] }
    await act(async () => root.render(<WidgetCard view={view} t={t} labels={labels} />))
    for (const kind of ['waterfall', 'histogram']) expect(document.querySelector(`.dvui-chart[data-kind=${kind}]`)).toBeTruthy()
    expect(document.querySelectorAll('.dvui-chart[data-kind=waterfall] .dvui-chart-mark')).toHaveLength(3)
    expect(document.querySelectorAll('.dvui-chart[data-kind=histogram] .dvui-chart-mark')).toHaveLength(2)
    await act(async () => root.unmount())
  })
  it('resolves a workspace image path and falls back to alt text when it cannot', async () => {
    const root = createRoot(document.getElementById('root')!)
    const resolveImage = vi.fn(async (src: string) => src === 'docs/shot.png' ? 'blob:shot' : undefined)
    const view = { type: 'stack' as const, children: [
      { type: 'image' as const, src: 'docs/shot.png', alt: 'Shot' },
      { type: 'image' as const, src: 'docs/missing.png', alt: 'Missing' },
    ] }
    await act(async () => root.render(<WidgetCard view={view} t={t} labels={labels} resolveImage={resolveImage} />))
    await act(async () => { await new Promise(done => setTimeout(done, 0)) })
    const images = [...document.querySelectorAll('img.dvui-image-img')] as HTMLImageElement[]
    expect(images.map(image => image.getAttribute('src'))).toEqual(['blob:shot'])
    expect(resolveImage).toHaveBeenCalledWith('docs/shot.png')
    expect(resolveImage).toHaveBeenCalledWith('docs/missing.png')
    expect([...document.querySelectorAll('.dvui-image-fallback')].map(node => node.textContent)).toEqual(['Missing'])
    // Without a resolver a workspace path shows its alt text.
    await act(async () => root.render(<WidgetCard view={{ type: 'image' as const, src: 'docs/shot.png', alt: 'Shot' }} t={t} labels={labels} />))
    expect(document.querySelector('.dvui-image-fallback')!.textContent).toBe('Shot')
    await act(async () => root.unmount())
  })
  it('resolves a workspace image again when the Host reader arrives', async () => {
    const { createWorkspaceImageResolver, getWorkspaceImageReader, setWorkspaceImageReader } = await import('./workspace-image.ts')
    const original = URL.createObjectURL
    // @ts-expect-error a test double for the object-URL factory
    URL.createObjectURL = () => 'blob:late'
    const root = createRoot(document.getElementById('root')!)
    try {
      setWorkspaceImageReader(undefined)
      await act(async () => root.render(<WidgetCard view={{ type: 'image' as const, src: 'docs/shot.png', alt: 'Shot' }} t={t} labels={labels} resolveImage={createWorkspaceImageResolver(getWorkspaceImageReader, 's1')} />))
      await act(async () => { await new Promise(done => setTimeout(done, 0)) })
      expect(document.querySelector('.dvui-image-fallback')!.textContent).toBe('Shot')
      await act(async () => { setWorkspaceImageReader(async () => ({ ok: true as const, value: { data: new Uint8Array([1]) } })) })
      await act(async () => { await new Promise(done => setTimeout(done, 0)) })
      expect((document.querySelector('img.dvui-image-img') as HTMLImageElement).getAttribute('src')).toBe('blob:late')
      await act(async () => root.unmount())
    } finally {
      setWorkspaceImageReader(undefined)
      URL.createObjectURL = original
    }
  })
  it('falls back to alt text when a picture fails', async () => {
    const root = createRoot(document.getElementById('root')!)
    const view = { type: 'image' as const, src: 'https://example.com/a.png', alt: 'Architecture diagram' }
    await act(async () => root.render(<WidgetCard view={view} t={t} labels={labels} />))
    const image = document.querySelector('img.dvui-image-img') as HTMLImageElement
    expect(image.getAttribute('src')).toBe('https://example.com/a.png')
    await act(async () => image.dispatchEvent(new dom.window.Event('error')))
    const fallback = document.querySelector('.dvui-image-fallback')!
    expect(fallback.textContent).toBe('Architecture diagram')
    expect(fallback.getAttribute('aria-label')).toBe('Architecture diagram')
    await act(async () => root.unmount())
  })
})

describe('tabs container', () => {
  it('shows one tab panel at a time and keeps the others reachable', async () => {
    const root = createRoot(document.getElementById('root')!)
    const view = { type: 'tabs' as const, label: '方案', children: [
      { type: 'stack' as const, label: '概览', children: [{ type: 'text' as const, text: '概览内容' }] },
      { type: 'stack' as const, label: '细节', children: [{ type: 'text' as const, text: '细节内容' }] },
    ] }
    await act(async () => root.render(<WidgetCard view={view} t={t} labels={labels} />))
    const tabs = [...document.querySelectorAll<HTMLButtonElement>('[role=tab]')]
    expect(tabs.map(tab => tab.textContent)).toEqual(['概览', '细节'])
    expect(tabs[0]!.getAttribute('aria-selected')).toBe('true')
    // Every panel stays mounted so an input the reader has not sent yet
    // survives a trip to another tab; only the chosen one is shown.
    const panels = [...document.querySelectorAll<HTMLElement>('[role=tabpanel]')]
    expect(panels.map(panel => panel.hidden)).toEqual([false, true])
    expect(panels[0]!.textContent).toContain('概览内容')
    expect(panels[1]!.textContent).toContain('细节内容')
    await act(async () => { tabs[1]!.click() })
    expect(tabs[1]!.getAttribute('aria-selected')).toBe('true')
    expect(panels.map(panel => panel.hidden)).toEqual([true, false])
    await act(async () => root.unmount())
  })
})

describe('visual overhaul CSS contracts', () => {
  it('keeps untitled self-framed cards unboxed after the new card chrome', () => {
    const bare = viewStyles.lastIndexOf('.dvui-root .dvui-view.dvui-bare-inline')
    const chrome = viewStyles.lastIndexOf('.dvui-root .dvui-view { position:relative')
    expect(bare).toBeGreaterThan(chrome)
    expect(viewStyles).toContain('.dvui-root .dvui-view > .dvui-head { z-index:2; }')
  })
  it('uses host fills first and gates tone gradients behind light-dark support', () => {
    expect(viewStyles).toContain('.dvui-root .dvui-progress[data-tone=good] .dvui-progress-fill { background: var(--dsw-alias-state-success-primary); }')
    expect(viewStyles).toContain('.dvui-root .dvui-step[data-status=done] .dvui-step-dot { background: var(--dsw-alias-state-success-primary); }')
    expect(viewStyles).toContain('@supports (color: light-dark(black, white))')
    expect(viewStyles).toMatch(/@supports \(color: light-dark\(black, white\)\)[\s\S]*dvui-progress\[data-tone=good\] \.dvui-progress-fill \{ background:linear-gradient/)
    expect(viewStyles).toMatch(/@supports \(color: light-dark\(black, white\)\)[\s\S]*dvui-step\[data-status=active\] \.dvui-step-line \{ background:linear-gradient/)
  })
  it('leaves the segmented indicator as the only selected background', () => {
    expect(viewStyles).toMatch(/\.dvui-seg button\[aria-pressed=true\] \{ background: transparent;/)
    expect(viewStyles).toMatch(/\.dvui-seg button\[aria-pressed=true\] \{ background:transparent;/)
  })
  it('scrolls flowing edge dashes at a specificity that beats animation:none', () => {
    expect(richStyles).toContain('@keyframes dvui-flow-dash')
    expect(richStyles).toContain('.react-flow__edge-path.dvui-flow-dash { animation:dvui-flow-dash')
    const noneAt = richStyles.indexOf('.react-flow__edge[data-id] .react-flow__edge-path { animation:none; }')
    const dashAt = richStyles.indexOf('.react-flow__edge[data-id] .react-flow__edge-path.dvui-flow-dash { animation:dvui-flow-dash')
    expect(noneAt).toBeGreaterThan(-1)
    expect(dashAt).toBeGreaterThan(noneAt)
  })
  it('defines opaque light hex and a dark scheme that is not near-white', () => {
    expect(themeStyles).toContain('color-scheme: light')
    expect(themeStyles).toContain('[data-dvui-scheme=dark]')
    expect(themeStyles).toContain('--dvui-info-bg:#f0f9ff')
    expect(themeStyles).toContain('--dvui-info-bg:rgba(12,74,110,.6)')
    expect(themeStyles).not.toMatch(/light-dark\(/)
  })
})

describe('element follow-ups', () => {
  const tt = (key: string, params?: Record<string, unknown>) => key.replace(/\{(\w+)\}/g, (_, name) => String(params?.[name] ?? `{${name}}`))
  const tableView = { type: 'table' as const, columns: [
    { key: 'team', label: 'Team' }, { key: 'count', label: 'Count' }, { key: 'growth', label: 'Growth' },
  ], rows: [['Core', 68, '+23.6%'], ['Edge', 47, '+20.5%']] }

  it('asks about a table row with the card title and the row values, and stays out without a handler', async () => {
    const root = createRoot(document.getElementById('root')!)
    const onAsk = vi.fn()
    await act(async () => root.render(<WidgetCard title="Sales" view={tableView} t={tt} labels={labels} onAsk={onAsk} />))
    const asks = [...document.querySelectorAll<HTMLButtonElement>('.dvui-ask')]
    expect(asks.map(button => button.getAttribute('aria-label'))).toEqual(['Ask about Core', 'Ask about Edge'])
    expect(asks.map(button => button.textContent)).toEqual(['Ask this', 'Ask this'])
    await act(async () => asks[1]!.click())
    expect(onAsk).toHaveBeenCalledWith('About Edge in Sales (Count 47 · Growth +20.5%):')
    await act(async () => root.render(<WidgetCard title="Sales" view={tableView} t={tt} labels={labels} />))
    expect(document.querySelectorAll('.dvui-ask')).toHaveLength(0)
    await act(async () => root.unmount())
  })

  it('asks about the active chart point, slice and table row', async () => {
    const root = createRoot(document.getElementById('root')!)
    const onAsk = vi.fn()
    const view = { type: 'chart' as const, kind: 'bar' as const, categories: ['Q1', 'Q2'], series: [{ name: 'Revenue', values: [120, 150] }], unit: '万元' }
    await act(async () => root.render(<WidgetCard title="Sales" view={view} t={tt} labels={labels} onAsk={onAsk} />))
    expect(document.querySelector('.dvui-chart-ask')).toBeNull()
    await act(async () => { (document.querySelector('.dvui-chart-svg') as SVGSVGElement).dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })) })
    const ask = document.querySelector('.dvui-chart-ask') as HTMLButtonElement
    expect(ask.getAttribute('aria-label')).toBe('Ask about Q1')
    // The live tip stays a status region; the button sits beside it, not inside it.
    expect(document.querySelector('.dvui-chart-tip')!.getAttribute('role')).toBe('status')
    expect(document.querySelector('.dvui-chart-tip .dvui-ask')).toBeNull()
    await act(async () => ask.click())
    expect(onAsk).toHaveBeenLastCalledWith('About Q1 in Sales (Revenue 120 万元):')
    await act(async () => (document.querySelector('.dvui-more') as HTMLButtonElement).click())
    await act(async () => [...document.querySelectorAll('[role=menuitem]')].find(button => button.textContent === 'View as table')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })))
    const rows = [...document.querySelectorAll<HTMLButtonElement>('.dvui-table tbody .dvui-ask')]
    expect(rows.map(button => button.getAttribute('aria-label'))).toEqual(['Ask about Q1', 'Ask about Q2'])
    await act(async () => rows[1]!.click())
    expect(onAsk).toHaveBeenLastCalledWith('About Q2 in Sales (Revenue 150 万元):')
    await act(async () => root.unmount())

    const donutRoot = createRoot(document.getElementById('root')!)
    await act(async () => donutRoot.render(<WidgetCard title="Share" view={{ type: 'chart', kind: 'donut', categories: ['A', 'B'], series: [{ values: [1, 3] }] }} t={tt} labels={labels} onAsk={onAsk} />))
    await act(async () => { (document.querySelector('.dvui-chart-svg') as SVGSVGElement).dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })) })
    await act(async () => (document.querySelector('.dvui-chart-ask') as HTMLButtonElement).click())
    expect(onAsk).toHaveBeenLastCalledWith('About A in Share (1 · 25%):')
    await act(async () => donutRoot.unmount())
  })

  it('fills the composer from a card element and asks before touching an existing draft', async () => {
    const Card = createCards(vi.fn(), undefined).Card
    const presentation = { owner: 'dsh-deep-view', title: 'Sales', view: tableView, interactive: false, awaitReply: false }
    const composer = (): ComposerActions => ({
      captureInsertion: vi.fn(() => ({ start: 0, end: 0 })),
      insertText: vi.fn(() => true),
      setDraft: vi.fn(),
      persistDraft: vi.fn(),
    })
    const useInput = (snapshot: InputSnapshot) => <T,>(selector: (value: InputSnapshot) => T): T => selector(snapshot)

    const root = createRoot(document.getElementById('root')!)
    const empty = composer()
    await act(async () => root.render(<Card sessionId="s" callId="c" presentation={presentation} inputActions={empty} useInput={useInput({ draft: '', phase: 'plain' })} />))
    await act(async () => (document.querySelector('.dvui-ask') as HTMLButtonElement).click())
    expect(empty.setDraft).toHaveBeenCalledWith('About Core in Sales (Count 68 · Growth +23.6%): ')
    expect(empty.persistDraft).toHaveBeenCalledOnce()
    expect(empty.insertText).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('Added to the composer')
    await act(async () => root.unmount())

    const second = createRoot(document.getElementById('root')!)
    const busy = composer()
    await act(async () => second.render(<Card sessionId="s" callId="c" presentation={presentation} inputActions={busy} useInput={useInput({ draft: 'keep me', phase: 'plain' })} />))
    await act(async () => (document.querySelector('.dvui-ask') as HTMLButtonElement).click())
    expect(busy.setDraft).not.toHaveBeenCalled()
    expect(busy.insertText).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('already has a draft')
    await act(async () => [...document.querySelectorAll('button')].find(button => button.textContent === 'Keep and append')!.click())
    expect(busy.insertText).toHaveBeenCalledWith(expect.stringContaining('About Core in Sales'), expect.anything())
    await act(async () => second.unmount())

    // A plugin-drawn chat that only supplies the fill adapter keeps the entry.
    const third = createRoot(document.getElementById('root')!)
    const fillDraft = vi.fn(async () => 'filled' as const)
    await act(async () => third.render(<Card sessionId="s" callId="c" presentation={presentation} fillDraft={fillDraft} />))
    await act(async () => (document.querySelector('.dvui-ask') as HTMLButtonElement).click())
    expect(fillDraft).toHaveBeenCalledWith({ sessionId: 's', text: 'About Core in Sales (Count 68 · Growth +23.6%): ', viewId: 'c' })
    await act(async () => third.unmount())
  })

  it('guards OptionsInput keys and noMotion metrics', async () => {
    const onSubmit = vi.fn()
    const root = createRoot(document.getElementById('root')!)
    await act(async () => root.render(<WidgetCard
      title="Review guards"
      view={{
        type: 'stack',
        children: [
          { type: 'metric', label: 'Score', value: 98.5 },
          { type: 'options', id: 'pick', options: [{ label: 'Alpha' }, { label: 'Beta' }, { label: 'Gamma' }, { label: 'Delta' }, { label: 'Epsilon' }] },
        ],
      }}
      onSubmit={onSubmit}
      noMotion
      labels={labels}
    />))
    expect(document.querySelector('.dvui-metric-value')?.textContent).toBe('98.5')
    const group = document.querySelector('.dvui-options')!
    await act(async () => {
      group.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
      group.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      group.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(onSubmit).not.toHaveBeenCalled()
    await act(async () => root.unmount())
  })
})
