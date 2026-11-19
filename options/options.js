// MailBuddy — Options Page JavaScript
// Handles tab navigation, API key save/test, defaults management,
// and account connection status.

'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Tab Navigation
// ─────────────────────────────────────────────────────────────────────────────

document.querySelectorAll('.nav-item').forEach((item) => {
  item.addEventListener('click', () => {
    // Deactivate all
    document.querySelectorAll('.nav-item').forEach((n) => n.classList.remove('active'));
    document.querySelectorAll('.tab-section').forEach((s) => s.classList.remove('active'));

    // Activate clicked
    item.classList.add('active');
    const tabId = `tab-${item.dataset.tab}`;
    document.getElementById(tabId)?.classList.add('active');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Status Message Helper
// ─────────────────────────────────────────────────────────────────────────────

function showStatus(elementId, message, type = 'success', autoClear = true) {
  const el = document.getElementById(elementId);
  if (!el) return;

  const icons = {
    success: '✓',
    error:   '✕',
    loading: '⟳',
  };

  el.className = `status-message ${type}`;
  el.innerHTML = `<span>${icons[type] || '·'}</span> ${message}`;
  el.classList.remove('hidden');

  if (autoClear && type !== 'loading') {
    setTimeout(() => el.classList.add('hidden'), 4000);
  }
}

function hideStatus(elementId) {
  document.getElementById(elementId)?.classList.add('hidden');
}

// ─────────────────────────────────────────────────────────────────────────────
// API Key Tab
// ─────────────────────────────────────────────────────────────────────────────

const apiKeyInput = document.getElementById('input-api-key');
const modelInput  = document.getElementById('input-model');

// Load saved values
chrome.storage.sync.get(['geminiApiKey', 'geminiModel'], ({ geminiApiKey, geminiModel }) => {
  if (geminiApiKey) apiKeyInput.value = geminiApiKey;
  modelInput.value = geminiModel || 'gemini-3.8-flash';
});

// Toggle key visibility
document.getElementById('btn-toggle-key').addEventListener('click', () => {
  const isPassword = apiKeyInput.type === 'password';
  apiKeyInput.type = isPassword ? 'text' : 'password';

  const icon = document.getElementById('eye-icon');
  if (isPassword) {
    // Show "eye-off" icon
    icon.innerHTML = `<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/>`;
  } else {
    // Show "eye" icon
    icon.innerHTML = `<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>`;
  }
});

// Save API Key
document.getElementById('btn-save-key').addEventListener('click', async () => {
  const key   = apiKeyInput.value.trim();
  const model = modelInput.value.trim() || 'gemini-3.8-flash';

  if (!key) {
    showStatus('key-status', 'Please enter an API key.', 'error');
    return;
  }

  await chrome.storage.sync.set({ geminiApiKey: key, geminiModel: model });
  showStatus('key-status', 'API key and model saved successfully.', 'success');
});

// Test API Key
document.getElementById('btn-test-key').addEventListener('click', async () => {
  const key   = apiKeyInput.value.trim();
  const model = modelInput.value.trim() || 'gemini-3.8-flash';

  if (!key) {
    showStatus('key-status', 'Enter an API key first.', 'error');
    return;
  }

  showStatus('key-status', 'Testing connection…', 'loading', false);

  const response = await chrome.runtime.sendMessage({
    type: 'TEST_API_KEY',
    apiKey: key,
    model,
  });

  if (response?.success) {
    showStatus('key-status', `Connection successful! Model "${model}" is responding.`, 'success');
  } else {
    showStatus('key-status', `Test failed: ${response?.error || 'Unknown error'}`, 'error');
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Defaults Tab
// ─────────────────────────────────────────────────────────────────────────────

const defaultsSlider  = document.getElementById('defaults-slider-count');
const defaultsDisplay = document.getElementById('defaults-count-display');

function updateDefaultsSlider(value) {
  defaultsDisplay.textContent = value;
  const min = parseInt(defaultsSlider.min, 10);
  const max = parseInt(defaultsSlider.max, 10);
  const pct = ((value - min) / (max - min)) * 100;
  defaultsSlider.style.backgroundSize = `${pct}% 100%`;
}

// Load saved defaults
chrome.storage.sync.get({ defaultEmailCount: 20, defaultFormat: 'structured' }, (settings) => {
  defaultsSlider.value = settings.defaultEmailCount;
  updateDefaultsSlider(settings.defaultEmailCount);

  const formatRadio = document.querySelector(`input[name="default-format"][value="${settings.defaultFormat}"]`);
  if (formatRadio) formatRadio.checked = true;
});

defaultsSlider.addEventListener('input', () =>
  updateDefaultsSlider(parseInt(defaultsSlider.value, 10))
);

// Save defaults
document.getElementById('btn-save-defaults').addEventListener('click', async () => {
  const emailCount    = parseInt(defaultsSlider.value, 10);
  const formatRadio   = document.querySelector('input[name="default-format"]:checked');
  const defaultFormat = formatRadio?.value || 'structured';

  await chrome.storage.sync.set({ defaultEmailCount: emailCount, defaultFormat });
  showStatus('defaults-status', 'Default settings saved.', 'success');
});

// ─────────────────────────────────────────────────────────────────────────────
// Account Tab
// ─────────────────────────────────────────────────────────────────────────────

async function loadAccountInfo() {
  const response = await chrome.runtime.sendMessage({ type: 'GET_AUTH_STATUS' });
  const avatarEl  = document.getElementById('account-avatar');
  const emailEl   = document.getElementById('account-email');
  const statusEl  = document.getElementById('account-status');

  if (response?.authenticated && response.email) {
    avatarEl.textContent  = response.email.charAt(0).toUpperCase();
    emailEl.textContent   = response.email;
    statusEl.textContent  = '✓ Connected — Gmail read-only access granted';
    statusEl.style.color  = 'var(--success)';
  } else {
    avatarEl.textContent  = '?';
    emailEl.textContent   = 'Not connected';
    statusEl.textContent  = 'Connect via the MailBuddy side panel';
    statusEl.style.color  = 'var(--text-muted)';
  }
}

loadAccountInfo();

document.getElementById('btn-disconnect').addEventListener('click', async () => {
  const confirmDisconnect = confirm(
    'Disconnect your Gmail account from MailBuddy?\n\n' +
    'You will need to reconnect via the side panel to use MailBuddy again.'
  );

  if (!confirmDisconnect) return;

  const response = await chrome.runtime.sendMessage({ type: 'REVOKE_AUTH' });
  if (response?.success) {
    showStatus('account-status-msg', 'Gmail account disconnected successfully.', 'success');
    loadAccountInfo();
  } else {
    showStatus('account-status-msg', 'Failed to disconnect. Please try again.', 'error');
  }
});

// Reload account info when the Account tab is shown
document.querySelector('[data-tab="account"]').addEventListener('click', loadAccountInfo);
