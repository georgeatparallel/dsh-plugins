import { expect, it, vi } from 'vitest'
import { registerSecretTools } from './tool-registration.ts'

it('retries a temporarily unavailable legacy lookup, keeps foreign names untouched, and cleans only its own tools', () => {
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
    change()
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

it('contributes tools before a preset-only root mounts without replacing duplicate names', () => {
  const foreign = { name: 'foreign' }
  const contributions = new Map([['foreign', foreign]])
  let presetBindings: (() => string[]) | undefined
  const tools = {
    setRoot: () => { presetBindings = () => [...contributions.keys()] },
    get: vi.fn(() => { throw Object.assign(new Error('no unscoped root'), { code: 'TOOL_REGISTRY_UNAVAILABLE' }) }),
    register: (definition: Record<string, unknown>) => {
      const name = String(definition.name)
      if (contributions.has(name)) throw new Error('already registered in this scope')
      contributions.set(name, { ...definition, name })
      return () => { contributions.delete(name) }
    },
  }
  const on = vi.fn()
  const warn = vi.fn()
  const dispose = registerSecretTools({ tools, on }, [{ name: 'mine' }, { name: 'foreign' }], { warn })

  tools.setRoot()
  expect(presetBindings?.()).toEqual(['foreign', 'mine'])
  expect(tools.get).not.toHaveBeenCalled()
  expect(on).not.toHaveBeenCalled()
  expect(contributions.get('foreign')).toBe(foreign)
  expect(warn).toHaveBeenCalledExactlyOnceWith('tool.register-failed', expect.any(String), { tool: 'foreign', reason: 'Error' })
  dispose()
  expect(presetBindings?.()).toEqual(['foreign'])
})
