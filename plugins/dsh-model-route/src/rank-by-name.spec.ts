import { describe, expect, it } from 'vitest'
import { rankByName } from './rank-by-name.ts'

describe('rankByName', () => {
  it('returns the same input for an empty query', () => {
    const items = [{ name: 'beta' }, { name: 'alpha' }]
    expect(rankByName(items, '')).toBe(items)
  })

  it('ranks a prefix ahead of a higher-scoring subsequence', () => {
    const subsequence = { name: 'x-a-b-c-d' }
    const prefix = { name: 'abcd-model' }
    expect(rankByName([subsequence, prefix], 'ABCD')).toEqual([prefix, subsequence])
  })

  it.each(['-', '_'])('bonuses matches at a %s boundary', separator => {
    const interior = { name: 'xxab' }
    const boundary = { name: `x${separator}ab` }
    expect(rankByName([interior, boundary], 'ab')).toEqual([boundary, interior])
  })

  it('matches the label when the name does not match', () => {
    const withoutLabel = { name: 'model-1', label: undefined }
    const withLabel = { name: 'model-2', label: 'Chat Beta' }
    expect(rankByName([withoutLabel, withLabel], 'chat')).toEqual([withLabel])
  })

  it('keeps source order on ties', () => {
    const first = { name: 'chat-z' }
    const second = { name: 'chat-a' }
    expect(rankByName([first, second], 'chat')).toEqual([first, second])
  })
})
