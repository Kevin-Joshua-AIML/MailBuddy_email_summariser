// MailBuddy — Content Script (Gmail Sender Detection)
// Injected into mail.google.com to auto-detect the sender of the open email
// and relay it to the MailBuddy side panel for pre-filling the search field.
//
// IMPORTANT: Gmail frequently obfuscates and changes its internal CSS class
// names. This script tries multiple detection strategies in priority order.
// The manual text input in the side panel is ALWAYS available as a fallback —
// if DOM detection breaks after a Gmail update, users can still type the
// sender's email address manually.

'use strict';

let lastDetectedEmail = null;
let observer = null;

// ─────────────────────────────────────────────────────────────────────────────
// Sender Detection Strategies (tried in order, first match wins)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Strategy 1: Look for elements with a data-hovercard-id attribute that
 * contains an email address. Gmail uses this for sender profile cards.
 */
function tryHovercardId() {
  const elements = document.querySelectorAll('[data-hovercard-id]');
  for (const el of elements) {
    const val = el.getAttribute('data-hovercard-id') || '';
    const match = val.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
    if (match) return match[1];
  }
  return null;
}

/**
 * Strategy 2: Look for <span email="..."> attributes Gmail adds to the
 * sender name element in the open message header.
 */
function tryEmailAttribute() {
  const el = document.querySelector('span[email]');
  return el ? el.getAttribute('email') : null;
}

/**
 * Strategy 3: Look for a data-tooltip attribute that contains an email.
 * Gmail often places the full address in a tooltip on hover.
 */
function tryTooltipAttribute() {
  const elements = document.querySelectorAll('[data-tooltip]');
  for (const el of elements) {
    const val = el.getAttribute('data-tooltip') || '';
    const match = val.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
    if (match) return match[1];
  }
  return null;
}

/**
 * Strategy 4: Search for any visible element in the message header area
 * that contains a bare email address pattern (most fragile, last resort).
 */
function tryMessageHeaderText() {
  // Gmail's message header is typically inside an element with role="main"
  const main = document.querySelector('[role="main"]');
  if (!main) return null;

  // Look for elements that render an email-format string
  const allSpans = main.querySelectorAll('span, td');
  for (const el of allSpans) {
    const text = el.textContent || '';
    const match = text.match(/<([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})>/);
    if (match) return match[1];
  }
  return null;
}

/**
 * Runs all detection strategies and returns the first found email.
 */
function detectSenderEmail() {
  return (
    tryHovercardId() ||
    tryEmailAttribute() ||
    tryTooltipAttribute() ||
    tryMessageHeaderText() ||
    null
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Notification + "Summarize" Badge Injection
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sends the detected email to the background worker which relays it
 * to the side panel for pre-filling.
 */
function notifySidePanel(email) {
  if (email === lastDetectedEmail) return; // Avoid redundant messages
  lastDetectedEmail = email;

  chrome.runtime.sendMessage({ type: 'SENDER_DETECTED', email }).catch(() => {
    // Side panel may not be open yet — that's OK
  });
}

/**
 * Injects a small "✦ Summarize" button next to the sender name in the
 * open email view. Clicking it opens the MailBuddy side panel.
 * This is a "nice to have" — if the target element cannot be found, it's
 * skipped silently and the user can still open the panel manually.
 */
function injectSummarizeButton(senderEmail) {
  if (document.getElementById('mailbuddy-btn')) return; // Already injected

  // Try to find the sender name element
  const senderEl =
    document.querySelector('span[email]') ||
    document.querySelector('[data-hovercard-id*="@"]');

  if (!senderEl || !senderEl.parentElement) return;

  const btn = document.createElement('button');
  btn.id = 'mailbuddy-btn';
  btn.title = `Summarize emails from ${senderEmail}`;
  btn.innerHTML = `
    <span style="font-size:10px;margin-right:3px">✦</span>
    Summarize
  `;
  Object.assign(btn.style, {
    marginLeft: '8px',
    padding: '2px 8px',
    fontSize: '11px',
    fontFamily: 'Google Sans, Roboto, sans-serif',
    fontWeight: '500',
    color: '#fff',
    background: 'linear-gradient(135deg, #6366f1, #8b5cf6)',
    border: 'none',
    borderRadius: '12px',
    cursor: 'pointer',
    verticalAlign: 'middle',
    lineHeight: '1.6',
    boxShadow: '0 1px 4px rgba(99,102,241,0.4)',
    transition: 'opacity 0.2s',
  });

  btn.addEventListener('mouseenter', () => { btn.style.opacity = '0.8'; });
  btn.addEventListener('mouseleave', () => { btn.style.opacity = '1'; });
  btn.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'OPEN_SIDE_PANEL' }).catch(() => {});
  });

  senderEl.parentElement.appendChild(btn);
}

// ─────────────────────────────────────────────────────────────────────────────
// MutationObserver — watches Gmail's DOM for route changes
// ─────────────────────────────────────────────────────────────────────────────

let detectionTimeout = null;

function scheduleDetection() {
  if (detectionTimeout) clearTimeout(detectionTimeout);
  detectionTimeout = setTimeout(() => {
    const email = detectSenderEmail();
    if (email) {
      notifySidePanel(email);
      injectSummarizeButton(email);
    }
  }, 600); // Debounce 600ms to let Gmail finish rendering
}

observer = new MutationObserver(scheduleDetection);
observer.observe(document.body, { childList: true, subtree: true });

// Run once on initial load
scheduleDetection();

// ─────────────────────────────────────────────────────────────────────────────
// Message Listener (from background/side panel)
// ─────────────────────────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.type === 'GET_CURRENT_SENDER') {
    sendResponse({ email: detectSenderEmail() });
  }
});
