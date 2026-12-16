/** Frameless trajectory. Every rule stays under `.tgr-root` so it cannot restyle the host. */
export const styles = `
.tgr-root { position: relative; color: var(--dsw-alias-label-primary); font-size: 13px; line-height: 20px; }
.tgr-root .tgr-rail { position: absolute; left: 0; top: 0; overflow: visible; pointer-events: none; }
.tgr-root .tgr-rows { list-style: none; margin: 0; padding: 0; position: relative; }
.tgr-root .tgr-row { margin: 0; min-height: 28px; }
.tgr-root .tgr-row-button { display: flex; align-items: baseline; gap: 8px; width: 100%; min-height: 28px; margin: 0; padding: 4px 0; border: 0; background: transparent; color: inherit; text-align: start; cursor: pointer; }
.tgr-root .tgr-row-button:hover { background: var(--dsw-alias-bg-mask-1); }
.tgr-root .tgr-row-button:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: 2px; }
.tgr-root .tgr-name { flex: none; color: var(--dsw-alias-label-primary); }
.tgr-root .tgr-arg { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-secondary); }
.tgr-root .tgr-state,
.tgr-root .tgr-parallel { flex: none; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
.tgr-root .tgr-state-error { color: var(--dsw-alias-label-error, var(--dsw-alias-state-error-primary)); }
.tgr-root .tgr-diff-add,
.tgr-root .tgr-diff-remove { flex: none; font-size: 12px; line-height: 18px; font-family: var(--dsw-font-markdown-code-font-family, var(--ds-font-family-code)); }
.tgr-root .tgr-diff-add { color: var(--dsw-alias-state-success-primary); }
.tgr-root .tgr-diff-remove { color: var(--dsw-alias-state-error-primary); }
.tgr-root .tgr-detail { margin: 0 0 8px; padding: 0 0 2px; }
.tgr-root .tgr-detail-section { margin: 0 0 6px; }
.tgr-root .tgr-detail-label { margin: 0 0 2px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
.tgr-root .tgr-detail-inline-label { margin-right: 8px; font-size: 12px; color: var(--dsw-alias-label-tertiary); }
.tgr-root .tgr-detail-text { margin: 0 0 6px; color: var(--dsw-alias-label-primary); overflow-wrap: anywhere; }
.tgr-root .tgr-detail-note { margin: 0 0 6px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
.tgr-root .tgr-error-line { margin: 0 0 6px; color: var(--dsw-alias-state-error-primary); overflow-wrap: anywhere; }
.tgr-root .tgr-block { margin: 0; padding: 6px 8px; overflow: auto; white-space: pre-wrap; word-break: break-word; border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-mask-1); font-family: var(--dsw-font-markdown-code-font-family, var(--ds-font-family-code)); font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-primary); }
.tgr-root .tgr-block div { min-height: 18px; }
.tgr-root .tgr-line-add { background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 14%, transparent); color: var(--dsw-alias-state-success-primary); }
.tgr-root .tgr-line-remove { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 14%, transparent); color: var(--dsw-alias-state-error-primary); }
.tgr-root .tgr-line-mute { color: var(--dsw-alias-label-tertiary); }
.tgr-root .tgr-more { margin: 3px 0 0; padding: 0; border: 0; background: transparent; color: var(--dsw-alias-state-business-primary); font-size: 12px; line-height: 18px; cursor: pointer; }
.tgr-root .tgr-more:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: 2px; }
.tgr-root .tgr-chips { display: flex; flex-wrap: wrap; gap: 4px; margin: 0 0 6px; }
.tgr-root .tgr-chip { max-width: 100%; padding: 1px 6px; border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-mask-1); color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tgr-root .tgr-chip-key { margin-right: 5px; color: var(--dsw-alias-label-tertiary); }
.tgr-root .tgr-kv { margin: 0 0 6px; }
.tgr-root .tgr-kv-row { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 10px; }
.tgr-root .tgr-kv-row dt { color: var(--dsw-alias-label-tertiary); }
.tgr-root .tgr-kv-row dd { margin: 0; overflow-wrap: anywhere; }
.tgr-root .tgr-stroke { fill: none; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
.tgr-root .tgr-glyph { stroke-width: 1.5; }
.tgr-root .tgr-ring { fill: none; }
.tgr-root .tgr-lane-0 { stroke: var(--dsw-alias-label-tertiary); fill: var(--dsw-alias-label-secondary); }
.tgr-root .tgr-lane-1 { stroke: var(--dsw-alias-brand-primary); fill: var(--dsw-alias-brand-primary); }
.tgr-root .tgr-lane-2 { stroke: var(--dsw-alias-state-success-primary); fill: var(--dsw-alias-state-success-primary); }
.tgr-root .tgr-lane-3 { stroke: var(--dsw-alias-state-warn-primary); fill: var(--dsw-alias-state-warn-primary); }
.tgr-root .tgr-stroke.tgr-lane-0,
.tgr-root .tgr-stroke.tgr-lane-1,
.tgr-root .tgr-stroke.tgr-lane-2,
.tgr-root .tgr-stroke.tgr-lane-3 { fill: none; }
.tgr-root .tgr-glyph-error { stroke: var(--dsw-alias-state-error-primary); fill: var(--dsw-alias-state-error-primary); }
.tgr-root .tgr-live { animation: tgr-flow 1.4s ease-in-out infinite alternate; }
@media (prefers-reduced-motion: reduce) {
  .tgr-root .tgr-live { animation: none; }
}
@keyframes tgr-flow { from { opacity: 0.4 } to { opacity: 1 } }
`
