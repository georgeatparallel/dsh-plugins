import type { Context } from '@deepseek-ai/cordis'
import { installClientPluginLogger } from '@klarkxy/dsh-plugin-kit/client-logger'
import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
  PLUGIN_NAME, TOOL_CALL_KEY, TOOL_CALL_PRIORITY, TOOL_CALL_SLOT,
  copyLocale, toolVerb, trajectoryCopy, type CopyLocale, type TrajectoryCopy,
} from './contracts.ts'
import { boxesFor, colorLane, laneX, railPaths, railWidth, rowAnchor, type RowBox } from './geometry.ts'
import { childrenIndex, layoutTree, type GraphRow } from './model.ts'
import { locationOf, toolRunEqual, toolRunFor, type RootSnap, type RootSnapNode, type RunMember } from './run.ts'
import {
  argsRawOf, argsRecord, callText, changeStats, displayPath,
  projectRun, toolNameOf, type ToolBlock,
} from './project.ts'
import { styles } from './styles.ts'

export const name = 'dsh-tool-graph-client'
export const inject = ['slots', 'locale'] as const

export interface LocaleSource {
  getSnapshot(): { active: string }
  subscribe(listener: () => void): () => void
}

export interface ToolGraphProps {
  node: RootSnapNode & { readonly key: string }
  useChat<T>(selector: (snap: RootSnap) => T, equal?: (left: T, right: T) => boolean): T
  locale?: LocaleSource
  cwd?: string
}

type Client = {
  locale?: LocaleSource
  slots: {
    inject(name: string, callback: () => unknown): () => void
    register(spec: { name: string; key: string; priority: number }, render: (props: ToolGraphProps) => unknown): () => void
  }
}

function useLocale(locale: LocaleSource | undefined): CopyLocale {
  const active = useSyncExternalStore(
    listener => locale?.subscribe(listener) ?? (() => {}),
    () => locale?.getSnapshot().active ?? 'en',
    () => 'en',
  )
  return copyLocale(active)
}

function boxesEqual(left: readonly RowBox[], right: readonly RowBox[]): boolean {
  if (left.length !== right.length) return false
  return left.every((box, index) => box.top === right[index]?.top && box.height === right[index]?.height && box.anchor === right[index]?.anchor)
}

function soloMember(node: ToolGraphProps['node']): RunMember[] {
  const root = node.data?.root
  return root ? [{ key: node.key, root, location: locationOf(node) }] : []
}

/** The keyed tool-call renderer. Display only: it never starts or joins a tool. */
export function ToolGraphNode(props: ToolGraphProps) {
  const locale = useLocale(props.locale)
  const copy = trajectoryCopy(locale)
  const selectedRun = props.useChat(snap => toolRunFor(snap, props.node.key), toolRunEqual)
  const members = useMemo(
    () => !selectedRun.leader ? [] : selectedRun.members.length > 0 ? selectedRun.members : soloMember(props.node),
    [selectedRun, props.node],
  )
  const projected = useMemo(() => projectRun(members), [members])
  const graph = useMemo(() => {
    const roots = projected.calls.filter(call => call.parentId === null)
    return layoutTree(roots, childrenIndex(projected.calls), 0, 0)
  }, [projected])
  const texts = useMemo(() => {
    const map = new Map<string, ReturnType<typeof callText>>()
    for (const row of graph.rows) {
      const block = projected.blocks.get(row.id)
      if (block) map.set(row.id, callText(block, { cwd: props.cwd }))
    }
    return map
  }, [graph, projected, props.cwd])
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set())
  const listRef = useRef<HTMLOListElement>(null)
  const [measured, setMeasured] = useState<RowBox[] | undefined>(undefined)
  const openKey = [...open].join('|')
  useLayoutEffect(() => {
    const list = listRef.current
    if (!list) return
    const measure = () => {
      const next = Array.from(list.children).map(child => {
        const row = child as HTMLElement
        const button = row.querySelector('.tgr-row-button')
        const buttonHeight = button instanceof HTMLElement ? button.offsetHeight : 0
        return {
          top: row.offsetTop,
          height: row.offsetHeight,
          anchor: buttonHeight > 0 ? buttonHeight / 2 : row.offsetHeight / 2,
        }
      })
      setMeasured(prev => prev && boxesEqual(prev, next) ? prev : next)
    }
    measure()
    if (typeof ResizeObserver !== 'function') return
    const observer = new ResizeObserver(measure)
    observer.observe(list)
    for (const child of Array.from(list.children)) observer.observe(child as Element)
    return () => observer.disconnect()
  }, [graph, openKey])
  const boxes = boxesFor(graph.rows.length, measured)
  const height = boxes.length === 0 ? 0 : boxes[boxes.length - 1]!.top + boxes[boxes.length - 1]!.height
  const width = railWidth(graph.laneCount)
  const paths = useMemo(() => railPaths(graph, boxes), [graph, boxes])

  if (!selectedRun.leader || graph.rows.length === 0) return null

  return (
    <div className="tgr-root">
      <svg className="tgr-rail" width={width} height={Math.max(height, 1)} aria-hidden="true">
        {paths.map((path, index) => (
          <path
            key={`${path.role}:${index}`}
            d={path.d}
            className={`tgr-stroke tgr-lane-${colorLane(path.lane)}${path.live ? ' tgr-live' : ''}`}
          />
        ))}
        {graph.rows.map((row, index) => (
          <Glyph key={row.id} row={row} cx={laneX(row.lane)} cy={rowAnchor(boxes, index)} />
        ))}
      </svg>
      <ol className="tgr-rows" ref={listRef} style={{ paddingLeft: `${width}px` }}>
        {graph.rows.map(row => {
          const block = projected.blocks.get(row.id)
          const text = texts.get(row.id)
          const stats = block ? changeStats(block) : undefined
          const batch = row.batchId ? graph.batches.find(item => item.id === row.batchId) : undefined
          const parallel = row.fork && batch && batch.memberIds.length >= 2 ? batch.memberIds.length : 0
          const expanded = open.has(row.id)
          const rawName = row.call.name || row.id
          return (
            <li
              key={row.id}
              className="tgr-row"
              data-chat-anchor-key={`call:${row.id}`}
              data-chat-call-id={row.id}
            >
              <button
                type="button"
                className="tgr-row-button"
                aria-expanded={expanded}
                data-call-id={row.id}
                data-lane={row.lane}
                data-glyph={row.glyph}
                data-kind={row.kind}
                data-batch={row.batchId ?? ''}
                onClick={() => setOpen(current => {
                  const next = new Set(current)
                  if (next.has(row.id)) next.delete(row.id)
                  else next.add(row.id)
                  return next
                })}
              >
                <span className="tgr-name" title={rawName}>{toolVerb(row.call.name, locale) || row.id}</span>
                {text?.summary ? <span className="tgr-arg">{text.summary}</span> : null}
                {stats?.added ? <span className="tgr-diff-add">+{stats.added}</span> : null}
                {stats?.removed ? <span className="tgr-diff-remove">−{stats.removed}</span> : null}
                {parallel ? <span className="tgr-parallel">{copy.parallel(parallel)}</span> : null}
                {row.call.end === null ? <span className="tgr-state">{copy.running}</span> : null}
                {row.call.error ? <span className="tgr-state tgr-state-error">{copy.failed}</span> : null}
              </button>
              {expanded && block ? <Detail block={block} text={text} copy={copy} cwd={props.cwd} /> : null}
            </li>
          )
        })}
      </ol>
    </div>
  )
}

function Glyph(props: { row: GraphRow; cx: number; cy: number }) {
  const tone = props.row.call.error ? 'tgr-glyph-error' : `tgr-lane-${colorLane(props.row.lane)}`
  const live = props.row.call.end === null ? ' tgr-live' : ''
  if (props.row.glyph === 'diamond') {
    const { cx, cy } = props
    return <polygon points={`${cx},${cy - 5} ${cx + 5},${cy} ${cx},${cy + 5} ${cx - 5},${cy}`} className={`tgr-glyph ${tone}${live}`} />
  }
  if (props.row.glyph === 'concentric') {
    return (
      <g className={tone + live}>
        <circle cx={props.cx} cy={props.cy} r={5.5} className="tgr-glyph tgr-ring" />
        <circle cx={props.cx} cy={props.cy} r={2.5} className={`tgr-glyph ${tone}`} />
      </g>
    )
  }
  return <circle cx={props.cx} cy={props.cy} r={props.row.glyph === 'bullet' ? 3 : 4.5} className={`tgr-glyph ${tone}${live}`} />
}

interface DetailProps {
  readonly block: ToolBlock
  readonly text: ReturnType<typeof callText> | undefined
  readonly copy: TrajectoryCopy
  readonly cwd?: string
}

function Detail(props: DetailProps) {
  const { block, copy } = props
  const args = argsRecord(block)
  const name = toolNameOf(block)
  const result = props.text?.resultText ?? ''
  const error = props.text?.errorText ?? ''
  const sections: ReactNode[] = []

  if (name === 'bash' || name === 'pwsh' || name === 'run_code') {
    const description = stringArg(args, 'description')
    const command = stringArg(args, 'command') || stringArg(args, 'cmd') || stringArg(args, 'code')
    if (description) sections.push(<div key="description" className="tgr-detail-text">{description}</div>)
    if (command) sections.push(<LineBlock key="command" copy={copy} label={copy.command} lines={linesOf(command).map((line, index) => index === 0 ? `$ ${line}` : line)} />)
    if (result) sections.push(<LineBlock key="output" copy={copy} label={copy.output} lines={linesOf(result)} />)
  } else if (name === 'edit') {
    sections.push(<PathLine key="path" path={stringArg(args, 'path') || stringArg(args, 'file_path')} copy={copy} cwd={props.cwd} />)
    const oldText = stringArg(args, 'old_string') || stringArg(args, 'oldString')
    const newText = stringArg(args, 'new_string') || stringArg(args, 'newString')
    const diff = [
      ...linesOf(oldText).map(text => ({ text: `- ${text}`, tone: 'remove' })),
      ...linesOf(newText).map(text => ({ text: `+ ${text}`, tone: 'add' })),
    ]
    if (diff.length) sections.push(<LineBlock key="diff" copy={copy} label={copy.diff} lines={diff} />)
    if (args?.replace_all === true) sections.push(<div key="replace-all" className="tgr-detail-note">{copy.replaceAll}</div>)
    if (result) sections.push(<LineBlock key="result" copy={copy} label={copy.result} lines={linesOf(result)} />)
  } else if (name === 'apply_patch') {
    sections.push(<PathLine key="path" path={stringArg(args, 'path') || stringArg(args, 'file_path')} copy={copy} cwd={props.cwd} />)
    const patch = stringArg(args, 'patch') || stringArg(args, 'content') || stringArg(args, 'input')
    if (patch) {
      sections.push(<LineBlock key="patch" copy={copy} label={copy.patch} lines={linesOf(patch).map(text => ({
        text,
        tone: text.startsWith('+++') || text.startsWith('---') ? 'mute' : text.startsWith('+') ? 'add' : text.startsWith('-') ? 'remove' : text.startsWith('@@') ? 'mute' : '',
      }))} />)
    }
    if (result) sections.push(<LineBlock key="result" copy={copy} label={copy.result} lines={linesOf(result)} />)
  } else if (name === 'write') {
    sections.push(<PathLine key="path" path={stringArg(args, 'path') || stringArg(args, 'file_path')} copy={copy} cwd={props.cwd} />)
    const content = stringArg(args, 'content')
    if (content) sections.push(<LineBlock key="content" copy={copy} label={copy.content} lines={linesOf(content)} />)
    if (result) sections.push(<LineBlock key="result" copy={copy} label={copy.result} lines={linesOf(result)} />)
  } else if (name === 'read' || name === 'read_image') {
    sections.push(<PathLine key="path" path={stringArg(args, 'path') || stringArg(args, 'file_path')} copy={copy} cwd={props.cwd} />)
    const offset = numberArg(args, 'offset')
    const limit = numberArg(args, 'limit')
    if (offset !== undefined && limit !== undefined) sections.push(<div key="range" className="tgr-detail-note">{copy.lines(offset, offset + limit - 1)}</div>)
    else if (offset !== undefined) sections.push(<div key="range" className="tgr-detail-note">{copy.fromLine(offset)}</div>)
    if (result) sections.push(<LineBlock key="result" copy={copy} label={copy.result} lines={linesOf(result)} />)
  } else if (name === 'grep' || name === 'glob') {
    if (args) sections.push(<Chips key="chips" args={args} copy={copy} cwd={props.cwd} />)
    if (result) sections.push(<LineBlock key="result" copy={copy} label={copy.result} lines={linesOf(result)} />)
  } else if (name === 'web_search' || name === 'web_fetch') {
    const value = name === 'web_search' ? stringArg(args, 'query') : stringArg(args, 'url')
    if (value) sections.push(<div key="target" className="tgr-detail-text"><span className="tgr-detail-inline-label">{name === 'web_search' ? copy.query : copy.url}</span>{value}</div>)
    if (result) sections.push(<LineBlock key="result" copy={copy} label={copy.result} lines={linesOf(result)} />)
  } else if (name === 'subagent' || name === 'subagent_fork' || name === 'spawn_teammate') {
    const agent = stringArg(args, 'name')
    const description = stringArg(args, 'description')
    if (agent) sections.push(<div key="agent" className="tgr-detail-text"><span className="tgr-detail-inline-label">{copy.name}</span>{agent}</div>)
    if (description) sections.push(<div key="description" className="tgr-detail-text"><span className="tgr-detail-inline-label">{copy.description}</span>{description}</div>)
    const prompt = stringArg(args, 'prompt')
    if (prompt) sections.push(<LineBlock key="prompt" copy={copy} label={copy.prompt} lines={linesOf(prompt)} />)
    if (result) sections.push(<LineBlock key="result" copy={copy} label={copy.result} lines={linesOf(result)} />)
  } else {
    sections.push(<GenericArgs key="args" block={block} copy={copy} />)
    if (result) sections.push(<LineBlock key="result" copy={copy} label={copy.result} lines={linesOf(result)} />)
  }

  return (
    <div className="tgr-detail">
      {error ? <div className="tgr-error-line">{error}</div> : null}
      {sections}
    </div>
  )
}

type DetailLine = string | { text: string; tone?: string }

function linesOf(text: string): string[] {
  return text === '' ? [] : text.split(/\r?\n/)
}

function normalizeLines(lines: readonly DetailLine[]): { text: string; tone?: string }[] {
  return lines.map(line => typeof line === 'string' ? { text: line } : line)
}

function LineBlock(props: { label: string; lines: readonly DetailLine[]; copy: TrajectoryCopy }) {
  const [all, setAll] = useState(false)
  const lines = normalizeLines(props.lines)
  const shown = all ? lines : lines.slice(0, 12)
  return (
    <section className="tgr-detail-section">
      <div className="tgr-detail-label">{props.label}</div>
      <div className="tgr-block">{shown.map((line, index) => (
        <div key={index} className={line.tone ? `tgr-line-${line.tone}` : undefined}>{line.text || ' '}</div>
      ))}</div>
      {lines.length > 12 ? (
        <button type="button" className="tgr-more" onClick={() => setAll(value => !value)}>
          {all ? props.copy.showLess : props.copy.showAll(lines.length)}
        </button>
      ) : null}
    </section>
  )
}

function PathLine(props: { path: string; copy: TrajectoryCopy; cwd?: string }) {
  if (!props.path) return null
  return <div className="tgr-detail-text"><span className="tgr-detail-inline-label">{props.copy.path}</span>{displayPath(props.path, props.cwd)}</div>
}

function Chips(props: { args: Record<string, unknown>; copy: TrajectoryCopy; cwd?: string }) {
  const chips = Object.entries(props.args).filter(([, value]) =>
    (typeof value === 'string' && value.length <= 120 && !value.includes('\n'))
    || typeof value === 'number'
    || typeof value === 'boolean')
  if (chips.length === 0) return null
  return (
    <div className="tgr-chips">
      {chips.map(([key, value]) => (
        <span key={key} className="tgr-chip">
          <span className="tgr-chip-key">{chipLabel(key, props.copy)}</span>
          {typeof value === 'string' && ['path', 'file_path', 'filePath', 'file'].includes(key) ? displayPath(value, props.cwd) : String(value)}
        </span>
      ))}
    </div>
  )
}

function chipLabel(key: string, copy: TrajectoryCopy): string {
  if (key === 'pattern' || key === 'glob') return copy.pattern
  if (['path', 'file_path', 'filePath', 'file'].includes(key)) return copy.path
  if (key === 'query') return copy.query
  if (key === 'url') return copy.url
  if (key === 'description') return copy.description
  if (key === 'name') return copy.name
  return key
}

function GenericArgs(props: { block: ToolBlock; copy: TrajectoryCopy }) {
  const args = argsRecord(props.block)
  if (!args) {
    const raw = argsRawOf(props.block)
    return raw ? <LineBlock copy={props.copy} label={props.copy.arguments} lines={linesOf(raw)} /> : null
  }
  const inline: [string, unknown][] = []
  const blocks: [string, string][] = []
  for (const [key, value] of Object.entries(args)) {
    if (typeof value === 'string') {
      if (!value.includes('\n') && value.length <= 100) inline.push([key, value])
      else blocks.push([key, value])
    } else if (typeof value === 'number' || typeof value === 'boolean') {
      inline.push([key, value])
    } else if (value !== undefined) {
      blocks.push([key, JSON.stringify(value, null, 2)])
    }
  }
  return (
    <section className="tgr-detail-section">
      <div className="tgr-detail-label">{props.copy.arguments}</div>
      {inline.length ? (
        <dl className="tgr-kv">
          {inline.map(([key, value]) => (
            <div key={key} className="tgr-kv-row"><dt>{key}</dt><dd>{String(value)}</dd></div>
          ))}
        </dl>
      ) : null}
      {blocks.map(([key, value]) => <LineBlock key={key} copy={props.copy} label={key} lines={linesOf(value)} />)}
    </section>
  )
}

function stringArg(args: Record<string, unknown> | undefined, key: string): string {
  const value = args?.[key]
  return typeof value === 'string' ? value : ''
}

function numberArg(args: Record<string, unknown> | undefined, key: string): number | undefined {
  const value = args?.[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

export function apply(ctx: Context): void {
  const logger = installClientPluginLogger(ctx, PLUGIN_NAME)
  const client = ctx as unknown as Client
  ctx.effect(() => {
    if (typeof document === 'undefined') return () => {}
    const style = document.createElement('style')
    style.setAttribute('data-plugin', PLUGIN_NAME)
    style.textContent = styles
    document.head.appendChild(style)
    return () => { style.remove() }
  }, 'tool-graph.styles')
  // Replaces client-ui-tool's ToolCallTree. Do not redeclare `tool.call.toolview`:
  // the shipped entry already owns that child slot, and a second declaration throws.
  // This entry also does not touch conversation.chat.flow or conversation.view.
  ctx.effect(() => client.slots.inject(TOOL_CALL_SLOT, () => client.slots.register({
    name: TOOL_CALL_SLOT,
    key: TOOL_CALL_KEY,
    priority: TOOL_CALL_PRIORITY,
  }, props => <ToolGraphNode {...props} locale={props.locale ?? client.locale} />)), 'tool-graph.node')
  logger.debug('slot.ready', 'Registered the tool-call trajectory renderer.')
}
