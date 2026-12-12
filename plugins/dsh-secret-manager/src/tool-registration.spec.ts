import { expect, it, vi } from 'vitest'
import { registerSecretTools } from './tool-registration.ts'

it('waits for an RC1 root, keeps foreign names untouched, and cleans only its own tools', () => {
  const existing = new Map<string, unknown>([['foreign', {}]])
  let ready = false
  let change: () => void = () => {}
  const off = vi.fn()
  const lookup = vi.fn((name: string) => {
    if (!ready) throw Object.assign(new Error('missing root'), { code: 'TOOL_REGISTRY_UNAVAILABLE' })
    if (name === 'ambiguous') throw new Error('multiple existing definitions')
    return existing.get(name)
  })
  const mounted = vi.fn((definition: Record<string, unknown>) => {
    const name = String(definition.name)
    existing.set(name, definition)
    change() // RC1 emits tools/change on our own registration too.
    return () => { existing.delete(name) }
  })
  const warn = vi.fn()
  const dispose = registerSecretTools({
    tools: { get: lookup, register: mounted },
    on: (_event, listener) => { change = listener; return off },
  }, [{ name: 'mine' }, { name: 'foreign' }, { name: 'ambiguous' }], { warn })
  expect(mounted).not.toHaveBeenCalled()
  ready = true
  change()
  change()
  expect(mounted).toHaveBeenCalledExactlyOnceWith({ name: 'mine' })
  expect(existing.has('foreign')).toBe(true)
  expect(warn).toHaveBeenCalledWith('tool.lookup-failed', expect.any(String), expect.objectContaining({ tool: 'ambiguous' }))
  dispose()
  expect(off).toHaveBeenCalledOnce()
  expect([...existing.keys()]).toEqual(['foreign'])
})
