// Runs at document_start on every page, before any page script, and does nothing until PagePin
// is switched on. It exists so PagePin's event isolation is registered FIRST on window: the
// page's own capture-phase shortcut, router and focus-trap handlers then can't see or eat
// keystrokes and clicks meant for PagePin's comment box.
(() => {
  const TYPES = ['keydown', 'keypress', 'keyup', 'beforeinput', 'input', 'click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'paste', 'copy', 'cut', 'focusin', 'focusout', 'compositionstart', 'compositionupdate', 'compositionend'];
  for (const t of TYPES) {
    addEventListener(t, (e) => { const f = globalThis.__pagepinIsolate; if (f) f(e); }, true);
  }
})();
