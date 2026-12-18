// Holds blob URLs for exports; the service worker hands them to chrome.downloads.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== 'pagepin-offscreen' || sender.id !== chrome.runtime.id) return;
  if (msg.type === 'blob') sendResponse({ url: URL.createObjectURL(new Blob([msg.html], { type: 'text/html' })) });
  if (msg.type === 'revoke') { URL.revokeObjectURL(msg.url); sendResponse({}); }
});
