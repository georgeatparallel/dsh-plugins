# Delegation Mode

<!-- release-state-note -->

[简体中文](README.md) / English

A per-session switch where the main agent plans, delegates to subagents, and reviews results, while subagent sessions automatically receive matching execution guidance.

## Downloads

[![Daily npm downloads trend](https://raw.githubusercontent.com/klarkxy/dsh-plugins/docs/demo-assets/downloads-delegation.svg)](https://www.npmjs.com/package/@klarkxy/dsh-delegation)

## Install

```sh
dsh plugin --profile web add @klarkxy/dsh-delegation
```

Replace `web` with your profile name and restart the profile after installing.

## Usage

After enabling the plugin in the profile and reloading the page or restarting the profile as the plugin manager asks:

1. On the new-session page, find the **Delegate** chip on the same row as the workspace and preset selectors.
2. Toggle it before sending the first message; when enabled, the chip highlights in the theme color.
3. The choice locks once the session starts and stays fixed when you reopen the session; existing sessions keep their current state.

Behavior details:

- **Remembered choice**: the chip remembers your latest successful toggle on the new-session page and applies it to subsequent new sessions (including after restarts). If no choice has been remembered yet, new sessions use any previously saved global default.
- **Fork inheritance**: a session forked from an existing one inherits its parent's delegation state without changing the remembered choice for new sessions.
- **Coordinator & executor flow**: when on, the main agent may still answer simple tasks directly, while larger or multi-part tasks are scoped, delegated to subagents, and verified before reporting; spawned subagents automatically receive executor guidance. For read-only research or exploration, each track receives a step budget; a track that meets every criterion within budget still reports complete, while exhausting the budget returns verified findings plus gaps. If one parallel branch stalls after most finish, the coordinator may cancel it when the host provides a subagent interrupt tool, and otherwise stops waiting and continues with what it has.
- **Combined entry**: install `@klarkxy/dsh-model-hub` for a combined entry to subagent model configuration and Delegation Mode; this package remains available as a standalone compatibility option.

## Limitations

- Presets with subagent tools (such as Standard) support Delegation Mode. Sessions with a PTC program entry can also opt in when subagent tools cannot be verified; actual availability depends on the session’s program tools and permissions. Presets with neither (such as Minimal) disable the **Delegate** chip.
- The plugin updates prompt guidance only; tool catalogs, approvals, and permissions remain unchanged, and delegation is guided rather than strictly enforced.
- Delegation Mode locks once a session starts to keep its prompt cache stable; the added prompt section may reduce provider prompt-cache hits compared with sessions where it is off.

## License

[SATA License 2.1](LICENSE)

The step-budget and stalled-branch guidance follows [google-gemini/demolab](https://github.com/google-gemini/demolab) (Apache-2.0); see [NOTICE.md](NOTICE.md).
