(() => {
  const AUTHOR_KEY = 'pagepin:author';
  const USER_ID_KEY = 'pagepin:userId';
  const AUTO_OPEN_KEY = 'pagepin:autoOpenSnapshot';

  const headingEl = document.getElementById('heading');
  const subtitleEl = document.getElementById('subtitle');
  const authorInput = document.getElementById('author');
  const autoOpenInput = document.getElementById('auto-open');
  const form = document.getElementById('settings-form');
  const statusEl = document.getElementById('status');
  const fileCard = document.getElementById('file-card');
  const fileLabel = document.getElementById('file-label');
  const fileText = document.getElementById('file-text');
  const fileActions = document.getElementById('file-actions');
  const openExtBtn = document.getElementById('open-ext-details');

  const isWelcome = new URLSearchParams(location.search).get('welcome') === '1';
  if (isWelcome) {
    document.title = 'Welcome to PagePin';
    headingEl.textContent = 'Welcome to PagePin';
    subtitleEl.textContent = 'Set your name so teammates recognize your comments and replies.';
  }

  let statusTimer = 0;
  function flashStatus(msg) {
    clearTimeout(statusTimer);
    statusEl.textContent = msg;
    statusTimer = setTimeout(() => { statusEl.textContent = ''; }, 2500);
  }

  async function load() {
    const defaults = await chrome.runtime.sendMessage({ type: 'pagepin:ensure-defaults' }).catch(() => null);
    const data = await chrome.storage.local.get([AUTHOR_KEY, USER_ID_KEY, AUTO_OPEN_KEY]);
    authorInput.value = typeof data[AUTHOR_KEY] === 'string' ? data[AUTHOR_KEY] : '';
    const autoOpen = data[AUTO_OPEN_KEY] !== undefined
      ? data[AUTO_OPEN_KEY]
      : (defaults && defaults[AUTO_OPEN_KEY]);
    autoOpenInput.checked = autoOpen !== false;
    if (isWelcome) authorInput.focus();
  }

  async function save() {
    const name = authorInput.value.trim();
    if (name === 'Me') {
      flashStatus('Please enter your real name — your own comments already show as “Me” to you.');
      authorInput.focus();
      return;
    }
    const autoOpen = !!autoOpenInput.checked;
    await chrome.storage.local.set({ [AUTHOR_KEY]: name, [AUTO_OPEN_KEY]: autoOpen });
    flashStatus('Saved');
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    save().catch(() => flashStatus('Could not save settings'));
  });

  autoOpenInput.addEventListener('change', () => {
    save().catch(() => flashStatus('Could not save settings'));
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes[AUTHOR_KEY] && document.activeElement !== authorInput) {
      authorInput.value = typeof changes[AUTHOR_KEY].newValue === 'string' ? changes[AUTHOR_KEY].newValue : '';
    }
    if (changes[AUTO_OPEN_KEY]) {
      autoOpenInput.checked = changes[AUTO_OPEN_KEY].newValue !== undefined ? !!changes[AUTO_OPEN_KEY].newValue : true;
    }
  });

  function checkFileAccess() {
    if (!chrome.extension || !chrome.extension.isAllowedFileSchemeAccess) {
      fileLabel.textContent = 'Local .html files';
      fileText.textContent = 'Check “Allow access to file URLs” in Chrome’s extension details to reply to downloaded exports.';
      fileActions.hidden = false;
      return;
    }
    chrome.extension.isAllowedFileSchemeAccess((allowed) => {
      fileCard.classList.remove('ok', 'warn');
      if (allowed) {
        fileCard.classList.add('ok');
        fileLabel.textContent = 'Local .html files — enabled';
        fileText.textContent = 'Enabled — downloaded .html exports open in reply mode automatically.';
        fileActions.hidden = true;
      } else {
        fileCard.classList.add('warn');
        fileLabel.textContent = 'Local .html files — action needed';
        fileText.textContent = 'To reply to downloaded .html files from disk, enable “Allow access to file URLs” in Chrome’s extension details.';
        fileActions.hidden = false;
      }
    });
  }

  openExtBtn.addEventListener('click', () => {
    chrome.tabs.create({ url: 'chrome://extensions/?id=' + chrome.runtime.id }).catch(() => {});
  });

  load().catch(() => {});
  checkFileAccess();
})();
