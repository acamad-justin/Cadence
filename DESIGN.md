# Cadence Design System

## Personality

Quiet, precise, mature, professional, and editorial. Cadence is a private team operations workspace for engineering leads, developers, interns, designers, and executives. It is not a marketing site, an analytics template, or a clone of another SaaS product.

## Dials

- **ENERGY**: 2 (calm operational clarity, restrained teal/green focal emphasis)
- **RHYTHM**: 2 (structured hierarchy using section rules, whitespace, and hairline tables rather than uniform boxed card grids)
- **MOTION**: 1 (functional state transitions only, zero decorative bounce or fade-up cascades; respects `prefers-reduced-motion: reduce`)

## Color Tokens

One restrained deep teal/green accent handles active navigation, primary actions, focus indicators, and completed progress. Light and dark themes are designed independently rather than mechanically inverted.

### Light Theme (Warm Editorial Paper)

| Token | Value | Purpose |
| --- | --- | --- |
| `--bg-canvas` | `#f6f4ef` | Page canvas (warm unbleached paper) |
| `--bg-surface` | `#fcfbf8` | Primary sheets, drawers, tables, left rail |
| `--bg-subtle` | `#ede9e0` | Table headers, quiet contextual bands |
| `--bg-hover` | `#f0ece3` | Row and menu hover feedback |
| `--border-default` | `#ddd7ca` | Hairline rules and section dividers |
| `--border-strong` | `#c5beb0` | Inputs, secondary buttons, overlays |
| `--ink-primary` | `#181a18` | Titles, body copy, key identifiers |
| `--ink-secondary` | `#48514d` | Descriptions, metadata labels |
| `--ink-muted` | `#5d6661` | Subdued timestamps and hints (meets AA on paper and surface) |
| `--accent-fill` | `#155e4f` | Primary button fill, active rail bar, progress fill |
| `--accent-fill-hover` | `#0f483c` | Primary hover state |
| `--accent-text` | `#114f42` | Active links, task keys, inline action links |
| `--accent-soft` | `#e4f0ec` | Active navigation background wash |

### Dark Theme (Deep Slate-Basalt)

| Token | Value | Purpose |
| --- | --- | --- |
| `--bg-canvas` | `#121514` | Quiet deep basalt canvas |
| `--bg-surface` | `#191d1b` | Primary surfaces and left rail |
| `--bg-subtle` | `#212724` | Table headers and subtle bands |
| `--bg-hover` | `#252c29` | Row and menu hover feedback |
| `--border-default` | `#2c3430` | Hairline rules |
| `--border-strong` | `#414c46` | Inputs, secondary buttons, overlays |
| `--ink-primary` | `#ecefe9` | Warm off-white primary text |
| `--ink-secondary` | `#b4bdb8` | Descriptions and metadata |
| `--ink-muted` | `#8f9b95` | Subdued hints (meets AA on surface and canvas) |
| `--accent-fill` | `#1e7563` | Primary button fill and progress bar |
| `--accent-fill-hover` | `#258a75` | Primary hover state |
| `--accent-text` | `#6fd4bc` | Active links, task keys, inline action links |
| `--accent-soft` | `#162c27` | Active navigation background wash |

### Functional Status Palette

Status is always communicated with **glyph + text label + restrained color**, never color alone:
- **OK / Done / On track**: muted forest green (`--status-ok-*`)
- **Warning / At risk / In progress / Needs owner**: ochre amber (`--status-warn-*`)
- **Danger / Blocked / Urgent / Overdue**: brick red (`--status-danger-*`)
- **Info / Review / QA / Pending**: slate blue (`--status-info-*`)
- **Neutral / Backlog / Ready / Planned**: warm grey (`--status-neutral-*`)

## Typography

- **Editorial Display (`Newsreader`, `--font-serif`)**: Custom wordmark (`Cadence`), top-level page titles, onboarding step headings, and major section anchors. Provides unmistakable identity and calm authority.
- **UI & Body (`IBM Plex Sans`, `--font-sans`)**: Controls, prose, tables, task titles, and navigation. High legibility at compact operational density.
- **Tabular Data (`IBM Plex Mono`, `--font-mono`)**: Task keys (`APP-101`), dates, effort estimates, phase indices (`01`, `02`), and progress ratios (`3/5`).

## Signature Motif & Wordmark

- **`CadenceWordmark`**: Three stepped vertical cadence bars (evoking steady team rhythm and sequential phases) paired with the `Newsreader` wordmark.
- **`CadenceProgressRail`**: Segmented hairline progress bar that shows factual completed work in `--accent-fill` (with optional blocked segment marker in `--status-danger-text`) beside tabular `done/total` counts.

## Composition Principles

1. **Whitespace and rules over nested boxes**: Prefer top/bottom hairline rules (`.cadence-section-rule`) and clean table dividers over wrapping every item in its own bordered card.
2. **One obvious primary action per view**: Secondary actions live inside accessible `...` contextual menus or collapsed disclosures.
3. **Readable scale**: Avoid excessive micro-text (`10px` to `11px` is reserved strictly for tabular keys/glyphs, never full sentences).
4. **Honest data**: Never show invented percentages, fabricated email delivery states, or "On track" when open work has no owner.
5. **Accessibility**: Full keyboard navigation, visible `:focus-visible` outlines in `--accent-ring`, Escape-closable dialogs/menus, `cursor: pointer` on enabled interactive elements, and `44px` minimum tap targets on narrow viewports.
