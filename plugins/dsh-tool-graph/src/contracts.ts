/** Package identity and the localized copy the trajectory rows speak. */

export const PLUGIN_NAME = '@klarkxy/dsh-tool-graph'

/**
 * Shadow the shipped `conversation.chat.node` / `tool-call` occupant
 * (`ToolCallTree` registers at the default priority 0). Lowest priority renders.
 * The same priority would throw at load.
 */
export const TOOL_CALL_SLOT = 'conversation.chat.node'
export const TOOL_CALL_KEY = 'tool-call'
export const TOOL_CALL_PRIORITY = -10

export type CopyLocale = 'zh' | 'en'

export function copyLocale(active: string | undefined): CopyLocale {
  return active?.toLowerCase().startsWith('zh') ? 'zh' : 'en'
}

const COPY = {
  zh: {
    running: '运行中',
    failed: '失败',
    parallel: (count: number) => `并行 ×${count}`,
    empty: '没有可显示的工具调用',
    command: '命令',
    output: '输出',
    arguments: '参数',
    result: '结果',
    path: '路径',
    pattern: '模式',
    patch: '补丁',
    diff: '差异',
    content: '内容',
    prompt: '提示词',
    query: '查询',
    url: '网址',
    description: '说明',
    name: '名称',
    replaceAll: '全部替换',
    showAll: (lines: number) => `显示全部（${lines} 行）`,
    showLess: '收起',
    lines: (from: number, to: number) => `第 ${from}–${to} 行`,
    fromLine: (from: number) => `从第 ${from} 行起`,
  },
  en: {
    running: 'Running',
    failed: 'Failed',
    parallel: (count: number) => `Parallel ×${count}`,
    empty: 'No tool call to show',
    command: 'Command',
    output: 'Output',
    arguments: 'Arguments',
    result: 'Result',
    path: 'Path',
    pattern: 'Pattern',
    patch: 'Patch',
    diff: 'Diff',
    content: 'Content',
    prompt: 'Prompt',
    query: 'Query',
    url: 'URL',
    description: 'Description',
    name: 'Name',
    replaceAll: 'Replace all',
    showAll: (lines: number) => `Show all (${lines} lines)`,
    showLess: 'Show less',
    lines: (from: number, to: number) => `Lines ${from}–${to}`,
    fromLine: (from: number) => `From line ${from}`,
  },
} as const

export type TrajectoryCopy = (typeof COPY)[CopyLocale]

export function trajectoryCopy(locale: CopyLocale): TrajectoryCopy {
  return COPY[locale]
}

const VERBS: Record<string, { zh: string; en: string }> = {
  read: { zh: '读取', en: 'Read' },
  read_image: { zh: '查看图片', en: 'View image' },
  write: { zh: '写入', en: 'Write' },
  edit: { zh: '编辑', en: 'Edit' },
  apply_patch: { zh: '应用补丁', en: 'Patch' },
  grep: { zh: '搜索', en: 'Search' },
  glob: { zh: '查找文件', en: 'Find files' },
  bash: { zh: '运行', en: 'Run' },
  pwsh: { zh: '运行', en: 'Run' },
  run_code: { zh: '运行代码', en: 'Run code' },
  web_search: { zh: '网页搜索', en: 'Web search' },
  web_fetch: { zh: '打开网页', en: 'Fetch page' },
  subagent: { zh: '子任务', en: 'Subtask' },
  subagent_fork: { zh: '子任务', en: 'Subtask' },
  spawn_teammate: { zh: '子任务', en: 'Subtask' },
}

/** Display verb for a tool. Unknown tools keep their recorded name. */
export function toolVerb(name: string, locale: CopyLocale): string {
  return VERBS[name]?.[locale] ?? name
}
