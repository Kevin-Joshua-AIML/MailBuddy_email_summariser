# MailBuddy — PM Email Summarizer

> AI-powered Chrome extension that summarizes all emails from a contact at once. Built for project managers using the Gmail REST API + Google Gemini.

---

## How It Works

Gmail's UI only renders the currently open email — you can't scrape closed threads. MailBuddy bypasses this by calling the **Gmail REST API** directly, fetching raw email payloads server-side, cleaning them locally, then sending the aggregated thread to **Gemini** for structured summarization.

```
User clicks "Summarize"
        ↓
OAuth 2.0 token (chrome.identity, gmail.readonly)
        ↓
Gmail API: messages.list?q=from:sender@email.com
        ↓
Gmail API: messages.get × N  (chunked 10/batch, 500ms delay)
        ↓
Strip HTML / quoted replies / signatures  (local, no server)
        ↓
Gemini API: generateContent  (your API key, direct from browser)
        ↓
Structured summary rendered in Gmail Side Panel
```

---

## Features

- **Gmail Side Panel** — persistent panel that stays open while you browse
- **3 Summary Formats** — Structured (decisions + actions), Timeline, Bullets
- **Format Caching** — switch between formats without re-fetching
- **Auto Sender Detection** — content script detects the open email's sender
- **Manual Fallback** — always type any email address yourself
- **Rate-Limit Safe** — chunked fetching (10 emails/batch, 500ms delay) prevents 429 errors
- **Token Deduplication** — quoted reply chains stripped before LLM call
- **BYOK** — Bring Your Own Gemini API key, stored locally in `chrome.storage.sync`
- **Export** — copy summary to clipboard or download as `.md` file

---

## Setup

### Step 1 — Google Cloud Project & OAuth Client ID

> **Important:** Keep your OAuth consent screen in **"Testing" mode** at all times.  
> `gmail.readonly` is a Restricted Scope. Moving to Production requires a CASA Tier 2 security audit. In Testing mode you can whitelist up to 100 Google accounts — ideal for personal/team use.

1. Go to [console.cloud.google.com](https://console.cloud.google.com)
2. Create a new project (e.g. `mailbuddy`)
3. Enable the **Gmail API**: APIs & Services → Library → Gmail API → Enable
4. Go to **APIs & Services → Credentials → Create Credentials → OAuth Client ID**
5. Application type: **Chrome Extension**
6. Enter your extension's ID (you'll get this after loading unpacked — see Step 3)
7. Copy the generated **Client ID**

### Step 2 — Add Your Client ID to the Manifest

Open [`manifest.json`](./manifest.json) and replace the placeholder:

```json
"oauth2": {
  "client_id": "YOUR_GOOGLE_OAUTH_CLIENT_ID.apps.googleusercontent.com",
  ...
}
```

### Step 3 — Load the Extension in Chrome

1. Open Chrome → navigate to `chrome://extensions`
2. Enable **Developer Mode** (top right toggle)
3. Click **Load unpacked** → select the `mailbuddy/` folder
4. Copy the Extension ID that appears (e.g. `abcdefghijklmnopqrstuvwxyz123456`)
5. Go back to Step 1 and add this ID to your GCP OAuth credential

### Step 4 — Get a Gemini API Key

1. Go to [aistudio.google.com/app/apikey](https://aistudio.google.com/app/apikey)
2. Create an API key (the `gemini-2.5-flash` model is free within rate limits)
3. Open the MailBuddy options page (right-click the extension icon → Options)
4. Paste your API key → click **Test Connection** → **Save API Key**

### Step 5 — Use MailBuddy

1. Open Gmail in Chrome
2. Click the MailBuddy icon in the toolbar (or the puzzle piece → MailBuddy)
3. The side panel opens → click **Connect Gmail Account**
4. Grant read-only access
5. Open any email — the sender is auto-detected
6. Choose email count (default: 20) and format → click **Generate Summary**

---

## File Structure

```
mailbuddy/
├── manifest.json              # MV3 manifest
├── background/
│   └── worker.js              # Service worker: Gmail API, Gemini, auth
├── content/
│   └── gmail-helper.js        # Sender detection (4 strategies + MutationObserver)
├── sidepanel/
│   ├── index.html             # 4-screen panel UI
│   ├── sidepanel.css          # Dark glassmorphism design system
│   └── sidepanel.js           # Screen manager, progress renderer, markdown parser
├── options/
│   ├── index.html             # Settings page
│   ├── options.css            # Settings styles
│   └── options.js             # Settings persistence
└── icons/
    ├── icon16.png
    ├── icon48.png
    └── icon128.png
```

---

## Gmail API Rate Limits

| Operation          | Quota Cost | MailBuddy Strategy                          |
|--------------------|-----------|----------------------------------------------|
| `messages.list`    | 5 units   | 1 call per summarization                     |
| `messages.get`     | 5 units   | Batched: 10 messages → wait 500ms → next 10 |
| **20 emails total**| 105 units | ~2.1s total (well under 250 units/sec limit) |
| **50 emails total**| 255 units | Spread over ~2.5s across 5 chunks            |

Exponential backoff (1s → 2s → 4s) is applied automatically on any 429 response.

---

## Known Limitations (v1)

- **No summary cache** — every click re-fetches (planned for v2)
- **Image-only emails** — skipped (no text to extract)
- **Sender detection fragility** — Gmail obfuscates class names; the manual input is always the primary fallback
- **Gmail.readonly scope** — requires Testing mode consent screen for private use; full Chrome Web Store publication would need a CASA audit

---

## Privacy

- **No backend server.** All processing happens in your browser.
- **Your emails are never stored.** They are fetched on demand, processed in memory, and discarded.
- **Your API key is stored only in `chrome.storage.sync`** (encrypted, synced to your Chrome profile).
- **No telemetry.** No analytics. No external tracking.
