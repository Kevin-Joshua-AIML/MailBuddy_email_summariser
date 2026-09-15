// MailBuddy — Side Panel JavaScript
// Manages screen transitions, form state, port-based progress streaming,
// summary rendering, and clipboard/export functionality.

'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// State
// ─────────────────────────────────────────────────────────────────────────────

const state = {
  currentFormat: 'structured',
  lastSummary: null,     // Raw summary text from Gemini
  allSummaries: {},      // Cached: { structured: '...', timeline: '...', bullets: '...' }
  lastSearchQuery: null, // The raw query the user typed
  lastSearchMode: null,  // 'sender' | 'topic'
  lastEmailCount: 0,
  activePort: null,
};

// ─────────────────────────────────────────────────────────────────────────────
// Screen Management
// ─────────────────────────────────────────────────────────────────────────────

const screens = {
  auth:    document.getElementById('screen-auth'),
  input:   document.getElementById('screen-input'),
  loading: document.getElementById('screen-loading'),
  results: document.getElementById('screen-results'),
};

function showScreen(name) {
  Object.entries(screens).forEach(([key, el]) => {
    el.classList.toggle('active', key === name);
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Init — check auth and API key status on panel open
// ─────────────────────────────────────────────────────────────────────────────

async function init() {
  // Check auth status
  const authStatus = await chrome.runtime.sendMessage({ type: 'GET_AUTH_STATUS' });

  if (!authStatus?.authenticated) {
    showScreen('auth');
    return;
  }

  // Auth is good — show input screen
  populateUserChip(authStatus.email);
  showScreen('input');

  // Check API key
  const { geminiApiKey } = await chrome.storage.sync.get('geminiApiKey');
  const noKeyWarning = document.getElementById('no-key-warning');
  if (!geminiApiKey) {
    noKeyWarning.classList.remove('hidden');
  } else {
    noKeyWarning.classList.add('hidden');
  }

  // Try to get sender from active Gmail tab
  tryAutoDetectSender();

  // Restore default email count from settings
  const { defaultEmailCount } = await chrome.storage.sync.get({ defaultEmailCount: 20 });
  const slider = document.getElementById('slider-count');
  slider.value = defaultEmailCount;
  updateSlider(defaultEmailCount);
}

function populateUserChip(email) {
  if (!email) return;
  const initials = document.getElementById('user-avatar-initials');
  const emailDisplay = document.getElementById('user-email-display');
  initials.textContent = email.charAt(0).toUpperCase();
  emailDisplay.textContent = email.split('@')[0]; // Show only username part
}

async function tryAutoDetectSender() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !tab.url?.includes('mail.google.com')) return;

    const response = await chrome.tabs.sendMessage(tab.id, { type: 'GET_CURRENT_SENDER' });
    if (response?.email) {
      prefillSender(response.email);
    }
  } catch {
    // Content script not ready or no Gmail tab — silently ignore
  }
}

function prefillSender(email) {
  const input = document.getElementById('input-sender');
  const badge = document.getElementById('detected-badge');
  // Wrap as from: operator so the raw query passthrough works correctly
  input.value = `from:${email}`;
  badge.classList.remove('hidden');
}

// ─────────────────────────────────────────────────────────────────────────────
// Auth Screen
// ─────────────────────────────────────────────────────────────────────────────

document.getElementById('btn-connect').addEventListener('click', async () => {
  const btn = document.getElementById('btn-connect');
  btn.disabled = true;
  btn.textContent = 'Connecting…';

  const response = await chrome.runtime.sendMessage({ type: 'AUTHENTICATE' });

  if (response?.success) {
    populateUserChip(response.email);
    showScreen('input');
    init(); // Re-run init to check API key, detect sender, etc.
  } else {
    btn.disabled = false;
    btn.innerHTML = `
      <svg width="18" height="18" viewBox="0 0 18 18" class="google-icon">
        <path d="M16.51 8H8.98v3h4.3c-.18 1-.74 1.48-1.6 2.04v2.01h2.6a7.8 7.8 0 0 0 2.38-5.88c0-.57-.05-.66-.15-1.18z" fill="#4285F4"/>
        <path d="M8.98 17c2.16 0 3.97-.72 5.3-1.94l-2.6-2a4.8 4.8 0 0 1-7.18-2.54H1.83v2.07A8 8 0 0 0 8.98 17z" fill="#34A853"/>
        <path d="M4.5 10.52a4.8 4.8 0 0 1 0-3.04V5.41H1.83a8 8 0 0 0 0 7.18l2.67-2.07z" fill="#FBBC05"/>
        <path d="M8.98 4.18c1.17 0 2.23.4 3.06 1.2l2.3-2.3A8 8 0 0 0 1.83 5.4L4.5 7.49a4.77 4.77 0 0 1 4.48-3.3z" fill="#EA4335"/>
      </svg>
      Connect Gmail Account`;
    alert(`Auth failed: ${response?.error || 'Unknown error'}`);
  }
});

document.getElementById('btn-auth-settings').addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});

// ─────────────────────────────────────────────────────────────────────────────
// Input Screen
// ─────────────────────────────────────────────────────────────────────────────

// Settings button
document.getElementById('btn-open-settings').addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});

// Warning banner settings link
document.getElementById('warning-settings-link').addEventListener('click', (e) => {
  e.preventDefault();
  chrome.runtime.openOptionsPage();
});

// Slider
const slider = document.getElementById('slider-count');
slider.addEventListener('input', () => updateSlider(parseInt(slider.value, 10)));

function updateSlider(value) {
  document.getElementById('count-display').textContent = value;
  // Update the filled track width
  const min = parseInt(slider.min, 10);
  const max = parseInt(slider.max, 10);
  const pct = ((value - min) / (max - min)) * 100;
  slider.style.backgroundSize = `${pct}% 100%`;
}

// Format cards
document.querySelectorAll('.format-card').forEach((card) => {
  card.addEventListener('click', () => {
    document.querySelectorAll('.format-card').forEach((c) => c.classList.remove('active'));
    card.classList.add('active');
    state.currentFormat = card.dataset.format;
  });
});

// Sender input — clear auto-detected badge on manual edit
document.getElementById('input-sender').addEventListener('input', () => {
  document.getElementById('detected-badge').classList.add('hidden');
});

// Summarize button
document.getElementById('btn-summarize').addEventListener('click', startSummarization);

async function startSummarization() {
  const searchQuery = document.getElementById('input-sender').value.trim();
  const maxResults  = parseInt(document.getElementById('slider-count').value, 10);
  const format      = state.currentFormat;

  // Any non-empty string is valid (keywords, email addresses, Gmail operators)
  if (!searchQuery) {
    document.getElementById('input-sender').focus();
    document.getElementById('input-sender').style.borderColor = 'var(--error)';
    setTimeout(() => { document.getElementById('input-sender').style.borderColor = ''; }, 1500);
    return;
  }

  // Reset summaries cache since this is a new search
  state.allSummaries    = {};
  state.lastSearchQuery = searchQuery;
  state.lastSearchMode  = null;  // Will be set from RESULT payload
  state.lastEmailCount  = 0;
  state.lastSummary     = null;

  showScreen('loading');
  resetLoadingSteps();

  // Open a port to the background worker for real-time progress
  if (state.activePort) {
    try { state.activePort.disconnect(); } catch { /* ignore */ }
  }

  state.activePort = chrome.runtime.connect({ name: 'mailbuddy-summarize' });

  state.activePort.onMessage.addListener((msg) => {
    if (msg.type === 'PROGRESS') handleProgress(msg);
    if (msg.type === 'RESULT')   handleResult(msg);
    if (msg.type === 'ERROR')    handleError(msg.message);
  });

  state.activePort.onDisconnect.addListener(() => {
    // Port disconnected unexpectedly (e.g., service worker restarted)
    if (screens.loading.classList.contains('active')) {
      handleError('Connection lost. Please try again.');
    }
  });

  state.activePort.postMessage({ type: 'SUMMARIZE', searchQuery, maxResults, format });
}

// ─────────────────────────────────────────────────────────────────────────────
// Loading Screen
// ─────────────────────────────────────────────────────────────────────────────

function resetLoadingSteps() {
  for (let i = 1; i <= 5; i++) {
    const step = document.getElementById(`step-${i}`);
    if (step) {
      step.classList.remove('active', 'done');
      const detail = document.getElementById(`step-${i}-detail`);
      if (detail) detail.textContent = '';
    }
  }
}

function handleProgress({ step, message, detail }) {
  // Mark all previous steps as done
  for (let i = 1; i < step; i++) {
    const prev = document.getElementById(`step-${i}`);
    if (prev) { prev.classList.remove('active'); prev.classList.add('done'); }
  }

  // Mark current step as active
  const current = document.getElementById(`step-${step}`);
  if (current) {
    current.classList.add('active');
    const detailEl = document.getElementById(`step-${step}-detail`);
    if (detailEl && detail) detailEl.textContent = detail;
  }
}

// Cancel button
document.getElementById('btn-cancel').addEventListener('click', () => {
  if (state.activePort) {
    try { state.activePort.disconnect(); } catch { /* ignore */ }
    state.activePort = null;
  }
  showScreen('input');
});

// ─────────────────────────────────────────────────────────────────────────────
// Results Screen
// ─────────────────────────────────────────────────────────────────────────────

function handleResult({ summary, emailCount, searchQuery, searchMode, format }) {
  // Mark all steps done
  for (let i = 1; i <= 5; i++) {
    const step = document.getElementById(`step-${i}`);
    if (step) { step.classList.remove('active'); step.classList.add('done'); }
  }

  state.lastSummary     = summary;
  state.lastEmailCount  = emailCount;
  state.lastSearchQuery = searchQuery;
  state.lastSearchMode  = searchMode;

  // Cache this summary under its format
  state.allSummaries[format] = summary;

  // Update results header — adapt label to search mode
  if (searchMode === 'topic') {
    document.getElementById('results-sender-display').textContent = `"${searchQuery}"`;
    document.getElementById('results-count-display').textContent  =
      `${emailCount} email${emailCount !== 1 ? 's' : ''} found`;
  } else {
    // Sender mode: strip the auto-prepended from: for display
    const displayQuery = searchQuery.startsWith('from:')
      ? searchQuery.slice(5)
      : searchQuery;
    document.getElementById('results-sender-display').textContent = displayQuery;
    document.getElementById('results-count-display').textContent  =
      `${emailCount} email${emailCount !== 1 ? 's' : ''} analyzed`;
  }

  // Render the summary content
  renderSummary(summary, format);

  // Set the active format tab
  document.querySelectorAll('.result-tab').forEach((tab) => {
    tab.classList.toggle('active', tab.dataset.tab === format);
    tab.setAttribute('aria-selected', tab.dataset.tab === format ? 'true' : 'false');
  });
  state.currentFormat = format;

  // Short delay so user sees the last progress step before switching
  setTimeout(() => showScreen('results'), 400);
}

function handleError(message) {
  // Mark loading screen as inactive
  showScreen('results');

  const content = document.getElementById('summary-content');
  content.innerHTML = `
    <div class="error-card">
      <div class="error-title">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
          <circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>
        </svg>
        Something went wrong
      </div>
      <p class="error-message">${escapeHtml(message)}</p>
      <span class="error-retry" id="error-retry-btn">← Try again</span>
    </div>
  `;

  document.getElementById('error-retry-btn')?.addEventListener('click', () => showScreen('input'));
  document.getElementById('results-sender-display').textContent = 'Error';
  document.getElementById('results-count-display').textContent  = '';
}

// Back button
document.getElementById('btn-back').addEventListener('click', () => showScreen('input'));

// Format tab switching (re-requests Gemini only if not cached)
document.querySelectorAll('.result-tab').forEach((tab) => {
  tab.addEventListener('click', async () => {
    const format = tab.dataset.tab;
    if (format === state.currentFormat) return;

    document.querySelectorAll('.result-tab').forEach((t) => {
      t.classList.toggle('active', t === tab);
      t.setAttribute('aria-selected', t === tab ? 'true' : 'false');
    });

    state.currentFormat = format;

    // Serve from cache if available
    if (state.allSummaries[format]) {
      renderSummary(state.allSummaries[format], format);
      return;
    }

    // Otherwise re-run the summarization with the new format
    document.getElementById('summary-content').innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">✦</div>
        <div class="empty-text">Generating ${format} view…</div>
      </div>
    `;

    // Re-use the search query/mode from state (they haven't changed)
    const searchQuery = state.lastSearchQuery;
    const maxResults  = parseInt(document.getElementById('slider-count').value, 10);

    showScreen('loading');
    resetLoadingSteps();

    if (state.activePort) {
      try { state.activePort.disconnect(); } catch { /* ignore */ }
    }

    state.activePort = chrome.runtime.connect({ name: 'mailbuddy-summarize' });
    state.activePort.onMessage.addListener((msg) => {
      if (msg.type === 'PROGRESS') handleProgress(msg);
      if (msg.type === 'RESULT')   handleResult(msg);
      if (msg.type === 'ERROR')    handleError(msg.message);
    });
    state.activePort.postMessage({ type: 'SUMMARIZE', searchQuery, maxResults, format });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Summary Renderer (Markdown-like → structured HTML)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Parses the LLM's output and renders it as structured HTML cards.
 * If the output doesn't match expected section headers, falls back to
 * a basic pre-formatted view.
 */
function renderSummary(text, format) {
  const content = document.getElementById('summary-content');

  try {
    if (format === 'structured') {
      content.innerHTML = renderStructured(text);
    } else if (format === 'timeline') {
      content.innerHTML = renderTimeline(text);
    } else {
      content.innerHTML = renderBullets(text);
    }
  } catch {
    // Fallback: display raw text
    content.innerHTML = `<div class="summary-section"><div class="section-body"><p style="white-space:pre-wrap">${escapeHtml(text)}</p></div></div>`;
  }
}

/** Parses structured format with ### OVERVIEW / KEY DECISIONS / etc. */
function renderStructured(text) {
  // Covers both sender-mode sections and topic-mode sections
  const sectionConfig = {
    'OVERVIEW':           { cls: 'overview',  icon: '○', label: 'Overview' },
    'KEY DECISIONS':      { cls: 'decisions', icon: '◈', label: 'Key Decisions' },
    'ACTION ITEMS':       { cls: 'actions',   icon: '☐', label: 'Action Items' },
    'ACTION ITEMS & NEXT STEPS': { cls: 'actions', icon: '☐', label: 'Action Items & Next Steps' },
    'OPEN QUESTIONS':     { cls: 'questions', icon: '?', label: 'Open Questions' },
    'NEXT STEPS':         { cls: 'nextsteps', icon: '→', label: 'Next Steps' },
    // Topic mode sections
    'TOPIC SUMMARY':      { cls: 'overview',  icon: '○', label: 'Topic Summary' },
    'KEY ITEMS':          { cls: 'decisions', icon: '◈', label: 'Key Items & Highlights' },
    'KEY ITEMS & HIGHLIGHTS': { cls: 'decisions', icon: '◈', label: 'Key Items & Highlights' },
    "WHO'S INVOLVED":     { cls: 'questions', icon: '👥', label: "Who's Involved" },
    'DEADLINES & DATES':  { cls: 'nextsteps', icon: '📅', label: 'Deadlines & Dates' },
  };

  const sections = parseMarkdownSections(text);
  if (sections.length === 0) return fallbackBlock(text);

  return sections.map(({ heading, body }) => {
    const key = heading.toUpperCase();
    const cfg = Object.entries(sectionConfig).find(([k]) => key.includes(k))?.[1]
      || { cls: 'overview', icon: '·', label: heading };

    const bodyHtml = (heading.toUpperCase().includes('ACTION ITEMS'))
      ? renderActionItems(body)
      : renderBulletList(body);

    return `
      <div class="summary-section">
        <div class="section-heading ${cfg.cls}">
          <span>${cfg.icon}</span> ${cfg.label}
        </div>
        <div class="section-body">${bodyHtml}</div>
      </div>`;
  }).join('');
}

/** Parses timeline format: **Date** — Summary */
function renderTimeline(text) {
  const lines = text.split('\n');
  let entries = [];
  let current = null;

  for (const line of lines) {
    // Match **Date** — text  or  **Date**: text
    const dateMatch = line.match(/^\*\*([^*]+)\*\*\s*[—–-]\s*(.*)$/);
    if (dateMatch) {
      if (current) entries.push(current);
      current = { date: dateMatch[1].trim(), text: dateMatch[2].trim() };
    } else if (current && line.trim() && !line.startsWith('#')) {
      current.text += ' ' + line.trim();
    } else if (line.startsWith('### ') && !current) {
      // Skip the "### TIMELINE" header line
    }
  }
  if (current) entries.push(current);

  if (entries.length === 0) return fallbackBlock(text);

  const entriesHtml = entries.map((e) => `
    <div class="timeline-entry">
      <div class="timeline-date">${escapeHtml(e.date)}</div>
      <div class="timeline-text">${escapeHtml(e.text)}</div>
    </div>`).join('');

  return `
    <div class="summary-section">
      <div class="section-heading timeline"><span>◉</span> Email Timeline</div>
      <div class="section-body">${entriesHtml}</div>
    </div>`;
}

/** Parses bullets format: - item */
function renderBullets(text) {
  const sections = parseMarkdownSections(text);
  const bullets  = [];

  for (const { body } of sections) {
    for (const line of body.split('\n')) {
      const trimmed = line.replace(/^[-•*]\s*/, '').trim();
      if (trimmed) bullets.push(trimmed);
    }
  }

  if (bullets.length === 0) {
    // Try parsing raw bullet lines without sections
    for (const line of text.split('\n')) {
      if (/^[-•*]\s/.test(line)) bullets.push(line.replace(/^[-•*]\s*/, '').trim());
    }
  }

  if (bullets.length === 0) return fallbackBlock(text);

  const items = bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join('');
  return `
    <div class="summary-section">
      <div class="section-heading bullets"><span>◆</span> Key Points</div>
      <div class="section-body"><ul>${items}</ul></div>
    </div>`;
}

// ─ Helpers ───────────────────────────────────────────────────────────────────

/**
 * Splits LLM output on ### Section Headers into an array of {heading, body} objects.
 */
function parseMarkdownSections(text) {
  const parts = text.split(/^###\s+/m).filter(Boolean);
  return parts.map((part) => {
    const newlineIdx = part.indexOf('\n');
    if (newlineIdx === -1) return { heading: part.trim(), body: '' };
    return {
      heading: part.slice(0, newlineIdx).trim(),
      body:    part.slice(newlineIdx + 1).trim(),
    };
  });
}

/** Renders a bullet list from a text block. */
function renderBulletList(text) {
  const lines = text.split('\n').filter((l) => l.trim());
  if (lines.length === 0) return '<p style="color:var(--text-muted);font-style:italic">None identified</p>';

  const items = lines
    .filter((l) => l.trim() && l.trim() !== '-')
    .map((l) => {
      const clean = l.replace(/^[-•*]\s*/, '').trim();
      return clean ? `<li>${escapeHtml(clean)}</li>` : '';
    })
    .filter(Boolean)
    .join('');

  return items ? `<ul>${items}</ul>` : `<p>${escapeHtml(text)}</p>`;
}

/** Renders action items with checkbox + owner/deadline meta. */
function renderActionItems(text) {
  const lines = text.split('\n').filter((l) => l.trim());
  if (lines.length === 0) return '<p style="color:var(--text-muted);font-style:italic">No action items identified</p>';

  const items = lines.map((line) => {
    // Match: "- [ ] Task | Owner: X | Deadline: Y"
    const taskMatch = line.match(/^[-*]\s*\[\s?\]\s*(.+)$/);
    if (!taskMatch) {
      const plain = line.replace(/^[-*•]\s*/, '').trim();
      return plain ? `<div class="action-item"><div class="action-checkbox"></div><div>${escapeHtml(plain)}</div></div>` : '';
    }

    const full  = taskMatch[1];
    const parts = full.split('|').map((s) => s.trim());
    const task  = parts[0];

    const ownerPart    = parts.find((p) => p.toLowerCase().startsWith('owner:'));
    const deadlinePart = parts.find((p) => p.toLowerCase().startsWith('deadline:'));

    const owner    = ownerPart    ? ownerPart.replace(/^owner:\s*/i, '')    : null;
    const deadline = deadlinePart ? deadlinePart.replace(/^deadline:\s*/i, '') : null;

    const meta = [
      owner    ? `<span class="action-owner">👤 ${escapeHtml(owner)}</span>`       : '',
      deadline ? `<span class="action-deadline">📅 ${escapeHtml(deadline)}</span>` : '',
    ].filter(Boolean).join('');

    return `
      <div class="action-item">
        <div class="action-checkbox"></div>
        <div>
          <div>${escapeHtml(task)}</div>
          ${meta ? `<div class="action-meta">${meta}</div>` : ''}
        </div>
      </div>`;
  }).filter(Boolean).join('');

  return items || '<p style="color:var(--text-muted);font-style:italic">No action items found</p>';
}

/** Fallback block for unparseable content. */
function fallbackBlock(text) {
  return `<div class="summary-section"><div class="section-body"><p style="white-space:pre-wrap;font-size:12px;line-height:1.7">${escapeHtml(text)}</p></div></div>`;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ─────────────────────────────────────────────────────────────────────────────
// Copy & Export
// ─────────────────────────────────────────────────────────────────────────────

document.getElementById('btn-copy').addEventListener('click', async () => {
  if (!state.lastSummary) return;
  try {
    await navigator.clipboard.writeText(state.lastSummary);
    showCopyToast();
  } catch {
    // Clipboard API may not be available — fallback
    const ta = document.createElement('textarea');
    ta.value = state.lastSummary;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    showCopyToast();
  }
});

function showCopyToast() {
  const toast = document.getElementById('copy-toast');
  toast.classList.remove('hidden');
  setTimeout(() => toast.classList.add('hidden'), 2200);
}

document.getElementById('btn-export').addEventListener('click', () => {
  if (!state.lastSummary) return;
  const q        = state.lastSearchQuery || 'summary';
  const slug     = q.replace(/[^a-z0-9]+/gi, '-').toLowerCase().slice(0, 30);
  const filename = `mailbuddy-${slug}-${new Date().toISOString().slice(0,10)}.md`;

  const headerLabel = state.lastSearchMode === 'topic'
    ? `**Search query:** "${q}"`
    : `**Sender:** ${q.startsWith('from:') ? q.slice(5) : q}`;

  const mdContent = `# MailBuddy Summary\n\n${headerLabel}\n**Emails analyzed:** ${state.lastEmailCount}\n**Format:** ${state.currentFormat}\n**Generated:** ${new Date().toLocaleString()}\n\n---\n\n${state.lastSummary}`;

  const blob = new Blob([mdContent], { type: 'text/markdown' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href     = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
});

// ─────────────────────────────────────────────────────────────────────────────
// Listen for SENDER_DETECTED from content script (while panel is already open)
// ─────────────────────────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((message) => {
  if (message.type === 'SENDER_DETECTED' && message.email) {
    // Only pre-fill if we're on the input screen and field is empty
    if (screens.input.classList.contains('active')) {
      const input = document.getElementById('input-sender');
      if (!input.value) {
        prefillSender(message.email);
      }
    }
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Bootstrap
// ─────────────────────────────────────────────────────────────────────────────

init();
