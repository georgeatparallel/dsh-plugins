import { describe, expect, it } from 'vitest'
import { apply, inject, PARALLEL_TOOL_CALLS_PROMPT, PARALLEL_TOOL_CALLS_SECTION } from './index.ts'

describe('parallel tool-call prompt', () => {
  it('registers the static section after FILE_REFERENCE with fallback order 950', () => {
    const sections: Array<Record<string, unknown>> = []
    apply({
      effect(run: () => () => void) { run() },
      systemPrompt: {
        section(section: Record<string, unknown>) { sections.push(section); return () => {} },
      },
      logger: { warn() {}, error() {} },
    } as never)
    expect([...inject]).toEqual(['systemPrompt'])
    expect(sections).toHaveLength(1)
    expect(sections[0]).toMatchObject({
      name: PARALLEL_TOOL_CALLS_SECTION,
      order: 950,
      text: PARALLEL_TOOL_CALLS_PROMPT,
    })
    expect(sections[0]?.text).toBe(`# Parallel tool calls

When several tool calls do not depend on each other's results, send them together in the same response so they run at the same time. Typical cases: reading several files, running independent searches, listing or inspecting different locations, fetching several pages, and starting independent subagents.

Send calls in separate responses only when a later call needs an earlier call's output, when two calls change the same file or state, or when one command must finish before the next can start.`)
  })
})
