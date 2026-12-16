# Design systems (tokens, themes & libraries)

Build consistent, themeable `.pen` systems using semantic variables and reusable components — instead of hardcoding hex values and redrawing controls on every screen.

## 1. Check what already exists first

Before creating tokens or components, run `GetVariables()` and inspect top-level frames (`Get(document, { depth: 2 })`):
- **Linked library (`imports`):** reuse its `$alias:token` variables and `alias:componentId` components via `ref`. Never duplicate components or hardcode colors that the linked design system already provides.
- **Existing document tokens:** extend the existing naming convention instead of introducing a second naming scheme.

## 2. Token architecture in `.pen`

Keep the variable table lean: use **semantic tokens** directly in `document.variables` via `SetVariables` so themes switch cleanly. Add a separate primitive scale only when authoring a dedicated standalone design-system `.pen` file.

Name every semantic token by **role**, never by its light-mode appearance (`bg-canvas`, not `white`):

| Role | Recommended names |
| --- | --- |
| Surfaces | `bg-canvas`, `bg-surface`, `bg-subtle`, `bg-elevated` |
| Text | `text-primary`, `text-secondary`, `text-muted`, `text-on-accent` |
| Borders | `border-subtle`, `border-strong`, `border-focus` |
| Brand & status | `accent`, `accent-subtle`, `danger`, `success`, `warning` |
| Radii / spacing (optional) | `radius-sm`, `radius-md`, `radius-lg` |

- Bind repeated colors and numbers with `"$name"` — never hardcode raw hex values inside components when a semantic token exists.
- Never borrow a token outside its role (e.g. using `$border-subtle` as text color).

## 3. Light & Dark themes

Store theme variants directly on each semantic variable:

```js
SetVariables({
  "bg-canvas":  { type: "color", value: [{ value: "#FFFFFF" }, { value: "#0B0C0E", theme: { Mode: "Dark" } }] },
  "bg-surface": { type: "color", value: [{ value: "#F7F8FA" }, { value: "#14161A", theme: { Mode: "Dark" } }] },
  "text-primary": { type: "color", value: [{ value: "#111318" }, { value: "#F3F4F6", theme: { Mode: "Dark" } }] },
  "border-subtle": { type: "color", value: [{ value: "#E5E7EB" }, { value: "#24272F", theme: { Mode: "Dark" } }] },
  "accent":     { type: "color", value: [{ value: "#2563EB" }, { value: "#60A5FA", theme: { Mode: "Dark" } }] },
});
```

- **Tune, don't mechanically invert:** dark surfaces step slightly lighter as elevation rises (`bg-canvas` < `bg-surface` < `bg-elevated`), borders stay subtle, and accents use slightly higher lightness / lower saturation to stay legible.
- **Verify contrast in both modes:** check `text-primary`/`text-secondary` against every surface token in Light and Dark (`≥ 4.5:1` for body text).
- To preview a dark screen, copy it with `theme: { Mode: "Dark" }`.

## 4. Component-first workflow

1. **Create a `"Components"` frame** to the left of (or above) the screens, organized into labeled vertical rows (`Buttons`, `Inputs`, `Badges`, `Navigation`, `Cards`).
2. **Build core primitives first** with `reusable: true`: `Button / Primary`, `Button / Secondary`, `Button / Ghost`, `Input / Default`, `Badge`, `NavItem`, `ListRow`. Keep names clear (`<Component> / <Variant>`).
3. **Compose screens with `ref` instances** and customize text/icons via `descendants` overrides. When a design changes, update the source component once so every screen stays in sync.
4. **Avoid token bloat:** components should reference semantic tokens directly; only add a component-specific token when a control genuinely deviates from the system.
