import { describe, expect, it } from 'vitest'
import { toolRunFor, toolRunEqual, type RootSnap, type RootSnapNode } from './run.ts'
import type { ToolBlock } from './project.ts'

function root(callId: string): ToolBlock {
  return { phase: 'start', callId, name: 'read', time: 1, turn: 1, step: 1 }
}

function tool(callId: string): RootSnapNode {
  return {
    kind: 'tool-call',
    location: { kind: 'step', turn: { turn: 1 }, step: { step: 2 } },
    data: { root: root(callId) },
  }
}

function snap(entries: Record<string, RootSnapNode | undefined>, order = Object.keys(entries)): RootSnap {
  return { order, nodes: { get: key => entries[key] } }
}

describe('tool run selection', () => {
  it('marks only the first key of a contiguous visible run as leader', () => {
    const value = snap({ a: tool('a'), b: tool('b'), c: tool('c') })
    expect(toolRunFor(value, 'a').leader).toBe(true)
    expect(toolRunFor(value, 'b').leader).toBe(false)
    expect(toolRunFor(value, 'c').leader).toBe(false)
    expect(toolRunFor(value, 'b').members.map(member => member.key)).toEqual(['a', 'b', 'c'])
  })

  it('skips hidden nodes and lets a non-tool node break the run', () => {
    const value = snap({
      a: tool('a'),
      hidden: { ...tool('hidden'), visibility: 'hidden' },
      b: tool('b'),
      think: { kind: 'assistant-step' },
      c: tool('c'),
    }, ['a', 'hidden', 'b', 'think', 'c'])
    expect(toolRunFor(value, 'b').members.map(member => member.key)).toEqual(['a', 'b'])
    expect(toolRunFor(value, 'c').members.map(member => member.key)).toEqual(['c'])
    expect(toolRunFor(value, 'c').leader).toBe(true)
  })

  it('omits members without a root without breaking the run', () => {
    const value = snap({ a: tool('a'), empty: { kind: 'tool-call' }, b: tool('b') })
    expect(toolRunFor(value, 'a').members.map(member => member.key)).toEqual(['a', 'b'])
  })

  it('falls back to a solo leader for a malformed snapshot or an unknown key', () => {
    expect(toolRunFor({} as RootSnap, 'a')).toEqual({ leader: true, members: [] })
    expect(toolRunFor(snap({ a: tool('a') }), 'missing')).toEqual({ leader: true, members: [] })
  })

  it('compares keys, root identity, and locations', () => {
    const value = snap({ a: tool('a'), b: tool('b') })
    const left = toolRunFor(value, 'a')
    expect(toolRunEqual(left, toolRunFor(value, 'a'))).toBe(true)
    expect(toolRunEqual(left, { ...left, leader: false })).toBe(false)
  })
})
