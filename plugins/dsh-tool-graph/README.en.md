# Tool trajectory

<!-- release-state-note -->

[简体中文](README.md) / English

Draws each tool call in the conversation as a Git-style trajectory. The call itself stays on the trunk. Nested calls whose times overlap bend onto colored side lanes and curve back when they finish. A subtask takes a side lane of its own and merges with a double ring. The trajectory can collapse. A long one grows a thin minimap on the right.

## Install

```sh
dsh plugin --profile web add @klarkxy/dsh-tool-graph
```

Replace `web` with your profile name, then restart that profile or reload the page.

## Use

Once the plugin is enabled, the conversation's tool-call tree is this trajectory. The summary at the top collapses and expands it. A row opens the arguments and result that were recorded for that call.

A row's summary prefers a title or description already recorded on that call. Bash and PowerShell record a short description for the UI, a scheduled task records a title, and a subtask records a task description. When the top call has that sentence, the summary line leads with it and then the call counts. A subtask that also recorded a name shows the name and the task sentence together. A call with neither a title nor a description still shows its command, path, or query.

A side lane means those nested calls overlapped in time. The host stores a start and a finish, not a batch id, so calls in the same step that overlap are drawn as parallel. A call that is still running has no finish time, keeps its lane, and the line shimmers slightly.

## Limits

- **Display only.** It does not change how tools run. DeepSeek Harness already runs tools in parallel.
- **One trajectory is one top-level tool call**, plus the calls nested inside it. Top-level calls that ran side by side are still separate rows in the conversation. When those rows sit against each other, the vertical line continues from the bottom of one into the top of the next, and overlapping rows take different side lanes. A reasoning row or anything else between them breaks the line, and each row returns to the trunk.
- **The original tool cards are not kept.** Diffs, terminals, and the views other plugins draw inside a tool card do not appear on this trajectory. A row shows the call name, a one-line summary, and, when opened, the argument and result text.
