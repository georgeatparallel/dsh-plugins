import { describe, expect, it } from "vitest";
import { CREATOR_PRESET_ID } from "@klarkxy/dsh-plugin-kit/contracts";

import { CREATOR_GUIDANCE, CREATOR_GUIDANCE_SECTION, OFFICIAL_LLMS_TXT, OFFICIAL_REPOSITORY } from "../src/creator-guidance.js";
import { apply, resolveConfig, type CreatorPromptHost } from "../src/index.js";

type Registration = Parameters<CreatorPromptHost["tools"]["register"]>;
type Section = Parameters<CreatorPromptHost["systemPrompt"]["section"]>[0];

describe("creator documentation guidance", () => {
  it("accepts an empty config and rejects leftover keys", () => {
    expect(resolveConfig(undefined)).toEqual({});
    expect(resolveConfig({})).toEqual({});
    expect(() => resolveConfig({ pagesBaseUrl: "https://example.com" } as never)).toThrow(/unknown config key/);
  });

  it("keeps the RC5 step-time tool gate and docs guidance Creator-only", () => {
    let section: Section | undefined;
    let preset: string | undefined = CREATOR_PRESET_ID;
    const registrations: Registration[] = [];
    const composedWith: unknown[] = [];
    const host: CreatorPromptHost = {
      tools: {
        register(tool, options) {
          registrations.push([tool, options]);
          return () => undefined;
        },
      },
      systemPrompt: {
        section(value) {
          section = value;
          return () => undefined;
        },
      },
      agentPresets: {
        composedPreset(context) {
          composedWith.push(context);
          return preset;
        },
      },
      effect(callback) {
        callback();
        return () => undefined;
      },
    };
    apply(host as never, {});

    expect(registrations.map(([tool]) => tool.name)).toEqual(["dsh_docs", "dsh_plugins"]);
    const agent = { ctx: {} as never };
    for (const [, options] of registrations) {
      expect(options?.when).toBeTypeOf("function");
      expect(options?.when?.({ agent } as never)).toBe(true);
      expect(composedWith.at(-1)).toBe(agent.ctx);
    }

    preset = "standard";
    for (const [, options] of registrations) expect(options?.when?.({ agent } as never)).toBe(false);
    preset = undefined;
    for (const [, options] of registrations) expect(options?.when?.({ agent } as never)).toBe(false);

    expect(section?.name).toBe(CREATOR_GUIDANCE_SECTION);
    expect(section?.order).toBe(100);
    preset = CREATOR_PRESET_ID;
    expect(section?.text({ agent: { ctx: {} as never } })).toBe(CREATOR_GUIDANCE);
    preset = "standard";
    expect(section?.text({ agent: { ctx: {} as never } })).toBe("");
    expect(section?.text({})).toBe("");
    expect(CREATOR_GUIDANCE).toContain(OFFICIAL_LLMS_TXT);
    expect(CREATOR_GUIDANCE).toContain(OFFICIAL_REPOSITORY);
    expect(CREATOR_GUIDANCE).toContain("cordis_inspect_list");
    expect(CREATOR_GUIDANCE).toContain("cordis_inspect_query");
    expect(CREATOR_GUIDANCE).toContain("dsh_docs action search");
    expect(CREATOR_GUIDANCE).toContain("action fetch");
    expect(CREATOR_GUIDANCE).toContain("dsh_plugins action search");
    expect(CREATOR_GUIDANCE).toContain("action fetch_npm");
    expect(CREATOR_GUIDANCE).toContain("action fetch_github");
    expect(CREATOR_GUIDANCE).toContain("github:owner/repo#commit");
    expect(CREATOR_GUIDANCE).toContain("official plugin manager");
    expect(CREATOR_GUIDANCE).not.toContain("curl");
    expect(CREATOR_GUIDANCE).toContain("dsh-v*");
    expect(CREATOR_GUIDANCE.length).toBeLessThan(1200);
  });
});


describe("scoped RC1 tool registry", () => {
  it("only resolves tools for the exact live Creator scope, including after preset changes", () => {
    type Source = Parameters<NonNullable<CreatorPromptHost["tools"]["include"]>>[0];
    let included: Source | undefined;
    let section: Section | undefined;
    const creator = { ctx: {} as never };
    const ordinary = { ctx: {} as never };
    const child = { ctx: {} as never, parent: creator };
    let creatorPreset: string = CREATOR_PRESET_ID;
    const releases: Array<() => void | Promise<void>> = [];
    const host: CreatorPromptHost = {
      tools: {
        setRoot() { /* Detect the scoped tool API without touching any root. */ },
        register() { throw new Error("RC1 must not register globally"); },
        include(source) {
          included = source;
          return () => { included = undefined; };
        },
      },
      systemPrompt: {
        section(value) {
          section = value;
          return () => undefined;
        },
        getSectionOrder: () => 5000,
      },
      agentPresets: {
        composedPreset: context => context === creator.ctx ? creatorPreset : "standard",
      },
      effect(callback) {
        releases.push(callback());
        return () => undefined;
      },
    };
    apply(host as never, {});
    expect(included?.getAll(creator).map(tool => tool.name)).toEqual(["dsh_docs", "dsh_plugins"]);
    expect(included?.get("dsh_docs", creator)?.name).toBe("dsh_docs");
    for (const unentitled of [ordinary, child, undefined]) {
      expect(included?.getAll(unentitled)).toEqual([]);
      expect(included?.get("dsh_docs", unentitled)).toBeUndefined();
      expect(included?.get("dsh_plugins", unentitled)).toBeUndefined();
    }
    creatorPreset = "standard";
    expect(included?.getAll(creator)).toEqual([]);
    creatorPreset = CREATOR_PRESET_ID;
    expect(included?.get("dsh_plugins", creator)?.name).toBe("dsh_plugins");
    // Included entries never render ToolDefinition.guidance, so the plugin
    // carries the section itself at the named tool-SDK placement.
    expect(section?.name).toBe(CREATOR_GUIDANCE_SECTION);
    expect(section?.order).toBe(5000);
    expect(section?.text({ agent: creator } as never)).toBe(CREATOR_GUIDANCE);
    expect(section?.text({ agent: ordinary } as never)).toBe("");
    expect(section?.text({} as never)).toBe("");
    for (const release of releases.reverse()) void release();
    expect(included).toBeUndefined();
  });
});
