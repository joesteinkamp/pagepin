// Assembles exports streamed from content scripts into blob: URLs for chrome.downloads.
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'pagepin-export' || !port.sender || port.sender.id !== chrome.runtime.id || !port.sender.tab) return;
  const parts = [];
  port.onMessage.addListener((m) => {
    if (m.chunk !== undefined) parts.push(m.chunk);
    if (m.done) {
      const url = URL.createObjectURL(new Blob(parts, { type: 'text/html' }));
      parts.length = 0;
      port.postMessage({ url });
    }
  });
});
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (!msg || msg.target !== 'pagepin-offscreen' || sender.id !== chrome.runtime.id) return;
  if (msg.type === 'revoke') URL.revokeObjectURL(msg.url);
});
