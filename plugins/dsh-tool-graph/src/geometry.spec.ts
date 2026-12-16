import { describe, expect, it } from 'vitest'
import { estimateBoxes, laneX, railPaths } from './geometry.ts'
import { childrenIndex, layoutTree, type TimedCall } from './model.ts'

function call(overrides: Partial<TimedCall> & { id: string }): TimedCall {
  return {
    name: 'read', turn: 1, step: 1, start: 0, end: 10,
    parentId: null, order: 0, error: false, ...overrides,
  }
}

function vertical(path: { d: string }): readonly [number, number, number] {
  const match = /^M ([0-9.]+) ([0-9.]+) V ([0-9.]+)$/.exec(path.d)
  if (!match) throw new Error(path.d)
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

function numbers(path: { d: string }): number[] {
  return path.d.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? []
}

describe('run rail geometry', () => {
  it('starts and ends the trunk at the first and last trunk anchors', () => {
    const first = call({ id: 'first', start: 0, end: 5, order: 0 })
    const a = call({ id: 'a', step: 2, start: 10, end: 20, order: 1 })
    const b = call({ id: 'b', step: 2, start: 11, end: 21, order: 2 })
    const last = call({ id: 'last', step: 3, start: 30, end: 40, order: 3 })
    const all = [first, a, b, last]
    const graph = layoutTree(all.filter(row => row.parentId === null), childrenIndex(all), 0, 0)
    const boxes = estimateBoxes(graph.rows.length)
    const trunk = railPaths(graph, boxes).find(path => path.role === 'stem' && path.lane === 0)
    expect(vertical(trunk!)).toEqual([laneX(0), 14, 98])
  })

  it('starts a top root batch fork at the top of the trunk', () => {
    const a = call({ id: 'a', start: 0, end: 20, order: 0 })
    const b = call({ id: 'b', start: 5, end: 25, order: 1 })
    const graph = layoutTree([a, b], childrenIndex([a, b]), 0, 0)
    const fork = railPaths(graph, estimateBoxes(graph.rows.length)).find(path => path.role === 'fork')
    expect(fork?.d.startsWith(`M ${laneX(0)} 0 `)).toBe(true)
  })

  it('keeps every path coordinate inside the measured height', () => {
    const a = call({ id: 'a', start: 0, end: 20, order: 0 })
    const b = call({ id: 'b', start: 5, end: 25, order: 1 })
    const c = call({ id: 'c', step: 2, start: 30, end: 40, order: 2 })
    const all = [a, b, c]
    const graph = layoutTree(all, childrenIndex(all), 0, 0)
    const boxes = estimateBoxes(graph.rows.length)
    const height = boxes.at(-1)!.top + boxes.at(-1)!.height
    for (const path of railPaths(graph, boxes)) {
      const values = numbers(path)
      const ys = values.filter((_, index) => index % 2 === 1)
      expect(Math.min(...ys)).toBeGreaterThanOrEqual(0)
      expect(Math.max(...ys)).toBeLessThanOrEqual(height)
    }
  })

  it('draws no rail for one solo call', () => {
    const solo = call({ id: 'solo' })
    const graph = layoutTree([solo], childrenIndex([solo]), 0, 0)
    expect(railPaths(graph, estimateBoxes(1))).toEqual([])
  })
})
