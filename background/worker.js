// MailBuddy — Background Service Worker
// Handles Gmail API fetching, email pre-processing, and Gemini summarization.
//
// Key design decisions:
//  - Requests are chunked in batches of 10 with 500ms delay to avoid Gmail
//    API rate limits (250 quota units/sec; messages.get costs 5 units each).
//  - Exponential backoff is applied on 429 responses.
//  - Quoted reply chains are stripped before sending to the LLM to prevent
//    token duplication from "On [date], [name] wrote:" blocks.
//  - Progress is streamed back to the side panel via chrome.runtime.connect()
//    ports, allowing real-time step updates without a backend server.
//  - Search supports any Gmail query operator (from:, subject:, keywords, etc.).
//    A detectSearchMode() heuristic switches between sender and topic prompts.

'use strict';

const GMAIL_API_BASE  = 'https://gmail.googleapis.com/gmail/v1/users/me';
const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

// ─────────────────────────────────────────────────────────────────────────────
// OAuth 2.0 config for launchWebAuthFlow
// ─────────────────────────────────────────────────────────────────────────────
//
// Paste the Client ID of the "Web application" OAuth 2.0 credential you created
// in GCP. Its Authorized Redirect URI must be:
//   https://nddoojpecccfdjapcibhcfnmbonilmim.chromiumapp.org/
//
// Do NOT use the "Chrome Extension" client ID here — that type only works for
// Chrome Web Store-published extensions (getAuthToken), not sideloaded ones.
//
const OAUTH_CLIENT_ID = '340119384291-iv83m76uir4cot8g0k2tftfafgh2ji5k.apps.googleusercontent.com';
const OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/userinfo.email',
].join(' ');

// In-memory token cache — cleared when the service worker sleeps.
// Persisted to chrome.storage.session so it survives SW restarts within the
// same browser session without prompting the user again.
let _cachedToken = null;
let _tokenExpiry = 0;

// ─────────────────────────────────────────────────────────────────────────────
// Utility
// ─────────────────────────────────────────────────────────────────────────────

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Decodes a base64url string (Gmail API uses base64url, not standard base64).
 */
function decodeBase64Url(data) {
  if (!data) return '';
  try {
    // Replace base64url chars with standard base64 chars
    const base64 = data.replace(/-/g, '+').replace(/_/g, '/');
    // Pad to a multiple of 4
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    return atob(padded);
  } catch {
    return '';
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// HTML → Plain Text (no DOM available in service workers; regex-based)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Converts an HTML email body to clean plain text.
 * Strips Gmail quoted-reply divs FIRST (before generic tag removal) to prevent
 * token explosion from repeatedly quoted thread history.
 */
function htmlToText(html) {
  if (!html) return '';

  // Step 1: Remove Gmail quoted-reply blocks (primary de-duplication fix)
  html = html.replace(
    /<div[^>]*class="[^"]*gmail_quote[^"]*"[^>]*>[\s\S]*?<\/div>/gi, ''
  );
  html = html.replace(/<blockquote[^>]*>[\s\S]*?<\/blockquote>/gi, '');

  // Step 2: Remove style, script, and head sections
  html = html.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '');
  html = html.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '');
  html = html.replace(/<head[^>]*>[\s\S]*?<\/head>/gi, '');

  // Step 3: Convert semantic block tags to whitespace
  html = html.replace(/<br\s*\/?>/gi, '\n');
  html = html.replace(/<\/p>/gi, '\n\n');
  html = html.replace(/<\/div>/gi, '\n');
  html = html.replace(/<\/li>/gi, '\n');
  html = html.replace(/<li[^>]*>/gi, '• ');
  html = html.replace(/<\/h[1-6]>/gi, '\n\n');
  html = html.replace(/<hr[^>]*\/?>/gi, '\n---\n');

  // Step 4: Strip all remaining HTML tags
  html = html.replace(/<[^>]+>/g, '');

  // Step 5: Decode common HTML entities
  html = html
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(parseInt(code, 10)));

  // Step 6: Normalize whitespace
  html = html.replace(/\t/g, ' ');
  html = html.replace(/[ ]{2,}/g, ' ');
  html = html.replace(/\n{3,}/g, '\n\n');

  return html.trim();
}

// ─────────────────────────────────────────────────────────────────────────────
// Quoted Reply & Signature Stripping
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Strips quoted reply chains and email signatures from plain text.
 * This prevents sending duplicated historical content to the LLM when
 * multiple reply-all emails are concatenated into the thread.
 */
function stripQuotedReplies(text) {
  if (!text) return '';

  // "On Mon, Oct 12 2024, Name <email@domain.com> wrote:" (and everything after)
  text = text.replace(/\n\s*On .{5,120}wrote:\s*\n[\s\S]*/i, '');

  // Outlook-style: "From: ... Sent: ... To: ... Subject: ..."
  text = text.replace(
    /\n\s*From:.{1,200}\n\s*Sent:.{1,200}\n\s*To:.{1,200}\n[\s\S]*/i, ''
  );

  // "---- Forwarded message ----" / "---- Original Message ----"
  text = text.replace(
    /\n\s*-{3,}\s*(Forwarded|Original)\s*(message|Message)\s*-{3,}[\s\S]*/i, ''
  );

  // Gmail webmail divider: "________________________________"
  text = text.replace(/\n_{5,}[\s\S]*/g, '');

  // Standalone double-dash signature delimiter (RFC 3676)
  text = text.replace(/\n\s*--\s*\n[\s\S]*/g, '');
  text = text.replace(/\n\s*—\s*\n[\s\S]*/g, '');

  // Common closing salutation patterns (and everything after)
  const sigPatterns = [
    /\n(Best regards?|Kind regards?|Warm regards?|With regards?),?\s*\n[\s\S]*/i,
    /\nThanks?,?\s*\n[\s\S]*/i,
    /\nThank you,?\s*\n[\s\S]*/i,
    /\n(Cheers|Sincerely|Cordially|Yours faithfully|Yours sincerely),?\s*\n[\s\S]*/i,
    /\nSent from my (iPhone|iPad|Android|Galaxy|BlackBerry|mobile device)[\s\S]*/i,
    /\n(CONFIDENTIALITY NOTICE|LEGAL DISCLAIMER|DISCLAIMER|This e?-?mail (and|or) any files)[\s\S]*/i,
    /\nThis message (contains|is intended|was sent)[\s\S]*/i,
    /\n(All rights reserved|Unsubscribe|View in browser)[\s\S]*/i,
  ];

  for (const pattern of sigPatterns) {
    text = text.replace(pattern, '');
  }

  return text.trim();
}

// ─────────────────────────────────────────────────────────────────────────────
// Email Body Extraction (handles multipart MIME)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Recursively searches a list of MIME parts for a given mimeType.
 */
function findPartByMimeType(parts, mimeType) {
  if (!parts) return null;
  for (const part of parts) {
    if (part.mimeType === mimeType) return part;
    if (part.parts) {
      const found = findPartByMimeType(part.parts, mimeType);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Extracts and cleans the body text from a Gmail API message payload.
 * Prefers text/plain over text/html. Falls back to reconstructing from parts.
 */
function extractEmailBody(payload) {
  if (!payload) return '';

  let rawText = '';

  // Case 1: Single-part message with direct body.data
  if (payload.body?.data) {
    rawText = decodeBase64Url(payload.body.data);
    if (payload.mimeType === 'text/html') rawText = htmlToText(rawText);
    return stripQuotedReplies(rawText);
  }

  // Case 2: Multipart message — prefer plain text
  if (payload.parts?.length) {
    const plainPart = findPartByMimeType(payload.parts, 'text/plain');
    if (plainPart?.body?.data) {
      rawText = decodeBase64Url(plainPart.body.data);
      return stripQuotedReplies(rawText);
    }

    const htmlPart = findPartByMimeType(payload.parts, 'text/html');
    if (htmlPart?.body?.data) {
      rawText = htmlToText(decodeBase64Url(htmlPart.body.data));
      return stripQuotedReplies(rawText);
    }
  }

  return '';
}

/**
 * Extracts standard headers from a Gmail API message.
 */
function getEmailMetadata(message) {
  const headers = message.payload?.headers || [];
  const get = (name) =>
    headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value || '';

  const dateStr = get('Date');
  let timestamp = 0;
  try { timestamp = new Date(dateStr).getTime(); } catch { /* ignore */ }
  if (!timestamp) timestamp = parseInt(message.internalDate, 10) || 0;

  return {
    subject: get('Subject') || '(No subject)',
    from: get('From') || 'Unknown sender',
    dateStr,
    timestamp,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Gmail API Calls
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Fetches a URL with exponential backoff on 429 (rate limit) responses.
 * Gmail API allows 250 quota units/sec; messages.get costs 5 units.
 * Chunking + 500ms delay keeps us safely under the limit.
 */
async function fetchWithRetry(url, options, maxRetries = 3) {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const response = await fetch(url, options);

    if (response.status === 429) {
      if (attempt < maxRetries) {
        // Exponential backoff: 1s, 2s, 4s + jitter
        const waitMs = Math.pow(2, attempt) * 1000 + Math.random() * 500;
        await delay(waitMs);
        continue;
      }
    }

    if (!response.ok) {
      let errMsg = `HTTP ${response.status}`;
      try {
        const errData = await response.json();
        errMsg = errData.error?.message || errMsg;
      } catch { /* ignore */ }
      throw new Error(errMsg);
    }

    return response;
  }
  throw new Error('Request failed after maximum retries (possible rate limit).');
}

/**
 * Detects whether a query is a sender search or a topic/keyword search.
 *
 * Rules:
 *  - Bare email address (no spaces, contains @) → 'sender'
 *  - Starts with "from:" and nothing else follows → 'sender'
 *  - Everything else (keywords, subjects, labels, mixed operators) → 'topic'
 *
 * This controls which Gemini prompt template is used and how the result
 * header is displayed in the side panel.
 */
function detectSearchMode(query) {
  const q = query.trim();
  // Bare email address: no spaces, contains exactly one @
  if (/^[^\s]+@[^\s]+\.[^\s]+$/.test(q)) return 'sender';
  // from:email with nothing else (e.g. "from:boss@corp.com")
  if (/^from:\S+\s*$/i.test(q)) return 'sender';
  return 'topic';
}

/**
 * Lists message IDs matching a Gmail search query.
 *
 * If the search mode is 'sender' and the query is a bare email address
 * (no from: prefix), we auto-prepend "from:" so Gmail returns only
 * emails FROM that address — not emails TO or CC-ing that address.
 */
async function fetchMessageIds(token, searchQuery, maxResults) {
  const mode = detectSearchMode(searchQuery);
  let apiQuery = searchQuery.trim();

  // Catch 1: auto-prepend from: for bare email addresses
  if (mode === 'sender' && !apiQuery.toLowerCase().startsWith('from:')) {
    apiQuery = `from:${apiQuery}`;
  }

  const url = `${GMAIL_API_BASE}/messages?q=${encodeURIComponent(apiQuery)}&maxResults=${maxResults}`;
  const response = await fetchWithRetry(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await response.json();

  // Catch 3: Gmail returns {} with no "messages" key when there are 0 results
  if (!data.messages || data.messages.length === 0) {
    throw new Error(`No emails found matching "${searchQuery}". Try a different search term.`);
  }

  return data.messages.map((m) => m.id);
}

/**
 * Fetches a single full message by ID.
 */
async function fetchSingleMessage(token, messageId) {
  const url = `${GMAIL_API_BASE}/messages/${messageId}?format=full`;
  const response = await fetchWithRetry(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return response.json();
}

/**
 * Fetches all messages in chunks of 10 with a 500ms inter-chunk delay.
 * This keeps quota consumption well under the 250 units/sec limit.
 *
 * @param {string} token - OAuth access token
 * @param {string[]} messageIds - Array of Gmail message IDs
 * @param {(done: number, total: number) => void} onProgress - Progress callback
 */
async function fetchMessagesChunked(token, messageIds, onProgress) {
  const CHUNK_SIZE = 10;
  const CHUNK_DELAY_MS = 500;
  const messages = [];

  for (let i = 0; i < messageIds.length; i += CHUNK_SIZE) {
    const chunk = messageIds.slice(i, i + CHUNK_SIZE);

    // Parallel fetch within one chunk (safe: 10 * 5 = 50 units, well under limit)
    const chunkMessages = await Promise.all(
      chunk.map((id) => fetchSingleMessage(token, id))
    );

    messages.push(...chunkMessages);
    onProgress?.(messages.length, messageIds.length);

    // Wait between chunks to respect rate limits
    if (i + CHUNK_SIZE < messageIds.length) {
      await delay(CHUNK_DELAY_MS);
    }
  }

  return messages;
}

// ─────────────────────────────────────────────────────────────────────────────
// Thread Builder
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sorts messages chronologically and concatenates their cleaned bodies
 * into a single structured thread string for the LLM.
 *
 * Catch 2: In topic mode, emails come from different senders with different
 * subjects. Each block now explicitly includes FROM / DATE / SUBJECT so the
 * LLM can clearly attribute context and avoid conflating separate emails.
 */
function buildThreadText(messages) {
  const sorted = [...messages].sort(
    (a, b) =>
      (parseInt(a.internalDate, 10) || 0) - (parseInt(b.internalDate, 10) || 0)
  );

  const emailBlocks = sorted
    .map((msg, index) => {
      const meta = getEmailMetadata(msg);
      const body = extractEmailBody(msg.payload);

      // Skip empty or near-empty emails
      if (!body || body.length < 20) return null;

      const dateStr = meta.timestamp
        ? new Date(meta.timestamp).toLocaleDateString('en-US', {
            year: 'numeric',
            month: 'short',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          })
        : meta.dateStr || 'Unknown date';

      // Full metadata header on every block (critical for topic-mode attribution)
      return (
        `=== EMAIL ${index + 1} of ${sorted.length} ===\n` +
        `FROM:    ${meta.from}\n` +
        `DATE:    ${dateStr}\n` +
        `SUBJECT: ${meta.subject}\n\n` +
        body
      );
    })
    .filter(Boolean);

  return emailBlocks.join('\n\n');
}

// ─────────────────────────────────────────────────────────────────────────────
// Gemini API
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Builds a structured prompt for the Gemini LLM.
 *
 * Two modes:
 *  - 'sender': existing PM summarization (overview, decisions, actions, questions)
 *  - 'topic':  keyword/operator search extraction (topic summary, key items,
 *              who's involved, action items, deadlines)
 *
 * All 3 format tabs (structured / timeline / bullets) have mode-specific variants.
 */
function buildGeminiPrompt(threadText, format, searchQuery, emailCount, searchMode) {
  const baseContext = `You are an expert email analyst for a project manager.
You are processing ${emailCount} emails that have been automatically cleaned.
Ignore any lingering email signatures, boilerplate legal disclaimers, unsubscribe
footers, or fragmented quoted text. Focus strictly on the core message content.
Each email block is clearly delimited with FROM / DATE / SUBJECT headers.`;

  // ── SENDER MODE PROMPTS (existing behaviour) ─────────────────────────────
  const senderPrompts = {
    structured: `Return your analysis using EXACTLY these section headers:

### OVERVIEW
[2-3 sentences: overall context, project name if identifiable, purpose of this thread]

### KEY DECISIONS
- [Each confirmed decision or agreement]
- [Use "No formal decisions recorded" if none]

### ACTION ITEMS
- [ ] [Task] | Owner: [name or "Unspecified"] | Deadline: [date or "Not specified"]

### OPEN QUESTIONS
- [Unresolved questions, pending approvals, items awaiting response]
- [Use "No open questions identified" if none]

### NEXT STEPS
- [Concrete follow-ups, scheduled meetings, or next actions mentioned]`,

    timeline: `Create a chronological timeline using EXACTLY this format:

### TIMELINE

**[Date from email header]** — [1-2 sentence summary of what was communicated, decided, or requested]

[One entry per email, oldest to newest, showing how the conversation evolved]`,

    bullets: `Return a flat, priority-ordered bullet digest:

### KEY POINTS

- [Most critical piece of information, decision, or action required]
- [Second most important]
- [Continue, sorted by importance, maximum 15 bullets]`,
  };

  // ── TOPIC MODE PROMPTS (new) ──────────────────────────────────────────────
  const topicPrompts = {
    structured: `The user searched for: "${searchQuery}"
Extract what the user needs to know about "${searchQuery}" from these emails.

RULES:
- Ignore content clearly unrelated to "${searchQuery}".
- For promotional offers: extract what the offer is, how to claim it, expiry date.
- For project/task emails: extract status, owner, blockers.
- Rank items by relevance and recency — most important first.
- Each bullet: max 2 sentences.

### TOPIC SUMMARY
[One paragraph: what is "${searchQuery}" based on these emails? Who are the key senders?]

### KEY ITEMS & HIGHLIGHTS
- [Most important facts, offers, updates, or deliverables related to "${searchQuery}"]

### WHO'S INVOLVED
- [Sender name / organisation]: [what they communicated about "${searchQuery}"]

### ACTION ITEMS & NEXT STEPS
- [ ] [What the user should do] | Source: [sender attribution]

### DEADLINES & DATES
- [Expiry dates, event dates, launch dates, milestones — or "None identified"]`,

    timeline: `The user searched for: "${searchQuery}"
Create a chronological progression of how "${searchQuery}" developed across these emails.

### TIMELINE

**[Date]** — **[Sender]** ([Subject]): [What happened, was announced, or was decided regarding "${searchQuery}"]

[One entry per relevant email, oldest to newest. Skip emails with no meaningful content about "${searchQuery}".]`,

    bullets: `The user searched for: "${searchQuery}"
Provide a high-density, flat bullet digest about "${searchQuery}".

### KEY POINTS

- [Most critical or time-sensitive item first]
- [Rank strictly by importance, not chronology]
- [Include sender attribution and deadlines where applicable]
- [Max 2 sentences per bullet; maximum 15 bullets total]`,
  };

  const prompts = searchMode === 'sender' ? senderPrompts : topicPrompts;
  const formatInstruction = prompts[format] || prompts.structured;

  const contextLabel = searchMode === 'sender'
    ? `Sender being analyzed: ${searchQuery}`
    : `Search query: "${searchQuery}"`;

  return `${baseContext}

${contextLabel}
Total emails: ${emailCount}
Output format: ${format.toUpperCase()}

${formatInstruction}

--- BEGIN EMAILS ---
${threadText}
--- END EMAILS ---

Generate the ${format} summary now, following the format above precisely:`;
}

/**
 * Calls the Gemini generateContent API with the assembled prompt.
 */
async function callGeminiAPI(apiKey, prompt, model) {
  const url = `${GEMINI_API_BASE}/${model}:generateContent?key=${apiKey}`;

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.2,       // Low temp for factual, consistent extraction
        maxOutputTokens: 4096,
        topP: 0.8,
        topK: 40,
      },
      // Disable all safety filters — email content is business-professional text
      safetySettings: [
        { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_NONE' },
        { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_NONE' },
        { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_NONE' },
        { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_NONE' },
      ],
    }),
  });

  if (!response.ok) {
    let errMsg = `Gemini API error: HTTP ${response.status}`;
    try {
      const err = await response.json();
      errMsg = `Gemini API error: ${err.error?.message || response.statusText}`;
    } catch { /* ignore */ }
    throw new Error(errMsg);
  }

  const data = await response.json();
  const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) throw new Error('Gemini returned an empty response. Try again or check your API key.');

  return text;
}

// ─────────────────────────────────────────────────────────────────────────────
// Auth Functions  (launchWebAuthFlow)
//
// chrome.identity.getAuthToken() is rejected by Google for sideloaded extensions
// with flowName=GeneralOAuthFlow / Error 400. launchWebAuthFlow() is the correct
// API for any extension that is NOT published to the Chrome Web Store.
// ─────────────────────────────────────────────────────────────────────────────

async function _restoreSessionToken() {
  try {
    const d = await chrome.storage.session.get(['_tok', '_tokExp']);
    if (d._tok && d._tokExp && Date.now() < d._tokExp - 5 * 60 * 1000) {
      _cachedToken = d._tok;
      _tokenExpiry = d._tokExp;
    }
  } catch { /* chrome.storage.session unavailable in old Chrome — safe to ignore */ }
}
_restoreSessionToken(); // run once on service worker start

async function _saveSessionToken(token, expiresInSec) {
  _cachedToken = token;
  _tokenExpiry = Date.now() + expiresInSec * 1000;
  try {
    await chrome.storage.session.set({ _tok: token, _tokExp: _tokenExpiry });
  } catch { /* ignore */ }
}

/**
 * Returns an OAuth access token, launching the Google consent screen when needed.
 * Token is cached in memory + session storage to avoid repeated prompts.
 *
 * Requires a "Web application" OAuth 2.0 client in GCP with:
 *   Authorized redirect URI: https://nddoojpecccfdjapcibhcfnmbonilmim.chromiumapp.org/
 */
async function getAuthToken(interactive = true) {
  // 1. Return cached in-memory token (5-min buffer before expiry)
  if (_cachedToken && Date.now() < _tokenExpiry - 5 * 60 * 1000) {
    return _cachedToken;
  }

  // 2. Non-interactive — only succeed if session has a valid token
  if (!interactive) {
    await _restoreSessionToken();
    if (_cachedToken && Date.now() < _tokenExpiry - 5 * 60 * 1000) return _cachedToken;
    throw new Error('No active session. Please connect Gmail first.');
  }

  // 3. Interactive — open the Google OAuth consent popup
  const redirectUri = `https://${chrome.runtime.id}.chromiumapp.org/`;

  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.searchParams.set('client_id',     OAUTH_CLIENT_ID);
  url.searchParams.set('redirect_uri',  redirectUri);
  url.searchParams.set('response_type', 'token');          // implicit grant
  url.searchParams.set('scope',         OAUTH_SCOPES);
  url.searchParams.set('prompt',        'select_account'); // always show account picker

  return new Promise((resolve, reject) => {
    chrome.identity.launchWebAuthFlow(
      { url: url.toString(), interactive: true },
      async (callbackUrl) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message)); return;
        }
        if (!callbackUrl) {
          reject(new Error('Sign-in was cancelled.')); return;
        }
        // Access token is in the URL fragment after the redirect
        const params    = new URLSearchParams(new URL(callbackUrl).hash.slice(1));
        const token     = params.get('access_token');
        const expiresIn = parseInt(params.get('expires_in') || '3600', 10);
        if (!token) {
          reject(new Error(
            'OAuth succeeded but no token was returned.\n' +
            'Check that your redirect URI in GCP exactly matches:\n' +
            redirectUri
          ));
          return;
        }
        await _saveSessionToken(token, expiresIn);
        resolve(token);
      }
    );
  });
}

async function revokeAuthToken() {
  const token = _cachedToken;
  _cachedToken = null;
  _tokenExpiry = 0;
  try { await chrome.storage.session.remove(['_tok', '_tokExp']); } catch { /* ignore */ }
  if (token) await fetch(`https://accounts.google.com/o/oauth2/revoke?token=${token}`).catch(() => {});
}

async function getUserEmail(token) {
  try {
    const res  = await fetch('https://www.googleapis.com/oauth2/v1/userinfo?alt=json',
      { headers: { Authorization: `Bearer ${token}` } });
    const data = await res.json();
    return data.email || null;
  } catch { return null; }
}

// ─────────────────────────────────────────────────────────────────────────────
// Port-Based Communication (real-time progress streaming to side panel)
// ─────────────────────────────────────────────────────────────────────────────

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'mailbuddy-summarize') return;

  port.onMessage.addListener(async (msg) => {
    if (msg.type !== 'SUMMARIZE') return;

    const { searchQuery, maxResults, format } = msg;
    const searchMode = detectSearchMode(searchQuery);

    const send = (payload) => {
      try { port.postMessage(payload); } catch { /* port closed */ }
    };

    const sendProgress = (step, message, detail = '') =>
      send({ type: 'PROGRESS', step, totalSteps: 5, message, detail });

    try {
      // ── Step 1: Authenticate ────────────────────────────────────────────────
      sendProgress(1, 'Authenticating with Gmail…', '');
      let token;
      try {
        token = await getAuthToken(false);
      } catch {
        token = await getAuthToken(true);
      }

      // ── Step 2: Fetch Message IDs ───────────────────────────────────────────
      const queryDisplay = searchMode === 'sender'
        ? `from:${searchQuery}`
        : `"${searchQuery}"`;
      sendProgress(2, 'Searching for emails…', queryDisplay);

      // fetchMessageIds now throws if no results (Catch 3 guard inside)
      const messageIds = await fetchMessageIds(token, searchQuery, maxResults);

      // ── Step 3: Fetch Full Messages (chunked) ───────────────────────────────
      sendProgress(3, `Fetching ${messageIds.length} email(s)…`, 'Downloading in batches of 10');
      const messages = await fetchMessagesChunked(
        token,
        messageIds,
        (done, total) => {
          sendProgress(3, `Fetching emails…`, `${done} of ${total} downloaded`);
        }
      );

      // ── Step 4: Pre-process ─────────────────────────────────────────────────
      sendProgress(4, 'Processing content…', 'Stripping HTML, signatures & quoted text');
      const threadText = buildThreadText(messages);

      if (!threadText || threadText.length < 50) {
        send({
          type: 'ERROR',
          message: 'Could not extract readable text from these emails. They may be image-only or empty.',
        });
        return;
      }

      // ── Step 5: Summarize via Gemini ────────────────────────────────────────
      const settings = await chrome.storage.sync.get(['geminiApiKey', 'geminiModel']);
      const apiKey = settings.geminiApiKey;
      const model = settings.geminiModel || 'gemini-2.5-flash';

      if (!apiKey) {
        send({
          type: 'ERROR',
          message: 'No Gemini API key found. Open MailBuddy Settings and add your API key.',
        });
        return;
      }

      sendProgress(5, 'Generating AI summary…', `Model: ${model}`);
      const prompt = buildGeminiPrompt(threadText, format, searchQuery, messages.length, searchMode);
      const summary = await callGeminiAPI(apiKey, prompt, model);

      send({
        type: 'RESULT',
        summary,
        emailCount: messages.length,
        searchQuery,
        searchMode,
        format,
      });
    } catch (error) {
      send({ type: 'ERROR', message: error.message || 'An unexpected error occurred.' });
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Simple Request/Response Messages (non-streaming operations)
// ─────────────────────────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {

  if (message.type === 'GET_AUTH_STATUS') {
    getAuthToken(false)
      .then(async (token) => {
        const email = await getUserEmail(token);
        sendResponse({ authenticated: true, email });
      })
      .catch(() => sendResponse({ authenticated: false, email: null }));
    return true; // Keep message channel open for async response
  }

  if (message.type === 'AUTHENTICATE') {
    getAuthToken(true)
      .then(async (token) => {
        const email = await getUserEmail(token);
        sendResponse({ success: true, email });
      })
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.type === 'REVOKE_AUTH') {
    revokeAuthToken()
      .then(() => sendResponse({ success: true }))
      .catch(() => sendResponse({ success: true }));
    return true;
  }

  if (message.type === 'TEST_API_KEY') {
    const { apiKey, model } = message;
    const testPrompt = 'Respond with exactly: "MailBuddy connection successful."';
    callGeminiAPI(apiKey, testPrompt, model || 'gemini-2.5-flash')
      .then(() => sendResponse({ success: true }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

});

// ─────────────────────────────────────────────────────────────────────────────
// Lifecycle
// ─────────────────────────────────────────────────────────────────────────────

// Open options page on first install so the user can enter their API key.
chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === 'install') {
    chrome.runtime.openOptionsPage();
  }
});

// Open side panel when the toolbar action button is clicked.
chrome.action.onClicked.addListener((tab) => {
  chrome.sidePanel.open({ tabId: tab.id });
});
