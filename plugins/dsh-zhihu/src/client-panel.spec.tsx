// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { ZhihuSettingsRoot } from './client.tsx'
import { ZHIHU_CREDENTIAL_REF, type ZhihuToolScope } from './contracts.ts'

type TextControl = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement

/** React 19 dropped `Simulate`. Set the native value, then dispatch the event React listens to. */
function changeValue(element: TextControl, init: { target?: { value?: string } } = {}): void {
  if (init.target?.value !== undefined) {
    const view = element.ownerDocument.defaultView
    if (view === null) throw new Error('element has no owner window')
    const prototype = element instanceof view.HTMLInputElement
      ? view.HTMLInputElement.prototype
      : element instanceof view.HTMLTextAreaElement
        ? view.HTMLTextAreaElement.prototype
        : view.HTMLSelectElement.prototype
    const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set
    if (setter === undefined) element.value = init.target.value
    else setter.call(element, init.target.value)
  }
  const view = element.ownerDocument.defaultView
  if (view === null) throw new Error('element has no owner window')
  const type = element instanceof view.HTMLSelectElement ? 'change' : 'input'
  element.dispatchEvent(new view.Event(type, { bubbles: true }))
}

type Credentials = ReturnType<typeof createCredentials>
type Rpc = ReturnType<typeof createRpc>

function createCredentials(configured: boolean, describe?: () => Promise<unknown>) {
  const state = { configured }
  return {
    state,
    describe: vi.fn(describe ?? (async () => ({
      ok: true as const,
      value: { credentials: { [ZHIHU_CREDENTIAL_REF]: { configured: state.configured, writable: true } } },
    }))),
    set: vi.fn(async () => { state.configured = true; return { ok: true as const, value: {} } }),
    unset: vi.fn(async () => { state.configured = false; return { ok: true as const, value: {} } }),
  }
}

function createRpc(options: {
  scope?: ZhihuToolScope
  onScopeSet?: (payload: { scope?: unknown }) => Promise<unknown>
  onQuota?: () => Promise<unknown>
} = {}) {
  const calls: Array<{ endpoint: string; payload: unknown }> = []
  const call = vi.fn((channel: string, endpoint: string, payload: unknown) => {
    calls.push({ endpoint, payload })
    switch (endpoint) {
      case 'tools.scope.get': return Promise.resolve({ ok: true, value: { scope: options.scope ?? 'search' } })
      case 'tools.scope.set': return options.onScopeSet
        ? options.onScopeSet(payload as { scope?: unknown })
        : Promise.resolve({ ok: true, value: { scope: (payload as { scope?: unknown }).scope } })
      case 'quota': return options.onQuota
        ? options.onQuota()
        : Promise.resolve({ ok: true, value: { version: 1, operation: 'quota', data: {} } })
      case 'policy.status': return Promise.resolve({ ok: true, value: { allowPaid: false } })
      case 'usage.summary': return Promise.resolve({ ok: true, value: { days: [] } })
      case 'knowledge.bases': return Promise.resolve({ ok: true, value: { bases: [] } })
      default: return Promise.resolve({ ok: true, value: {} })
    }
  })
  return { call, calls }
}

const endpointsOf = (rpc: Rpc, endpoint: string) => rpc.calls.filter(entry => entry.endpoint === endpoint).length

async function flush(times = 4) {
  for (let index = 0; index < times; index += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  }
}

async function mountPanel(options: {
  configured?: boolean
  scope?: ZhihuToolScope
  rpcOptions?: Parameters<typeof createRpc>[0]
  describe?: () => Promise<unknown>
} = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const credentials = createCredentials(options.configured ?? false, options.describe)
  const rpc = createRpc({ scope: options.scope, ...options.rpcOptions })
  await act(async () => root.render(<ZhihuSettingsRoot rpc={{ call: rpc.call }} credentials={credentials} />))
  await flush()
  const tab = (label: string) => [...container.querySelectorAll<HTMLElement>('[role="tab"]')]
    .find(node => node.textContent === label && node.id.startsWith('zhihu-tab-'))
  const clickTab = async (label: string) => {
    const target = tab(label)
    expect(target, `tab ${label}`).toBeTruthy()
    await act(async () => target!.click())
    await flush()
  }
  const scopeTab = (id: string) => container.querySelector<HTMLElement>(`#zhihu-tool-scope-${id}`)!
  const button = (label: string) => [...container.querySelectorAll('button')].find(node => node.textContent === label)
  return {
    container, root, credentials, rpc, tab, clickTab, scopeTab, button,
    text: () => container.textContent ?? '',
    async unmount() {
      await act(async () => root.unmount())
      container.remove()
      vi.unstubAllGlobals()
    },
  }
}

describe('zhihu settings panel tool scope state', () => {
  it('reads the scope once on mount and shows it selected', async () => {
    const host = await mountPanel({ scope: 'research' })
    try {
      expect(endpointsOf(host.rpc, 'tools.scope.get')).toBe(1)
      expect(host.scopeTab('research').getAttribute('aria-selected')).toBe('true')
    } finally {
      await host.unmount()
    }
  })

  it('switches optimistically, disables during the write, and keeps the server value', async () => {
    let resolveSet!: (value: unknown) => void
    const host = await mountPanel({
      scope: 'search',
      rpcOptions: { onScopeSet: () => new Promise(resolve => { resolveSet = resolve }) },
    })
    try {
      await act(async () => { host.scopeTab('full').click() })
      expect(endpointsOf(host.rpc, 'tools.scope.set')).toBe(1)
      expect(host.scopeTab('full').getAttribute('aria-selected')).toBe('true')
      expect(host.scopeTab('search').hasAttribute('disabled')).toBe(true)
      await act(async () => { resolveSet({ ok: true, value: { scope: 'full' } }) })
      await flush()
      expect(host.scopeTab('full').getAttribute('aria-selected')).toBe('true')
      expect(host.scopeTab('search').hasAttribute('disabled')).toBe(false)
    } finally {
      await host.unmount()
    }
  })

  it('rolls back with an error when the write fails or rejects', async () => {
    for (const outcome of ['failure', 'reject'] as const) {
      const host = await mountPanel({
        scope: 'search',
        rpcOptions: {
          onScopeSet: () => outcome === 'failure'
            ? Promise.resolve({ ok: false, error: { code: 'internal', message: 'boom' } })
            : Promise.reject(new Error('network down')),
        },
      })
      try {
        await act(async () => { host.scopeTab('full').click() })
        await flush()
        expect(host.scopeTab('search').getAttribute('aria-selected')).toBe('true')
        expect(host.container.querySelector('[role="alert"]')?.textContent).toContain('保存工具档位失败')
      } finally {
        await host.unmount()
      }
    }
  })
})

describe('zhihu settings panel tab visibility', () => {
  it('shows the knowledge tab and the publisher credentials only in the full scope', async () => {
    const full = await mountPanel({ scope: 'full' })
    try {
      expect(full.tab('知识库')).toBeTruthy()
      expect(full.text()).toContain('知乎发布助手')
    } finally {
      await full.unmount()
    }
    for (const scope of ['search', 'research'] as const) {
      const host = await mountPanel({ scope })
      try {
        expect(host.tab('知识库')).toBeUndefined()
        expect(host.text()).not.toContain('知乎发布助手')
      } finally {
        await host.unmount()
      }
    }
  })

  it('jumps back to settings when the scope leaves full while the knowledge tab is open', async () => {
    let resolveSet!: (value: unknown) => void
    const host = await mountPanel({
      scope: 'full',
      rpcOptions: { onScopeSet: () => new Promise(resolve => { resolveSet = resolve }) },
    })
    try {
      await host.clickTab('知识库')
      expect(host.container.querySelector('[role="tabpanel"]:not([hidden])')?.id).toBe('zhihu-tabpanel-knowledge')
      // The control lives in the settings panel, which stays mounted while
      // hidden; clicking it exercises the same invariant an external change would.
      await act(async () => { host.scopeTab('research').click() })
      await flush()
      expect(host.container.querySelector('[role="tabpanel"]:not([hidden])')?.id).toBe('zhihu-tabpanel-settings')
      expect(host.tab('知识库')).toBeUndefined()
      expect(host.container.querySelector('#zhihu-tabpanel-knowledge')).toBeNull()
    } finally {
      await host.unmount()
    }
  })

  it('drops the visited knowledge panel when leaving full so a later key does not request bases', async () => {
    const host = await mountPanel({ scope: 'full', configured: false })
    try {
      await host.clickTab('知识库')
      expect(host.container.querySelector('#zhihu-tabpanel-knowledge')).not.toBeNull()
      expect(endpointsOf(host.rpc, 'knowledge.bases')).toBe(0)
      await act(async () => { host.scopeTab('search').click() })
      await flush()
      expect(host.container.querySelector('#zhihu-tabpanel-knowledge')).toBeNull()
      const input = host.container.querySelector<HTMLInputElement>('input[aria-label="Access Secret"]')!
      await act(async () => changeValue(input, { target: { value: 'fake-key' } }))
      await act(async () => host.button('保存')!.click())
      await flush()
      expect(host.credentials.state.configured).toBe(true)
      expect(host.container.querySelector('#zhihu-tabpanel-knowledge')).toBeNull()
      expect(endpointsOf(host.rpc, 'knowledge.bases')).toBe(0)
    } finally {
      await host.unmount()
    }
  })

  it('filters the test operations by scope and resets an unavailable selection', async () => {
    const host = await mountPanel({ scope: 'full', configured: true })
    try {
      await host.clickTab('测试')
      const selector = () => host.container.querySelector<HTMLSelectElement>('select[aria-label="测试功能"]')!
      expect(selector().options).toHaveLength(11)
      await act(async () => changeValue(selector(), { target: { value: 'content.comments' } }))
      await flush()
      expect(selector().value).toBe('content.comments')
      // Narrowing the scope drops the selection back to zhihu search.
      await act(async () => { host.scopeTab('search').click() })
      await flush()
      expect(selector().value).toBe('search')
      expect(selector().options).toHaveLength(4)
    } finally {
      await host.unmount()
    }
  })
})

describe('zhihu panel unified missing-secret state', () => {
  it('shows the neutral card instead of firing requests on usage, knowledge and test', async () => {
    const host = await mountPanel({ scope: 'full', configured: false })
    try {
      await host.clickTab('测试')
      const missing = host.container.querySelector('[data-testid="zhihu-secret-missing"]')
      expect(missing).not.toBeNull()
      // One dashed empty-state box, text and button both inside it — no nested card.
      expect(missing?.className).toContain('dsh-ui-empty')
      expect(missing?.querySelector('.dsh-ui-empty')).toBeNull()
      expect(missing?.querySelector('.dsh-ui-card')).toBeNull()
      expect(missing?.contains([...host.container.querySelectorAll('button')].find(node => node.textContent === '去设置') ?? null)).toBe(true)
      expect(host.text()).toContain('还没有配置 Access Secret')
      expect(missing?.querySelector('.dsh-ui-error')).toBeNull()
      expect(endpointsOf(host.rpc, 'quota')).toBe(0)

      await host.clickTab('知识库')
      expect(host.container.querySelector('[data-testid="zhihu-secret-missing"]')).not.toBeNull()
      expect(endpointsOf(host.rpc, 'knowledge.bases')).toBe(0)

      await host.clickTab('用量')
      // The quota block is gated; the local statistics do not need the key.
      expect(host.container.querySelector('[data-testid="zhihu-secret-missing"]')).not.toBeNull()
      expect(endpointsOf(host.rpc, 'quota')).toBe(0)
      expect(endpointsOf(host.rpc, 'usage.summary')).toBeGreaterThan(0)
    } finally {
      await host.unmount()
    }
  })

  it('switches to the settings tab from the empty-state button', async () => {
    const host = await mountPanel({ configured: false })
    try {
      await host.clickTab('测试')
      const go = host.button('去设置')
      expect(go).toBeTruthy()
      await act(async () => go!.click())
      await flush()
      expect(host.container.querySelector('[role="tabpanel"]:not([hidden])')?.id).toBe('zhihu-tabpanel-settings')
    } finally {
      await host.unmount()
    }
  })

  it('shows a retry card and sends no gated requests when credential status cannot be read', async () => {
    const host = await mountPanel({
      scope: 'full',
      describe: async () => ({ ok: false, error: { code: 'internal', message: 'credentials unavailable' } }),
    })
    try {
      await host.clickTab('知识库')
      const unavailable = host.container.querySelector('[data-testid="zhihu-secret-unavailable"]')
      expect(unavailable).not.toBeNull()
      expect(unavailable?.textContent).toContain('读取失败')
      expect(unavailable?.querySelector('button')?.textContent).toBe('重试')
      expect(endpointsOf(host.rpc, 'knowledge.bases')).toBe(0)
      await host.clickTab('用量')
      expect(host.container.querySelector('[data-testid="zhihu-secret-unavailable"]')).not.toBeNull()
      expect(endpointsOf(host.rpc, 'quota')).toBe(0)
      await host.clickTab('测试')
      expect(endpointsOf(host.rpc, 'search')).toBe(0)
    } finally {
      await host.unmount()
    }
  })

  it('renders the gated sections once a key is configured', async () => {
    const host = await mountPanel({ scope: 'full', configured: true })
    try {
      await host.clickTab('知识库')
      expect(host.container.querySelector('[data-testid="zhihu-secret-missing"]')).toBeNull()
      expect(endpointsOf(host.rpc, 'knowledge.bases')).toBeGreaterThan(0)
    } finally {
      await host.unmount()
    }
  })
})

describe('zhihu settings access secret card', () => {
  it('shows the three-step guide with a profile link when unconfigured', async () => {
    const host = await mountPanel({ configured: false })
    try {
      const steps = host.container.querySelector('[data-testid="zhihu-setup-steps"]')
      expect(steps).not.toBeNull()
      expect(steps!.querySelectorAll('li')).toHaveLength(3)
      // The first step is one sentence whose noun phrase is the link itself,
      // styled like every other plugin link — no separate trailing button.
      expect(steps!.querySelector('li')?.textContent).toBe('打开知乎开放平台个人中心')
      const link = steps!.querySelector('a')
      expect(link?.getAttribute('href')).toBe('https://developer.zhihu.com/profile')
      expect(link?.textContent).toBe('知乎开放平台个人中心')
      expect(link?.className).toContain('zhihu-link')
      expect(host.text()).toContain('密钥只保存在本机凭据库，不会发给模型。')
      expect(host.text()).not.toContain('管理密钥')
    } finally {
      await host.unmount()
    }
  })

  it('hides the guide and shows the manage link when configured', async () => {
    const host = await mountPanel({ configured: true })
    try {
      expect(host.container.querySelector('[data-testid="zhihu-setup-steps"]')).toBeNull()
      const manage = [...host.container.querySelectorAll('a')].find(node => node.textContent === '管理密钥')
      expect(manage?.getAttribute('href')).toBe('https://developer.zhihu.com/profile')
      expect(host.text()).toContain('已保存')
    } finally {
      await host.unmount()
    }
  })

  it('orders save before clear and verifies the key automatically after saving', async () => {
    const host = await mountPanel({ configured: false })
    try {
      const input = host.container.querySelector<HTMLInputElement>('input[aria-label="Access Secret"]')!
      await act(async () => changeValue(input, { target: { value: 'fake-key' } }))
      const footer = host.container.querySelector('.dsh-ui-form-footer')!
      const labels = [...footer.querySelectorAll('button')].map(node => node.textContent)
      expect(labels.indexOf('保存')).toBeLessThan(labels.indexOf('清除'))
      const quotaBefore = endpointsOf(host.rpc, 'quota')
      await act(async () => host.button('保存')!.click())
      await flush()
      expect(host.credentials.set).toHaveBeenCalledWith({ ref: ZHIHU_CREDENTIAL_REF, value: 'fake-key' })
      expect(endpointsOf(host.rpc, 'quota')).toBe(quotaBefore + 1)
      // One merged line carries the save: no separate green "已保存。" note.
      const result = host.container.querySelector('[data-testid="zhihu-verify-result"]')
      expect(result?.textContent).toBe('已保存，密钥有效')
      expect(result?.className).toContain('dsh-ui-notice')
      expect(host.text()).not.toContain('已保存。')
    } finally {
      await host.unmount()
    }
  })

  it('reports a rejected key when zhihu answers 20001 or 401/403', async () => {
    for (const details of [{ upstreamCode: 20001 }, { status: 401 }, { status: 403 }]) {
      const host = await mountPanel({
        configured: false,
        rpcOptions: { onQuota: () => Promise.resolve({ ok: false, error: { code: 'upstream', message: '诊断信息', details } }) },
      })
      try {
        const input = host.container.querySelector<HTMLInputElement>('input[aria-label="Access Secret"]')!
        await act(async () => changeValue(input, { target: { value: 'bad-key' } }))
        await act(async () => host.button('保存')!.click())
        await flush()
        const result = host.container.querySelector('[data-testid="zhihu-verify-result"]')
        expect(result?.textContent).toBe('已保存，但知乎拒绝了这个密钥，请检查是否复制完整')
        expect(result?.className).toContain('dsh-ui-error')
        expect(host.text()).not.toContain('已保存。')
      } finally {
        await host.unmount()
      }
    }
  })

  it('reports other verification failures as a neutral hint, not an error', async () => {
    const host = await mountPanel({
      configured: false,
      rpcOptions: { onQuota: () => Promise.resolve({ ok: false, error: { code: 'network', message: 'network：连接超时' } }) },
    })
    try {
      const input = host.container.querySelector<HTMLInputElement>('input[aria-label="Access Secret"]')!
      await act(async () => changeValue(input, { target: { value: 'some-key' } }))
      await act(async () => host.button('保存')!.click())
      await flush()
      const result = host.container.querySelector('[data-testid="zhihu-verify-result"]')
      expect(result?.textContent).toContain('已保存，暂时无法验证：')
      expect(result?.className).toContain('dsh-ui-hint')
      expect(result?.className).not.toContain('dsh-ui-error')
    } finally {
      await host.unmount()
    }
  })

  it('offers a check-key button when configured and disables controls while verifying', async () => {
    let resolveQuota!: (value: unknown) => void
    const host = await mountPanel({
      configured: true,
      rpcOptions: { onQuota: () => new Promise(resolve => { resolveQuota = resolve }) },
    })
    try {
      const check = host.button('检查密钥')
      expect(check).toBeTruthy()
      await act(async () => check!.click())
      expect(host.container.querySelector('[data-testid="zhihu-verify-result"]')?.textContent).toContain('正在验证…')
      expect((host.button('检查密钥') as HTMLButtonElement).disabled).toBe(true)
      await act(async () => { resolveQuota({ ok: true, value: { version: 1, operation: 'quota', data: {} } }) })
      await flush()
      // A manual check does not carry the "saved" prefix.
      expect(host.container.querySelector('[data-testid="zhihu-verify-result"]')?.textContent).toBe('密钥有效')
      expect((host.button('检查密钥') as HTMLButtonElement).disabled).toBe(false)
    } finally {
      await host.unmount()
    }
  })
})

describe('zhihu usage tab composition', () => {
  it('shows call protection, one shared refresh and structured stat cards', async () => {
    const host = await mountPanel({ configured: true })
    try {
      await host.clickTab('用量')
      expect(host.text()).toContain('调用保护')
      expect(host.text()).toContain('按各接口官方免费额度调用')
      expect(host.text()).toContain('官方免费额度')
      expect(host.text()).toContain('本机调用统计')
      expect(host.text()).toContain('本机记录，不是知乎账单')
      const quotaBefore = endpointsOf(host.rpc, 'quota')
      const usageBefore = endpointsOf(host.rpc, 'usage.summary')
      const refresh = host.button('刷新')
      expect(refresh).toBeTruthy()
      await act(async () => refresh!.click())
      await flush()
      expect(endpointsOf(host.rpc, 'quota')).toBe(quotaBefore + 1)
      expect(endpointsOf(host.rpc, 'usage.summary')).toBe(usageBefore + 1)
    } finally {
      await host.unmount()
    }
  })

  it('renders stat cards with the figure and caption as separate rows', async () => {
    const host = await mountPanel({ configured: true })
    try {
      await host.clickTab('用量')
      const cards = [...host.container.querySelectorAll('[data-testid="zhihu-usage-card"]')]
      expect(cards).toHaveLength(4)
      for (const card of cards) {
        expect(card.querySelector('.zhihu-usage-figure')).not.toBeNull()
        expect(card.querySelector('.zhihu-usage-caption')).not.toBeNull()
        // Two rows: the figure never contains the caption text.
        const figure = card.querySelector('.zhihu-usage-figure')!
        const caption = card.querySelector('.zhihu-usage-caption')!
        expect(figure.contains(caption)).toBe(false)
        expect(caption.contains(figure)).toBe(false)
      }
    } finally {
      await host.unmount()
    }
  })
})
