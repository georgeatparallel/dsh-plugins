import { describe, expect, it } from 'vitest'
import { argsRecord, callText, changeStats, displayPath, projectRun, type ToolBlock } from './project.ts'

function call(name: string, args: Record<string, unknown>, extra: Partial<ToolBlock> = {}): ToolBlock {
  return { kind: 'tool-result', call: { name, argsRaw: JSON.stringify(args) }, callTime: 1, time: 2, content: [], ...extra }
}

describe('run projection', () => {
  it('uses identical ids in calls and blocks and keeps fallback ids unique across members', () => {
    const first: ToolBlock = {
      phase: 'start', name: 'read', time: 1,
      subCalls: [{ phase: 'start', name: 'grep', time: 2 }],
    }
    const second: ToolBlock = { phase: 'start', name: 'read', time: 3 }
    const projected = projectRun([
      { key: 'a', root: first, location: { turn: 1, step: 1 } },
      { key: 'b', root: second, location: { turn: 1, step: 1 } },
    ])
    expect(projected.calls.map(item => item.id)).toEqual(['a:call:0', 'a:call:1', 'b:call:0'])
    expect([...projected.blocks.keys()]).toEqual(projected.calls.map(item => item.id))
    expect(projected.calls.filter(item => item.parentId === null).map(item => item.order)).toEqual([0, 1])
  })

  it('shares duplicate call-id disambiguation across member roots', () => {
    const projected = projectRun([
      { key: 'a', root: { phase: 'start', callId: 'same', name: 'read', time: 1 }, location: {} },
      { key: 'b', root: { phase: 'start', callId: 'same', name: 'grep', time: 2 }, location: {} },
    ])
    expect(projected.calls.map(item => item.id)).toEqual(['same', 'same#1'])
    expect(projected.blocks.get('same#1')?.name).toBe('grep')
  })
})

describe('row summaries and change stats', () => {
  it('summarizes grep by pattern and relative path', () => {
    const text = callText(call('grep', { pattern: 'needle', path: 'c:/Users/me/repo/src/a.js' }), { cwd: 'C:\\Users\\me\\repo' })
    expect(text.summary).toBe('needle · src/a.js')
    expect(displayPath('c:/Users/me/repo/src/a.js', 'C:\\Users\\me\\repo')).toBe('src/a.js')
    expect(displayPath('D:/elsewhere/a.js', 'C:\\Users\\me\\repo')).toBe('D:/elsewhere/a.js')
  })

  it('falls back to argument text for string values in sealed argument views', () => {
    const view = {
      keys: () => ['path', 'count'],
      value: (key: string) => key === 'count' ? 2 : undefined,
      text: (key: string) => key === 'path' ? 'src/a.ts' : undefined,
    }
    expect(argsRecord({ phase: 'start', name: 'read', time: 1, args: view })).toEqual({ path: 'src/a.ts', count: 2 })
  })

  it('summarizes file and command tools by their kind-specific fields', () => {
    expect(callText(call('read', { path: 'c:/Users/me/repo/src/a.js' }), { cwd: 'C:/Users/me/repo' }).summary).toBe('src/a.js')
    expect(callText(call('glob', { pattern: '*.ts', path: 'c:/Users/me/repo/src' }), { cwd: 'C:/Users/me/repo' }).summary).toBe('*.ts · src')
    expect(callText(call('bash', { command: 'pnpm test' })).summary).toBe('pnpm test')
    expect(callText(call('web_search', { query: 'dsh plugins' })).summary).toBe('dsh plugins')
    expect(callText(call('web_fetch', { url: 'https://example.com' })).summary).toBe('https://example.com')
    expect(callText(call('apply_patch', { input: '*** Begin Patch\n*** Update File: src/a.ts\n@@\n-x\n+y\n*** Add File: src/b.ts\n+new\n*** End Patch' })).summary).toBe('src/a.ts · src/b.ts')
  })

  it('keeps a recorded title or description ahead of kind-specific fields', () => {
    expect(callText(call('bash', { description: 'List files', command: 'ls' })).summary).toBe('List files')
    expect(callText(call('read', { title: 'Open runner', path: 'execution.py' })).summary).toBe('Open runner')
    expect(callText(call('subagent', { name: 'reviewer', description: 'Fix login' })).summary).toBe('reviewer · Fix login')
  })

  it('counts edit, write, and apply-patch changes', () => {
    expect(changeStats(call('edit', { old_string: 'a\nb', new_string: 'a\nc\nd' }))).toEqual({ added: 3, removed: 2 })
    expect(changeStats(call('write', { content: 'a\nb\nc' }))).toEqual({ added: 3, removed: 0 })
    expect(changeStats(call('write', { content: 'report\n' }))).toEqual({ added: 1, removed: 0 })
    expect(changeStats(call('apply_patch', { patch: '--- a/x\n+++ b/x\n@@\n-old\n+new\n+more' }))).toEqual({ added: 2, removed: 1 })
    expect(changeStats(call('apply_patch', { input: '*** Begin Patch\n*** Update File: x\n@@\n-old\n+new\n*** End Patch' }))).toEqual({ added: 1, removed: 1 })
  })
})
