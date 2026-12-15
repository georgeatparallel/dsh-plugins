import { describe, expect, it } from 'vitest'
import { PROVIDER_ID } from './contracts.ts'
import {
  captureDisplacement, createNativeTitleSlot, displacementUnchanged, entryDisabled, findLoaderEntry,
  restoreOwnDisplacement, type LoaderEntry, type LoaderEntryOptions, type LoaderFace, type SessionTitleServiceLike,
} from './native-slot.ts'

/** Mirrors DSH 0.1.7-rc.2 SessionTitleService.register exclusivity (no extra error stack fields). */
function nativeExclusive(initial?: string) {
  let registration: { id: string } | undefined = initial ? { id: initial } : undefined
  const active = new Set<Promise<unknown>>()
  return {
    occupant: () => registration?.id,
    hold(work: Promise<unknown>) {
      active.add(work)
      void work.finally(() => active.delete(work))
    },
    async drop(id: string) {
      if (registration?.id !== id) return
      await Promise.allSettled([...active])
      if (registration?.id === id) registration = undefined
    },
    register(provider: { id: string }) {
      if (registration !== undefined) {
        throw new Error(`session-title provider "${registration.id}" is already registered`)
      }
      const current = { id: provider.id }
      registration = current
      return async () => {
        await Promise.allSettled([...active])
        if (registration === current) registration = undefined
      }
    },
  }
}

function loader(
  rows: LoaderEntry[],
  exclusive?: ReturnType<typeof nativeExclusive>,
  occupantId = 'session-title-first-prompt-llm',
): LoaderFace & { rows: LoaderEntry[]; updates: Array<{ id: string; disabled?: LoaderEntryOptions['disabled'] }> } {
  const updates: Array<{ id: string; disabled?: LoaderEntryOptions['disabled'] }> = []
  return {
    rows,
    updates,
    entries: () => rows,
    async update(id, options) {
      updates.push({ id, disabled: options.disabled })
      const entry = rows.find(item => item.id === id)
      if (entry) {
        entry.options = { ...entry.options, ...options }
        if (Object.hasOwn(options, 'disabled') && options.disabled == null) delete entry.options.disabled
      }
      if (!exclusive || !entry) return
      const providerId = entry.id === 'session-title-llm' ? occupantId : String(entry.options?.name ?? entry.id)
      if (options.disabled === true) await exclusive.drop(providerId)
      else if (Object.hasOwn(options, 'disabled') && (options.disabled === false || options.disabled == null) && exclusive.occupant() === undefined) {
        exclusive.register({ id: providerId })
      } else if (!Object.hasOwn(options, 'disabled') && entryDisabled(entry)) {
        await exclusive.drop(providerId)
      }
    },
  }
}

const firstPrompt: LoaderEntry = {
  id: 'session-title-llm',
  options: { name: '@deepseek-ai/dsh-session-title-first-prompt-llm', disabled: false, config: { targetWords: 5 } },
}

describe('native title occupancy', () => {
  it('joins an in-flight native entry load before disabling that row', async () => {
    const exclusive = nativeExclusive()
    const order: string[] = []
    const row: LoaderEntry = {
      ...firstPrompt,
      options: { ...firstPrompt.options },
      async refresh() {
        order.push('refresh')
        if (exclusive.occupant() === undefined) exclusive.register({ id: 'session-title-first-prompt-llm' })
      },
    }
    const host = loader([row], exclusive)
    const hostUpdate = host.update.bind(host)
    host.update = async (id, options) => { order.push('update'); return hostUpdate(id, options) }
    const slot = createNativeTitleSlot({
      automatic: () => 'all-prompts' as const,
      sessionTitle: exclusive as unknown as SessionTitleServiceLike,
      loader: host,
      generate: async () => ({ title: 't', messageSeqs: [] }),
    })
    await slot.occupy(PROVIDER_ID)
    expect(order.slice(0, 2)).toEqual(['refresh', 'update'])
    expect(exclusive.occupant()).toBe(PROVIDER_ID)
  })

  it('disables an enabled native first-prompt row before the first registration', async () => {
    const exclusive = nativeExclusive()
    const host = loader([{ ...firstPrompt, options: { ...firstPrompt.options } }], exclusive)
    const slot = createNativeTitleSlot({
      automatic: () => 'all-prompts' as const,
      sessionTitle: exclusive as unknown as SessionTitleServiceLike,
      loader: host,
      generate: async () => ({ title: 't', messageSeqs: [] }),
    })
    const dispose = await slot.occupy(PROVIDER_ID)
    expect(host.updates).toEqual([{ id: 'session-title-llm', disabled: true }])
    expect(entryDisabled(host.rows[0]!)).toBe(true)
    expect(exclusive.occupant()).toBe(PROVIDER_ID)
    await dispose()
    expect(await restoreOwnDisplacement(host, slot.displacement)).toBe('restored')
    expect(exclusive.occupant()).toBe('session-title-first-prompt-llm')
  })

  it('captures the displaced loader identity and restores it only while unchanged', async () => {
    const exclusive = nativeExclusive('session-title-first-prompt-llm')
    const host = loader([{ ...firstPrompt, options: { ...firstPrompt.options } }], exclusive)
    const slot = createNativeTitleSlot({
      automatic: () => 'all-prompts' as const,
      sessionTitle: exclusive as unknown as SessionTitleServiceLike,
      loader: host,
      generate: async () => ({ title: 't', messageSeqs: [] }),
    })
    const dispose = await slot.occupy(PROVIDER_ID)
    expect(exclusive.occupant()).toBe(PROVIDER_ID)
    expect(entryDisabled(host.rows[0]!)).toBe(true)
    expect(slot.displacement).toEqual(captureDisplacement({
      id: 'session-title-llm',
      options: { name: '@deepseek-ai/dsh-session-title-first-prompt-llm', disabled: false, config: { targetWords: 5 } },
    }))
    await dispose()
    expect(exclusive.occupant()).toBeUndefined()
    expect(await restoreOwnDisplacement(host, slot.displacement)).toBe('restored')
    expect(host.rows[0]?.options?.disabled).toBe(false)
    expect(exclusive.occupant()).toBe('session-title-first-prompt-llm')
  })

  it('restores the original raw expression disabled value', async () => {
    const exclusive = nativeExclusive('session-title-first-prompt-llm')
    const disabled = { __jsExpr: 'current-title enabled' }
    const row: LoaderEntry = {
      id: 'session-title-llm',
      options: { name: '@deepseek-ai/dsh-session-title-first-prompt-llm', disabled, config: { targetWords: 5 } },
    }
    const host = loader([row], exclusive)
    const slot = createNativeTitleSlot({
      automatic: () => 'all-prompts' as const,
      sessionTitle: exclusive as unknown as SessionTitleServiceLike,
      loader: host,
      generate: async () => ({ title: 't', messageSeqs: [] }),
    })
    const dispose = await slot.occupy(PROVIDER_ID)
    expect(row.options?.disabled).toBe(true)
    await dispose()
    expect(await restoreOwnDisplacement(host, slot.displacement)).toBe('restored')
    expect(row.options?.disabled).toEqual(disabled)
    expect(host.updates).toEqual([
      { id: 'session-title-llm', disabled: true },
      { id: 'session-title-llm', disabled },
    ])
  })

  it('removes the disabled key when the displaced row originally omitted it', async () => {
    const exclusive = nativeExclusive('session-title-first-prompt-llm')
    const row: LoaderEntry = {
      id: 'session-title-llm',
      options: { name: '@deepseek-ai/dsh-session-title-first-prompt-llm', config: { targetWords: 5 } },
    }
    const host = loader([row], exclusive)
    const slot = createNativeTitleSlot({
      automatic: () => 'all-prompts' as const,
      sessionTitle: exclusive as unknown as SessionTitleServiceLike,
      loader: host,
      generate: async () => ({ title: 't', messageSeqs: [] }),
    })
    const dispose = await slot.occupy(PROVIDER_ID)
    expect(row.options?.disabled).toBe(true)
    await dispose()
    expect(await restoreOwnDisplacement(host, slot.displacement)).toBe('restored')
    expect(Object.hasOwn(row.options ?? {}, 'disabled')).toBe(false)
    expect(host.updates).toEqual([
      { id: 'session-title-llm', disabled: true },
      { id: 'session-title-llm', disabled: null },
    ])
    expect(exclusive.occupant()).toBe('session-title-first-prompt-llm')
  })

  it('does not restore over a disabled value changed during occupancy', async () => {
    const exclusive = nativeExclusive('session-title-first-prompt-llm')
    const row: LoaderEntry = { ...firstPrompt, options: { ...firstPrompt.options } }
    const host = loader([row], exclusive)
    const slot = createNativeTitleSlot({
      automatic: () => 'all-prompts' as const,
      sessionTitle: exclusive as unknown as SessionTitleServiceLike,
      loader: host,
      generate: async () => ({ title: 't', messageSeqs: [] }),
    })
    const dispose = await slot.occupy(PROVIDER_ID)
    const changed = { __jsExpr: 'changed during occupancy' }
    row.options = { ...row.options, disabled: changed }
    await dispose()
    expect(await restoreOwnDisplacement(host, slot.displacement)).toBe('skipped')
    expect(row.options?.disabled).toEqual(changed)
    expect(host.updates).toEqual([{ id: 'session-title-llm', disabled: true }])
  })

  it('does not overwrite a declaratively disabled native row', async () => {
    const exclusive = nativeExclusive()
    const declarative: LoaderEntry = {
      id: 'session-title-llm',
      disabled: true,
      options: { name: '@deepseek-ai/dsh-session-title-first-prompt-llm', disabled: { __jsExpr: 'current-title enabled' } },
    }
    const host = loader([declarative], exclusive)
    const slot = createNativeTitleSlot({
      automatic: () => 'all-prompts' as const,
      sessionTitle: exclusive as unknown as SessionTitleServiceLike,
      loader: host,
      generate: async () => ({ title: 't', messageSeqs: [] }),
    })
    await slot.occupy(PROVIDER_ID)
    expect(exclusive.occupant()).toBe(PROVIDER_ID)
    expect(host.updates).toEqual([])
    expect(slot.displacement).toBeUndefined()
    expect(declarative.options?.disabled).toEqual({ __jsExpr: 'current-title enabled' })
  })

  it('applies a lazily disabled native row that still occupies the slot', async () => {
    const exclusive = nativeExclusive('session-title-first-prompt-llm')
    const row: LoaderEntry = {
      id: 'session-title-llm',
      get disabled() { return true },
      options: { name: '@deepseek-ai/dsh-session-title-first-prompt-llm', disabled: { __jsExpr: 'current-title enabled' } },
    }
    const host = loader([row], exclusive)
    const slot = createNativeTitleSlot({
      automatic: () => 'all-prompts' as const,
      sessionTitle: exclusive as unknown as SessionTitleServiceLike,
      loader: host,
      generate: async () => ({ title: 't', messageSeqs: [] }),
    })
    await slot.occupy(PROVIDER_ID)
    expect(exclusive.occupant()).toBe(PROVIDER_ID)
    expect(host.updates).toEqual([{ id: 'session-title-llm', disabled: undefined }])
    expect(row.options?.disabled).toEqual({ __jsExpr: 'current-title enabled' })
    expect(slot.displacement).toBeUndefined()
  })

  it('evicts a third-party occupant after rolling back an enabled native row', async () => {
    const exclusive = nativeExclusive('other-title')
    const native: LoaderEntry = { ...firstPrompt, options: { ...firstPrompt.options } }
    const other: LoaderEntry = { id: 'other-title', options: { name: 'other-title', disabled: false } }
    const otherSnapshot = captureDisplacement(other)
    const host = loader([native, other], exclusive)
    const slot = createNativeTitleSlot({
      automatic: () => 'all-prompts' as const,
      sessionTitle: exclusive as unknown as SessionTitleServiceLike,
      loader: host,
      generate: async () => ({ title: 't', messageSeqs: [] }),
    })
    await slot.occupy(PROVIDER_ID)
    expect(exclusive.occupant()).toBe(PROVIDER_ID)
    expect(entryDisabled(native)).toBe(false)
    expect(entryDisabled(other)).toBe(true)
    expect(host.updates).toEqual([
      { id: 'session-title-llm', disabled: true },
      { id: 'session-title-llm', disabled: false },
      { id: 'other-title', disabled: true },
    ])
    expect(slot.displacement).toEqual(otherSnapshot)
  })

  it('does not re-enable a user-disabled first-prompt entry', async () => {
    const exclusive = nativeExclusive('session-title-first-prompt-llm')
    const row: LoaderEntry = {
      id: 'session-title-llm',
      options: { name: '@deepseek-ai/dsh-session-title-first-prompt-llm', disabled: true },
    }
    const host = loader([row], exclusive)
    const slot = createNativeTitleSlot({
      automatic: () => 'all-prompts' as const,
      sessionTitle: exclusive as unknown as SessionTitleServiceLike,
      loader: host,
      generate: async () => ({ title: 't', messageSeqs: [] }),
    })
    const dispose = await slot.occupy(PROVIDER_ID)
    expect(exclusive.occupant()).toBe(PROVIDER_ID)
    expect(host.updates).toEqual([{ id: 'session-title-llm', disabled: undefined }])
    expect(row.options?.disabled).toBe(true)
    expect(slot.displacement).toBeUndefined()
    await dispose()
    expect(exclusive.occupant()).toBeUndefined()
  })

  it('does not restore after a third-party options replacement and never touches an unrelated provider', async () => {
    const exclusive = nativeExclusive('session-title-first-prompt-llm')
    const other: LoaderEntry = { id: 'other-title', options: { name: 'other-title-plugin', disabled: true } }
    const host = loader([{ ...firstPrompt, options: { ...firstPrompt.options } }, other], exclusive)
    const slot = createNativeTitleSlot({
      automatic: () => 'all-prompts' as const,
      sessionTitle: exclusive as unknown as SessionTitleServiceLike,
      loader: host,
      generate: async () => ({ title: 't', messageSeqs: [] }),
    })
    await slot.occupy(PROVIDER_ID)
    const snapshot = slot.displacement!
    host.rows[0]!.options = { name: 'third-party-title', disabled: true, config: { targetWords: 9 } }
    expect(displacementUnchanged(snapshot, host.rows[0]!)).toBe(false)
    expect(await restoreOwnDisplacement(host, snapshot)).toBe('skipped')
    expect(host.updates.every(item => item.id !== 'other-title')).toBe(true)
    expect(other.options?.disabled).toBe(true)
  })

  it('reverts the original raw disabled value when post-disable verification fails', async () => {
    const exclusive = nativeExclusive()
    const disabled = { __jsExpr: 'native toggle' }
    const row: LoaderEntry = {
      id: 'session-title-llm',
      options: { name: '@deepseek-ai/dsh-session-title-first-prompt-llm', disabled, config: { targetWords: 5 } },
    }
    const host = loader([row], exclusive)
    const hostUpdate = host.update.bind(host)
    let corrupt = true
    host.update = async (id, options) => {
      const result = await hostUpdate(id, options)
      if (corrupt && options.disabled === true) {
        corrupt = false
        row.options = { ...row.options, config: { targetWords: 9 } }
      }
      return result
    }
    const slot = createNativeTitleSlot({
      automatic: () => 'all-prompts' as const,
      sessionTitle: exclusive as unknown as SessionTitleServiceLike,
      loader: host,
      generate: async () => ({ title: 't', messageSeqs: [] }),
    })
    await expect(slot.occupy(PROVIDER_ID)).rejects.toThrow('loader entry changed')
    expect(row.options?.disabled).toEqual(disabled)
    expect(host.updates).toEqual([
      { id: 'session-title-llm', disabled: true },
      { id: 'session-title-llm', disabled },
    ])
    expect(exclusive.occupant()).toBeUndefined()
  })

  it('leaves a concurrently changed disabled value alone when post-disable verification fails', async () => {
    const exclusive = nativeExclusive()
    const row: LoaderEntry = { ...firstPrompt, options: { ...firstPrompt.options } }
    const changed = { __jsExpr: 'changed during disable' }
    const host = loader([row], exclusive)
    const hostUpdate = host.update.bind(host)
    let corrupt = true
    host.update = async (id, options) => {
      const result = await hostUpdate(id, options)
      if (corrupt && options.disabled === true) {
        corrupt = false
        row.options = { ...row.options, disabled: changed, config: { targetWords: 9 } }
      }
      return result
    }
    const slot = createNativeTitleSlot({
      automatic: () => 'all-prompts' as const,
      sessionTitle: exclusive as unknown as SessionTitleServiceLike,
      loader: host,
      generate: async () => ({ title: 't', messageSeqs: [] }),
    })
    await expect(slot.occupy(PROVIDER_ID)).rejects.toThrow('loader entry changed')
    expect(row.options?.disabled).toEqual(changed)
    expect(host.updates).toEqual([{ id: 'session-title-llm', disabled: true }])
    expect(exclusive.occupant()).toBeUndefined()
  })

  it('maps the native first-prompt occupant onto the session-title-llm loader row', () => {
    const host = loader([firstPrompt])
    expect(findLoaderEntry(host, 'session-title-first-prompt-llm')?.id).toBe('session-title-llm')
  })

  it('awaits in-flight native register work before the disposer settles', async () => {
    const exclusive = nativeExclusive()
    let released = false
    let resume!: () => void
    const held = new Promise<void>(resolve => { resume = resolve })
    exclusive.hold(held.then(() => { released = true }))
    const slot = createNativeTitleSlot({
      automatic: () => 'all-prompts' as const,
      sessionTitle: exclusive as unknown as SessionTitleServiceLike,
      loader: loader([]),
      generate: async () => ({ title: 't', messageSeqs: [] }),
    })
    const dispose = await slot.occupy(PROVIDER_ID)
    const pending = dispose()
    await Promise.resolve()
    expect(released).toBe(false)
    resume()
    await pending
    expect(released).toBe(true)
    expect(exclusive.occupant()).toBeUndefined()
  })
})
