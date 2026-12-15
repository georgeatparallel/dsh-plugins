import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { name: string }

describe('default-on bundle patch', () => {
  it('inserts the feature enabled and gates the built-in title provider on that row', () => {
    expect(manifest.name).toBe('@klarkxy/dsh-current-title')
    expect(patch).toContain('id: current-title')
    expect(patch).toContain("name: '@klarkxy/dsh-current-title'")
    expect(patch).toContain('      disabled: false')
    expect(patch).toMatch(/^- id: session-title-llm/m)
    expect(patch).toContain('disabled: !!js')
    expect(patch).toContain("entry.options?.id === 'current-title'")
    expect(patch).toContain('![...ctx.loader.entries()]')
    expect(patch).toContain('entry.disabled')
  })
})
