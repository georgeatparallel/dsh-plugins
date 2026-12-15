// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { ZhihuLocaleContext } from './client-locale.ts'
import { ZhihuToolScopeSection } from './client-tool-scope.tsx'
import type { ZhihuToolScope } from './contracts.ts'
import type { ZhihuLocale } from './client-locale.ts'

type Harness = {
  container: HTMLElement
  root: ReturnType<typeof createRoot>
  tabs: () => HTMLElement[]
  tab: (id: string) => HTMLElement
}

async function renderSection(props: {
  scope: ZhihuToolScope | null
  loadFailed?: boolean
  pending?: boolean
  saveFailed?: boolean
  onChange?: (next: ZhihuToolScope) => void
  locale?: ZhihuLocale
}): Promise<Harness> {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const onChange = props.onChange ?? (() => {})
  await act(async () => root.render(<ZhihuLocaleContext.Provider value={props.locale ?? 'zh'}>
    <ZhihuToolScopeSection
      scope={props.scope}
      loadFailed={props.loadFailed ?? false}
      pending={props.pending ?? false}
      saveFailed={props.saveFailed ?? false}
      onChange={onChange} />
  </ZhihuLocaleContext.Provider>))
  return {
    container,
    root,
    tabs: () => [...container.querySelectorAll<HTMLElement>('[role="tab"]')],
    tab: (id: string) => container.querySelector<HTMLElement>(`#zhihu-tool-scope-${id}`)!,
  }
}

async function unmount({ container, root }: Harness) {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
}

describe('zhihu tool scope controlled section', () => {
  it('renders the three segments with the given scope selected and only its hint line', async () => {
    const host = await renderSection({ scope: 'research' })
    try {
      expect(host.tabs()).toHaveLength(3)
      expect(host.tab('search').getAttribute('aria-selected')).toBe('false')
      expect(host.tab('research').getAttribute('aria-selected')).toBe('true')
      expect(host.tab('full').getAttribute('aria-selected')).toBe('false')
      expect(host.container.textContent).toContain('模型可用的工具')
      expect(host.container.textContent).toContain('调研：另加深度研究、观察、近况速览和报告导出。')
      expect(host.container.textContent).not.toContain('搜索：知乎/全网搜索')
      expect(host.container.textContent).not.toContain('全部：另加知识库检索')
    } finally {
      await unmount(host)
    }
  })

  it('shows the search hint for the search scope and the full hint for the full scope', async () => {
    for (const [scope, hint, absent] of [
      ['search', '搜索：知乎/全网搜索、热榜、直答。', '调研：'],
      ['full', '全部：另加知识库检索、账号与创作数据、草稿同步。', '搜索：知乎'],
    ] as const) {
      const host = await renderSection({ scope })
      try {
        expect(host.container.textContent).toContain(hint)
        expect(host.container.textContent).not.toContain(absent)
      } finally {
        await unmount(host)
      }
    }
  })

  it('punctuates the English hint line in English', async () => {
    const host = await renderSection({ scope: 'search', locale: 'en' })
    try {
      expect(host.container.querySelector('.zhihu-tool-scope-hint')?.textContent).toBe('Search: Zhihu/web search, hot list, and Zhida answers.')
      expect(host.container.textContent).not.toMatch(/[a-zA-Z]+：/)
    } finally {
      await unmount(host)
    }
  })

  it('reports clicks through onChange without switching by itself', async () => {
    const onChange = vi.fn()
    const host = await renderSection({ scope: 'search', onChange })
    try {
      await act(async () => { host.tab('full').click() })
      expect(onChange).toHaveBeenCalledWith('full')
      // Controlled: the parent owns the value, so the selection does not move on its own.
      expect(host.tab('search').getAttribute('aria-selected')).toBe('true')
    } finally {
      await unmount(host)
    }
  })

  it('disables the control while a write is pending', async () => {
    const host = await renderSection({ scope: 'search', pending: true })
    try {
      expect(host.tab('search').hasAttribute('disabled')).toBe(true)
      expect(host.tab('full').hasAttribute('disabled')).toBe(true)
    } finally {
      await unmount(host)
    }
  })

  it('shows the save failure when the parent reports one', async () => {
    const host = await renderSection({ scope: 'search', saveFailed: true })
    try {
      expect(host.container.querySelector('[role="alert"]')?.textContent).toContain('保存工具档位失败')
    } finally {
      await unmount(host)
    }
  })

  it('shows loading before the first read and the unavailable notice when it failed', async () => {
    const loading = await renderSection({ scope: null })
    try {
      expect(loading.tabs()).toHaveLength(0)
      expect(loading.container.textContent).toContain('读取工具档位…')
    } finally {
      await unmount(loading)
    }
    const failed = await renderSection({ scope: null, loadFailed: true })
    try {
      expect(failed.tabs()).toHaveLength(0)
      expect(failed.container.textContent).toContain('工具档位不可用')
    } finally {
      await unmount(failed)
    }
  })
})
