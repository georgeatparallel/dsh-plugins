import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import * as session from '@deepseek-ai/dsh-session'
import type { SessionEvent, SurfaceFoldResult } from '@deepseek-ai/dsh-session'

type FoldSurface = (events: readonly SessionEvent[]) => SurfaceFoldResult
type SurfaceHost = { readonly foldSurface?: FoldSurface }
const storePackage = '@deepseek-ai/dsh-session-store'
const sessionManifest = '@deepseek-ai/dsh-session/package.json'
const queryManifest = '@deepseek-ai/dsh-session-query/package.json'

function readVersion(url: string): string {
  const file = url.startsWith('file:') ? new URL(url) : url
  return (JSON.parse(readFileSync(file, 'utf8')) as { version: string }).version
}

/** RC5 exports the pure fold at the session root; 0.3 moves it to the host's store. */
export async function surfaceFold(
  host: SurfaceHost,
  resolve: (specifier: string) => string,
): Promise<FoldSurface> {
  const legacy = host.foldSurface
  if (typeof legacy === 'function') return legacy
  // Session Query already peers the matching Store in 0.3. Resolve from
  // its installed package so isolated package managers select the host's
  // copy, instead of installing a mismatched 0.3 peer beside an RC5 host.
  const queryUrl = resolve(queryManifest)
  const query = createRequire(queryUrl)
  const storeEntry = query.resolve(storePackage)
  const versions = [
    readVersion(resolve(sessionManifest)),
    readVersion(queryUrl),
    query(`${storePackage}/package.json`).version,
    createRequire(storeEntry)(sessionManifest).version,
  ]
  if (new Set(versions).size !== 1) {
    throw new Error('dsh-session-manager: DSH Session, Session Query and Session Store must come from the same release')
  }
  const store: SurfaceHost = await import(pathToFileURL(storeEntry).href)
  if (typeof store.foldSurface !== 'function') {
    throw new Error('dsh-session-manager: the installed DSH Session Store does not export foldSurface')
  }
  return store.foldSurface
}

const requireSelf = createRequire(import.meta.url)
export const foldSurface = await surfaceFold(session as SurfaceHost, specifier => requireSelf.resolve(specifier))
