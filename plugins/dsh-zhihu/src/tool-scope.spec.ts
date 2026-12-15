import { describe, expect, it } from 'vitest'
import { createMemoryZhihuToolScopeTable, createZhihuToolScopeStore } from './tool-scope.ts'

describe('zhihu tool scope store', () => {
  it('defaults to search when nothing is stored', () => {
    const store = createZhihuToolScopeStore(createMemoryZhihuToolScopeTable())
    expect(store.get()).toBe('search')
  })

  it('falls back to the default for an invalid or malformed stored value', () => {
    const table = createMemoryZhihuToolScopeTable()
    table.rows.set('toolScope', { value: 'everything' })
    expect(createZhihuToolScopeStore(table).get()).toBe('search')
    table.rows.set('toolScope', { value: '' })
    expect(createZhihuToolScopeStore(table).get()).toBe('search')
  })

  it('persists a valid scope and reads it back', async () => {
    const table = createMemoryZhihuToolScopeTable()
    const store = createZhihuToolScopeStore(table)
    expect(await store.set('full')).toBe('full')
    expect(store.get()).toBe('full')
    expect(table.rows.get('toolScope')).toEqual({ value: 'full' })
  })

  it('rejects an invalid scope without writing or notifying', async () => {
    const table = createMemoryZhihuToolScopeTable()
    const store = createZhihuToolScopeStore(table)
    const seen: string[] = []
    store.subscribe(scope => seen.push(scope))
    await expect(store.set('everything')).rejects.toThrow()
    await expect(store.set(undefined)).rejects.toThrow()
    await expect(store.set(42)).rejects.toThrow()
    expect(store.get()).toBe('search')
    expect(table.rows.has('toolScope')).toBe(false)
    expect(seen).toEqual([])
  })

  it('notifies subscribers only when the effective value changes', async () => {
    const store = createZhihuToolScopeStore(createMemoryZhihuToolScopeTable())
    const seen: string[] = []
    store.subscribe(scope => seen.push(scope))
    await store.set('search')
    expect(seen).toEqual([])
    await store.set('research')
    expect(seen).toEqual(['research'])
    await store.set('research')
    expect(seen).toEqual(['research'])
    await store.set('full')
    await store.set('search')
    expect(seen).toEqual(['research', 'full', 'search'])
  })

  it('stops notifying after unsubscribe and isolates listener failures', async () => {
    const store = createZhihuToolScopeStore(createMemoryZhihuToolScopeTable())
    const seen: string[] = []
    const off = store.subscribe(scope => seen.push(scope))
    store.subscribe(() => { throw new Error('observer boom') })
    await store.set('full')
    expect(seen).toEqual(['full'])
    off()
    await store.set('search')
    expect(seen).toEqual(['full'])
  })
})
