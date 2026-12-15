import type { Context } from '@deepseek-ai/cordis'
import { MemorySessionDataService, createLiveSession, createUnpublishedSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionStore from '@deepseek-ai/dsh-session-store'
import type { SessionEvent, SessionHeaderMeta, SessionId, SessionLogOffset, SessionMessageProjection } from '@deepseek-ai/dsh-session'

/** Mount the in-memory provider used by session-manager fixtures unless the test already mounted one. */
export function ensureMemorySessionData(ctx: Context): void {
  if (ctx.get('sessionData') === undefined) new MemorySessionDataService(ctx)
}

/** Mount the in-memory Session data provider, Store, and projection registry in dependency order. */
export async function mountTestSessionStack(ctx: Context): Promise<void> {
  ensureMemorySessionData(ctx)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
}

/** Create a store-published live Session in a test Context. */
export function liveTestSession(ctx: Context, id: SessionId, meta?: SessionHeaderMeta) {
  ensureMemorySessionData(ctx)
  return createLiveSession(ctx, { id, ...meta === undefined ? {} : { meta } })
}

/** Create a store-published live Session with full testkit creation options. */
export function liveTestSessionOptions(ctx: Context, options: Parameters<typeof createLiveSession>[1]) {
  ensureMemorySessionData(ctx)
  return createLiveSession(ctx, options)
}

/** Create an independent writable Session without Store publication. */
export function unpublishedTestSession(ctx: Context, options: {
  id: SessionId
  meta?: SessionHeaderMeta
  seed?: readonly SessionEvent[]
  inheritedEventCount?: SessionLogOffset
  projections?: readonly SessionMessageProjection[]
}) {
  ensureMemorySessionData(ctx)
  return createUnpublishedSession(ctx, options)
}
