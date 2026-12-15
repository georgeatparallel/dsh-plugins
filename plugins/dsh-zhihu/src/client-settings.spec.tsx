import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { SETTINGS_TABS, TEST_OPTIONS, ZhihuTestSelector, apply } from './client.tsx'
import type { Context } from '@deepseek-ai/cordis'
import type { ReactNode } from 'react'

describe('Zhihu configuration capability navigation', () => {
  it('merges statistics and official quota into one usage tab', () => {
    expect(SETTINGS_TABS).toEqual(['settings', 'usage', 'knowledge', 'test'])
  })
  it('offers all eleven business query operations through exactly one function selector', () => {
    expect(TEST_OPTIONS.map(option => option.value)).toEqual([
      'search', 'global', 'hot', 'knowledge', 'ask',
      'question.recommendations', 'question.answers', 'content.detail', 'content.comments',
      'creator.account.stats', 'creator.content.stats',
    ])
    const html = renderToStaticMarkup(<ZhihuTestSelector value="content.comments" onChange={() => {}} />)
    expect(html.match(/<select\b/g)).toHaveLength(1)
    expect(html.match(/<option\b/g)).toHaveLength(11)
    expect(html).toContain('aria-label="测试功能"')
    // The primitives ship no select, so the platform control carries the
    // contract's own settings-field class rather than a plugin recipe.
    expect(html).toContain('dsh-ui-select')
    expect(html).toContain('value="content.comments" selected=""')
  })
  it('filters the test operations down to the four search modes below the full scope', () => {
    for (const toolScope of ['search', 'research'] as const) {
      const html = renderToStaticMarkup(<ZhihuTestSelector value="search" onChange={() => {}} toolScope={toolScope} />)
      expect(html.match(/<option\b/g)).toHaveLength(4)
      expect(html).toContain('站内搜索')
      expect(html).toContain('直答')
      expect(html).not.toContain('知识库检索')
      expect(html).not.toContain('问题推荐')
    }
  })
  it('registers the settings section with its stable id', () => {
    const seats: string[] = []
    const registrations: unknown[] = []
    let render: ((props: unknown) => ReactNode) | undefined
    const context = {
      connection: { rpc: { call: async () => { throw new Error('unexpected RPC') } } },
      remote: { credentials: {} },
      effect(callback: () => unknown) { callback() },
      slots: {
        inject(key: string, callback: () => unknown) { seats.push(key); callback(); return () => {} },
        register(spec: unknown, callback: (props: unknown) => ReactNode) {
          registrations.push(spec)
          if ((spec as { name?: string }).name === 'settings.section') render = callback
        },
      },
    }
    apply(context as unknown as Context)
    expect(seats).toEqual(['settings.section', 'settings.section.icon'])
    expect(registrations[0]).toMatchObject({ name: 'settings.section', id: 'zhihu', order: 160 })
    expect(registrations[1]).toMatchObject({ name: 'settings.section.icon', id: 'zhihu', order: 160 })
    const html = renderToStaticMarkup(render!({}) as ReactNode)
    // SSR runs no effects, so the scope is unread and the panel behaves as the
    // narrowest one: knowledge stays hidden until the full scope is confirmed.
    expect(html.match(/role="tab"/g)).toHaveLength(3)
    expect(html.match(/role="tablist"/g)).toHaveLength(1)
    expect(html).toContain('aria-controls="zhihu-tabpanel-test"')
    expect(html).toContain('>测试</button>')
    expect(html).toContain('>用量</button>')
    expect(html).not.toContain('aria-controls="zhihu-tabpanel-knowledge"')
    expect(html).not.toContain('aria-controls="zhihu-tabpanel-quota"')
    expect(html).not.toContain('aria-controls="zhihu-tabpanel-search"')
    expect(html).not.toContain('aria-controls="zhihu-tabpanel-creator"')
  })
})
