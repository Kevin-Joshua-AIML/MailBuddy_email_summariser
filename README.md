# MailBuddy — Gmail AI Summarizer

> AI-powered Chrome extension (Manifest V3) that summarizes Gmail threads by **sender** or **topic/keyword** using the Gmail REST API and Google Gemini.  
> *Note: This repository is a reference implementation for local/unpacked use and is not currently published on extension stores.*

---

## How It Works

Gmail's UI only renders the currently open email — you can't scrape closed threads. MailBuddy bypasses this by calling the **Gmail REST API** directly, fetching matching email payloads, cleaning them locally in the browser, and sending the aggregated thread to **Gemini** using a dual-mode prompt (sender-focused vs. topic-focused).

```
User enters sender or topic query & clicks "Summarize"
        ↓
OAuth 2.0 token (chrome.identity.launchWebAuthFlow, gmail.readonly)
        ↓
detectSearchMode() → sender (from: isolation) OR topic/keyword/operator query
        ↓
Gmail API: messages.list?q=<query>&maxResults=<N>
        ↓
Gmail API: messages.get × N  (chunked 10/batch, 500ms delay)
        ↓
Strip HTML / quoted replies / signatures + add FROM/DATE/SUBJECT headers (local)
        ↓
Gemini API: generateContent  (dual-mode prompt, your API key, direct from browser)
        ↓
Structured / Timeline / Bullet summary rendered in Side Panel
```

---

## Features

- **Gmail Side Panel** — persistent panel that stays open while you browse
- **Dual-Mode Search** — supports **sender-based filtering** (auto-prepends `from:` to exclude TO/CC mentions) as well as **topic, keyword, and Gmail operator queries** (e.g. `subject:invoice`, `freebies`)
- **3 Summary Formats** — Structured, Timeline, and Bullets, each with sender-aware and topic-aware prompt templates
- **Format Caching** — switch between formats without re-fetching
- **Auto Sender Detection** — content script detects the open email's sender and pre-fills `from:<email>`
- **Rate-Limit Safe** — chunked fetching (10 emails/batch, 500ms delay) with exponential backoff on 429s
- **Token Deduplication** — quoted reply chains and signatures stripped before LLM call
- **BYOK** — Bring Your Own Gemini API key & configurable model name, stored locally in `chrome.storage.sync`
- **Export** — copy summary to clipboard or download as `.md` file

---

## Setup (Local / Unpacked)

### Step 1 — Load the Extension in Chrome / Brave

1. Open `chrome://extensions` (or `brave://extensions`)
2. Enable **Developer Mode** (top-right toggle)
3. Click **Load unpacked** → select the `mailbuddy/` folder
4. Copy the **Extension ID** shown on the card (e.g. `abcdefghijklmnopqrstuvwxyz123456`)

### Step 2 — Google Cloud Project & OAuth Client ID

> **Important:** Keep your OAuth consent screen in **"Testing" mode** at all times.  
> `gmail.readonly` is a Restricted Scope. Moving to Production requires a CASA Tier 2 security audit. In Testing mode you can whitelist up to 100 Google accounts — ideal for personal/reference use.

1. Go to [console.cloud.google.com](https://console.cloud.google.com) and create a new project (e.g. `mailbuddy`)
2. Enable the **Gmail API**: **APIs & Services → Library → Gmail API → Enable**
3. Configure the **OAuth Consent Screen** (External, **Testing** mode) and add your Gmail address under **Test users**
4. Go to **APIs & Services → Credentials → Create Credentials → OAuth Client ID**
5. Application type: **Web application** (required for `launchWebAuthFlow` in unpacked extensions)
6. Under **Authorized redirect URIs**, add:
   ```
   https://<YOUR_EXTENSION_ID>.chromiumapp.org/
   ```
7. Copy the generated **Client ID**

### Step 3 — Add Your Client ID to `background/worker.js`

Open [`background/worker.js`](./background/worker.js) and set `OAUTH_CLIENT_ID` to your own Web application Client ID:

```js
const OAUTH_CLIENT_ID = 'YOUR_GOOGLE_OAUTH_CLIENT_ID.apps.googleusercontent.com';
```

Reload the extension in `chrome://extensions` after saving.

### Step 4 — Get a Gemini API Key

1. Go to [aistudio.google.com/app/apikey](https://aistudio.google.com/app/apikey)
2. Create an API key (default model: `gemini-3.8-flash`, configurable in Settings)
3. Open MailBuddy **Settings** (right-click the extension icon → Options, or click the gear icon in the side panel)
4. Paste your API key → click **Test Connection** → **Save API Key**

### Step 5 — Use MailBuddy

1. Open Gmail in Chrome/Brave
2. Click the MailBuddy icon in the toolbar to open the side panel
3. Enter a sender email (or open an email for auto-detection) or any topic/keyword query
4. Choose **Max results** (default: 20) and format → click **Generate Summary**
5. Sign in with your whitelisted Google account when prompted to grant read-only Gmail access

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
