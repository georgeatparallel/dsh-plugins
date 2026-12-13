// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import {
  DshUpdateOverlay,
  PluginUpdatesTab,
  apply,
  createUpdateClientController,
  type ClientHostContext,
} from './client.tsx'
import { RPC_CHANNEL } from './contracts.ts'
import { installUpdateButtonInterceptor, matchInterceptableTrigger, readClientRuntimeHints, readDesktopUpdateHints } from './dsh-interceptor.ts'

describe('shell update bridge compatibility', () => {
  it.each(['develop', 'nightly', 'stable'] as const)('uses the exact target and preserves %s independently from SemVer', async channel => {
    const calls: unknown[] = []
    const nativeOpen = vi.fn()
    const controller = createUpdateClientController({
      connection: { rpc: { call: async (_route, _endpoint, payload) => {
        calls.push(payload)
        return { ok: true, value: {} }
      } } },
    })
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'dshDesktop')
    Object.defineProperty(globalThis, 'dshDesktop', { configurable: true, value: {
      protocolVersion: 1,
      updates: {
        open: nativeOpen,
        status: async () => ({ phase: 'available', version: '0.3.0-rc.1' }),
        channels: { get: async () => ({ channel, changing: false }) },
      },
    } })
    try {
      await controller.checkDsh({ targetVersionHint: '0.2.3-alpha.4', channelHint: 'prerelease' })
      expect(calls).toEqual([{ desktopPreview: true, desktopTargetVersion: '0.3.0-rc.1', channel }])
      expect(nativeOpen).not.toHaveBeenCalled()
    } finally {
      if (previous) Object.defineProperty(globalThis, 'dshDesktop', previous)
      else Reflect.deleteProperty(globalThis, 'dshDesktop')
    }
  })

  it('distinguishes Web placeholders, old carriers and failing or non-available 0.3 status', async () => {
    expect(readClientRuntimeHints({ dshDesktop: { protocolVersion: 1 } }).hasDesktopBridge).toBe(false)
    expect(readClientRuntimeHints({ dshDesktop: { updates: { getSnapshot: () => ({ version: '0.2.2-rc.5', channel: 'nightly' }) } } }))
      .toEqual({ hasDesktopBridge: true, desktopTargetVersion: '0.2.2-rc.5', channel: 'nightly' })
    expect(await readDesktopUpdateHints({ dshDesktop: { updates: {
      status: async () => ({ phase: 'checking', version: '0.3.0-rc.1' }),
      channels: { get: async () => { throw new Error('IPC unavailable') } },
    } } })).toEqual({})
    expect(await readDesktopUpdateHints({ dshDesktop: { updates: {
      status: async () => ({ phase: 'available', version: '0.3.0-rc.1', configurationError: 'read' }),
      channels: { get: async () => ({ channel: 'develop', changing: true }) },
    } } })).toEqual({})
  })
})

describe('dsh-update client button interception & confirmation flow', () => {
  it.each([true, false])('requires a live Desktop control while preserving CLI confirmation (desktop: %s)', async desktop => {
    const nativeOpen = vi.fn()
    if (desktop) vi.stubGlobal('dshDesktop', {
      updates: { open: nativeOpen, status: async () => ({ phase: 'available', version: '0.3.0-rc.1' }) },
    })
    const call = vi.fn(async () => ({ ok: true, value: {
      currentVersion: '0.2.2-rc.5', targetVersion: '0.3.0-rc.1', hasUpdate: true, isDesktopHost: false, releases: [],
    } }))
    const client: ClientHostContext = {
      connection: { rpc: { call } },
      locale: { getSnapshot: () => ({ active: 'en' }), subscribe: () => () => {} },
      slots: { inject: () => () => {}, register: () => () => {} },
    }
    const controller = createUpdateClientController(client)
    const container = document.createElement('div')
    const nativeButton = document.createElement('button')
    const nativeClick = vi.fn()
    nativeButton.textContent = 'New version'
    nativeButton.addEventListener('click', nativeClick)
    document.body.append(container)
    const root = createRoot(container)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    try {
      await act(async () => {
        controller.openDshModal()
        root.render(createElement(DshUpdateOverlay, { client, controller }))
      })
      const confirm = document.querySelector<HTMLButtonElement>('[data-testid="dsh-upd-confirm-button"]')!
      expect(confirm.disabled).toBe(desktop)
      if (!desktop) {
        expect(confirm.textContent).toContain('Update CLI Now')
        return
      }
      await act(async () => confirm.click())
      await act(async () => controller.confirmDshUpdate('en'))
      expect(call).toHaveBeenCalledTimes(1)
      expect(nativeOpen).not.toHaveBeenCalled()

      await act(async () => { document.body.append(nativeButton) })
      expect(confirm.disabled).toBe(false)
      await act(async () => { nativeButton.setAttribute('aria-disabled', 'true') })
      expect(confirm.disabled).toBe(true)
      await act(async () => { nativeButton.removeAttribute('aria-disabled') })
      expect(confirm.disabled).toBe(false)
      await act(async () => { nativeButton.remove() })
      expect(confirm.disabled).toBe(true)
      await act(async () => { document.body.append(nativeButton) })
      await act(async () => confirm.click())
      expect(nativeClick).toHaveBeenCalledOnce()
      expect(call).toHaveBeenCalledTimes(1)
      expect(nativeOpen).not.toHaveBeenCalled()
    } finally {
      await act(async () => root.unmount())
      vi.unstubAllGlobals()
      nativeButton.remove()
      container.remove()
    }
  })

  it('keeps an intercepted Desktop preview read-only when rechecking without a bridge or known target', async () => {
    const call = vi.fn(async () => ({ ok: true, value: { releases: [] } }))
    const client: ClientHostContext = {
      connection: { rpc: { call } },
      locale: { getSnapshot: () => ({ active: 'en' }), subscribe: () => () => {} },
      slots: { inject: () => () => {}, register: () => () => {} },
    }
    const controller = createUpdateClientController(client)
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    try {
      await act(async () => {
        controller.openDshModal({ interceptedButton: document.createElement('button') })
        root.render(createElement(DshUpdateOverlay, { client, controller }))
      })
      expect(call).toHaveBeenLastCalledWith(RPC_CHANNEL, 'dsh.check', { desktopPreview: true })
      const recheck = [...document.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Check again')!
      await act(async () => recheck.click())
      expect(call).toHaveBeenLastCalledWith(RPC_CHANNEL, 'dsh.check', { desktopPreview: true, forceRefresh: true })
    } finally {
      await act(async () => root.unmount())
      vi.unstubAllGlobals()
      container.remove()
    }
  })

  it('intercepts clicking [新版本] before download starts, shows Release Logs, and triggers download ONLY on confirm', async () => {
    const rpcCalls: Array<[string, unknown]> = []
    const client: ClientHostContext = {
      connection: {
        rpc: {
          call: async (_channel, endpoint, payload) => {
            rpcCalls.push([endpoint, payload])
            if (endpoint === 'dsh.check') {
              return {
                ok: true,
                value: {
                  currentVersion: '0.2.2-rc.1',
                  latestVersion: '0.2.2-rc.4',
                  targetVersion: '0.2.2-rc.4',
                  channel: 'prerelease',
                  hasUpdate: true,
                  isDesktopHost: true,
                  checkedAt: '2026-11-18T00:00:00Z',
                  releasesUrl: 'https://github.com/deepseek-ai/deepseek-harness/releases',
                  releaseSource: 'github-releases',
                  releases: [
                    {
                      tag: 'dsh-v0.2.2-rc.4',
                      version: '0.2.2-rc.4',
                      title: '0.2.2-rc.4',
                      body: '### 修复\n- 修复桌面端侧栏气泡',
                      publishedAt: '2026-11-16T00:00:00Z',
                      url: 'https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.2-rc.4',
                      prerelease: true,
                    },
                  ],
                },
              }
            }
            throw new Error(`Unexpected endpoint ${endpoint}`)
          },
        },
      },
      locale: { getSnapshot: () => ({ active: 'zh-CN' }), subscribe: () => () => {} },
      slots: { inject: () => () => {}, register: () => () => {} },
    }

    const controller = createUpdateClientController(client)
    let nativeDownloadsStarted = 0

    const sidebar = document.createElement('aside')
    const newVersionBtn = document.createElement('button')
    newVersionBtn.type = 'button'
    newVersionBtn.textContent = '新版本'
    newVersionBtn.setAttribute('title', '0.2.2-rc.4')
    newVersionBtn.addEventListener('click', () => {
      nativeDownloadsStarted += 1
    })
    sidebar.appendChild(newVersionBtn)
    document.body.appendChild(sidebar)

    const dispose = installUpdateButtonInterceptor(trigger => controller.handleInterceptedTrigger(trigger), window)
    try {
      // 1. User clicks [↓ 新版本]: immediate download MUST be blocked!
      newVersionBtn.click()
      expect(nativeDownloadsStarted).toBe(0)
      expect(controller.getSnapshot().modal?.kind).toBe('dsh')

      await new Promise(resolve => setTimeout(resolve, 10))
      expect(rpcCalls.map(([ep]) => ep)).toEqual(['dsh.check'])
      expect(controller.getSnapshot().dshStatus?.releases[0]?.version).toBe('0.2.2-rc.4')

      // 2. Dismissing the modal does NOT start the download.
      controller.closeModal()
      expect(nativeDownloadsStarted).toBe(0)
      expect(controller.getSnapshot().modal).toBeNull()

      // 3. Confirming hands the click back to the native updater exactly once.
      newVersionBtn.click()
      expect(nativeDownloadsStarted).toBe(0)
      await controller.confirmDshUpdate('zh')
      expect(nativeDownloadsStarted).toBe(1)
      expect(controller.getSnapshot().toastMessage).toEqual({ tone: 'success', text: '已交给桌面端更新；请按桌面端提示继续。' })
    } finally {
      dispose()
      sidebar.remove()
    }
  })

  it('leaves the native control alone while no changelog surface can take the click', () => {
    const sidebar = document.createElement('aside')
    const newVersionBtn = document.createElement('button')
    newVersionBtn.type = 'button'
    newVersionBtn.textContent = '新版本'
    newVersionBtn.setAttribute('title', '0.2.2-rc.4')
    let nativeDownloads = 0
    newVersionBtn.addEventListener('click', () => { nativeDownloads += 1 })
    sidebar.appendChild(newVersionBtn)
    document.body.appendChild(sidebar)

    const intercepted: string[] = []
    let overlayAvailable = false
    const dispose = installUpdateButtonInterceptor(
      trigger => { intercepted.push(trigger.kind) },
      window,
      { shouldIntercept: () => overlayAvailable },
    )
    try {
      // The host never declared `shell.overlay`: the click must still reach the Desktop download.
      newVersionBtn.click()
      expect(intercepted).toEqual([])
      expect(nativeDownloads).toBe(1)

      // With the overlay in place the same click opens the changelog and skips the download.
      overlayAvailable = true
      newVersionBtn.click()
      expect(intercepted).toEqual(['dsh-new-version'])
      expect(nativeDownloads).toBe(1)
    } finally {
      dispose()
      sidebar.remove()
    }
  })

  it('intercepts Enter once and leaves Space to the button', () => {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = '新版本'
    button.setAttribute('title', '0.2.2-rc.4')
    document.body.appendChild(button)
    let activations = 0
    button.addEventListener('click', () => { activations += 1 })

    const intercepted: string[] = []
    const dispose = installUpdateButtonInterceptor(trigger => { intercepted.push(trigger.kind) }, window)
    try {
      button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      expect(intercepted).toEqual(['dsh-new-version'])
      // Space bonds to the button's own activation, which surfaces as a click and is caught there.
      button.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))
      expect(intercepted).toEqual(['dsh-new-version'])
      button.click()
      expect(intercepted).toEqual(['dsh-new-version', 'dsh-new-version'])
      expect(activations).toBe(0)
    } finally {
      dispose()
      button.remove()
    }
  })

  it('does not intercept downloading progress (42%), retry pills, or chat message buttons', () => {
    const progressBtn = document.createElement('button')
    progressBtn.textContent = '42%'
    expect(matchInterceptableTrigger(progressBtn, document)).toBeNull()

    const retryBtn = document.createElement('button')
    retryBtn.textContent = '连接异常，刷新重试'
    expect(matchInterceptableTrigger(retryBtn, document)).toBeNull()

    const article = document.createElement('article')
    const chatBtn = document.createElement('button')
    chatBtn.textContent = '新版本'
    article.appendChild(chatBtn)
    expect(matchInterceptableTrigger(chatBtn, document)).toBeNull()
  })

  it('renders Updates tab and Overlay cleanly and never registers forbidden settings seats', () => {
    const injectedSeats: string[] = []
    const client: ClientHostContext = {
      connection: { rpc: { call: vi.fn(async () => ({ ok: true, value: { plugins: [], dshVersion: '0.2.2-rc.1', checkedAt: '' } })) } },
      locale: { getSnapshot: () => ({ active: 'zh-CN' }), subscribe: () => () => {} },
      slots: {
        inject(key) {
          injectedSeats.push(key)
          return () => {}
        },
        register: () => () => {},
      },
    }

    apply({
      ...client,
      effect(run: () => () => void) {
        run()
        return () => {}
      },
    } as never)

    expect(injectedSeats).not.toContain('plugins.bundle.config')
    expect(injectedSeats).not.toContain('plugins.row.config')
    expect(injectedSeats).not.toContain('settings.general.item')
    expect(injectedSeats).toEqual(
      expect.arrayContaining([
        'shell.overlay',
        'plugins.tab',
        'plugins.detail.badge',
        'plugins.detail.actions',
      ]),
    )

    const controller = createUpdateClientController(client)
    const tabHtml = renderToStaticMarkup(createElement(PluginUpdatesTab, { client, controller }))
    expect(tabHtml).toContain('DeepSeek Harness')
    const page = document.createElement('div')
    page.innerHTML = tabHtml
    const list = page.querySelector('.dsh-upd-plugin-list')
    expect(list?.querySelector('.dsh-ui-empty')).not.toBeNull()
    expect(page.querySelector(`[aria-controls="${list?.id}"]`)).not.toBeNull()
    expect(renderToStaticMarkup(createElement(DshUpdateOverlay, { client, controller }))).toBe('')
    expect((client.connection.rpc.call as ReturnType<typeof vi.fn>).mock.calls).toEqual([])
    expect(RPC_CHANNEL).toBe('/dsh-update')
  })
})

describe('update checks ignore stale responses', () => {
  function pluginEntry(version: string, spec: string) {
    return {
      name: 'example-plugin',
      title: 'Example',
      description: '',
      installedVersion: '1.0.0',
      latestVersion: version,
      hasUpdate: true,
      enabled: true,
      removable: true,
      sourceKind: 'registry' as const,
      canApplyUpdate: true,
      targetSpec: spec,
      releases: [],
      releaseNoteSource: 'none' as const,
      checkedAt: '2026-11-18T00:00:00.000Z',
    }
  }

  it('keeps the newer plugin target when an older checkOne and checkAll settle later', async () => {
    const resolvers: Array<(value: { ok: true; value: unknown } | { ok: false; error: { message: string } }) => void> = []
    const applied: Array<Record<string, unknown>> = []
    let refresh = false
    const client: ClientHostContext = {
      connection: {
        rpc: {
          call: async (_channel, endpoint, payload) => {
            if (endpoint === 'plugins.apply') {
              applied.push(payload as Record<string, unknown>)
              refresh = true
              return {
                ok: true,
                value: {
                  name: 'example-plugin',
                  previousVersion: '1.0.0',
                  installedVersion: '2.0.0',
                  status: 'applied',
                  bundlePreservedInProfile: true,
                  message: 'updated',
                },
              }
            }
            if (refresh && endpoint === 'plugins.checkOne') {
              return { ok: true, value: pluginEntry('2.0.0', 'spec-new') }
            }
            return new Promise(resolve => { resolvers.push(resolve) })
          },
        },
      },
    }
    const controller = createUpdateClientController(client)
    const olderOne = controller.checkOnePlugin('example-plugin')
    const newerAll = controller.checkAllPlugins(true)
    const newerOne = controller.checkOnePlugin('example-plugin')
    expect(resolvers).toHaveLength(3)

    resolvers[2]!({ ok: true, value: pluginEntry('2.0.0', 'spec-new') })
    await newerOne
    resolvers[1]!({
      ok: true,
      value: {
        dshVersion: '0.2.2-rc.1',
        checkedAt: '2026-11-18T00:00:00.000Z',
        plugins: [pluginEntry('1.0.0', 'spec-old-all')],
      },
    })
    await newerAll
    resolvers[0]!({ ok: false, error: { message: 'stale plugin check' } })
    await olderOne

    expect(controller.getSnapshot().pluginsByName['example-plugin']?.latestVersion).toBe('2.0.0')
    expect(controller.getSnapshot().pluginsByName['example-plugin']?.targetSpec).toBe('spec-new')
    expect(controller.getSnapshot().pluginsError).toBeNull()
    expect(controller.getSnapshot().pluginsLoading).toBe(false)

    await controller.confirmPluginUpdate('example-plugin', 'zh')
    expect(applied).toEqual([
      expect.objectContaining({ name: 'example-plugin', targetVersion: '2.0.0', targetSpec: 'spec-new' }),
    ])
  })

  it('keeps the newer DSH check when an older response fails afterwards', async () => {
    const resolvers: Array<(value: { ok: true; value: unknown } | { ok: false; error: { message: string } }) => void> = []
    const client: ClientHostContext = {
      connection: {
        rpc: {
          call: async () => new Promise(resolve => { resolvers.push(resolve) }),
        },
      },
    }
    const controller = createUpdateClientController(client)
    const older = controller.checkDsh()
    const newer = controller.checkDsh({ forceRefresh: true })
    resolvers[1]!({
      ok: true,
      value: {
        currentVersion: '0.2.2-rc.1',
        latestVersion: '0.2.2-rc.4',
        targetVersion: '0.2.2-rc.4',
        channel: 'prerelease',
        hasUpdate: true,
        isDesktopHost: false,
        checkedAt: '2026-11-18T00:00:00.000Z',
        releasesUrl: 'https://example.test/releases',
        releases: [],
        releaseSource: 'none',
      },
    })
    await newer
    resolvers[0]!({ ok: false, error: { message: 'stale dsh check' } })
    await older
    expect(controller.getSnapshot().dshStatus?.targetVersion).toBe('0.2.2-rc.4')
    expect(controller.getSnapshot().dshError).toBeNull()
    expect(controller.getSnapshot().dshLoading).toBe(false)
  })
})
