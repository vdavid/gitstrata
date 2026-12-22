# Visual language

git strata's design system, documented from the codebase. The metaphor is **geological stratigraphy** — layers of rock,
mineral colors, warm stone surfaces, and subtle grain texture. The interface should feel like reading a well-formatted
field notebook: warm, precise, and honest.

## Color system

All colors live as CSS custom properties on `:root` (light) and `.dark` (dark). No raw hex values in components.

### UI tokens

| Token                     | Light                 | Dark                     | Role                                   |
| ------------------------- | --------------------- | ------------------------ | -------------------------------------- |
| `--color-bg`              | `#faf8f5`             | `#12100c`                | Page background                        |
| `--color-bg-secondary`    | `#f2efe9`             | `#1e1a14`                | Table headers, secondary areas         |
| `--color-bg-tertiary`     | `#e8e4dc`             | `#2c261e`                | Progress track, inset surfaces         |
| `--color-text`            | `#1a1510`             | `#e8e2d8`                | Primary text                           |
| `--color-text-secondary`  | `#4a4238`             | `#9c9488`                | Supporting text, table body            |
| `--color-text-tertiary`   | `#6b6358`             | `#b8ada1`                | Metadata, labels, timestamps           |
| `--color-border`          | `#ddd8cf`             | `#2c261e`                | Standard borders                       |
| `--color-border-strong`   | `#c4bdb2`             | `#3e362c`                | Hover borders, emphasis                |
| `--color-accent`          | `#b86e1a`             | `#daa04e`                | Primary action (sandstone amber)       |
| `--color-accent-hover`    | `#a05e12`             | `#e8b46a`                | Accent hover state                     |
| `--color-accent-light`    | `#f5e8d4`             | `#2c2010`                | Accent background tint                 |
| `--color-accent-muted`    | `#dab87e`             | `#8b6e3e`                | Decorative accent (logo strata layers) |
| `--color-success`         | `#4a8c5c`             | `#6ab87e`                | Completed states (forest serpentine)   |
| `--color-error`           | `#b83a2a`             | `#da5a4a`                | Error states (red clay)                |
| `--color-error-light`     | `#fdf0ee`             | `#2a1410`                | Error background tint                  |
| `--color-warning`         | `#9e8b3e`             | `#c4b05a`                | Warning states (pyrite gold)           |
| `--color-surface-raised`  | `#ffffff`             | `#1a1610`                | Card surfaces                          |
| `--color-surface-overlay` | `rgba(26,21,16,0.03)` | `rgba(232,226,216,0.02)` | Subtle card overlay                    |

### Chart palette

12 named mineral/geological colors plus an "other" bucket. Each has a main variant (production code) and a tint (test
layers or dark-mode fill).

| Index | Name              | Light main | Dark main |
| ----- | ----------------- | ---------- | --------- |
| 1     | Deep ocean blue   | `#4a90c8`  | `#5a9ece` |
| 2     | Forest serpentine | `#5aaa70`  | `#6ab87e` |
| 3     | Amethyst          | `#a868a8`  | `#b07eb0` |
| 4     | Sandstone amber   | `#d4922e`  | `#daa04e` |
| 5     | Rhodonite         | `#c85a78`  | `#d07088` |
| 6     | Pyrite gold       | `#b8a44e`  | `#c4b05a` |
| 7     | Malachite teal    | `#48b0b0`  | `#5abebe` |
| 8     | Red clay          | `#d06a48`  | `#da7a5a` |
| 9     | Slate blue        | `#6880b0`  | `#7088c0` |
| 10    | Jade              | `#58b090`  | `#5abe90` |
| 11    | Charoite          | `#9878c4`  | `#a088cc` |
| 12    | Azurite           | `#4a98bc`  | `#5a9ec0` |
| other | Limestone         | `#c4bab0`  | `#6b6358` |

Chart colors are accessed via `--chart-N` (main) and `--chart-N-tint` (test/secondary fill). Languages use slots 1–8 at
most, and everything smaller goes into "other" (rule: `src/lib/language-bands.ts`).

The order of slots 1–8 matters: neighbors in the stack get neighboring slots. In this order every adjacent pair stays
apart in both modes, for full color vision (OKLab ΔE ≥ 15) and for protanopia and deuteranopia (ΔE ≥ 11). Recheck all
three before reordering or changing a color. Slots 9–12 are too close to 1, 2, and 4 to add to a languages chart.

## Typography

Two typefaces, no others.

| Token         | Family  | Usage                                                          |
| ------------- | ------- | -------------------------------------------------------------- |
| `--font-sans` | DM Sans | Headlines, body text, buttons, labels                          |
| `--font-mono` | DM Mono | Data values, inputs, metadata, table cells, badges, timestamps |

### Type scale

Four functional tiers. No sizes between these steps.

| Tier        | Size     | Tailwind   | Role                                                    |
| ----------- | -------- | ---------- | ------------------------------------------------------- |
| **Heading** | 3xl--5xl | responsive | Hero headline                                           |
| **Value**   | 1.125rem | --         | Card hero numbers, emphasis stats                       |
| **Body**    | 0.875rem | `text-sm`  | Buttons, table cells, inputs, body text, subtitles      |
| **Meta**    | 0.75rem  | `text-xs`  | Labels, badges, chips, metadata, timestamps, phase info |

### Type details (per role)

| Role               | Family | Tier  | Weight | Letter-spacing | Extra                                |
| ------------------ | ------ | ----- | ------ | -------------- | ------------------------------------ |
| Hero headline      | Sans   | Head  | Bold   | `-0.025em`     | Responsive via `sm:`/`lg:`           |
| Body / subtitle    | Sans   | Body  | 400    | Default        | `leading-relaxed`                    |
| Card section label | Mono   | Meta  | 400    | `0.05em`       | `text-transform: uppercase`          |
| Card metric value  | Mono   | Value | 500    | `-0.01em`      |                                      |
| Table header       | Mono   | Meta  | 400    | `0.05em`       | `text-transform: uppercase`          |
| Table cell         | Mono   | Body  | 400    | Default        | `font-variant-numeric: tabular-nums` |
| Detail line / meta | Mono   | Meta  | 400    | `0.02em`       |                                      |
| Button (primary)   | Sans   | Body  | 500    | `0.01em`       |                                      |
| Button (ghost)     | Sans   | Body  | 400    | Default        |                                      |
| Input              | Mono   | Body  | 400    | `0.01em`       |                                      |
| Badge              | Mono   | Meta  | 400    | `0.02em`       |                                      |
| Phase label        | Sans   | Meta  | 500    | `0.01em`       |                                      |

## Spacing

Strict 4px grid. All spacing values are multiples of 4px. No in-between values.

| Stop    | Value | Tailwind | Role                                                    |
| ------- | ----- | -------- | ------------------------------------------------------- |
| **xs**  | 4px   | `1`      | Micro: icon gaps, tight label-to-value                  |
| **sm**  | 8px   | `2`      | Component internal: button gaps, table cell padding     |
| **md**  | 12px  | `3`      | Standard: card grid gap, control row gaps, form gaps    |
| **lg**  | 16px  | `4`      | Card padding, section padding, control groups           |
| **xl**  | 24px  | `6`      | Major separation: dialog padding, footer separator      |
| **2xl** | 32px  | `8`      | Page sections (`space-y-8`)                             |
| **3xl** | 40px  | `10`     | Hero spacing, responsive section gaps (`sm:space-y-10`) |

## Motion

| Token               | Value                           | Usage                       |
| ------------------- | ------------------------------- | --------------------------- |
| `--ease-out-expo`   | `cubic-bezier(0.16, 1, 0.3, 1)` | All transitions             |
| `--duration-fast`   | `150ms`                         | Hover, focus, color changes |
| `--duration-normal` | `250ms`                         | Theme switch                |
| `--duration-slow`   | `500ms`                         | Fade-in, stagger            |

### Animations

- **`strata-pulse`**: Opacity 1 → 0.4 → 1 over 2s. Used on active pipeline dots.
- **`strata-fade-in`**: Translate Y 8px → 0 + opacity 0 → 1 over `--duration-slow`. Entry animation for cards.
- **`strata-stagger`**: Children of `.strata-stagger` get `strata-fade-in` with 60ms delay increments.
- **`strata-lines-shift`**: Background position shift for hero decorative lines.

All animations respect `prefers-reduced-motion: reduce` (set to 0.01ms duration).

## Surfaces and depth

**Strategy: borders only.** No drop shadows. Depth is communicated through border + subtle background shifts.

| Surface        | Class / token            | Background                   | Border                           |
| -------------- | ------------------------ | ---------------------------- | -------------------------------- |
| Page           | `--color-bg`             | Warm off-white / deep cavern | None                             |
| Card           | `.strata-card`           | `--color-surface-raised`     | 1px `--color-border`, 8px radius |
| Card overlay   | `.strata-card::after`    | `--color-surface-overlay`    | Inherited from card              |
| Dialog         | `<dialog>`               | `--color-surface-raised`     | 1px `--color-border`, 8px radius |
| Input          | `<input>`                | `--color-surface-raised`     | 1px `--color-border`, 6px radius |
| Progress track | `.strata-progress-track` | `--color-bg-tertiary`        | 1px `--color-border`, 3px radius |

A subtle **noise texture** (`body::before`) gives all surfaces a stone grain feel at very low opacity (2.5% light, 4%
dark).

### Decorative elements

- **Strata line** (`.strata-line`): 1px horizontal gradient that fades at both ends. Used as header/footer separator.
- **Hero lines** (`.strata-hero-lines`): Repeating horizontal lines with radial mask, shifted with a slow animation.
  Background texture for the hero section.

## Component patterns

### Buttons

Three variants, all with `cursor: pointer` and `transition: all var(--duration-fast)`.

| Variant | Class          | Background       | Border                 | Text                     | Hover behavior               |
| ------- | -------------- | ---------------- | ---------------------- | ------------------------ | ---------------------------- |
| Primary | `.btn-primary` | `--color-accent` | Transparent            | White                    | Darker bg, translateY(-1px)  |
| Ghost   | `.btn-ghost`   | Transparent      | 1px `--color-border`   | `--color-text-secondary` | Bg tertiary, stronger border |
| Link    | `.btn-link`    | None             | Bottom 1px transparent | `--color-accent`         | Bottom border appears        |

All buttons have `:disabled` state at 50% opacity with `cursor: not-allowed`.

### Badge

`.strata-badge`: Pill-shaped (`border-radius: 999px`), mono font, 0.75rem, with icon + text. Used for status indicators
like "Last analyzed: 2025-01-15."

### Chip toggle

`.strata-chip`: Pill-shaped toggle buttons for chart view modes. `aria-pressed="true"` state fills with accent color and
white text.

### Cards

`.strata-card`: The primary container. White/raised surface, 1px border, 8px radius, with a subtle overlay `::after`
pseudo-element. Used for: summary stat cards (compact: `px-4 py-3.5`), progress panel (`p-5`), chart container, data
table wrapper, error alerts, cache manager.

Error cards override border color: `border-[var(--color-error)]`.

### Tables

`.strata-table`: Full-width, collapsed borders. Mono font throughout. Uppercase headers with wide tracking. Hover rows
get `--color-surface-overlay`. Wrapped in `.strata-scroll` for horizontal overflow with styled scrollbar.

### Inputs

Mono font, `--color-surface-raised` background, 6px radius. Border changes on focus (accent) and error (red).
Placeholder uses `--color-text-tertiary`.

### Progress bar

`.strata-progress-track` + `.strata-progress-fill`: 6px tall, rounded. Fill has a subtle white gradient overlay
(`::after`). Width transitions smoothly at 300ms. Accent color during clone, success color during analysis.

### Phase log

Vertical phase log with 6 real git phases (detect, count, compress, receive, resolve, analyze). Each row is a 2-column
grid: indicator column (dot + vertical connector line) and content column (label, detail text, optional progress bar).
Three dot states:

- **Done**: Success green dot with checkmark SVG, success label, green connector line below
- **Active**: Accent dot with pulse animation, primary text label
- **Pending**: Empty dot with border, tertiary text label, gray connector line below

Detail text (right-aligned): mono font, tabular-nums, tertiary color. Shows live loaded/total for determinate phases.
Progress bar shown only for active determinate phases. Footer shows total elapsed time and cancel button.

### Dialogs

Native `<dialog>` with `backdrop:bg-black/50`. Same surface treatment as cards. Used for keyboard shortcuts.

### Icons

Inline SVGs throughout — no icon library. Consistent style: 16px default, `stroke-width: 1.5--2`,
`stroke-linecap: round`, `stroke-linejoin: round`. Always `aria-hidden="true"` with adjacent text labels.

## Layout

- **Max width**: `max-w-5xl` (default), `2xl:max-w-7xl` (wide screens)
- **Page padding**: `px-4 sm:px-6`
- **Section spacing**: `space-y-8 sm:space-y-10`
- **Card padding**: `p-4` (16px) uniformly; dialog `p-6` (24px)
- **Summary grid**: `grid-cols-2 sm:grid-cols-3 lg:grid-cols-5` with `gap-3`
- **Chart height**: Responsive: `h-64 sm:h-80 md:h-96 lg:h-[28rem] xl:h-[32rem]`

## Accessibility

- Skip-to-content link in layout header
- `aria-label` on all interactive regions and icon-only buttons
- `aria-pressed` on toggle buttons (chips)
- `aria-sort` on sortable table headers
- `aria-live="polite"` on progress area for screen reader updates
- `aria-invalid` + `aria-describedby` on form inputs with errors
- `role="alert"` on error messages
- Focus ring: 3px accent outline + 2px bg gap + accent glow shadow
- High contrast mode: 4px outline width
- `prefers-reduced-motion`: all animations disabled
- Pattern fills toggle on chart for color blindness support
- Keyboard shortcut dialog (press `?`)
- 44px minimum touch target on interactive elements

## Writing style

See [style-guide.md](./style-guide.md) for full writing conventions. Key points for UI text:

- Sentence case for all titles and labels
- Friendly, informal, concise
- Active voice, no jargon
- Start UI actions with a verb
- Error messages: positive, actionable, specific
