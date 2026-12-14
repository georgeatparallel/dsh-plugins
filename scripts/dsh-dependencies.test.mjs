import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import test from 'node:test'
import semver from 'semver'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = path => JSON.parse(readFileSync(join(root, path), 'utf8'))
const manifest = read('package.json')
const official = name => /^@deepseek-ai\/dsh(?:-|$)/.test(name)
const target = manifest.devDependencies['@deepseek-ai/dsh-client-ui-primitives']
// The Exa provider is a real runtime dependency of dsh-web-search-manager, but its
// npm releases stopped at 0.2.2-rc.1 (the 0.2.2-rc.5 train never published it).
// Everything else follows one baseline; Exa stays pinned one train behind until
// upstream catches up, so it is exempted from the exact-version assertions.
const versionExceptions = new Map([['@deepseek-ai/dsh-web-search-exa', '0.2.2-rc.1']])
const plugins = readdirSync(join(root, 'plugins'), { withFileTypes: true })
  .filter(entry => entry.isDirectory() && existsSync(join(root, 'plugins', entry.name, 'package.json')))
  .map(entry => read(`plugins/${entry.name}/package.json`))

test('DSH development dependencies and workspace overrides share one baseline', () => {
  assert.equal(semver.valid(target), target)
  for (const pkg of [manifest, ...plugins]) {
    for (const [name, version] of Object.entries(pkg.devDependencies ?? {})) {
      if (official(name)) assert.equal(version, versionExceptions.get(name) ?? target, `${pkg.name}: ${name}`)
    }
  }
  const workspace = readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8')
  const workspaceOverrides = workspace.split(/^overrides:\r?\n/m)[1]?.split(/^\S/m)[0] ?? ''
  const overrides = new Map([...workspaceOverrides.matchAll(/^  '(@deepseek-ai\/dsh[^']*)': (\S+)\r?$/gm)]
    .map(([, name, version]) => [name, version]))
  assert.equal(manifest.pnpm, undefined, 'pnpm settings belong in pnpm-workspace.yaml')
  assert.ok(overrides.size > 0, 'workspace must declare DSH overrides')
  for (const [name, version] of overrides) {
    assert.equal(version, versionExceptions.get(name) ?? target, name)
    assert.equal(manifest.devDependencies[name], versionExceptions.get(name) ?? target, `${name}: missing development peer`)
  }
  const lock = readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8')
  const lockOverrides = lock.split(/^overrides:\r?\n/m)[1]?.split(/^\S/m)[0] ?? ''
  const locked = new Map([...lockOverrides.matchAll(/^  '(@deepseek-ai\/dsh[^']*)': (\S+)\r?$/gm)]
    .map(([, name, version]) => [name, version]))
  assert.deepEqual(overrides, locked, 'workspace and lockfile overrides must agree')
})

function assertOpenCompatibleRange(range, label, runtimeTarget = target) {
  assert.match(range, /^>=\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/, label)
  assert.ok(semver.satisfies(runtimeTarget, range, { includePrerelease: true }), `${label}: target ${runtimeTarget} is not supported`)
}

test('DSH host dependencies stay optional peers and injected UI stays development-only', () => {
  const ui = '@deepseek-ai/dsh-client-ui-primitives'
  for (const pkg of plugins) {
    assert.equal(pkg.dependencies?.[ui], undefined, pkg.name)
    assert.equal(pkg.peerDependencies?.[ui], undefined, pkg.name)
    for (const [name, range] of Object.entries(pkg.peerDependencies ?? {})) {
      if (!official(name) && !['@deepseek-ai/cordis', '@deepseek-ai/schemastery'].includes(name)) continue
      if (official(name)) assertOpenCompatibleRange(range, `${pkg.name}: ${name}`)
      assert.equal(pkg.peerDependenciesMeta?.[name]?.optional, true, `${pkg.name}: ${name}`)
    }
    for (const [name, range] of Object.entries(pkg.dependencies ?? {})) {
      if (!official(name)) continue
      assert.equal(name, '@deepseek-ai/dsh-web-search-exa', `${pkg.name}: host package in dependencies`)
      assertOpenCompatibleRange(range, `${pkg.name}: ${name}`)
    }
    if (pkg.engines?.dsh) {
      // This YAML preset uses the renamed modelSelection option and merged
      // list_agents tool, and its standard roster mounts tool-document from
      // the 0.3 host line onward. Deep View's optional deepui fence uses the
      // Markdown fence Slot contract introduced in rc.3. Both reject hosts
      // older than their runtime contracts.
      const runtimeTarget = pkg.name === '@klarkxy/dsh-unrestricted' ? '0.3.0-rc.1'
        : pkg.name === '@klarkxy/dsh-deep-view' ? '0.2.2-rc.3' : target
      assertOpenCompatibleRange(pkg.engines.dsh, pkg.name, runtimeTarget)
    }
    const descriptor = join(root, 'plugins', pkg.name.split('/').at(-1), 'dsh.plugin.json')
    if (existsSync(descriptor)) {
      assert.equal(JSON.parse(readFileSync(descriptor, 'utf8')).engines?.dsh, pkg.engines.dsh, pkg.name)
    }
  }
})

test('the lockfile does not mix official DSH release versions', () => {
  const lock = readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8')
  const versions = [...lock.matchAll(/^  ['"]?(@deepseek-ai\/dsh(?:-[^@'"\n]+)?)@([^('":\n]+)/gm)]
  assert.ok(versions.length > 0)
  for (const [, name, version] of versions) assert.equal(version, versionExceptions.get(name) ?? target, name)
})
