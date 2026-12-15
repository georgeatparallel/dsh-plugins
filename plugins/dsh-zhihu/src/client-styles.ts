import { officialUiCss } from '@klarkxy/dsh-plugin-kit/official-ui'

/**
 * The shared contract paints this page: the type tiers, the card, the field,
 * the banners, the empty state, the focus ring and every control's own recipe.
 * What is left here is only the geometry the contract does not cover — the
 * reading width of the settings page, two inline SVG charts, the quota matrix and
 * the day table.
 *
 * Nothing below declares a colour of its own beyond naming a host token for a
 * feature the primitives have no equivalent for (a destructive hover, an inset
 * snippet well, a legend chip), and nothing carries a literal fallback: the
 * host publishes both themes and a literal would pin one of them.
 *
 * Every plugin rule nests under the plugin root, as the contract does, so a
 * .zhihu-* class never paints a neighbouring plugin. Content portaled into a
 * Modal carries the root class on its own element for the same reason.
 */
export const zhihuClientStyles = `${officialUiCss('zhihu-panel')}
.zhihu-panel {
/* The tab strip is a primitive; this only places it in the page column. */
.zhihu-tabs { margin: 0; }

/* --- Fields. The official Input is an inline-flex wrapper, so a form-width
 * field states that width once instead of per call site. --- */
.zhihu-input { width: 100%; }

/* --- Actions. A destructive button keeps the outlined resting appearance every
 * other action uses and only shows its tone under the pointer or the keyboard. */
.zhihu-button-danger:hover:not(:disabled),
.zhihu-button-danger:focus-visible {
  color: var(--dsw-alias-state-error-primary);
  border-color: var(--dsw-alias-state-error-primary);
  background: var(--dsw-alias-interactive-bg-hover-danger);
}

/* --- Disclosures. Capability, fine print and the reasoning block all use the
 * host DisclosureRow; only its detail list needs layout here. --- */
.zhihu-guide-list { margin: 4px 0 0; padding-inline-start: 20px; display: grid; gap: 6px; }

/* --- Result rows. The card, the row and the name all come from the contract; a
 * matched snippet is the one inset well the panel needs of its own. --- */
.zhihu-result-snippet {
  display: block;
  padding: 6px 10px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-2);
}
.zhihu-ask-content { white-space: pre-wrap; }

/* --- Open platform. The section is the last block of its tab, so it keeps a
 * trailing hairline; the response is the official JsonTree inspector. --- */
.zhihu-open-platform { padding-bottom: 16px; border-bottom: 0.5px solid var(--dsw-alias-border-l2); }
.zhihu-open-platform-quota > legend { padding: 0 8px 0 0; }

/* --- Usage. The stat tiles are a grid and the day list is a table, neither of
 * which the contract has a recipe for; figures align in the columns they sit
 * in, so a column of counts scans as a column. --- */
.zhihu-usage-cards { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
@media (max-width: 1000px) {
  .zhihu-usage-cards { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
.zhihu-usage-figure { display: block; font-size: 20px; font-weight: 600; line-height: 1.3; font-variant-numeric: tabular-nums; }
.zhihu-usage-unit { font-size: 12px; font-weight: 400; color: var(--dsw-alias-label-secondary); margin-inline-start: 2px; }
.zhihu-usage-caption { display: block; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.zhihu-setup-steps { margin: 0 0 8px; padding-inline-start: 20px; display: grid; gap: 4px; color: var(--dsw-alias-label-secondary); font-size: 13px; }
.zhihu-secret-missing p { margin: 0; }
.zhihu-usage-table-wrap { overflow-x: auto; }
.zhihu-usage-table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
.zhihu-usage-table th,
.zhihu-usage-table td { padding: 4px 6px; text-align: right; border-bottom: 0.5px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-secondary); }
.zhihu-usage-table th:first-child,
.zhihu-usage-table td:first-child { text-align: start; }
.zhihu-usage-table th { color: var(--dsw-alias-label-tertiary); font-weight: 500; }

/* --- Usage chart. Inline SVG cannot read a CSS module, so the bars and their
 * axis carry their own geometry and take every colour from a host token. --- */
.zhihu-chart-chip { width: 8px; height: 8px; border-radius: var(--dsw-radius-sm); flex: none; }
.zhihu-chart-chip-ok { background: var(--dsw-alias-state-business-primary); }
.zhihu-chart-chip-fail { background: var(--dsw-alias-state-error-primary); }
.zhihu-chart { width: 100%; height: auto; aspect-ratio: 600 / 176; display: block; }
.zhihu-chart-bar-ok { fill: var(--dsw-alias-state-business-primary); }
.zhihu-chart-bar-fail { fill: var(--dsw-alias-state-error-primary); }
.zhihu-chart-hit { fill: transparent; }
.zhihu-chart-grid { stroke: var(--dsw-alias-border-l2); stroke-width: 0.5; }
.zhihu-chart-axis,
.zhihu-chart-tick,
.zhihu-chart-value { fill: var(--dsw-alias-label-secondary); font-size: var(--dsh-content-font-size-secondary); font-family: var(--ds-font-family-code); }

/* --- Quota matrix. One row per API, one column per field: the header carries
 * that field's own maximum, so a bar only ever states "this share of this
 * column's maximum". The rule is a 3px underline under the figure, right-anchored
 * to the digits it belongs to, so scanning one column is easy and the number
 * stays the primary read. --- */
.zhihu-quota-scroll { overflow-x: auto; }
.zhihu-quota-table { width: 100%; border-collapse: collapse; }
.zhihu-quota-table th,
.zhihu-quota-table td { padding: 5px 8px; vertical-align: middle; }
.zhihu-quota-name { text-align: start; font-weight: 400; color: var(--dsw-alias-label-primary); }
.zhihu-quota-corner { text-align: start; font-weight: 500; color: var(--dsw-alias-label-secondary); }
.zhihu-quota-head { text-align: end; }
.zhihu-quota-head-label { display: block; font-weight: 500; color: var(--dsw-alias-label-secondary); }
.zhihu-quota-head-scale { display: block; font-weight: 400; color: var(--dsw-alias-label-tertiary); }
.zhihu-quota-cell { text-align: end; }
.zhihu-quota-value { display: block; font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-primary); }
/* The ceiling is already in the fraction, so it steps back: same figures, less
 * weight on the part that only supplies the denominator. */
.zhihu-quota-of { color: var(--dsw-alias-label-tertiary); }
.zhihu-quota-track { display: block; height: 3px; margin-top: 3px; border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-3); overflow: hidden; }
.zhihu-quota-fill { display: block; height: 100%; margin-inline-start: auto; border-radius: inherit; background: var(--dsw-alias-state-business-primary); }
@media (max-width: 480px) {
  /* The columns keep their room and the wrapper scrolls; crushing three scales
   * into a phone width is what made the bars meaningless in the first place. */
  .zhihu-quota-table { min-width: 24rem; }
  .zhihu-quota-table th,
  .zhihu-quota-table td { padding: 5px 6px; }
}

/* --- File field. The input is visually hidden but stays in the accessibility
 * tree; the official Button beside it is the visible trigger and forwards the
 * click, so its own focus ring and disabled state apply. --- */
.zhihu-file {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
}

/* --- Links. Ordinary DSH paints a light fill on a bare <a>, so plugin links
 * stay transparent and the computed contrast falls through to the card behind
 * them. Anchoring the selector here also outranks the contract's own row-name
 * colour, so a result title reads as a link rather than as body text. It sits
 * outside the nested block because it already names the root. */
.zhihu-panel a.zhihu-link {
  color: var(--dsw-alias-brand-primary);
  background: none;
}
`
