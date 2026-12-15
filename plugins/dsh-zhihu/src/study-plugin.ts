import type { Context } from '@deepseek-ai/cordis'
import type { ZhihuService } from './index.ts'
import { ZHIHU_STUDY_SKILLS, type ZhihuStudySkill } from './study-skill.ts'

export const name = 'dsh-zhihu-study'
export const inject = ['skills', 'zhihu'] as const

/** Skill routes stay optional for the tool bundle: if the host has no skills service, retrieval and export still register.
 * Routes exist only in the research/full tool scopes and follow live scope switches. */
export function apply(ctx: Context): void {
  const host = ctx as Context & {
    skills: { register(skill: ZhihuStudySkill): () => void }
    zhihu: ZhihuService
  }
  ctx.effect(() => {
    let disposers: Array<() => void> = []
    const disposeAll = () => {
      const pending = disposers
      disposers = []
      for (const dispose of pending) dispose()
    }
    const registerScope = (scope: string) => {
      disposeAll()
      if (scope === 'search') return
      disposers = ZHIHU_STUDY_SKILLS.map(skill => host.skills.register(skill))
    }
    registerScope(host.zhihu.toolScope())
    const unsubscribe = host.zhihu.onToolScopeChange(registerScope)
    return () => {
      unsubscribe()
      disposeAll()
    }
  }, 'zhihu.study-skills')
}
