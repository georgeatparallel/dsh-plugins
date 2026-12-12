import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import * as session from '@deepseek-ai/dsh-session'
import type { SessionEvent, SurfaceFoldResult } from '@deepseek-ai/dsh-session'

type FoldSurface = (events: readonly SessionEvent[]) => SurfaceFoldResult
type SurfaceHost = { readonly foldSurface?: FoldSurface }
const storePackage = '@deepseek-ai/dsh-session-store'

/** RC5 exports the pure fold at the session root; 0.3 moves it to the host's store. */
async function surfaceFold(): Promise<FoldSurface> {
  const legacy = (session as SurfaceHost).foldSurface
  if (typeof legacy === 'function') return legacy
  // Session Query already peers the matching Store in 0.3. Resolve from
  // its installed package so isolated package managers select the host's
  // copy, instead of installing a mismatched 0.3 peer beside an RC5 host.
  const queryManifest = import.meta.resolve('@deepseek-ai/dsh-session-query/package.json')
  const query = createRequire(queryManifest)
  const local = createRequire(import.meta.url)
  const storeEntry = query.resolve(storePackage)
  const packages = [
    local('@deepseek-ai/dsh-session/package.json'),
    query('@deepseek-ai/dsh-session-query/package.json'),
    query(`${storePackage}/package.json`),
    createRequire(storeEntry)('@deepseek-ai/dsh-session/package.json'),
  ] as { version: string }[]
  if (new Set(packages.map(pkg => pkg.version)).size !== 1) {
    throw new Error('dsh-session-manager: DSH Session, Session Query and Session Store must come from the same release')
  }
  const store: SurfaceHost = await import(pathToFileURL(storeEntry).href)
  if (typeof store.foldSurface !== 'function') {
    throw new Error('dsh-session-manager: the installed DSH Session Store does not export foldSurface')
  }
  return store.foldSurface
}

export const foldSurface = await surfaceFold()
