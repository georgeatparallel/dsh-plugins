import { describe, expect, it } from 'vitest'
import { childrenIndex, layoutTree, type TimedCall } from './model.ts'

function call(overrides: Partial<TimedCall> & { id: string }): TimedCall {
  return {
    name: 'read', turn: 1, step: 1, start: 0, end: 10,
    parentId: null, order: 0, error: false, ...overrides,
  }
}

describe('root-run layout', () => {
  it('puts overlapping same-step roots on side lanes and a later step back on the trunk', () => {
    const a = call({ id: 'a', start: 0, end: 20, order: 0 })
    const b = call({ id: 'b', start: 5, end: 25, order: 1 })
    const c = call({ id: 'c', step: 2, start: 30, end: 40, order: 2 })
    const graph = layoutTree([a, b, c], childrenIndex([a, b, c]), 0, 0)
    expect(graph.rows.map(row => [row.id, row.lane])).toEqual([['a', 1], ['b', 2], ['c', 0]])
    expect(graph.batches).toHaveLength(1)
    expect(graph.batches[0]?.memberIds).toEqual(['a', 'b'])
  })

  it('keeps serial roots on the trunk and still branches nested subagents', () => {
    const a = call({ id: 'a', start: 0, end: 5, order: 0 })
    const b = call({ id: 'b', name: 'subagent', start: 10, end: 20, order: 1 })
    const child = call({ id: 'child', name: 'subagent', parentId: 'b', start: 11, end: 12, order: 0 })
    const graph = layoutTree([a, b], childrenIndex([a, b, child]), 0, 0)
    expect(graph.rows.map(row => [row.id, row.lane])).toEqual([['a', 0], ['b', 0], ['child', 1]])
  })
})
