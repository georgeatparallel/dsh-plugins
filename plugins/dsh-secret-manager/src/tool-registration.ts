import type { PluginLogger } from '@klarkxy/dsh-plugin-kit/logger'

type ToolHost = {
  tools: { get(name: string): unknown; register(definition: Record<string, unknown>): () => void }
  on(event: 'tools/change', listener: () => void, options?: { global?: boolean }): () => void
}

/**
 * The RC1 Tools service exists before its root registry. Do not bypass
 * existing-name checks during that gap; reconcile when a root is available.
 */
export function registerSecretTools(
  host: ToolHost,
  definitions: readonly (Record<string, unknown> & { name: string })[],
  logger: Pick<PluginLogger, 'warn'>,
): () => void {
  const pending = new Set(definitions)
  const owned: Array<() => void> = []
  let reconciling = false
  const reconcile = () => {
    if (reconciling || pending.size === 0) return
    reconciling = true
    try {
      for (const definition of pending) {
        const tool = definition.name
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
        pending.delete(definition)
        if (existing) {
          logger.warn('tool.already-registered', 'Tool is already registered by another plugin; skipping.', { tool })
          continue
        }
        try { owned.push(host.tools.register(definition)) }
        catch (error) {
          logger.warn('tool.register-failed', 'Tool registration failed.', {
            tool, reason: error instanceof Error ? error.name : 'unknown',
          })
        }
      }
    } finally { reconciling = false }
  }
  const off = host.on('tools/change', reconcile, { global: true })
  reconcile()
  return () => {
    off()
    pending.clear()
    for (const dispose of owned) dispose()
  }
}
