# Tool trajectory

<!-- release-state-note -->

[简体中文](README.md) / English

Draws each contiguous run of tool calls in the conversation as one Git-style trajectory. Calls in the same step whose times overlap bend onto colored side lanes with a `Parallel ×N` badge, then merge back when they finish. A subtask has a double ring, and calls inside it can branch again. Open a row for readable details: commands and output, edit diffs, search parameters, file content, or a subtask prompt.

The plugin also adds a short system-prompt section asking the model to send independent tool calls in the same response. Reading several files, running independent searches, inspecting different locations, or starting independent subtasks can therefore appear as real parallel branches more often.

## Install

```sh
dsh plugin --profile web add @klarkxy/dsh-tool-graph
```

Replace `web` with your profile name, then restart that profile or reload the page.

## Use

Once the plugin is enabled, the conversation's tool-call tree is this trajectory. Adjacent top-level tool calls form one graph. A reasoning row or anything else between them ends that graph, and the next run starts a new one.

A row shows an action, a summary, and, when they apply, change counts, a parallel badge, or a running/failed state. The summary prefers a title or description already recorded on the call. Without one, it shows the path, command, search pattern, query, or URL according to the tool. Paths under the workspace are shown relative to it.

Click a row to open its details and click again to close them. Long output first shows 12 lines and can be expanded.

## Limits

- **The original tool cards are not kept.** Terminals and the views other plugins draw inside a tool card do not appear on this trajectory; edit diffs are drawn by this plugin from the recorded arguments.
- **Parallelism is inferred from time.** The host stores start and finish times, not a batch id, so overlapping calls in the same step are drawn as parallel. A running call has no finish time and keeps its lane open.
- **It does not change tool execution.** The prompt section only asks the model to send independent calls together; DeepSeek Harness still decides how calls run.
