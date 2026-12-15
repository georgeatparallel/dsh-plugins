import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
const root = fileURLToPath(new URL('.', import.meta.url))
export default defineConfig({
  plugins: [{ name: 'css-as-text', enforce: 'pre', load(id) {
    const file = id.split('?')[0]; if (!file.endsWith('.css')) return null;
    return 'export default ' + JSON.stringify(readFileSync(file, 'utf8'));
  }, transform(_code, id) {
    const file = id.split('?')[0]; if (!file.endsWith('.css')) return null;
    return 'export default ' + JSON.stringify(readFileSync(file, 'utf8'));
  } }],
  resolve: { alias: {
      // The published primitives entry is a Vite build input: it statically
      // imports its own devDependencies (shiki, katex, clsx, …) and every
      // *.module.css, none of which a consumer installs. Node cannot load it,
      // so specs that reach a plugin's client half are pointed at a double that
      // renders the same elements, props and accessible names. See the module.
      "@deepseek-ai/dsh-client-ui-primitives": root + "scripts/editor-plugins/ui-primitives-stub.tsx",
      "@deepseek-ai/dsh-client-ui-slots/client": root + "node_modules/@deepseek-ai/dsh-client-ui-slots/src/client/index.ts",
      "@dsh-test/react-events": root + "scripts/editor-plugins/react-events.ts",
      "@klarkxy/dsh-model-route/model-picker": root + "plugins/dsh-model-route/src/model-picker.ts",
      "@klarkxy/dsh-model-route/ui": root + "plugins/dsh-model-route/src/ui.tsx",
      "@klarkxy/dsh-model-route/zod": root + "plugins/dsh-model-route/src/zod.ts",
      "@klarkxy/dsh-model-route/schemastery": root + "plugins/dsh-model-route/src/schemastery.ts",
      "@klarkxy/dsh-model-route": root + "plugins/dsh-model-route/src/index.ts",
      "@klarkxy/dsh-plugin-kit/contracts": root + "plugins/dsh-plugin-kit/src/contracts.ts",
      "@klarkxy/dsh-plugin-kit/cordis-root": root + "plugins/dsh-plugin-kit/src/cordis-root.ts",
      "@klarkxy/dsh-plugin-kit/cli-process": root + "plugins/dsh-plugin-kit/src/cli-process.ts",
      "@klarkxy/dsh-plugin-kit/cli-media": root + "plugins/dsh-plugin-kit/src/cli-media.ts",
      "@klarkxy/dsh-plugin-kit/log-shared": root + "plugins/dsh-plugin-kit/src/log-shared.ts",
      "@klarkxy/dsh-plugin-kit/logger": root + "plugins/dsh-plugin-kit/src/logger.ts",
      "@klarkxy/dsh-plugin-kit/client-logger": root + "plugins/dsh-plugin-kit/src/client-logger.ts",
      "@klarkxy/dsh-plugin-kit/host-rpc": root + "plugins/dsh-plugin-kit/src/host-rpc.ts",
      "@klarkxy/dsh-plugin-kit/domain": root + "plugins/dsh-plugin-kit/src/domain.ts",
      "@klarkxy/dsh-plugin-kit/model-settings": root + "plugins/dsh-plugin-kit/src/model-settings.ts",
      "@klarkxy/dsh-plugin-kit/model-settings-changes": root + "plugins/dsh-plugin-kit/src/model-settings-changes.ts",
      "@klarkxy/dsh-plugin-kit/model-settings-client": root + "plugins/dsh-plugin-kit/src/model-settings-client.ts",
      "@klarkxy/dsh-plugin-kit/client-utils": root + "plugins/dsh-plugin-kit/src/client-utils.ts",
      "@klarkxy/dsh-plugin-kit/model-menu": root + "plugins/dsh-plugin-kit/src/model-menu.ts",
      "@klarkxy/dsh-plugin-kit/model-picker": root + "plugins/dsh-plugin-kit/src/model-picker.tsx",
      "@klarkxy/dsh-plugin-kit/llm-call": root + "plugins/dsh-plugin-kit/src/llm-call.ts",
      "@klarkxy/dsh-plugin-kit/auxiliary-model": root + "plugins/dsh-plugin-kit/src/auxiliary-model.ts",
      "@klarkxy/dsh-plugin-kit/auxiliary-context": root + "plugins/dsh-plugin-kit/src/auxiliary-context.ts",
      "@klarkxy/dsh-plugin-kit/auxiliary-model-client": root + "plugins/dsh-plugin-kit/src/auxiliary-model-client.tsx",
      "@klarkxy/dsh-plugin-kit/official-ui": root + "plugins/dsh-plugin-kit/src/official-ui.ts",
      "@klarkxy/dsh-plugin-kit": root + "plugins/dsh-plugin-kit/src/index.ts",
      "@klarkxy/dsh-current-title/contracts": root + "plugins/dsh-current-title/src/contracts.ts",
      "@klarkxy/dsh-current-title": root + "plugins/dsh-current-title/src/index.ts",
  } },
  test: { watch: false, maxWorkers: 2, setupFiles: ['./scripts/editor-plugins/react-jsdom-setup.ts'], include: ['plugins/*/src/**/*.spec.{ts,tsx}', 'plugins/*/test/**/*.spec.{ts,tsx}', 'scripts/editor-plugins/*.spec.mjs'] },
})
