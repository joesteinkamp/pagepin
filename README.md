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

Comments are saved per page in `chrome.storage.local` (one key per comment, so several tabs
on the same page never overwrite each other), and survive reloads. A "page" is origin + path +
hash route + query string minus volatile params (tracking, paging, sort, filter, search, map
position), so `?page=2` or a search-as-you-type URL update doesn't hide your comments.

Each pin is anchored to the element you clicked (plus a relative offset) and a fingerprint of
it (tag, text, label/src, and the surrounding row's text), so it follows that element when the
layout reflows or a list re-renders, in the live page and in the export. PagePin also works on
top of open modal dialogs.

## What the export contains

- The DOM as you saw it, with every script and `on*` handler removed
- All CSS inlined in document order, read via the CSSOM, so CSS-in-JS (`insertRule`) styles,
  constructed/adopted sheets, `@import`s (with `layer()`/`supports()`/media) and cross-origin
  stylesheets are all captured
- Images (incl. `srcset` density, `blob:` and `<input type=image>`), CSS `url()`/`image-set()`
  assets, external SVG sprites, canvases, video posters and icons, as `data:` URLs
- Form values frozen, except secrets: passwords, hidden inputs, card / one-time-code fields and
  CSRF meta tags are dropped. The page URL is saved without its query string.
- A small read-only viewer: pins, thread popovers, a comments panel, show-resolved / hide-pins
  toggles, **j/k** to step through comments

### How the export stays safe

1. The page is cloned into an **inert document**, so page code (e.g. custom-element
   constructors) never runs against the copy and nothing loads while it's processed.
2. Assets are fetched by the service worker; **cross-origin requests never carry cookies**.
3. The result is serialized, **re-parsed with `DOMParser` and sanitized until stable**, so the
   sanitizer judges exactly the tree the recipient's browser will build (`</style>` breakouts,
   `java&#9;script:` URLs, declarative shadow DOM, `<xmp>`, doctype tricks are all covered by tests).
4. The export carries a strict **Content-Security-Policy**: only the viewer script (by hash)
   and inline `data:` assets may load. Assets that couldn't be inlined become blank boxes, never
   remote URLs, so opening an export makes **zero network requests** (no beacons, no font-based
   leaks of comment text).
5. The viewer is inserted last and the final file is re-parsed to prove it holds exactly one
   script (ours) and nothing the sanitizer would remove.
6. The file is streamed to an extension-only offscreen document and downloaded by the service
   worker, so the page never gets a handle on it (and exports over 64 MB work).

### Known limits

- Content inside other components' shadow DOM isn't captured
- `<iframe>`/`<object>`/`<embed>` become labelled placeholders; `<audio>` is dropped
- Assets are fetched without your cookies. An image that needs your session or a page referer
  (hotlink protection) and can't be read back from the page becomes a blank box of the same size
- Assets over 15 MB are skipped; fonts added only via `new FontFace()` aren't captured
- On tabs that were already open when PagePin was installed, a page's own window-level
  key handlers can still see keys until the tab is reloaded
- Pins re-anchor by element fingerprint (tag + text/src); if the element's content changes *and*
  its position in the DOM changes, the pin falls back to where it was placed

## Permissions

`activeTab` + `scripting` inject the UI only when you click the icon. A ~10-line `early.js`
runs at `document_start` on every page and does nothing until PagePin is on; it only exists so
PagePin's keyboard/focus isolation is registered before the page's own handlers. `storage` keeps comments.
`downloads` + `offscreen` save the export without exposing it to the page. `<all_urls>` host
access lets the exporter fetch cross-origin CSS, fonts and images to inline them.

## Test

```sh
export CHROME_PATH=/path/to/chromium NODE_PATH=$(npm root -g)
node test/e2e.js       # happy path: comment, reply, resolve, persist, export, open offline
node test/hostile.js   # regression suite: XSS/exfil vectors, leaks, cascade, SPA, keys, zoom
```

Both load the unpacked extension in headless Chromium. `e2e.js` uses `test/site/`;
`hostile.js` uses `test/hostile-site/` served from two origins (127.0.0.1:18811 and
localhost:18812) so cross-site behaviour is real. Every case in `hostile.js` was a reproduced bug.
`test/make-icons.js` regenerates `extension/icons/`.
