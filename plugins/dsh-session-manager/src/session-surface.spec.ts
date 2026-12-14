import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { foldSurface, surfaceFold } from './session-surface.ts'

describe('session surface compatibility', () => {
  it('uses a legacy session export without looking for a store package', async () => {
    const legacyFold = () => ({ nodes: [], projectedMessages: new Map() })
    const resolve = vi.fn(() => { throw new Error('unexpected resolution') })
    expect(typeof foldSurface).toBe('function')
    await expect(surfaceFold({ foldSurface: legacyFold }, resolve)).resolves.toBe(legacyFold)
    expect(resolve).not.toHaveBeenCalled()
  })

  it('uses the host-resolved Session manifest and the matching 0.3 Store beside Query', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-session-surface-'))
    const version = '0.3.0-rc.1'
    const write = (path: string, data: string) => {
      const file = join(root, path)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, data)
      return pathToFileURL(file).href
    }
    try {
      const hostSession = write('host-session/package.json', JSON.stringify({ version }))
      const query = write('query/package.json', JSON.stringify({ version }))
      const peerDir = 'query/node_modules/@deepseek-ai'
      write(`${peerDir}/dsh-session/package.json`, JSON.stringify({ version }))
      write(`${peerDir}/dsh-session-store/package.json`, JSON.stringify({ version, main: 'index.mjs' }))
      const store = write(`${peerDir}/dsh-session-store/index.mjs`, 'export function foldSurface() {}')
      const resolve = vi.fn((specifier: string) => {
        if (specifier === '@deepseek-ai/dsh-session/package.json') return hostSession
        if (specifier === '@deepseek-ai/dsh-session-query/package.json') return query
        throw new Error(`unexpected resolution: ${specifier}`)
      })

      await expect(surfaceFold({}, resolve)).resolves.toBe((await import(store)).foldSurface)

      write('host-session/package.json', JSON.stringify({ version: '0.2.2-rc.5' }))
      await expect(surfaceFold({}, resolve)).rejects.toThrow('must come from the same release')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
