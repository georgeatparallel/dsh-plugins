import type { PluginLogger } from '@klarkxy/dsh-plugin-kit/logger'

type ToolHost = {
  tools: { get(name: string): unknown; register(definition: Record<string, unknown>): () => void; setRoot?: unknown }
  on(event: 'tools/change', listener: () => void, options?: { global?: boolean }): () => void
}

export function registerSecretTools(
  host: ToolHost,
  definitions: readonly (Record<string, unknown> & { name: string })[],
  logger: Pick<PluginLogger, 'warn'>,
): () => void {
  // On hosts with dispatch roots, register checks the contribution layer;
  // get instead checks the selected dispatch root, which may be preset-only.
  const scoped = typeof host.tools.setRoot === 'function'
  const pending = new Set(definitions)
  const owned: Array<() => void> = []
  let reconciling = false
  const reconcile = () => {
    if (reconciling || pending.size === 0) return
    reconciling = true
    try {
      for (const definition of pending) {
        const tool = definition.name
        if (!scoped) {
          let existing: unknown
          try {
            existing = host.tools.get(tool)
          } catch (error) {
            if ((error as { code?: string } | null)?.code === 'TOOL_REGISTRY_UNAVAILABLE') return
            pending.delete(definition)
            logger.warn('tool.lookup-failed', 'Tool lookup failed; registration was not attempted.', {
              tool, reason: error instanceof Error ? error.name : 'unknown',
            })
            continue
          }
          if (existing) {
            pending.delete(definition)
            logger.warn('tool.already-registered', 'Tool is already registered by another plugin; skipping.', { tool })
            continue
          }
        }
        pending.delete(definition)
        try { owned.push(host.tools.register(definition)) }
        catch (error) {
          logger.warn('tool.register-failed', 'Tool registration failed.', {
            tool, reason: error instanceof Error ? error.name : 'unknown',
          })
        }
      }
    } finally { reconciling = false }
  }
  const off = scoped ? undefined : host.on('tools/change', reconcile, { global: true })
  reconcile()
  return () => {
    off?.()
    pending.clear()
    for (const dispose of owned) dispose()
  }
}
