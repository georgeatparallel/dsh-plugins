import type { Context } from '@deepseek-ai/cordis'
import { installPluginLogger } from '@klarkxy/dsh-plugin-kit/logger'
import { PLUGIN_NAME } from './contracts.ts'

export const name = PLUGIN_NAME
export const inject = ['systemPrompt'] as const

export const PARALLEL_TOOL_CALLS_SECTION = 'tool-graph:parallel-tool-calls'
export const PARALLEL_TOOL_CALLS_PROMPT = `# Parallel tool calls

When several tool calls do not depend on each other's results, send them together in the same response so they run at the same time. Typical cases: reading several files, running independent searches, listing or inspecting different locations, fetching several pages, and starting independent subagents.

Send calls in separate responses only when a later call needs an earlier call's output, when two calls change the same file or state, or when one command must finish before the next can start.`

interface SystemPromptHost {
  systemPrompt: {
    section(section: { name: string; order: number; text: string }): () => void
    getSectionOrder?(name: 'FILE_REFERENCE'): number
  }
}

/**
 * The trajectory itself is drawn entirely in the client. The server half only
 * adds this static prompt section. It applies to every agent, subagents
 * included, on purpose: subagents benefit from parallel reads and searches too.
 * This is prompt registration rather than an event hook, so the subagent
 * gating rule for global events does not apply.
 */
export function apply(ctx: Context & SystemPromptHost): void {
  installPluginLogger(ctx, PLUGIN_NAME, { forwardHostWarnError: false })
  ctx.effect(() => ctx.systemPrompt.section({
    name: PARALLEL_TOOL_CALLS_SECTION,
    order: (ctx.systemPrompt.getSectionOrder?.('FILE_REFERENCE') ?? 900) + 50,
    text: PARALLEL_TOOL_CALLS_PROMPT,
  }), 'tool-graph.parallel-prompt')
}
