# PagePin design system

PagePin has two surfaces that share one visual language:

- **Live UI**: the comment layer the content script draws on any page (`extension/content.js`).
- **Exported viewer**: the read-only layer baked into every export (`extension/viewer.js`).
- **Settings / onboarding**: `extension/options.html` (`options.js`), sharing the same colour tokens and system font stack in a standalone tab.

Both render inside shadow roots on top of pages we don't control. The styles come from one
string, `UI_CSS` in `content.js`. The viewer gets it as its `CSS` argument and adds a few
viewer-only rules in `VIEW_CSS`. This file describes those strings. When it and the code
disagree, the code wins: update this file.

## Principles

1. **The page's styles never reach us, and ours never reach the page.** `:host { all: initial; }`, every
   control starts from `all:unset`, and hosts set their layout with `!important` inline styles.
2. **Dark chrome, light content.** The floating controls (toolbar, pill, toast) are always near-black
   (`#18181c`) so they read on any page. Content surfaces (popovers, panel) follow the OS colour scheme.
3. **No fonts, images or icon fonts.** System font stack and inline SVG only. The export must open
   offline under a CSP that blocks everything remote, and emoji glyphs can't be relied on (they
   render as tofu on Linux).
4. **Stay on screen.** Popovers are capped at the viewport height, scroll inside, and get pulled up
   after render so their bottom stays visible.

## Tokens

Custom properties live on `.pp`, the root element inside each shadow root.

### Colour

| Token | Light | Dark | Use |
|---|---|---|---|
| `--accent` | `#5b4bff` | same | Pins, primary buttons, avatars, focus inside surfaces |
| `--accent-ink` | `#fff` | same | Text on accent |
| `--ink` | `#1b1b1f` | `#ececf1` | Body text |
| `--muted` | `#6b6b76` | `#a2a2ad` | Meta text, timestamps, icon buttons |
| `--line` | `#e4e4ea` | `#34343d` | Borders, dividers, icon-button hover |
| `--surface` | `#fff` | `#1d1d22` | Popover and panel background |
| `--surface-2` | `#f6f6f9` | `#26262d` | Popover header, hovered or active list item |
| `--resolved` | `#71717c` | `#6f6f7a` | Resolved pins and list numbers |

Fixed colours. These are hard-coded where they're used, and several (`#18181c`, `#ffbf00`) already
repeat across components; they're the first candidates to become tokens:

| Value | Use |
|---|---|
| `#18181c` | Chrome background: toolbar, pill, toast |
| `#2c2c33` / `#3a3a42` | Toolbar hover, separator, count badge |
| `#e8e8ee` | Toolbar button text |
| `#ffbf00` | Focus ring on dark chrome and on pins (amber reads on any page) |
| `#b54708` (dark `#fdb022`) | Viewer "assets couldn't be saved" warning (`.panel .sub.warn`) |
| `#fff1f1` / `#a11` (dark `#3a1d1f` / `#ffb4b4`) | Delete-confirm strip |
| `#d92d20` | Danger button |
| `#f1f1f4` / `#555` / `#ccc` | Export placeholder for iframes (background / text / dashed border) |

### Type

One stack everywhere: `ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`.

| Size / weight | Use |
|---|---|
| 14px / 600 | Panel title (`.panel h2`) |
| 13px / 400, line-height 1.45 | Base: comment bodies, textarea |
| 13px / 500 | Toolbar buttons, viewer pill |
| 12px / 600 | Pin numbers, popover header label, buttons |
| 12px / 400 | Meta, timestamps, panel sub-lines, toast |
| 11px | Hints, keyboard hints, count badges, list numbers, viewer badges |
| 10px / 600 | Avatar initials |

### Space, radius, shadow, motion

- **Spacing** is set per component, not from a scale. The common values are 2, 4, 6, 8, 10, 12, 14, 16
  and 20px. The floating chrome sits 16px from the viewport edge (toolbar 20px from the bottom).
- **Radius:** 4px (badges), 6px (icon buttons, small inputs), 7–8px (buttons, textarea, toast,
  toolbar buttons), 10px (viewer pill), 12px (popover, toolbar), 14px (panel). Pins are a teardrop:
  `50% 50% 50% 4px`, with the point at the anchor.
- **Shadow:** `--shadow` = `0 8px 28px rgba(15,15,30,.18), 0 1px 3px rgba(15,15,30,.12)` for every
  floating surface. Pins use their own `0 2px 8px rgba(0,0,0,.3)`.
- **Motion:** one transition, pin hover or active scale `1.12` over `.12s ease`. It's turned off under
  `prefers-reduced-motion`, which also makes `focus()` scroll instantly instead of smoothly.
- **Layers:** pins and popovers live in a zero-size absolute host at the document origin, so they
  scroll with the page. The panel, toolbar, pill and toast live in a fixed full-viewport host. In the
  viewer both hosts are promoted to the top layer (`popover="manual"`) after any captured page
  popovers, pins first and then the panel, so page popovers can't paint over them.
- **Pins under page chrome:** a pin reads as sitting just above the element it's attached to. When
  that element scrolls under a sticky or fixed element, or past the edge of its scroll box, the pin is
  trimmed there too, then hidden. At rest, and on elements that are themselves sticky or fixed, a pin
  may overlap its neighbours. Popovers are never trimmed. In the exported viewer the open pin isn't
  either: an overlay captured in the file can't be closed, so its list item must be able to show it.

## Components

| Component | Class | Notes |
|---|---|---|
| Pin | `.pin` | 30×30 teardrop with a 2px white border, numbered. States: `.active` and hover (scaled), `.resolved` (grey), `.draft` (white with an accent border), `:focus-visible` (3px amber ring). |
| Popover | `.pop` | 300px wide, `--surface`, 12px radius. Header `.head` (label + `.icons`), then `.msg` rows (`.who` with `.av`, `.name`, `.time`, then `.body`), then `.compose` in the live UI. In the live UI it stops 76px from the viewport bottom, clear of the toolbar. It scrolls inside, with `overscroll-behavior: contain`. |
| Icon button | `.ib` | 28×28, 6px radius, muted. Hover: `--line` background. `.on` turns it accent. 16px SVG. `.ib.sm` (24×24, 14px SVG) is used for per-reply delete in the live UI. |
| Button | `.btn` | Accent fill, 12px/600. `.ghost` (transparent, muted), `.danger` (red), `:disabled` (opacity .4). |
| Textarea | `.compose textarea` | Grows with its text from 60px to 480px (less on short viewports, so the buttons stay visible), then scrolls. `--line` border; on focus, accent border plus a 3px accent ring at 20%. |
| Toolbar | `.bar` | Live UI only. Dark chrome, bottom centre. Buttons with `aria-pressed`, `.primary` (white), `.sep`, `.count`, `.kbd`. |
| Panel | `.panel` | 320px side sheet, top right. `header` (h2, settings gear in live UI, `.sub`, `.tools` checkboxes), then `.list` of `.item` (`.num`, `.body`, `.meta`, viewer `.reply`), or `.empty`. The viewer variant is `min(320px, 100vw - 32px)` wide and adds `.badge`, `.src` link, `.warn`, and `.foot` (on `file://` URLs). |
| Viewer pill | `.open-btn` | Viewer only, top right, dark chrome, 16px inline SVG chat icon + "N comments". Shown when the panel is collapsed; collapsed by default under 600px. An open popover is kept below it. |
| Toast | `.toast` | Live UI only, `role="status"`, dark chrome, above the toolbar. |
| Delete confirm | `.confirm` | Live UI only, red strip at the top of a popover (thread delete) or inline inside a reply row (`.confirm.reply-confirm`). |

## States to cover

- **Empty:** `.empty` ("No comments to show.") when filters hide everything.
- **Long content:** a thread taller than the viewport scrolls inside its popover; a long title
  ellipsizes in `.panel .sub`.
- **Resolved:** grey pin and number, muted body, "· Resolved" in meta and header.
- **Lost assets:** the viewer panel shows a `.warn` line with the count.
- **Narrow (under 600px):** the viewer panel starts collapsed to the pill.

## Accessibility

- Target is WCAG 2.2 AA (4.5:1 for text) in both schemes. `test/hostile.js` checks the iframe
  placeholder and the lost-asset warning; nothing else is checked automatically.
- White numbers on `--resolved` are 4.8:1 in light (`#71717c`) and 5.1:1 in dark (`#6f6f7a`);
  this covers resolved pins and resolved list numbers. Light was `#9a9aa6` (2.8:1, below AA) until
  2026-12-19.
- Every control has a visible `:focus-visible` ring: amber on dark chrome and pins, accent inside
  light surfaces.
- Icon-only buttons carry `aria-label`; popovers are `role="dialog"` with a label; the panel is an
  `aside` labelled "Comments".
- Keyboard, both surfaces: `Esc` closes, and `Enter` on a list item focuses its pin.
- Keyboard, live UI only: `c` toggles comment mode, and Cmd/Ctrl+Enter posts.
- Keyboard, viewer only: `j`/`k` move between comments.
