const CORDIS_ROOT = Symbol.for('cordis.root')

/** The application root context: `ctx[Context.root]` on cordis >= 4.2, `ctx.root` before. */
export function cordisRoot<T = unknown>(ctx: object): T {
  return ((ctx as Record<symbol, unknown>)[CORDIS_ROOT] ?? (ctx as { root?: unknown }).root) as T
}
