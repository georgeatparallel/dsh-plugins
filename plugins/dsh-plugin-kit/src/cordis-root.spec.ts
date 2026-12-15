import { describe, expect, it } from 'vitest'
import { cordisRoot } from './cordis-root.ts'

describe('cordisRoot', () => {
  it('returns the symbolic root without touching the legacy root property', () => {
    const symbolic = { name: 'symbolic-root' }
    const ctx = { [Symbol.for('cordis.root')]: symbolic }
    Object.defineProperty(ctx, 'root', {
      get() { throw new Error('legacy root must not be read') },
    })
    expect(cordisRoot(ctx)).toBe(symbolic)
  })

  it('falls back to the legacy root property when the symbol is absent', () => {
    const legacy = { name: 'legacy-root' }
    expect(cordisRoot({ root: legacy })).toBe(legacy)
  })
})
