# Interface craft & review

Visual polish, spacing, typography, color, copy and accessibility rules for `.pen` screens — plus how to review a finished screen.

## Visual details

- **Concentric radii:** `outer cornerRadius = inner cornerRadius + padding`. Mismatched nested corners (e.g. `16` card with `12` padding and `16` inner button) look pinched.
- **Optical over geometric alignment:** nudge asymmetric shapes optically — play triangles slightly right, buttons with a leading icon slightly tighter on the icon side.
- **Shadows for elevation, strokes for structure:** use subtle layered `shadow` effects for raised cards/popovers/buttons; reserve `stroke` for dividers, input outlines, and selected/focus states.
- **Image outlines:** give photos and thumbnails a subtle `1 px` inner `stroke` (`#0000001A` in light mode, `#FFFFFF1A` in dark mode) — pure neutral, never a tinted gray, so edges stay crisp on any background.
- **Icons:** match visual weight to adjacent text (lighter stroke beside 400 text, heavier beside 600). Use outline icons by default and filled icons only for the active/selected state. Never mix icon libraries on one screen.

## Spacing & grouping

- **Space first, lines last:** group with negative space first, subtle surface fills second, divider lines last — only where space alone can't carry the structure.
- **2× grouping rule:** the `gap` between groups must be at least 2× the `gap` within a group (e.g. `8` inside a group → `16+` between groups).
- **Shared alignment edges:** pick vertical alignment edges and stick to them; stray 2–4 px offsets read as noise.
- **Controls look interactive:** buttons, tabs and inputs need a fill, border or clear action zone — never style them identically to static text.
- **Breathing room between targets:** leave at least `12 px` between adjacent bordered/filled controls and `24 px` around borderless icon-only or text controls.
- **Hint at hidden content:** in horizontal carousels or scrollable strips, let the next item peek `16–32 px` past the edge or show a visible cue.
- **Room for growth:** never size text containers tightly to one short string; leave horizontal room so longer labels or translations don't clip.

## Typography

- **Pair for contrast, not similarity:** at most two families — e.g. display/serif heading with clean sans body, never two near-identical sans-serifs.
- **Weights by size:** keep `fontWeight` at `400`+ below `18 px`. Thin/light weights (`< 300`) are display-only (`28 px`+).
- **Consistent scale:** stick to a small set of sizes and descend cleanly by heading level — a child heading must never overpower its parent.
- **`lineHeight` by role:** headings tight (`~1.1–1.2`), body comfortable (`1.5–1.6`). Any text that wraps to 3+ lines needs at least `1.4`.
- **`letterSpacing` by size:** slightly negative on large display headings (`-0.5` to `-1.5` px), slight positive on small uppercase labels (`0.5` to `1` px), `0` on body text.
- **Cap the measure:** keep body paragraphs around 60–75 characters per line (`width` ~`560–680` at `16 px`).
- **Smart punctuation:** use curly quotes in prose, en dash (`–`) for ranges (`2024–2026`), em dash (`—`) for breaks, and the ellipsis character (`…`).

## Color & contrast

- **One color, one meaning:** never reuse the link or accent color decoratively, and never reuse an error/success hue for unrelated badges.
- **One filled primary action per view:** fill only the main CTA with the accent color; keep secondary actions neutral (ghost, subtle fill or outline).
- **Contrast floors (WCAG AA):** normal text ≥ `4.5:1`, large text (`≥ 24 px` or `≥ 19 px` bold) and UI controls/borders ≥ `3:1` against their actual background.
- **Dark mode isn't an inversion:** adjust lightness and lower chroma on dark surfaces instead of mechanically flipping light tokens; recheck every foreground/background pair.
- **Semantic tokens by role:** bind `$variables` by meaning (`$text-primary`, `$border-subtle`), never borrow a divider color for readable text.

## Interface copy

- **One voice, tone matches stakes:** warm/light for onboarding and empty states; neutral/minimal for routine UI and settings; calm, plain and zero playfulness for errors and destructive confirmations.
- **Direct address:** speak to `"you"`, not `"the user"`. Avoid `"we"` in errors (`"Unable to save"` over `"We're having trouble saving"`).
- **Verb-first buttons:** name the exact action (`"Save draft"`, `"Create project"`). Destructive confirmations repeat the consequence (`"Delete project"` / `"Cancel"`, never `"OK"` / `"Yes"`).
- **Consistent flow words:** pick `"Continue"` or `"Next"` for multi-step flows and stick to it.
- **Descriptive links:** make link text clear out of context (`"Read billing docs"`, never `"Click here"` or bare `"Learn more"`).
- **One capitalization policy:** pick sentence case (default) or title case per element type and keep it consistent (`"Save changes"` beside `"Discard changes"`).
- **Toggles describe the ON state:** `"Send read receipts"`, never a negative (`"Don't send read receipts"`).
- **Actionable inline errors:** place errors next to the failing field and say how to fix them (`"Use at least 8 characters"`, never `"Invalid password"` or `"Oops! Something went wrong!"`).
- **Forward-looking empty states:** explain what lives here and give one next action (`"No projects yet"` + short explanation + `"Create project"`). Search empty states repeat the query and offer `"Clear filters"`.
- **Placeholders are examples, not labels:** show format hints (`name@example.com`) while keeping a visible label above every input.

## Accessibility

- **Hit areas:** aim for `≥ 44×44` on touch and `≥ 40×40` on desktop (never below `24×24`); adjacent hit areas must not overlap.
- **Visible focus:** draw focus states with a `≥ 2 px` solid ring that contrasts against every adjacent surface.
- **Never color alone:** every status (error, success, warning, active) needs a redundant cue — icon, text label or underline.
- **Submit enabled:** keep form submit buttons enabled by default and validate on submit; only disable with a loading state while the request runs.

## Reviewing a screen

When asked to review or critique a design, stay read-only unless the user also asks to fix it. Inspect `TakeScreenshot` and the node tree in this order so foundational issues aren't hidden by polish:

1. **Layout & clipping:** collapsed frames, clipped text/content, broken alignment, overflowing rows.
2. **Accessibility & contrast:** text/control contrast, hit areas, color-only status, missing input labels.
3. **Hierarchy & spacing:** dominant region, 2× grouping gap, competing CTAs, crowded controls.
4. **Copy & typography:** button verbs, error/empty-state clarity, consistent scale, line-height, measure.
5. **Visual details:** concentric radii, optical alignment, shadow vs stroke, icon consistency.

Report concrete findings ranked by severity (`HIGH` blocks/clips/misleads/fails contrast, `MEDIUM` harms hierarchy/scanning/consistency, `LOW` isolated polish), citing the exact screen/node and the concrete fix. Consolidate repeated systemic issues into one item.
