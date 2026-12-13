import { Context, Service } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import { modelCatalogInject, readModelCatalog, type ModelCatalogClient } from './catalog.ts'

// Match api-gateway's two real traced Services, not a plain-object remote mock.
// Cordis routes a traced service's namespace property through its own inject check.
class Remote extends Service {
  constructor(ctx: Context) { super(ctx, 'remote') }
}
class Session extends Service {
  constructor(ctx: Context) { super(ctx, 'remote.session') }
  async modelCatalog() { return { groups: [], failures: [] } }
}

class Models extends Service {
  constructor(ctx: Context) { super(ctx, 'remote.models') }
  async catalog() { return { groups: [{ id: 'rc1', models: [] }], failures: [] } }
}

describe('real Cordis model catalog injection', () => {
  it('activates with the legacy session namespace and no current models namespace', async () => {
    const root = new Context()
    // Root-owned services are inherited without inject; production services
    // belong to sibling plugins, so preserve that ownership in the regression.
    await root.plugin({ apply(ctx) { new Remote(ctx) } })
    await root.plugin({ apply(ctx) { new Session(ctx) } })
    let catalog!: Promise<unknown>
    const complete = root.plugin({
      inject: modelCatalogInject(),
      apply(ctx) { catalog = readModelCatalog(ctx as unknown as ModelCatalogClient) },
    })
    try {
      await complete
      await expect(catalog).resolves.toEqual({ groups: [], failures: [] })
    } finally {
      await complete.dispose()
      await root.fiber.dispose()
    }
  })

  it('activates a client on the new host even with no legacy namespace', async () => {
    const root = new Context()
    await root.plugin({ apply(ctx) { new Remote(ctx) } })
    await root.plugin({ apply(ctx) { new Models(ctx) } })
    let catalog!: Promise<unknown>
    const client = root.plugin({
      inject: modelCatalogInject(),
      apply(ctx) { catalog = readModelCatalog(ctx as unknown as ModelCatalogClient) },
    })
    try {
      await client
      await expect(catalog).resolves.toEqual({ groups: [{ id: 'rc1', models: [] }], failures: [] })
    } finally {
      await root.fiber.dispose()
    }
  })
})
