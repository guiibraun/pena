# Researching & dissecting references

Use references as structural data, not something to copy visually. Research with a specific design question ("how do top apps structure a dense filter bar?") before opening the canvas.

## 1. Pick the right source

| Designing… | Where to look | What to study |
| --- | --- | --- |
| Mobile & web app flows, states, edge cases | Mobbin (`mobbin.com`), Refero (`refero.design`), Screenlane (`screenlane.com`), live apps (Linear, Stripe, Vercel, Notion, Airbnb) | Navigation, empty/loading/error states, density, filters, settings |
| Landing pages, editorial & visual direction | Godly (`godly.website`), Land-book (`land-book.com`), Curated.design, Lapa Ninja | Hero framing, typographic scale, section rhythm, contrast shifts |

Avoid concept-only gallery shots for product UI — they hide long labels, real tables, navigation and error states.

## 2. Inspect in Pena's browser

1. Check `browser` in `get_app_state` first; reuse an already-open tab instead of duplicating it.
2. Open the reference at the target viewport (`browser_open` with `width: 1440, height: 900` for desktop or `390 × 844` for mobile), then call `browser_snapshot({ includeImage: true })` to see the composition.
3. Never eyeball fonts, colors or spacing from the image alone — read computed styles with `browser_evaluate`:

```js
(() => {
  const s = (el) => el ? getComputedStyle(el) : null;
  const pick = (el) => {
    const c = s(el); if (!c) return null;
    const r = el.getBoundingClientRect();
    return { font: c.fontFamily.split(',')[0], size: c.fontSize, weight: c.fontWeight,
      lh: c.lineHeight, ls: c.letterSpacing, color: c.color, bg: c.backgroundColor,
      radius: c.borderRadius, pad: c.padding, w: Math.round(r.width), h: Math.round(r.height) };
  };
  return {
    body: pick(document.body),
    h1: pick(document.querySelector('h1')),
    h2: pick(document.querySelector('h2')),
    p: pick(document.querySelector('main p, p')),
    btn: pick(document.querySelector('main button, main a[class*="btn"], button')),
    nav: pick(document.querySelector('header, nav')),
    aside: pick(document.querySelector('aside')),
    main: pick(document.querySelector('main')),
  };
})()
```

## 3. Dissect 4 structural layers

- **Layout & container math:** fixed max-width (e.g. `1200 px`) vs fluid; sidebar width; header height; column ratios; where the eye lands first and how it reaches the primary CTA.
- **Typography mechanics:** font pairing, scale ratio between hero / section heading / body / caption, negative tracking on large headings, line-height on body, and how few distinct text styles are used (usually 4–6).
- **Spacing & surfaces:** base-4/8 increments, tight intra-component padding vs generous inter-group gaps, whether grouping relies on whitespace, subtle surface steps, or `1 px` hairlines.
- **Visual rhythm:** where open whitespace frames dense content, and how consecutive sections contrast in layout or background tone.

## 4. Synthesize before drawing

- **Steal structure and proportion, never identity:** combine 2–3 references by role (e.g. layout/flow from A, typography/tone from B, density/surfaces from C). Never copy brand names, logos, copy or exact brand palettes unless the user explicitly asks to recreate that site.
- **Write a 5-line brief before the first `execute`:** lock the composition pattern, palette (page, surface, text, muted, border, 1 accent), font pair + scale, base `cornerRadius`, and spacing density.
