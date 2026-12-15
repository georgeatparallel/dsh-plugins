// Inline sandboxed HTML card for a `deepui-html` fence body (and historical
// `show_widget` results). One opaque `sandbox="allow-scripts"` frame is mounted
// once and patched in place while the body streams, so the card grows without a
// white flash and scripts run only once, after the stream ends. The frame gets
// a strict self-contained CSP (no network), reads no workspace file and never
// gets `allow-same-origin`, so it does not depend on the host's
// "Show coding view" switch. The card also carries the `window.dv` runtime
// SDK: its nonce-checked messages are routed by the host bridge below.
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { INLINE_HTML_MAX_CHARS } from '../contracts.ts'
import type { ComposerActions, InputSnapshot } from '../draft.ts'
import { ComposerDraftChoice } from '../draft-fill.tsx'
import { DvuiRoot } from '../ui.tsx'
import { CanvasErrorBar, useCanvasThemeBridge } from './CanvasBody.tsx'
import {
  CANVAS_HTML_EVENT,
  CANVAS_HTML_PING_EVENT,
  canvasErrorReportOf,
  canvasHtmlReadyReportOf,
  canvasResizeReportOf,
  recordCanvasError,
  type CanvasError,
} from './capture.ts'
import { useDvBridge } from './dv-bridge.tsx'
import { createStreamingHtmlDocument } from './stream-bootstrap.ts'
import { serializeHostThemeDeclarations } from './theme-bridge.ts'

const DEFAULT_INLINE_HEIGHT = 220

/**
 * How long a freshly loaded frame has to answer the nonce ping before the card
 * treats it as having navigated away from its own blob document.
 */
export const INLINE_HTML_RESTORE_GRACE_MS = 400
/** Maximum consecutive frame restores after navigation/unresponsive load before halting. */
export const INLINE_HTML_MAX_RESTORES = 2

function makeNonce(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

export type InlineHtmlCardProps = {
  /** Author HTML: the prefix that has arrived so far, or the complete body. */
  readonly html: string
  /** True while the body still streams; every `<script>` stays inert until it ends. */
  readonly streaming: boolean
  readonly t: (key: string, params?: Record<string, unknown>) => string
  readonly inputActions?: ComposerActions
  readonly useInput?: <T>(selector: (snapshot: InputSnapshot) => T, equal?: (left: T, right: T) => boolean) => T
  readonly preferredWidth?: number
  /** Opens this card in the right sidebar; absent refuses `dv.openSidebar()`. */
  readonly openSidebar?: () => void
}

/** Chat-stream inline HTML card (`data-card-sizing="content"`) fed by messages, not by a file. */
export function InlineHtmlCard(props: InlineHtmlCardProps): ReactNode {
  const { html, streaming, t } = props
  const [frame, setFrame] = useState<{ url: string; nonce: string; hostNonce: string }>()
  const [ready, setReady] = useState(false)
  const [inlineHeight, setInlineHeight] = useState<number>(DEFAULT_INLINE_HEIGHT)
  const [inlineOverflow, setInlineOverflow] = useState(false)
  const [errors, setErrors] = useState<readonly CanvasError[]>([])
  const errorsRef = useRef<readonly CanvasError[]>([])
  const rootRef = useRef<HTMLDivElement>(null)
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const readyCountRef = useRef(0)
  const expectedPingRef = useRef<string | undefined>(undefined)
  const restoreTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const streamResourceRef = useRef<Set<string>>(new Set())
  const streamingRef = useRef(streaming)
  streamingRef.current = streaming
  const [restoreSeq, setRestoreSeq] = useState(0)
  const restoreSeqRef = useRef(0)
  restoreSeqRef.current = restoreSeq
  const input = props.useInput?.(value => value) ?? { draft: '', phase: 'plain' as const }
  const oversized = html.length > INLINE_HTML_MAX_CHARS

  // One opaque browsing context and one nonce for the whole card: the frame is
  // never remounted while the body streams.
  useEffect(() => {
    const nonce = makeNonce()
    const hostNonce = makeNonce()
    const themeDeclarations = typeof document === 'undefined'
      ? ''
      : serializeHostThemeDeclarations(document, rootRef.current)
    const url = URL.createObjectURL(new Blob([createStreamingHtmlDocument({ nonce, hostNonce, themeDeclarations })], { type: 'text/html' }))
    setFrame({ url, nonce, hostNonce })
    return () => { URL.revokeObjectURL(url) }
  }, [])

  useEffect(() => {
    if (frame === undefined) return
    const nonce = frame.nonce
    const listener = (event: MessageEvent) => {
      const sourceWindow = iframeRef.current?.contentWindow
      if (!sourceWindow || event.source !== sourceWindow) return
      if (canvasHtmlReadyReportOf(event.data, nonce, expectedPingRef.current)) {
        // The frame still holds its own document: it answers the load ping.
        expectedPingRef.current = undefined
        readyCountRef.current += 1
        if (restoreTimerRef.current !== undefined) {
          clearTimeout(restoreTimerRef.current)
          restoreTimerRef.current = undefined
        }
        setReady(true)
        return
      }
      const report = canvasErrorReportOf(event.data, nonce)
      if (report !== undefined) {
        // A resource failure while the body still streams is not final.
        if (report.kind === 'resource' && streamingRef.current) streamResourceRef.current.add(report.message)
        const next = recordCanvasError(errorsRef.current, report)
        errorsRef.current = next
        setErrors(next)
        return
      }
      const resized = canvasResizeReportOf(event.data, nonce)
      if (resized !== undefined) {
        setInlineHeight(resized.height)
        setInlineOverflow(resized.overflow === true)
      }
    }
    window.addEventListener('message', listener)
    return () => window.removeEventListener('message', listener)
  }, [frame])

  // A frame that answers the nonce ping still holds its own blob document. One
  // that does not has navigated away, so the original document is put back and
  // the card is fed again.
  const onFrameLoad = useCallback(() => {
    if (frame === undefined) return
    const seen = readyCountRef.current
    if (restoreTimerRef.current !== undefined) clearTimeout(restoreTimerRef.current)
    const pingId = makeNonce()
    expectedPingRef.current = pingId
    try {
      // Never send frame.nonce to '*': a navigated-away external page would learn it.
      iframeRef.current?.contentWindow?.postMessage({ type: CANVAS_HTML_PING_EVENT, nonce: frame.hostNonce, pingId }, '*')
    } catch {
      // Ignore transient detached frame states.
    }
    restoreTimerRef.current = setTimeout(() => {
      restoreTimerRef.current = undefined
      if (readyCountRef.current !== seen) return
      setReady(false)
      if (restoreSeqRef.current >= INLINE_HTML_MAX_RESTORES) {
        const next = recordCanvasError(errorsRef.current, { kind: 'error', message: 'Inline card frame stopped responding after navigation.' })
        errorsRef.current = next
        setErrors(next)
        return
      }
      setRestoreSeq(value => value + 1)
    }, INLINE_HTML_RESTORE_GRACE_MS)
  }, [frame])

  useEffect(() => () => {
    if (restoreTimerRef.current !== undefined) clearTimeout(restoreTimerRef.current)
  }, [])

  // Resource failures raised while the fence still streamed are dropped once it
  // closes: the final body may complete the very source that failed.
  useEffect(() => {
    if (streaming || streamResourceRef.current.size === 0) return
    const dropped = streamResourceRef.current
    streamResourceRef.current = new Set()
    const next = errorsRef.current.filter(error => !dropped.has(error.message))
    errorsRef.current = next
    setErrors(next)
  }, [streaming])

  const dv = useDvBridge({
    iframeRef,
    nonce: frame?.nonce,
    hostNonce: frame?.hostNonce,
    live: frame !== undefined && ready,
    input,
    ...(props.inputActions !== undefined ? { inputActions: props.inputActions } : {}),
    ...(props.openSidebar !== undefined ? { openSidebar: props.openSidebar } : {}),
    reportError: (report) => {
      const next = recordCanvasError(errorsRef.current, report)
      errorsRef.current = next
      setErrors(next)
    },
  })

  // Feed the prefix that has arrived; the sandbox coalesces patches per frame
  // and runs scripts only for the final body.
  useEffect(() => {
    if (frame === undefined || !ready) return
    const target = iframeRef.current?.contentWindow
    if (!target) return
    const body = oversized ? html.slice(0, INLINE_HTML_MAX_CHARS) : html
    const final = !streaming && !oversized
    try {
      target.postMessage({ type: CANVAS_HTML_EVENT, nonce: frame.hostNonce, html: body, final }, '*')
    } catch {
      // Ignore transient detached frame states.
    }
  }, [frame, ready, html, streaming, oversized])

  useEffect(() => {
    if (!oversized) return
    const message = t('canvasHtmlTooLarge', { limit: INLINE_HTML_MAX_CHARS })
    if (errorsRef.current.some(error => error.message === message)) return
    const next = recordCanvasError(errorsRef.current, { kind: 'error', message })
    errorsRef.current = next
    setErrors(next)
  }, [oversized, t])

  const pushTheme = useCanvasThemeBridge(iframeRef, rootRef, frame?.hostNonce, frame !== undefined && ready)
  useEffect(() => {
    if (ready) pushTheme()
  }, [ready, pushTheme])

  const shellStyle: CSSProperties | undefined = props.preferredWidth !== undefined
    ? { maxWidth: `${props.preferredWidth}px` }
    : undefined
  const frameStyle: CSSProperties = {
    height: `${inlineHeight}px`,
    ...(inlineOverflow ? { overflowY: 'auto' } : {}),
  }
  return <div className="dvui-canvas-inline-shell" {...(shellStyle !== undefined ? { style: shellStyle } : {})} data-deep-view-inline-html>
    <DvuiRoot ref={rootRef} className="dvui-canvas dvui-canvas-inline">
      {frame === undefined
        ? <p className="dvui-canvas-status" role="status">{t('canvasLoading')}</p>
        : <iframe
            key={`${frame.url}:${restoreSeq}`}
            ref={iframeRef}
            onLoad={onFrameLoad}
            className="dvui-canvas-frame dvui-canvas-frame-inline"
            style={frameStyle}
            src={frame.url}
            sandbox="allow-scripts"
            title={t('canvasFrame')}
            data-deep-view-inline-html-frame
            data-card-sizing="content"
          />}
      <CanvasErrorBar errors={errors} path="" reportKey="canvasInlineReport" t={t} input={input}
        {...(props.inputActions !== undefined ? { inputActions: props.inputActions } : {})} />
      {dv.status ? <p className={dv.status.tone === 'alert' ? 'dvui-tool-error' : 'dvui-status'} role={dv.status.tone === 'alert' ? 'alert' : 'status'}>{t(dv.status.copyKey)}</p> : null}
      {dv.draft.pending !== undefined ? <ComposerDraftChoice t={t}
        onReplace={() => { dv.resolveDraft(true) }}
        onAppend={() => { dv.resolveDraft(false) }}
        onCancel={dv.cancelDraft} /> : null}
    </DvuiRoot>
  </div>
}
