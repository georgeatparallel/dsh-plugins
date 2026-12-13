import type { Context } from '@deepseek-ai/cordis'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactElement } from 'react'
import { Button, MarkdownText, type MarkdownLabels } from '@deepseek-ai/dsh-client-ui-primitives'
import { officialUiCss } from '@klarkxy/dsh-plugin-kit/official-ui'
import { checkShownView, validateViewAnswer } from './core/index.js'
import { createClientPluginLogger, installClientPluginLogger } from '@klarkxy/dsh-plugin-kit/client-logger'
import { CANVAS_OWNER, PLUGIN_NAME, RPC_CHANNEL, VIEW_OWNER, WIDGET_OWNER, clampCanvasPreferredWidth, isRecord, type CanvasProbeDescriptor, type CanvasSurface, type PendingView, type RpcResult, type ShownView, type ViewNode, type ViewPresentation } from './contracts.ts'
import { sessionFileAddress, sessionFileOf } from './file-address.ts'
import { InlineCanvasPreview, InlineHtmlCard, notifyInlineCanvasResource, notifySessionInlineCanvases, readMountedCanvasSettlement, registerCanvasPreview, type CanvasFirstPaintReport, type CanvasScope, type ReadWorkspaceCanvasBytes, type SubscribeCanvasResource } from './canvas/index.ts'
import type { ToolViewProps, ToolArgsView, ReplyViewProps, ReplySnapshot } from './runtime.ts'
import { LegacyViewCard, WidgetCard, type Answer } from './widget.tsx'
import { DvuiRoot } from './ui.tsx'
import { readLegacyView, type LegacyViewSummary } from './legacy.ts'
import { themeStyles } from './theme-styles.ts'
import { viewStyles } from './styles.ts'
import { mathStyles } from './math-styles.ts'
import { richStyles } from './rich-styles.ts'
import { vendorCss } from './vendor-css.generated.ts'
import { checkedAnswer, replyAnswers, sameAnswers } from './answers.ts'
import { uiEn, uiZh } from './copy.ts'
import { createViewT } from './view-keys.ts'
import { createWorkspaceImageResolver, disposeWorkspaceImageResolvers, getWorkspaceImageReader, setWorkspaceImageReader } from './workspace-image.ts'
import { createViewStateStore, useLatestPending, useLiveSnapshot, useViewPending, useViewProgress, useViewStatus, useViewT, useViewValues } from './client-state.ts'
import { answerText } from './answer-text.ts'
import { fillComposerDraft, type ComposerActions, type FillDraft, type InputSnapshot } from './draft.ts'
import { ComposerDraftChoice, useComposerDraftFill } from './draft-fill.tsx'
import { SELECTION_INTERACTION_ID, SelectionPopover, admitsSelection, type SelectionGesture } from './selection-popover.tsx'
import { DeepViewFence, type DeepViewFenceProps } from './fence.tsx'
import { DeepViewHtmlFence } from './html-fence.tsx'
import { DEEP_VIEW_FENCE_LANGUAGES, DEEP_VIEW_HTML_FENCE_LANGUAGES } from './parser.ts'
import { compileDeepUiLang } from './lang/index.ts'

export const name = 'dsh-deep-view-client'
export const inject = ['slots', 'connection', 'locale'] as const
export const LOCALE = 'deep-view'

export { uiEn, uiZh } from './copy.ts'
type UiKey = keyof typeof uiZh
export type UiT = (key: UiKey, params?: Record<string, unknown>) => string
export const viewT = (t: UiT): ((key: string, params?: Record<string, unknown>) => string) =>
  createViewT(t as (key: string, params?: Record<string, unknown>) => string, false)

// WidgetCard's Markdown prop is runtime-neutral (labels: unknown); adapt the
// official component once here instead of weakening the widget contract.
function ViewMarkdown(props: Parameters<typeof MarkdownText>[0]) {
  return <MarkdownText {...props} />
}
export function useMarkdownLabels(t: UiT): MarkdownLabels {
  return useMemo(() => ({ code: { copyLabel: t('copy'), copiedLabel: t('copied'), toolbarLabels: { codeLabel: t('code'), wrapLabel: t('wrap'), unwrapLabel: t('unwrap') } }, footnotes: t('footnotes') }), [t])
}

// 'tool.call.toolview' owner contract (dsh-client-ui-tool 0.2.2 slots.d.ts):
// phase 'preparing'|'start' carry a call block whose args is a lazy
// PartialArguments view; 'result' carries a ToolResultNode whose `meta` is the
// persisted output.presentationMeta and whose args may be empty when the call
// left the loaded window.
function isArgsView(value: unknown): value is ToolArgsView {
  return isRecord(value) && typeof value.text === 'function' && typeof value.value === 'function'
}
function argField(args: ToolArgsView | undefined, key: string): unknown {
  if (!isArgsView(args)) return undefined
  const value = args.value(key)
  return value !== undefined ? value : args.text(key)
}
export function readToolCall(props: Pick<ToolViewProps, 'phase' | 'block'>): { presentation?: ViewPresentation; legacy?: LegacyViewSummary; title: unknown; view: unknown; viewReady: boolean; phase: string; isError: boolean; invalid?: string } {
  const block = props.block
  const phase = props.phase ?? (block.kind === 'tool-result' ? 'result' : 'start')
  const isError = phase === 'result' && block.isError === true
  const meta = phase === 'result' || block.kind === 'tool-result' ? block.meta : undefined
  if (isRecord(meta) && meta.owner === VIEW_OWNER) {
    const shown = checkShownView(meta.title, meta.view) as ShownView | { error: string }
    if ('error' in shown) {
      const legacy = isError ? null : readLegacyView(meta.title, meta.view)
      return { title: meta.title, view: meta.view, viewReady: true, phase, isError: !legacy, ...(legacy ? { legacy } : {}) }
    }
    const persistedAnswer = isRecord(meta.answer) && typeof meta.answer.id === 'string' && typeof meta.answer.action === 'string' && isRecord(meta.answer.values)
      ? {
          id: meta.answer.id,
          action: meta.answer.action,
          values: meta.answer.values,
          ...(typeof meta.answer.revision === 'number' ? { revision: meta.answer.revision } : {}),
        }
      : undefined
    return {
      presentation: {
        owner: VIEW_OWNER,
        ...shown,
        ...(typeof meta.viewId === 'string' ? { viewId: meta.viewId } : {}),
        awaitReply: meta.awaitReply === true,
        ...(typeof meta.revision === 'number' && Number.isSafeInteger(meta.revision) && meta.revision > 0 ? { revision: meta.revision } : {}),
        ...(meta.blocking === true ? { blocking: true } : {}),
        ...(persistedAnswer ? { answer: persistedAnswer } : {}),
      },
      title: meta.title,
      view: meta.view,
      viewReady: true,
      phase,
      isError,
    }
  }
  const args = block.args
  const title = argField(args, 'title')
  const viewReady = phase !== 'preparing' || isArgsView(args) && args.complete('view')
  const view = viewReady ? argField(args, 'view') : undefined
  // A settled result's card is its presentation meta, and a show_view view_id
  // string is a patch the host merges into the current card; neither is compiled
  // from args. ask_view has no view_id and always compiles its view whole.
  const patch = block.name !== 'ask_view' && argField(args, 'view_id') !== undefined
  if (typeof view !== 'string' || phase === 'result' || patch) return { title, view, viewReady, phase, isError }
  // A Deep View Lang string compiles here the way the host's ask_view/show_view
  // do; a blocking ask_view only returns once this card has been answered.
  const compiled = compileDeepUiLang(view, true)
  if (compiled.state !== 'complete') {
    return { title, view, viewReady, phase, isError, invalid: compiled.state === 'invalid' ? compiled.error : 'Deep View Lang did not compile to a complete card' }
  }
  return { title: title === undefined || title === null ? compiled.shown.title : title, view: compiled.shown.view, viewReady, phase, isError }
}
type ViewStore = ReturnType<typeof createViewStateStore>
type SharedViewProps = ToolViewProps & {
  restoredAnswer?: Answer
  call(endpoint: string, payload: unknown): Promise<unknown>
  store: ViewStore
  surface?: 'inline' | 'dock' | 'history' | 'standalone'
  /** Display views keep the first message position and read the latest snapshot. */
  liveSnapshot?: boolean
  fillDraft?: FillDraft
}
export function ToolCallView(props: SharedViewProps) {
  const t = useViewT(props.store, props.t) as UiT
  const labels = useMarkdownLabels(t)
  const read = useMemo(() => readToolCall(props), [props.block, props.phase])
  const resolveImage = useMemo(() => createWorkspaceImageResolver(getWorkspaceImageReader, props.sessionId), [props.sessionId])
  useEffect(() => () => resolveImage.dispose(), [resolveImage])
  const requestedId = read.presentation?.viewId ?? (typeof argField(props.block.args, 'view_id') === 'string' ? argField(props.block.args, 'view_id') as string : props.callId)
  const live = useLiveSnapshot(props.store, props.sessionId, requestedId)
  const shown = useMemo(() => {
    if (props.liveSnapshot && live) return { ...live, awaitReply: live.interactive }
    if (read.presentation) return read.presentation
    if (!read.viewReady || read.phase === 'preparing') return undefined
    const checked = checkShownView(read.title, read.view) as ShownView | { error: string }
    return 'error' in checked ? undefined : { ...checked, awaitReply: checked.interactive }
  }, [read.presentation, read.viewReady, read.phase, read.title, read.view, live, props.liveSnapshot])
  const snapshotId = live?.id ?? requestedId
  const sharedValues = useViewValues(props.store, props.sessionId, snapshotId)
  const onValuesChange = useCallback((values: Record<string, unknown>) => props.store.setValues(props.sessionId, snapshotId, values), [props.store, props.sessionId, snapshotId])
  useEffect(() => {
    if (!shown || shown.revision === undefined) return
    props.store.setSnapshot({ id: snapshotId, sessionId: props.sessionId, title: shown.title, view: shown.view,
      interactive: shown.interactive, revision: shown.revision,
      callId: props.callId, originCallId: props.callId })
  }, [shown, snapshotId, props.store, props.sessionId, props.callId])
  const pending = useViewPending(props.store, props.sessionId, props.callId)
  const status = useViewStatus(props.store, props.callId)
  const [localAnswer, setAnswer] = useState<Answer | null>(null)
  const [draftChoice, setDraftChoice] = useState<{ action: string; values: Record<string, unknown> } | null>(null)
  const answerCandidate = props.restoredAnswer ?? read.presentation?.answer
  const restored = useMemo(() => shown
    ? checkedAnswer(answerCandidate, read.presentation?.viewId, shown.view, shown.revision) : null,
  [answerCandidate, read.presentation?.viewId, shown])
  const answer = restored ?? localAnswer
  const sequence = useRef(0)
  const callId = props.callId
  // Blocking ask_view stays in phase 'start' until answered, so also poll pending
  // when shown.awaitReply is already known from the validated call arguments.
  const expectsPending = read.presentation ? read.presentation.awaitReply === true : shown?.awaitReply === true
  useEffect(() => {
    const seq = ++sequence.current
    if (restored || !expectsPending || !callId) {
      props.store.clearPending(props.sessionId, callId)
      return
    }
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    let attempts = 0
    const check = () => {
      void props.call('pending', { sessionId: props.sessionId, callId }).then(result => {
        if (sequence.current !== seq) return
        const envelope = result as RpcResult<PendingView | null> | undefined
        if (envelope?.ok) {
          if (envelope.value && (!envelope.value.callId || envelope.value.callId === callId)) {
            props.store.setPending(envelope.value)
          } else if (!read.presentation && read.phase === 'start' && attempts < 5) {
            attempts += 1
            retryTimer = setTimeout(check, 100)
          } else {
            props.store.clearPending(props.sessionId, callId)
          }
        }
      }).catch(() => {})
    }
    check()
    return () => {
      sequence.current += 1
      if (retryTimer !== undefined) clearTimeout(retryTimer)
    }
  // Keep object identities out of the deps: every pending RPC returns a fresh
  // record, so depending on read.presentation re-runs this effect in an
  // endless publish/render loop. Primitives capture the same semantic change.
  }, [props.call, props.sessionId, callId, expectsPending, read.presentation?.viewId, read.phase, restored, props.store])
  // Keep one editable owner. The inline occurrence is the durable home after
  // the turn; the composer dock only borrows it while work is still running.
  const standalone = props.surface === 'standalone' || props.surface === undefined
  const running = props.useSession?.(snapshot => snapshot.running) ?? false
  const editable = standalone || props.surface === 'dock' || (props.surface === 'history' && !running)
  const canAnswer = shown?.awaitReply === true && pending !== undefined && answer === null && status?.state !== 'filled' && editable
  const submit = useCallback((action: string, values: Record<string, unknown>) => {
    if (!pending || !canAnswer || status?.state === 'sending') return
    props.store.setStatus(callId, { state: 'sending', text: t('sending'), copyKey: 'sending' })
    void props.call('reply', { sessionId: props.sessionId, viewId: pending.id, revision: pending.revision, action, values }).then(result => {
      const envelope = result as RpcResult | undefined
      if (envelope?.ok) {
        setAnswer({ id: pending.id, action, values, revision: pending.revision })
        props.store.clearPending(props.sessionId, callId)
        props.store.setStatus(callId, undefined)
      } else {
        createClientPluginLogger(PLUGIN_NAME).warn('reply.rejected', 'Deep View reply was rejected by host.', undefined, {
          sessionId: props.sessionId, viewId: pending.id, code: envelope && !envelope.ok ? envelope.error.code : null,
        })
        props.store.setStatus(callId, { state: 'failed', text: envelope && !envelope.ok && envelope.error.code === 'stale' ? t('expired') : t('answerFailed'), copyKey: envelope && !envelope.ok && envelope.error.code === 'stale' ? 'expired' : 'answerFailed' })
        if (envelope && !envelope.ok && envelope.error.code === 'stale') props.store.clearPending(props.sessionId, callId)
      }
    }).catch(error => {
      createClientPluginLogger(PLUGIN_NAME).error('reply.transport-error', 'Deep View reply RPC failed.', error, {
        sessionId: props.sessionId, viewId: pending.id,
      })
      props.store.setStatus(callId, { state: 'failed', text: t('answerFailed'), copyKey: 'answerFailed' })
    })
  }, [props.call, props.sessionId, pending, canAnswer, status?.state, props.store, callId, t])
  const input = props.useInput?.(value => value) ?? { draft: '', phase: 'plain' as const }
  // Element-level follow-ups share the sandbox SDK's draft state machine.
  const askFill = useComposerDraftFill(input, props.inputActions)
  const [askStatus, setAskStatus] = useState<'filled' | 'fillFailed' | undefined>()
  const ask = useCallback((text: string) => {
    if (props.fillDraft) {
      void props.fillDraft({ sessionId: props.sessionId, text, viewId: snapshotId })
        .then(result => { setAskStatus(result === 'filled' ? 'filled' : 'fillFailed') })
        .catch(() => { setAskStatus('fillFailed') })
      return
    }
    const outcome = askFill.request(text)
    setAskStatus(outcome === 'filled' ? 'filled' : outcome === 'rejected' ? 'fillFailed' : undefined)
  }, [props.fillDraft, props.sessionId, snapshotId, askFill])
  const settleAsk = (replace: boolean) => { setAskStatus(askFill.resolve(replace) ? 'filled' : 'fillFailed') }
  const fill = useCallback(async (action: string, values: Record<string, unknown>, replace = false) => {
    if (!pending || !canAnswer || status?.state === 'filling') return
    const checked = validateViewAnswer(pending.view, action, values)
    if (checked.error !== undefined) {
      props.store.setStatus(callId, { state: 'failed', text: String(checked.error) })
      return
    }
    const text = answerText(pending, action, checked)
    props.store.setStatus(callId, { state: 'filling', text: t('filling'), copyKey: 'filling' })
    let accepted = false
    try {
      accepted = props.fillDraft
        ? await props.fillDraft({ sessionId: props.sessionId, text, viewId: pending.id }) === 'filled'
        : fillComposerDraft(input, props.inputActions, text, replace)
    } catch { accepted = false }
    setDraftChoice(null)
    props.store.setStatus(callId, accepted
      ? { state: 'filled', text: t('filled'), copyKey: 'filled' }
      : { state: 'failed', text: t('fillFailed'), copyKey: 'fillFailed' })
  }, [pending, canAnswer, status?.state, props.store, props.fillDraft, props.inputActions, props.sessionId, callId, input, t])
  const dismiss = useCallback(() => {
    if (!pending || !canAnswer) return
    props.store.clearPending(props.sessionId, callId)
    void props.call('dismiss', { sessionId: props.sessionId, viewId: pending.id }).catch(error => {
      createClientPluginLogger(PLUGIN_NAME).warn('dismiss.failed', 'Deep View dismiss RPC failed.', error, { sessionId: props.sessionId, viewId: pending.id })
      props.store.setStatus(callId, { state: 'failed', text: t('dismissFailed'), copyKey: 'dismissFailed' })
    })
  }, [pending, canAnswer, props.store, props.sessionId, callId, props.call, t])
  const legacy = useMemo(() => {
    if (read.legacy) return read.legacy
    if (shown || !read.viewReady || read.phase === 'preparing') return null
    return readLegacyView(read.title, read.view)
  }, [read.legacy, shown, read.viewReady, read.phase, read.title, read.view])
  if (read.phase === 'preparing') return <DvuiRoot className="dvui-tool-loading" role="status">{t('preparing')}</DvuiRoot>
  if (!read.isError && !shown && legacy) {
    return <DvuiRoot><LegacyViewCard legacy={legacy} t={viewT(t)} /></DvuiRoot>
  }
  if (read.isError || !shown) {
    if (read.phase !== 'result' && !read.isError && read.invalid === undefined) return <DvuiRoot className="dvui-tool-loading" role="status">{t('preparing')}</DvuiRoot>
    return <DvuiRoot className="dvui-tool-error" role="status">{t(read.isError ? 'error' : 'invalid')}</DvuiRoot>
  }
  const busy = status?.state === 'sending' || status?.state === 'filling'
  const inactive = shown.awaitReply && (!canAnswer || !editable)
  return <DvuiRoot>
    <WidgetCard title={shown.title} view={shown.view} ButtonComponent={Button}
      onSubmit={canAnswer ? submit : undefined}
      onFillDraft={canAnswer && !pending?.blocking && (props.fillDraft || props.inputActions) ? (action, values) => {
        if (!props.fillDraft && input.draft.trim() !== '') setDraftChoice({ action, values })
        else void fill(action, values)
      } : undefined}
      onAsk={props.inputActions || props.fillDraft ? ask : undefined}
      onDismiss={canAnswer ? dismiss : undefined} busy={busy}
      settled={answer !== null || inactive} answer={answer} t={viewT(t)} labels={labels} Markdown={ViewMarkdown}
      localOnly={answer === null && shown.interactive && !canAnswer}
      localNote={pending && !editable && running ? t('waitingDock') : undefined}
      values={sharedValues} onValuesChange={onValuesChange} resolveImage={resolveImage}
      actions={{ copyMarkdown: true }} />
    {status ? <p className={status.state === 'failed' ? 'dvui-tool-error' : 'dvui-status'} role={status.state === 'failed' ? 'alert' : 'status'}>{status.copyKey ? t(status.copyKey) : status.text}</p> : null}
    {askStatus ? <p className={askStatus === 'filled' ? 'dvui-status' : 'dvui-tool-error'} role={askStatus === 'filled' ? 'status' : 'alert'}>{t(askStatus)}</p> : null}
    {askFill.pending !== undefined ? <ComposerDraftChoice t={t as (key: string, params?: Record<string, unknown>) => string} onReplace={() => { settleAsk(true) }} onAppend={() => { settleAsk(false) }} onCancel={() => { askFill.cancel(); setAskStatus(undefined) }} /> : null}
    {draftChoice ? <div className="dvui-draft-choice" role="group" aria-label={t('draftConflict')}>
      <p>{t('draftConflict')}</p><div className="dvui-actions">
        <Button variant="primary" onClick={() => void fill(draftChoice.action, draftChoice.values, true)}>{t('replaceDraft')}</Button>
        <Button onClick={() => void fill(draftChoice.action, draftChoice.values)}>{t('appendDraft')}</Button>
        <Button onClick={() => setDraftChoice(null)}>{t('cancel')}</Button>
      </div>
    </div> : null}
  </DvuiRoot>
}

export function isActivityView(view: ViewNode): boolean {
  return view.type === 'progress' || view.type === 'steps' || (view.children ?? []).some(isActivityView)
}

export function ActivityDock(props: ToolViewProps & { call(endpoint: string, payload: unknown): Promise<unknown>; store: ViewStore }) {
  const pending = useLatestPending(props.store, props.sessionId)
  const progress = useViewProgress(props.store, props.sessionId)
  const running = props.useSession?.(snapshot => snapshot.running) ?? true
  const latestMessage = props.useChat?.(snapshot => snapshot.order.at(-1))
  const status = useViewStatus(props.store, pending?.callId ?? '')
  const t = useViewT(props.store, props.t) as UiT
  const labels = useMarkdownLabels(t)
  const resolveImage = useMemo(() => createWorkspaceImageResolver(getWorkspaceImageReader, props.sessionId), [props.sessionId])
  useEffect(() => () => resolveImage.dispose(), [resolveImage])
  const pendingBlock = useMemo(() => pending ? { callId: pending.callId!, kind: 'tool-result' as const,
    meta: { owner: VIEW_OWNER, viewId: pending.id, title: pending.title, view: pending.view, interactive: true, awaitReply: true, revision: pending.revision, ...(pending.blocking ? { blocking: true } : {}) } } : undefined, [pending])
  useEffect(() => { if (!running) props.store.clearProgress(props.sessionId) }, [running, props.store, props.sessionId])
  useEffect(() => {
    if (!pending?.callId || latestMessage === undefined) return
    let current = true
    void props.call('pending', { sessionId: props.sessionId, callId: pending.callId }).then(result => {
      if (!current) return
      const envelope = result as RpcResult<PendingView | null> | undefined
      if (envelope?.ok && !envelope.value) props.store.clearPending(props.sessionId, pending.callId!)
    }).catch(() => {})
    return () => { current = false }
  }, [latestMessage, pending?.callId, props.call, props.sessionId, props.store])
  const defer = useCallback(() => {
    if (!pending || !pending.blocking) return
    void props.call('defer', { sessionId: props.sessionId, viewId: pending.id }).then(result => {
      const envelope = result as RpcResult<{ deferred?: boolean; value?: PendingView }> | undefined
      if (envelope?.ok) {
        props.store.setPending(envelope.value?.value ?? { ...pending, blocking: false })
      } else if (pending.callId) {
        props.store.setStatus(pending.callId, { state: 'failed', text: t('deferFailed'), copyKey: 'deferFailed' })
      }
    }).catch(() => {
      if (pending.callId) props.store.setStatus(pending.callId, { state: 'failed', text: t('deferFailed'), copyKey: 'deferFailed' })
    })
  }, [pending, props.call, props.sessionId, props.store, t])
  if (running && pending && status?.state !== 'filled') {
    return <DvuiRoot className="dvui-dock">
      <ToolCallView {...props} key={pending.id} callId={pending.callId!} phase="result"
        block={pendingBlock!}
        store={props.store} surface="dock" />
      {pending.blocking ? <div className="dvui-dock-bar">
        <span>{t('waitingAnswer')}</span>
        <Button size="sm" variant="ghost" onClick={defer}>{t('continueFirst')}</Button>
      </div> : null}
    </DvuiRoot>
  }
  if (running && progress) return <DvuiRoot className="dvui-dock dvui-activity"><WidgetCard key={progress.callId} title={progress.title} view={progress.view} ButtonComponent={Button} t={viewT(t)} labels={labels} Markdown={ViewMarkdown} resolveImage={resolveImage} /></DvuiRoot>
  return null
}


/** Collect only this turn's successfully persisted cards, including PTC children.
 * The turn index also covers hidden process rows; no all-history scan or DOM
 * relocation is needed. Result metadata works even when arguments were evicted.
 */
export function replyCards(snapshot: ReplySnapshot, turn: number): ToolViewProps['block'][] {
  const cards: ToolViewProps['block'][] = []
  const seen = new Set<string>()
  const visit = (block: ToolViewProps['block']) => {
    if (block.kind === 'tool-result' && !block.isError && !seen.has(block.callId)
      && isRecord(block.meta) && block.meta.owner === VIEW_OWNER) {
      const read = readToolCall({ phase: 'result', block })
      if (read.presentation && !read.isError) { seen.add(block.callId); cards.push(block) }
    }
    for (const child of block.subCalls ?? []) visit(child)
  }
  for (const key of snapshot.locations.getTurn(turn)) {
    const node = snapshot.nodes.get(key)
    if (node?.kind === 'tool-call' && node.data?.root) visit(node.data.root)
  }
  return cards
}

const sameCards = (left: ToolViewProps['block'][], right: ToolViewProps['block'][]) =>
  left.length === right.length && left.every((block, index) => block === right[index])

/** Native turn surface: answers and revised final snapshots settle at the tail;
 * initial display views stay at their tool position while work is running. */
export function ReplyView(props: ReplyViewProps & { store: ViewStore }) {
  const cards = props.useChat(snapshot => {
    const latest = new Map<string, ToolViewProps['block']>()
    for (const block of replyCards(snapshot, props.turn.turn)) {
      const read = readToolCall({ phase: 'result', block })
      const presentation = read.presentation
      if (!presentation || presentation.awaitReply !== true && (presentation.revision ?? 1) <= 1) continue
      const id = presentation.viewId ?? block.callId
      const previous = latest.get(id)
      if (!previous || (readToolCall({ phase: 'result', block: previous }).presentation?.revision ?? 1) < (presentation.revision ?? 1)) latest.set(id, block)
    }
    return [...latest.values()]
  }, sameCards)
  const answers = props.useChat(replyAnswers, sameAnswers)
  useEffect(() => {
    if (props.turn.status === 'closed') notifySessionInlineCanvases(props.sessionId)
  }, [props.sessionId, props.turn.turn, props.turn.status])
  if (props.turn.status !== 'closed' || cards.length === 0) return null
  return <DvuiRoot data-deep-view-reply>{cards.map(block =>
    <ToolCallView key={`${props.sessionId}:${block.callId}`} sessionId={props.sessionId} callId={block.callId}
      phase="result" block={block} t={props.t} call={props.call} store={props.store} surface="history"
      inputActions={props.inputActions} useInput={props.useInput} useSession={props.useSession} useChat={props.useChat}
      restoredAnswer={isRecord(block.meta) && typeof block.meta.viewId === 'string' ? answers.get(block.meta.viewId) : undefined} />)}</DvuiRoot>
}

/** While the turn is running the real card lives here; the tail owns settled history. */
export function ToolCallStatus(props: ToolViewProps & { store: ViewStore; call(endpoint: string, payload: unknown): Promise<unknown> }) {
  const t = useViewT(props.store, props.t)
  const read = useMemo(() => readToolCall(props), [props.block, props.phase])
  const running = props.useSession?.(snapshot => snapshot.running) ?? props.phase !== 'result'
  const progress = useViewProgress(props.store, props.sessionId)
  const shown = useMemo(() => {
    if (read.presentation) return read.presentation
    if (!read.viewReady || read.phase === 'preparing') return undefined
    const checked = checkShownView(read.title, read.view) as ShownView | { error: string }
    return 'error' in checked ? undefined : { ...checked, awaitReply: checked.interactive }
  }, [read.presentation, read.viewReady, read.phase, read.title, read.view])
  const legacy = useMemo(() => {
    if (read.legacy) return read.legacy
    if (shown || !read.viewReady || read.phase === 'preparing') return null
    return readLegacyView(read.title, read.view)
  }, [read.legacy, shown, read.viewReady, read.phase, read.title, read.view])
  const live = useLiveSnapshot(props.store, props.sessionId, read.presentation?.viewId)
  // A superseded result still owns its canonical snapshot. Commit it here even
  // though only the first tool position renders the live display.
  useEffect(() => {
    const snapshot = read.presentation
    if (!snapshot?.viewId || snapshot.revision === undefined) return
    props.store.setSnapshot({ id: snapshot.viewId, sessionId: props.sessionId, title: snapshot.title,
      view: snapshot.view, interactive: snapshot.interactive, revision: snapshot.revision,
      callId: props.callId, originCallId: props.callId })
  }, [read.presentation, props.store, props.sessionId, props.callId])
  useEffect(() => {
    if (!running || !shown || shown.awaitReply || !isActivityView(shown.view)) {
      props.store.clearProgress(props.sessionId)
      return
    }
    props.store.setProgress(props.sessionId, { callId: props.callId, title: shown.title, view: shown.view })
    return () => {
      if (props.store.progress(props.sessionId)?.callId === props.callId) props.store.clearProgress(props.sessionId)
    }
  }, [running, shown, props.store, props.sessionId, props.callId])
  const superseded = live !== undefined && live.originCallId !== props.callId && live.id === read.presentation?.viewId
  const tailOwned = !running && shown?.awaitReply === false && (live?.revision ?? shown?.revision ?? 1) > 1
  if (read.phase !== 'preparing' && !read.isError && !shown && legacy) {
    return <DvuiRoot><LegacyViewCard legacy={legacy} t={viewT(t as UiT)} /></DvuiRoot>
  }
  if (read.phase !== 'preparing' && !read.isError && shown && !superseded && !tailOwned
    // An answer card always mounts ToolCallView, which hands its pending question to the dock.
    && (!running || shown.awaitReply || (!isActivityView(shown.view) && progress?.callId !== props.callId))
    && (running || !shown.awaitReply)) {
    return <ToolCallView {...props} surface="inline" liveSnapshot={live?.originCallId === props.callId} />
  }
  return <DvuiRoot className="dvui-tool-loading" role="status">{t(read.isError ? 'error'
    : (read.phase === 'result' && !read.presentation) || (read.phase === 'start' && read.invalid !== undefined) ? 'invalid'
    : read.phase === 'result' ? 'prepared' : 'preparing')}</DvuiRoot>
}

/** Client service name other plugins read to draw show_view cards in their own surfaces. */
export const CARDS_SERVICE = 'dshDeepView'

export type CardProps = {
  sessionId: string
  callId: string
  /** The committed result's presentation metadata, when the call has finished. */
  presentation?: unknown
  /** Raw call arguments while the result is pending. */
  title?: unknown
  view?: unknown
  failed?: boolean
  /** The human's committed answer, restored from history. */
  answer?: Answer
  inputActions?: ComposerActions
  useInput?<T>(selector: (snapshot: InputSnapshot) => T, equal?: (left: T, right: T) => boolean): T
  /** Optional adapter for plugin-owned chat panels. It never sends the draft. */
  fillDraft?: FillDraft
}
export type DeepViewCards = { Card(props: CardProps): ReactElement; readonly store: ViewStore }

function staticArgs(values: Record<string, unknown>): ToolArgsView {
  return {
    has: key => values[key] !== undefined,
    complete: key => values[key] !== undefined,
    text: key => typeof values[key] === 'string' ? values[key] as string : undefined,
    value: key => values[key],
  }
}

/** One show_view card for a plugin-drawn chat: same card, same answer channel as the host chat. */
export function createCards(call: (endpoint: string, payload: unknown) => Promise<unknown>, locale: { getSnapshot?(): { active?: string }; subscribe?(listener: () => void): () => void } | undefined): DeepViewCards {
  const subscribe = (listener: () => void) => locale?.subscribe?.(listener) ?? (() => {})
  const active = () => locale?.getSnapshot?.().active ?? 'en'
  const store = createViewStateStore(locale)
  function Card(props: CardProps) {
    const language = useSyncExternalStore(subscribe, active)
    const t = useMemo<UiT>(() => {
      const table: Record<string, string> = language.toLowerCase().startsWith('zh') ? uiZh : uiEn
      return (key, params) => (table[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(params?.[name] ?? `{${name}}`))
    }, [language])
    const block = useMemo(() => props.presentation !== undefined
      ? { callId: props.callId, kind: 'tool-result' as const, meta: props.presentation, isError: false }
      : props.failed
        ? { callId: props.callId, kind: 'tool-result' as const, isError: true }
        : { callId: props.callId, args: staticArgs({ title: props.title, view: props.view }) },
    [props.callId, props.presentation, props.failed, props.title, props.view])
    const phase = props.presentation !== undefined || props.failed ? 'result' : 'start'
    return <ToolCallView sessionId={props.sessionId} callId={props.callId} phase={phase} block={block} t={t as ToolViewProps['t']} call={call} store={store} surface="standalone"
      inputActions={props.inputActions} useInput={props.useInput} fillDraft={props.fillDraft} {...props.answer ? { restoredAnswer: props.answer } : {}} />
  }
  return { Card, store }
}

export function DeepViewFenceSlot(props: DeepViewFenceProps) {
  return <DvuiRoot data-deep-view-inline><DeepViewFence {...props} /></DvuiRoot>
}

export function DeepViewHtmlFenceSlot(props: DeepViewFenceProps) {
  return <DvuiRoot data-deep-view-inline-html-fence><DeepViewHtmlFence {...props} /></DvuiRoot>
}

/**
 * Read a `show_widget` call. A tool argument cannot be drawn before its result
 * arrives, so only the settled result's persisted metadata carries the HTML.
 */
export function readWidgetCall(props: Pick<ToolViewProps, 'phase' | 'block'>): {
  html?: string
  title?: string
  failure?: string
  /** A settled result that carries no card and was marked as an error. */
  failed: boolean
  shown: boolean
  phase: string
} {
  const phase = props.phase ?? (props.block.kind === 'tool-result' ? 'result' : 'start')
  const meta = phase === 'result' || props.block.kind === 'tool-result' ? props.block.meta : undefined
  if (isRecord(meta) && meta.owner === WIDGET_OWNER && typeof meta.html === 'string' && meta.html !== '') {
    return {
      shown: true, phase, html: meta.html, failed: false,
      title: typeof meta.title === 'string' ? meta.title : undefined,
    }
  }
  const failure = phase === 'result'
    ? props.block.content?.map(item => isRecord(item) && item.type === 'text' && typeof item.text === 'string' ? item.text : '').filter(Boolean).join('\n') || props.block.error?.reason
    : undefined
  // A settled result without a card is a failure, even when the host set only
  // `isError` and no text: it must never read as a card still being composed.
  return { shown: false, phase, failed: phase === 'result' && props.block.isError === true, ...(failure ? { failure } : {}) }
}

/** Historical `show_widget` card kept read-only for past transcripts. */
export function WidgetToolCall(props: ToolViewProps) {
  const t = props.t
  const read = useMemo(() => readWidgetCall(props), [props.block, props.phase])
  const failure = read.failure ?? (read.failed ? t('error') : undefined)
  if (read.phase === 'preparing' || (!read.shown && failure === undefined)) {
    return <DvuiRoot className="dvui-tool-loading" role="status">{t('preparing')}</DvuiRoot>
  }
  return <DvuiRoot>
    <div className="dvui-canvas-card" data-canvas-surface="inline">
      <div className="dvui-canvas-card-head">
        <span className="dvui-canvas-card-title">{read.title ?? t('canvasFrame')}</span>
      </div>
      {failure ? <p className="dvui-tool-error" role="alert">{failure}</p> : null}
      {read.shown && read.html !== undefined ? <InlineHtmlCard
        html={read.html}
        streaming={false}
        t={t}
        {...(props.inputActions !== undefined ? { inputActions: props.inputActions } : {})}
        {...(props.useInput !== undefined ? { useInput: props.useInput } : {})}
      /> : null}
    </div>
  </DvuiRoot>
}

/** Read a show_canvas call: persisted meta on a settled result, live args otherwise. */
export function readCanvasCall(props: Pick<ToolViewProps, 'phase' | 'block'>): {
  path?: string
  title?: string
  address?: string
  surface: CanvasSurface
  preferredWidth?: number
  failure?: string
  shown: boolean
  phase: string
} {
  const phase = props.phase ?? (props.block.kind === 'tool-result' ? 'result' : 'start')
  const meta = phase === 'result' || props.block.kind === 'tool-result' ? props.block.meta : undefined
  if (isRecord(meta) && meta.owner === CANVAS_OWNER && typeof meta.address === 'string') {
    const preferredWidth = clampCanvasPreferredWidth(meta.preferredWidth)
    return {
      shown: true, phase, address: meta.address,
      surface: meta.surface === 'inline' ? 'inline' : 'sidebar',
      path: typeof meta.path === 'string' ? meta.path : undefined,
      title: typeof meta.title === 'string' ? meta.title : undefined,
      ...(preferredWidth !== undefined ? { preferredWidth } : {}),
    }
  }
  const path = argField(props.block.args, 'path')
  const title = argField(props.block.args, 'title')
  const rawSurface = argField(props.block.args, 'surface')
  const preferredWidth = clampCanvasPreferredWidth(argField(props.block.args, 'preferred_width'))
  const failure = phase === 'result'
    ? props.block.content?.map(item => isRecord(item) && item.type === 'text' && typeof item.text === 'string' ? item.text : '').filter(Boolean).join('\n') || props.block.error?.reason
    : undefined
  return {
    shown: false, phase,
    surface: rawSurface === 'inline' ? 'inline' : 'sidebar',
    path: typeof path === 'string' ? path : undefined,
    title: typeof title === 'string' ? title : undefined,
    ...(preferredWidth !== undefined ? { preferredWidth } : {}),
    ...(failure ? { failure } : {}),
  }
}

/** Bounded FIFO set of call ids whose live result already consumed its one-shot auto-open eligibility. */
export const openedCanvasCalls = new Set<string>()
const MAX_OPENED_CANVAS_CALLS = 512
function rememberOpenedCanvasCall(callId: string): void {
  openedCanvasCalls.delete(callId)
  openedCanvasCalls.add(callId)
  while (openedCanvasCalls.size > MAX_OPENED_CANVAS_CALLS) {
    const oldest = openedCanvasCalls.values().next().value
    if (oldest === undefined) break
    openedCanvasCalls.delete(oldest)
  }
}

/** The developer-tools preference the canvas renderer follows, structurally. */
export type DeveloperToolsEnabled = {
  getSnapshot(): boolean
  subscribe(listener: () => void): () => void
  setValue?(value: boolean): void
  set?(value: boolean): void
}

export type CanvasRuntimeSnapshot = {
  readonly sidebarRight?: { openResource(address: string, options?: { preferNewPane?: boolean }): void; openTab?(kind: string, options?: Record<string, unknown>): void }
  readonly developerTools?: DeveloperToolsEnabled
  readonly readCanvasBytes?: ReadWorkspaceCanvasBytes
  readonly subscribeResource?: SubscribeCanvasResource
  readonly hasWorkspaceFiles: boolean
  readonly previewMounted: boolean
}

export type CanvasRuntimeStore = {
  getSnapshot(): CanvasRuntimeSnapshot
  subscribe(listener: () => void): () => void
  update(patch: Partial<CanvasRuntimeSnapshot>): void
}

export function createCanvasRuntimeStore(initial?: Partial<CanvasRuntimeSnapshot>): CanvasRuntimeStore {
  let state: CanvasRuntimeSnapshot = {
    hasWorkspaceFiles: false,
    previewMounted: false,
    ...initial,
  }
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => state,
    subscribe: listener => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    update(patch) {
      const next: CanvasRuntimeSnapshot = { ...state, ...patch }
      if (
        next.sidebarRight === state.sidebarRight
        && next.developerTools === state.developerTools
        && next.readCanvasBytes === state.readCanvasBytes
        && next.subscribeResource === state.subscribeResource
        && next.hasWorkspaceFiles === state.hasWorkspaceFiles
        && next.previewMounted === state.previewMounted
      ) return
      state = next
      for (const listener of [...listeners]) listener()
    },
  }
}

const EMPTY_RUNTIME_SNAPSHOT: CanvasRuntimeSnapshot = { hasWorkspaceFiles: false, previewMounted: false }
const NOOP_SUBSCRIBE = () => () => {}

export type CanvasToolViewProps = ToolViewProps & {
  /** Present only while the sidebar service is injected; hides the open affordance. */
  openCanvas?: (address: string) => void
  /** Reactive handle to the host's "Show coding view" switch when available. */
  developerTools?: DeveloperToolsEnabled
  /** Workspace byte reader used when rendering inline sandboxed cards in the chat stream. */
  readCanvasBytes?: ReadWorkspaceCanvasBytes
  /** Optional resource change subscription hook for auto-refreshing inline cards after edits. */
  subscribeResource?: SubscribeCanvasResource
  /** First-paint health callback shared with the sidebar renderer. */
  reportFirstPaint?: (address: string, report: CanvasFirstPaintReport) => void
  /** Reactive runtime store coordinating delayed service injection and renderer readiness. */
  runtime?: CanvasRuntimeStore
  /** Optional RPC bridge used to open and probe a live canvas call before settlement. */
  call?: (endpoint: string, payload: unknown) => Promise<unknown>
}

export function CanvasToolCall(props: CanvasToolViewProps) {
  const t = props.t
  const read = useMemo(() => readCanvasCall(props), [props.block, props.phase])
  const path = read.path
  const title = read.title
  const isInlineSurface = read.surface === 'inline'
  const [probeReadyAddress, setProbeReadyAddress] = useState<string | undefined>()
  const [inlineOpen, setInlineOpen] = useState<boolean>(() => isInlineSurface)
  const [reloadSeq, setReloadSeq] = useState(0)
  useEffect(() => {
    if (isInlineSurface) setInlineOpen(true)
  }, [isInlineSurface])

  const runtime = props.runtime
  const runtimeSnap = useSyncExternalStore(
    useCallback((listener: () => void) => runtime ? runtime.subscribe(listener) : NOOP_SUBSCRIBE(), [runtime]),
    useCallback(() => runtime ? runtime.getSnapshot() : EMPTY_RUNTIME_SNAPSHOT, [runtime]),
    useCallback(() => runtime ? runtime.getSnapshot() : EMPTY_RUNTIME_SNAPSHOT, [runtime]),
  )
  const openCanvas = useMemo(() => {
    if (props.openCanvas !== undefined) return props.openCanvas
    if (runtimeSnap.sidebarRight === undefined) return undefined
    return (target: string) => { runtimeSnap.sidebarRight?.openResource(target, { preferNewPane: true }) }
  }, [props.openCanvas, runtimeSnap.sidebarRight])
  const devTools = props.developerTools ?? runtimeSnap.developerTools
  const readCanvasBytes = props.readCanvasBytes ?? runtimeSnap.readCanvasBytes
  const subscribeResource = props.subscribeResource ?? runtimeSnap.subscribeResource
  const subscribeDevTools = useCallback((listener: () => void) => devTools?.subscribe?.(listener) ?? NOOP_SUBSCRIBE(), [devTools])
  const readDevTools = useCallback(() => devTools ? devTools.getSnapshot() : undefined, [devTools])
  const codingViewEnabled = useSyncExternalStore(subscribeDevTools, readDevTools, readDevTools)
  const codingViewDisabled = codingViewEnabled === false
  const canRunSidebarCanvas = runtime !== undefined
    ? codingViewEnabled === true && runtimeSnap.previewMounted && runtimeSnap.hasWorkspaceFiles
    : !codingViewDisabled
  const canRunInlineCanvas = runtime !== undefined
    ? !codingViewDisabled && (readCanvasBytes !== undefined || runtimeSnap.hasWorkspaceFiles)
    : !codingViewDisabled
  const canRunCanvas = isInlineSurface ? canRunInlineCanvas : canRunSidebarCanvas
  const canToggleCodingView = typeof devTools?.setValue === 'function' || typeof devTools?.set === 'function'
  const pendingEnableOpenRef = useRef<string | undefined>(undefined)

  const address = read.address ?? probeReadyAddress ?? (read.phase !== 'result' && read.shown === false && typeof path === 'string' ? sessionFileAddress(props.sessionId, path) : undefined)
  const name = title ?? (path ? path.split('/').filter(Boolean).at(-1) : undefined) ?? 'canvas'
  const sessionRunning = props.useSession?.(snapshot => snapshot.running)
  const settledToolSig = props.useChat?.(snapshot => {
    let count = 0
    let lastCallId = ''
    const visit = (block: ToolViewProps['block']) => {
      if (block.kind === 'tool-result') {
        count += 1
        lastCallId = block.callId
      }
      for (const child of block.subCalls ?? []) visit(child)
    }
    for (const key of snapshot.order) {
      const node = snapshot.nodes.get(key)
      if (node?.kind === 'tool-call' && node.data?.root) visit(node.data.root)
    }
    return `${count}:${lastCallId}`
  }) ?? ''
  const inlineRevalidateToken = `${read.phase}:${sessionRunning === true ? '1' : '0'}:${settledToolSig}`

  // When a live `edit` / `write` tool call settles later in the conversation, `notifyInlineCanvasResource`
  // or `revalidateToken` allows inline cards to check for updated bytes without flickering unchanged frames.
  const firstPhase = useRef(props.phase)
  useEffect(() => {
    if (firstPhase.current === 'result' || props.phase !== 'start') return
    if (!props.call || openedCanvasCalls.has(props.callId)) return
    if (!codingViewDisabled && !canRunCanvas) return
    if (!codingViewDisabled && !isInlineSurface && openCanvas === undefined) return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let settleTimer: ReturnType<typeof setTimeout> | undefined
    let attempts = 0
    const poll = () => {
      void props.call!('canvas.probe', { sessionId: props.sessionId, callId: props.callId }).then(res => {
        if (!active || openedCanvasCalls.has(props.callId)) return
        const envelope = res as RpcResult<CanvasProbeDescriptor | null> | undefined
        if (envelope?.ok && envelope.value?.address) {
          const { probeId, address: targetAddress, surface, byteLength } = envelope.value
          if (codingViewDisabled) {
            void props.call!('canvas.report', {
              sessionId: props.sessionId,
              probeId,
              skipped: 'coding-view-disabled',
              collapsed: false,
              errors: [],
            }).catch(() => {})
            return
          }
          if (surface === 'inline' || isInlineSurface) {
            setProbeReadyAddress(targetAddress)
            setInlineOpen(true)
          } else if (openCanvas !== undefined) {
            rememberOpenedCanvasCall(props.callId)
            openCanvas(targetAddress)
          }
          let settleTicks = 0
          const checkSettle = () => {
            if (!active) return
            const existing = readMountedCanvasSettlement(targetAddress, byteLength)
            if (existing !== undefined) {
              void props.call!('canvas.report', {
                sessionId: props.sessionId,
                probeId,
                collapsed: existing.collapsed,
                errors: existing.errors,
                ...(existing.byteLength !== undefined ? { byteLength: existing.byteLength } : {}),
              }).catch(() => {})
              return
            }
            if (settleTicks < 16) {
              settleTicks += 1
              settleTimer = setTimeout(checkSettle, 60)
            }
          }
          settleTimer = setTimeout(checkSettle, 60)
        } else if (attempts < 12) {
          attempts += 1
          timer = setTimeout(poll, 75)
        }
      }).catch(() => {})
    }
    poll()
    return () => {
      active = false
      if (timer !== undefined) clearTimeout(timer)
      if (settleTimer !== undefined) clearTimeout(settleTimer)
    }
  }, [props.phase, props.call, props.sessionId, props.callId, openCanvas, canRunCanvas, codingViewDisabled, isInlineSurface])

  useEffect(() => {
    if (firstPhase.current === 'result' || props.phase !== 'result') return
    if (isInlineSurface || !read.shown || address === undefined || openCanvas === undefined) return
    if (openedCanvasCalls.has(props.callId)) return
    if (codingViewDisabled) {
      rememberOpenedCanvasCall(props.callId)
      return
    }
    if (!canRunSidebarCanvas) return
    rememberOpenedCanvasCall(props.callId)
    openCanvas(address)
  }, [props.phase, read.shown, address, openCanvas, canRunSidebarCanvas, codingViewDisabled, isInlineSurface, props.callId])

  useEffect(() => {
    const queued = pendingEnableOpenRef.current
    if (queued === undefined || !canRunSidebarCanvas || openCanvas === undefined) return
    pendingEnableOpenRef.current = undefined
    rememberOpenedCanvasCall(props.callId)
    openCanvas(queued)
  }, [canRunSidebarCanvas, openCanvas, props.callId])

  const enableCodingView = useCallback(() => {
    if (!isInlineSurface && address !== undefined && openCanvas !== undefined) {
      pendingEnableOpenRef.current = address
    }
    if (typeof devTools?.setValue === 'function') devTools.setValue(true)
    else if (typeof devTools?.set === 'function') devTools.set(true)
    if (isInlineSurface) {
      setInlineOpen(true)
      return
    }
    const readyNow = runtime !== undefined
      ? runtime.getSnapshot().previewMounted && runtime.getSnapshot().hasWorkspaceFiles
      : (devTools ? devTools.getSnapshot() === true : true)
    if (address !== undefined && openCanvas !== undefined && readyNow && pendingEnableOpenRef.current === address) {
      pendingEnableOpenRef.current = undefined
      rememberOpenedCanvasCall(props.callId)
      openCanvas(address)
    }
  }, [address, openCanvas, devTools, runtime, isInlineSurface, props.callId])

  if (read.phase === 'preparing') return <DvuiRoot className="dvui-tool-loading" role="status">{t('preparing')}</DvuiRoot>
  const canRenderInline = isInlineSurface && !read.failure && canRunCanvas && readCanvasBytes !== undefined && path !== undefined && address !== undefined && (read.shown || probeReadyAddress !== undefined)
  const showEnableInlineAction = !read.failure && codingViewDisabled && canToggleCodingView && (isInlineSurface || (address !== undefined && openCanvas !== undefined))
  const showSidebarAction = address !== undefined && openCanvas !== undefined
  return <DvuiRoot>
    <div className="dvui-canvas-card" data-canvas-surface={read.surface}>
      <div className="dvui-canvas-card-head">
        <span className="dvui-canvas-card-title">{name}</span>
        {path ? <span className="dvui-canvas-card-path">{path}</span> : null}
      </div>
      {read.failure ? <p className="dvui-tool-error" role="alert">{read.failure}</p> : null}
      {!read.failure && codingViewDisabled ? <p className="dvui-canvas-card-notice" role="status">{t(isInlineSurface ? 'canvasInlineCodingViewOff' : 'canvasCodingViewOff')}</p> : null}
      {canRenderInline && inlineOpen ? <InlineCanvasPreview
        sessionId={props.sessionId}
        address={address}
        path={path}
        reloadSeq={reloadSeq}
        revalidateToken={inlineRevalidateToken}
        {...(read.preferredWidth !== undefined ? { preferredWidth: read.preferredWidth } : {})}
        readBytes={readCanvasBytes}
        {...(subscribeResource !== undefined ? { subscribeResource } : {})}
        {...(props.reportFirstPaint !== undefined ? { reportFirstPaint: props.reportFirstPaint } : {})}
        {...(address !== undefined && openCanvas !== undefined ? { openSidebar: () => { openCanvas(address) } } : {})}
        t={t}
        {...(props.inputActions !== undefined ? { inputActions: props.inputActions } : {})}
        {...(props.useInput !== undefined ? { useInput: props.useInput } : {})}
      /> : null}
      {showEnableInlineAction || canRenderInline || showSidebarAction
        ? <div className="dvui-actions">
            {showEnableInlineAction ? <Button variant="primary" onClick={enableCodingView}>{t('canvasEnableCodingView')}</Button> : null}
            {canRenderInline ? <Button onClick={() => setInlineOpen(value => !value)}>{t(inlineOpen ? 'canvasHideInline' : 'canvasShowInline')}</Button> : null}
            {canRenderInline && inlineOpen ? <Button onClick={() => setReloadSeq(value => value + 1)}>{t('canvasReload')}</Button> : null}
            {showSidebarAction
              ? <Button onClick={() => openCanvas(address)}>{t(codingViewDisabled ? 'canvasOpenStatic' : isInlineSurface ? 'canvasOpenSidebar' : 'canvasOpen')}</Button>
              : null}
          </div>
        : null}
    </div>
  </DvuiRoot>
}

type Client = Context & {
  connection: { rpc: { call(channel: string, endpoint: string, payload: unknown): Promise<unknown> } }
  slots: {
    inject(key: string, callback: () => unknown): () => void
    register(spec: Record<string, unknown>, render: unknown): () => void
  }
  locale: { register(namespace: string, dictionaries: { zh: Record<string, string>; en: Record<string, string> }): () => void; getSnapshot?(): { active?: string }; subscribe?(listener: () => void): () => void; bind?(namespace: string): (key: string, params?: Record<string, unknown>) => string }
  provide(name: string, value: unknown): void
  sidebarRight?: { openResource(address: string, options?: { preferNewPane?: boolean }): void }
  /** Optional text-gesture registry; a host without it gets no selection popover. */
  uiConversation?: { interactions?: { register(definition: { id: string; onInteraction(request: SelectionGesture & { open(): void; preventDefault?(): void }): void }): () => void } }
}

type CanvasClientScope = CanvasScope & {
  configForms: { developerTools: { enabled: DeveloperToolsEnabled } }
  remote: {
    workspaceFiles?: CanvasScope['remote']['workspaceFiles'] & {
      subscribe?(address: string, listener: () => void): () => void
      watch?(address: string, listener: () => void): () => void
    }
  }
  resources?: {
    subscribe?(address: string, listener: () => void): () => void
  }
}

/**
 * Follow the host's developer-tools switch: only while it is on does the canvas
 * renderer take precedence over the builtin static HTML preview. The Remote
 * face for workspace bytes must also exist; without it packing cannot run.
 */
export function mountCanvasPreview(
  scope: CanvasClientScope,
  locale: string,
  onMountedChange?: (mounted: boolean) => void,
): () => void {
  const enabled = scope.configForms?.developerTools?.enabled
  if (!enabled || typeof enabled.getSnapshot !== 'function' || typeof enabled.subscribe !== 'function') {
    onMountedChange?.(false)
    return () => {}
  }
  let dispose: (() => void) | undefined
  const sync = () => {
    const active = enabled.getSnapshot() === true && typeof scope.remote?.workspaceFiles?.readBytes === 'function'
    if (active && dispose === undefined) {
      dispose = registerCanvasPreview(scope, locale)
      onMountedChange?.(true)
    } else if (!active && dispose !== undefined) {
      dispose()
      dispose = undefined
      onMountedChange?.(false)
    } else {
      onMountedChange?.(active && dispose !== undefined)
    }
  }
  sync()
  const unsubscribe = enabled.subscribe(sync)
  return () => {
    unsubscribe()
    if (dispose !== undefined) {
      dispose()
      dispose = undefined
    }
    onMountedChange?.(false)
  }
}

export function apply(ctx: Context): void {
  const client = ctx as unknown as Client
  installClientPluginLogger(ctx, PLUGIN_NAME)
  const call = (endpoint: string, payload: unknown) => client.connection.rpc.call(RPC_CHANNEL, endpoint, payload)
  const canvasRuntime = createCanvasRuntimeStore()
  const cards = createCards(call, client.locale)
  client.provide(CARDS_SERVICE, cards)
  const store = cards.store
  ctx.effect(() => client.locale.register(LOCALE, { zh: { ...uiZh }, en: { ...uiEn } }), 'deep-view.locale')
  ctx.effect(() => () => disposeWorkspaceImageResolvers(), 'deep-view.images')
  ctx.inject?.(['sidebarRight'], injected => {
    const scope = injected as unknown as Client
    canvasRuntime.update({ sidebarRight: scope.sidebarRight })
    scope.effect(() => () => { canvasRuntime.update({ sidebarRight: undefined }) })
  })
  const reportFirstPaint = (address: string, report: CanvasFirstPaintReport) => {
    const file = sessionFileOf(address)
    if (!file) return
    void call('canvas.probe', { sessionId: file.sessionId, address }).then(res => {
      const envelope = res as RpcResult<CanvasProbeDescriptor | null> | undefined
      if (envelope?.ok && envelope.value?.probeId) {
        void call('canvas.report', {
          sessionId: file.sessionId,
          probeId: envelope.value.probeId,
          collapsed: report.collapsed,
          errors: report.errors,
          ...(report.byteLength !== undefined ? { byteLength: report.byteLength } : {}),
        }).catch(() => {})
      }
    }).catch(() => {})
  }
  // Register workspace byte reading independently of documentPreviews/configForms so workspace
  // images and inline canvas previews remain operational when sidebar documentPreviews is absent.
  ctx.inject?.(['remote', 'remote.workspaceFiles'], injected => {
    const scope = injected as unknown as Client & CanvasClientScope
    const readWorkspaceBytes: ReadWorkspaceCanvasBytes | undefined = typeof scope.remote?.workspaceFiles?.readBytes === 'function'
      ? (sessionId, filePath, opts, sig) => scope.remote.workspaceFiles!.readBytes(sessionId, filePath, opts ?? {}, sig)
      : undefined
    setWorkspaceImageReader(readWorkspaceBytes)
    canvasRuntime.update({
      readCanvasBytes: readWorkspaceBytes,
      hasWorkspaceFiles: readWorkspaceBytes !== undefined,
    })
    scope.effect(() => () => {
      if (getWorkspaceImageReader() === readWorkspaceBytes) setWorkspaceImageReader(undefined)
      if (canvasRuntime.getSnapshot().readCanvasBytes === readWorkspaceBytes) {
        canvasRuntime.update({ readCanvasBytes: undefined, hasWorkspaceFiles: false })
      }
    })
  })
  ctx.inject?.(['documentPreviews', 'configForms', 'remote', 'remote.workspaceFiles'], injected => {
    const scope = injected as unknown as Client & CanvasClientScope
    const readCanvasBytes: ReadWorkspaceCanvasBytes | undefined = typeof scope.remote?.workspaceFiles?.readBytes === 'function'
      ? (sessionId, filePath, opts, sig) => scope.remote.workspaceFiles!.readBytes(sessionId, filePath, opts ?? {}, sig)
      : undefined
    const subscribeResource: SubscribeCanvasResource | undefined = typeof scope.resources?.subscribe === 'function'
      ? (addr, fn) => scope.resources!.subscribe!(addr, fn)
      : typeof scope.remote?.workspaceFiles?.subscribe === 'function'
        ? (addr, fn) => scope.remote.workspaceFiles!.subscribe!(addr, fn)
        : typeof scope.remote?.workspaceFiles?.watch === 'function'
          ? (addr, fn) => scope.remote.workspaceFiles!.watch!(addr, fn)
          : undefined
    canvasRuntime.update({
      developerTools: scope.configForms?.developerTools?.enabled,
      readCanvasBytes,
      subscribeResource,
      hasWorkspaceFiles: readCanvasBytes !== undefined,
    })
    scope.effect(() => {
      const dispose = mountCanvasPreview({
        ...scope,
        reportFirstPaint,
        openResource: (address: string) => { canvasRuntime.getSnapshot().sidebarRight?.openResource(address) },
      }, LOCALE, mounted => {
        canvasRuntime.update({
          hasWorkspaceFiles: typeof scope.remote?.workspaceFiles?.readBytes === 'function',
          previewMounted: mounted,
        })
      })
      return () => {
        dispose()
        canvasRuntime.update({
          developerTools: undefined,
          readCanvasBytes: undefined,
          subscribeResource: undefined,
          hasWorkspaceFiles: false,
          previewMounted: false,
        })
      }
    })
  })
  ctx.inject?.(['resources'], injected => {
    const scope = injected as unknown as Client & CanvasClientScope
    const sub: SubscribeCanvasResource | undefined = typeof scope.resources?.subscribe === 'function'
      ? (addr, fn) => scope.resources!.subscribe!(addr, fn)
      : undefined
    if (sub) canvasRuntime.update({ subscribeResource: sub })
    scope.effect(() => () => {
      if (canvasRuntime.getSnapshot().subscribeResource === sub) {
        canvasRuntime.update({ subscribeResource: undefined })
      }
    })
  })
  ctx.effect(() => {
    if (typeof document === 'undefined') return () => {}
    const style = document.createElement('style')
    style.setAttribute('data-plugin', PLUGIN_NAME)
    // Vendor CSS precedes authored styles so richStyles dark-mode overrides win.
    style.textContent = officialUiCss(['dvui-root']) + themeStyles + vendorCss + viewStyles + mathStyles + richStyles
    document.head.appendChild(style)
    return () => { style.remove() }
  }, 'deep-view.styles')
  for (const toolName of ['show_view', 'ask_view']) ctx.effect(() => client.slots.inject('tool.call.toolview', () => client.slots.register({
    name: 'tool.call.toolview', key: toolName, locale: LOCALE,
    inject: () => ({ call, store }),
  }, ToolCallStatus)), `deep-view.tool.${toolName}`)
  ctx.effect(() => client.slots.inject('tool.call.toolview', () => client.slots.register({
    name: 'tool.call.toolview', key: 'show_canvas', locale: LOCALE,
    inject: () => ({ call, reportFirstPaint, runtime: canvasRuntime }),
  }, CanvasToolCall)), 'deep-view.canvas-tool')
  ctx.effect(() => client.slots.inject('tool.call.toolview', () => client.slots.register({
    name: 'tool.call.toolview', key: 'show_widget', locale: LOCALE,
  }, WidgetToolCall)), 'deep-view.widget-tool')
  for (const language of DEEP_VIEW_FENCE_LANGUAGES) ctx.effect(() => client.slots.inject('conversation.chat.markdown.fence', () => client.slots.register({
    name: 'conversation.chat.markdown.fence', id: 'deep-view', key: language, locale: LOCALE,
  }, DeepViewFenceSlot)), `deep-view.fence.${language}`)
  for (const language of DEEP_VIEW_HTML_FENCE_LANGUAGES) ctx.effect(() => client.slots.inject('conversation.chat.markdown.fence', () => client.slots.register({
    name: 'conversation.chat.markdown.fence', id: 'deep-view', key: language, locale: LOCALE,
  }, DeepViewHtmlFenceSlot)), `deep-view.fence.${language}`)
  // The host owns the gesture, eligibility and placement of this surface; it waits
  // for the chat plugin to declare the slot, so a host without it stays untouched.
  ctx.effect(() => client.slots.inject('conversation.chat.text-interaction', () => client.slots.register({
    name: 'conversation.chat.text-interaction', key: SELECTION_INTERACTION_ID, locale: LOCALE,
  }, SelectionPopover)), 'deep-view.selection-surface')
  ctx.inject?.(['uiConversation'], injected => {
    const scope = injected as unknown as Client
    scope.effect(() => {
      const dispose = scope.uiConversation?.interactions?.register({
        id: SELECTION_INTERACTION_ID,
        onInteraction(request) {
          if (admitsSelection(request)) {
            if (request.trigger === 'contextmenu') request.preventDefault?.()
            request.open()
          }
        },
      })
      return () => { dispose?.() }
    }, 'deep-view.selection-interaction')
  })
  ctx.effect(() => client.slots.inject('conversation.input.dock', () => client.slots.register({
    name: 'conversation.input.dock', id: 'deep-view', order: 12, locale: LOCALE,
    inject: () => ({ call, store }),
  }, ActivityDock)), 'deep-view.dock')
  ctx.effect(() => client.slots.inject('conversation.chat.turnTail', () => client.slots.register({
    name: 'conversation.chat.turnTail', id: 'deep-view', order: 20, locale: LOCALE,
    inject: () => ({ call, store }),
  }, ReplyView)), 'deep-view.reply')
}
export { notifyInlineCanvasResource, notifySessionInlineCanvases }
