import type { Context } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
import type { ToolDefinition } from "@deepseek-ai/dsh-tools";
import { CREATOR_PRESET_ID } from "@klarkxy/dsh-plugin-kit/contracts";
import { installPluginLogger } from "@klarkxy/dsh-plugin-kit/logger";

import { CREATOR_GUIDANCE, CREATOR_GUIDANCE_SECTION } from "./creator-guidance.js";
import { DocsClient } from "./docs.js";
import { docsTool } from "./docs-tools.js";
import { GitHubClient } from "./github.js";
import { PluginRegistry } from "./registry.js";
import { pluginsTool } from "./registry-tools.js";

export const name = "@klarkxy/dsh-dev-index";
export const inject = ["systemPrompt", "agentPresets", "tools"];

export interface Config {}

export const Config: z<Config> = z.object({});

interface PromptSection {
  name: string;
  order: number;
  text: (context: { agent?: { ctx: Context } }) => string;
}

type CreatorSubject = { ctx?: Context };
interface LegacyToolRegistrationOptions { when?: (scope: { agent: CreatorSubject }) => boolean }
interface CreatorToolRegistry {
  get(name: string, scope?: CreatorSubject): ToolDefinition | undefined;
  getAll(scope?: CreatorSubject): readonly ToolDefinition[];
}

export interface CreatorPromptHost {
  tools: {
    register(tool: ToolDefinition, options?: LegacyToolRegistrationOptions): () => void;
    include?(source: CreatorToolRegistry): () => void;
    setRoot?: unknown;
  };
  systemPrompt: {
    section(section: PromptSection): () => void;
    getSectionOrder?(name: "TOOLS_SDK"): number;
  };
  agentPresets: { composedPreset(context: Context): string | undefined };
  effect(callback: () => () => void | Promise<void>, label: string): () => void;
}

export function resolveConfig(config: Config | undefined): Config {
  const value = config ?? {};
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("dsh-dev-index: configuration must be an object");
  }
  for (const key of Object.keys(value)) {
    throw new Error(`dsh-dev-index: unknown config key "${key}"`);
  }
  return Object.freeze({});
}

export function apply(ctx: Context & CreatorPromptHost, config: Config): void {
  resolveConfig(config);
  const logger = installPluginLogger(ctx, name);
  // Look up the live effective preset, not the stored Session selection. A
  // blank Agent can recompose into or out of Creator before its first turn.
  const isCreator = (agent?: CreatorSubject) =>
    agent?.ctx !== undefined && ctx.agentPresets.composedPreset(agent.ctx) === CREATOR_PRESET_ID;
  const client = new DocsClient();
  ctx.effect(() => () => client.dispose(), "dsh-dev-index.docs-client");
  const registry = new PluginRegistry();
  ctx.effect(() => () => registry.dispose(), "dsh-dev-index.plugin-registry");
  const github = new GitHubClient();
  ctx.effect(() => () => github.dispose(), "dsh-dev-index.github-client");
  const definitions = [docsTool(client, logger), pluginsTool(registry, github, logger)] as readonly ToolDefinition[];
  if (typeof ctx.tools.setRoot === "function") {
    // The 0.3 scoped root looks up included entries for the exact viewing
    // Agent in both Native and PTC. Never offer entries to unscoped callers.
    if (typeof ctx.tools.include !== "function") {
      throw new Error("dsh-dev-index: scoped tool registry is unavailable");
    }
    const include = ctx.tools.include.bind(ctx.tools);
    ctx.effect(() => include({
      get: (name, agent) => isCreator(agent) ? definitions.find(tool => tool.name === name) : undefined,
      getAll: agent => isCreator(agent) ? definitions : [],
    }), "dsh-dev-index.creator-tools");
  } else {
    // RC5 evaluates the legacy condition for each Agent before dispatch.
    const creatorOnly: LegacyToolRegistrationOptions = { when: ({ agent }) => isCreator(agent) };
    for (const tool of definitions) ctx.effect(() => ctx.tools.register(tool, creatorOnly), "dsh-dev-index.creator-tool");
  }
  // Only ctx.tools.register() renders ToolDefinition.guidance, so entries an
  // inclusion offers never show theirs; per-Agent providers carry their own
  // section. Legacy hosts without named orders keep the original placement.
  ctx.effect(() => ctx.systemPrompt.section({
    name: CREATOR_GUIDANCE_SECTION,
    order: ctx.systemPrompt.getSectionOrder?.("TOOLS_SDK") ?? 100,
    text: ({ agent }) => isCreator(agent) ? CREATOR_GUIDANCE : "",
  }), "dsh-dev-index.creator-docs");
}
