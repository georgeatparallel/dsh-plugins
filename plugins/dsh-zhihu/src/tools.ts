import type { Context } from '@deepseek-ai/cordis'
import type { ZhihuService } from './index.ts'
import type { ZhihuToolScope } from './contracts.ts'
import { createZhihuResearchTool, type ZhihuResearchAction } from './tool-definitions.ts'
import { createZhihuAccountTool } from './open-platform-tools.ts'
import { createZhihuSyncTool } from './sync-tools.ts'
import { createZhihuStudyTool } from './study.ts'
import { createZhihuStudyReportTool } from './study-report.ts'
export const name = 'dsh-zhihu-tools'
export const inject = ['zhihu', 'tools'] as const

/** `search` and `research` scopes expose only these zhihu_research actions; `full` adds knowledge_search. */
export const ZHIHU_SEARCH_SCOPE_ACTIONS: readonly ZhihuResearchAction[] = ['search', 'global_search', 'hot_list', 'ask']

type ToolHost = Context & {
  zhihu: ZhihuService
  tools: { register: (tool: unknown) => () => void }
}

/** Register exactly the tools of the current scope and swap the whole set atomically when the scope changes. */
export function apply(ctx: Context): void {
  const host = ctx as ToolHost
  ctx.effect(() => {
    let disposers: Array<() => void> = []
    const disposeAll = () => {
      const pending = disposers
      disposers = []
      for (const dispose of pending) dispose()
    }
    const registerScope = (scope: ZhihuToolScope) => {
      disposeAll()
      const options = host.zhihu.toolOptions
      const register = (tool: ReturnType<typeof createZhihuStudyTool>) => {
        const execute = tool.execute as unknown as (args: unknown, exec: { signal: AbortSignal; agent?: { session?: unknown } }) => Promise<unknown>
        disposers.push(host.tools.register({ ...tool, execute: (args: unknown, exec: { signal: AbortSignal; agent?: { session?: unknown } }) =>
          host.zhihu.run(signal => execute(args, { ...exec, signal }), exec.signal) }))
      }
      register(createZhihuResearchTool(options, scope === 'full' ? {} : { actions: ZHIHU_SEARCH_SCOPE_ACTIONS }))
      if (scope !== 'search') {
        register(createZhihuStudyTool(options))
        register(createZhihuStudyReportTool(session => {
          const sandbox = (ctx as { get?(name: string): { resolve?(input: { session?: unknown }): { workspaceRoot?: string; mode?: string } } | undefined }).get?.('sandboxPolicy')
          if (!sandbox?.resolve) return undefined
          return sandbox.resolve({ session })
        }))
      }
      if (scope === 'full') {
        register(createZhihuAccountTool(options))
        if (host.zhihu.syncCall) disposers.push(host.tools.register(createZhihuSyncTool(host.zhihu)))
      }
    }
    registerScope(host.zhihu.toolScope())
    const unsubscribe = host.zhihu.onToolScopeChange(registerScope)
    return () => {
      unsubscribe()
      disposeAll()
    }
  }, 'zhihu.tools')
}
