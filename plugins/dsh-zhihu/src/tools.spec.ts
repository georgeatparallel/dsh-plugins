import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { apply } from './tools.ts'
import type { ZhihuToolScope } from './contracts.ts'

type RegisteredTool = {
  name: string
  parameters?: unknown
}

function harness(initialScope: ZhihuToolScope = 'search', withSync = false) {
  let scope: ZhihuToolScope = initialScope
  const listeners = new Set<(scope: ZhihuToolScope) => void>()
  const active = new Map<string, number>()
  const tools = new Map<string, RegisteredTool>()
  let cleanups = 0
  let cleanup: (() => void) | undefined
  const zhihu: Record<string, unknown> = {
    toolOptions: {},
    run: async (execute: (signal: AbortSignal) => Promise<unknown>, signal: AbortSignal) => execute(signal),
    toolScope: () => scope,
    onToolScopeChange: (listener: (scope: ZhihuToolScope) => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
  if (withSync) zhihu.syncCall = async () => ({})
  const ctx = {
    effect(setup: () => () => void) { cleanup = setup() },
    zhihu,
    tools: {
      register(tool: RegisteredTool) {
        active.set(tool.name, (active.get(tool.name) ?? 0) + 1)
        tools.set(tool.name, tool)
        return () => { active.set(tool.name, (active.get(tool.name) ?? 1) - 1) }
      },
    },
  }
  const setScope = (next: ZhihuToolScope) => {
    scope = next
    for (const listener of [...listeners]) listener(next)
  }
  const activeNames = () => [...active.entries()].filter(([, count]) => count > 0).map(([name]) => name).sort()
  return {
    ctx: ctx as unknown as Context,
    tools,
    activeNames,
    setScope,
    disposeEffect: () => { cleanups += 1; cleanup?.() },
    cleanupCount: () => cleanups,
  }
}

function actionEnum(tool: RegisteredTool | undefined): string[] {
  const schema = tool?.parameters as { properties?: Record<string, { enum?: string[] }> } | undefined
  return [...(schema?.properties?.action?.enum ?? [])].sort()
}

describe('zhihu tools scope registration', () => {
  it('registers only zhihu_research with four search actions in the default search scope', () => {
    const host = harness('search')
    apply(host.ctx)
    expect(host.activeNames()).toEqual(['zhihu_research'])
    expect(actionEnum(host.tools.get('zhihu_research'))).toEqual(['ask', 'global_search', 'hot_list', 'search'])
    const schema = host.tools.get('zhihu_research')?.parameters as { properties?: Record<string, unknown> }
    expect(schema?.properties?.recallScopes).toBeUndefined()
    expect((schema?.properties?.limit as { description?: string })?.description).not.toContain('knowledge_search')
    host.disposeEffect()
  })

  it('adds the study tools in the research scope without widening zhihu_research', () => {
    const host = harness('research')
    apply(host.ctx)
    expect(host.activeNames()).toEqual(['zhihu_research', 'zhihu_study', 'zhihu_study_report'])
    expect(actionEnum(host.tools.get('zhihu_research'))).toEqual(['ask', 'global_search', 'hot_list', 'search'])
    host.disposeEffect()
  })

  it('registers the full bundle with knowledge_search in the full scope', () => {
    const host = harness('full', true)
    apply(host.ctx)
    expect(host.activeNames()).toEqual(['zhihu_account', 'zhihu_research', 'zhihu_study', 'zhihu_study_report', 'zhihu_sync'])
    expect(actionEnum(host.tools.get('zhihu_research'))).toEqual(['ask', 'global_search', 'hot_list', 'knowledge_search', 'search'])
    const schema = host.tools.get('zhihu_research')?.parameters as { properties?: Record<string, unknown> }
    expect(schema?.properties?.recallScopes).toBeDefined()
    host.disposeEffect()
  })

  it('omits zhihu_sync in the full scope when the service has no syncCall', () => {
    const host = harness('full', false)
    apply(host.ctx)
    expect(host.activeNames()).toEqual(['zhihu_account', 'zhihu_research', 'zhihu_study', 'zhihu_study_report'])
    host.disposeEffect()
  })

  it('swaps registrations on scope change without leftovers or duplicates', () => {
    const host = harness('search', true)
    apply(host.ctx)
    expect(host.activeNames()).toEqual(['zhihu_research'])
    host.setScope('full')
    expect(host.activeNames()).toEqual(['zhihu_account', 'zhihu_research', 'zhihu_study', 'zhihu_study_report', 'zhihu_sync'])
    host.setScope('search')
    expect(host.activeNames()).toEqual(['zhihu_research'])
    host.setScope('research')
    expect(host.activeNames()).toEqual(['zhihu_research', 'zhihu_study', 'zhihu_study_report'])
    // Repeated notifications of the same scope still rebuild exactly one registration per tool.
    host.setScope('research')
    expect(host.activeNames()).toEqual(['zhihu_research', 'zhihu_study', 'zhihu_study_report'])
    host.disposeEffect()
  })

  it('unregisters everything when the effect is cleaned up', () => {
    const host = harness('full', true)
    apply(host.ctx)
    expect(host.activeNames().length).toBeGreaterThan(0)
    host.disposeEffect()
    expect(host.activeNames()).toEqual([])
    // A scope notification after cleanup must not re-register anything.
    host.setScope('search')
    expect(host.activeNames()).toEqual([])
  })
})
