# PagePin

A Chrome extension for leaving Figma-style comment pins on any web page, then exporting
a **single self-contained HTML file**: the page snapshot with every comment baked in.

## Install (unpacked)

1. `chrome://extensions` → turn on **Developer mode**
2. **Load unpacked** → pick the `extension/` folder
3. Pin the PagePin icon to the toolbar

## Use

| Action | How |
|---|---|
| Turn PagePin on/off | Toolbar icon or **Alt+Shift+C** |
| Comment mode | **C** (or the Comment button), then click anywhere |
| Post | **⌘/Ctrl+Enter** or Post |
| Reply / resolve / delete | Click a pin |
| All comments, your name | List button in the toolbar |
| Export | **Done · Export HTML** → downloads `pagepin-<host>-<date>.html` |

Comments are saved per URL in `chrome.storage.local`, so they survive reloads. Each pin is
anchored to the element you clicked (plus a relative offset), so it follows that element
when the layout reflows, in the live page and in the export.

## What the export contains

- The DOM as you saw it, with page scripts and `on*` handlers removed
- All CSS inlined in document order, read via the CSSOM, so CSS-in-JS (`insertRule`) styles,
  `@import`s, and cross-origin stylesheets are all captured
- Images, CSS `url()` assets (backgrounds, fonts), canvases, video posters and favicon as `data:` URLs
- Form values frozen (passwords and file inputs excluded)
- A small read-only viewer: pins, thread popovers, a comments panel, show-resolved / hide-pins
  toggles, **j/k** to step through comments

It opens offline and makes zero network requests (verified in the e2e test).

### Known limits

- Content inside other components' shadow DOM isn't captured
- `<iframe>`s become labelled placeholders; `<audio>`, `<embed>`, `<object>` are dropped
- Assets over 15 MB are skipped (left as absolute URLs)
- Lazy-loaded images that never loaded are captured as whatever the browser had

## Permissions

`activeTab` + `scripting` inject the UI only when you click the icon. `storage` keeps comments.
`<all_urls>` host access lets the exporter fetch cross-origin CSS, fonts and images to inline them.

## Test

```sh
CHROME_PATH=/path/to/chromium NODE_PATH=$(npm root -g) node test/e2e.js
```

Loads the extension in headless Chromium against `test/site/`, drops/replies/resolves comments,
exports, then opens the export with the network blocked and checks styles, pins and zero requests.
`test/make-icons.js` regenerates `extension/icons/`.
