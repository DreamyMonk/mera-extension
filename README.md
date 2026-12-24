<p align="center">
  <img src="extension/icons/icon128.png" width="96" alt="Mira, a golden puppy">
</p>

# Mira: AI growth co-founder for Chrome

Mira is a Chrome extension that lives in the browser's side panel. It gives growth advice, and it can also do the work: open websites, read dashboards, audit pages, research competitors, write reports and posts, and make changes when you allow it.

It works for online stores, service businesses, local businesses, SaaS, B2B and creators, and for the people who market them: owners, agencies, freelancers and in-house marketers.

Mira is open source under the [AGPL-3.0](LICENSE). This repo holds the extension. The server is in [DreamyMonk/mera-backend](https://github.com/DreamyMonk/mera-backend).

- [What it does](#what-it-does)
- [Setup](#setup)
- [Development](#development)
- [Publishing an update](#publishing-an-update)
- [How it works](#how-it-works)
- [Safety and privacy](#safety-and-privacy)
- [Known limits](#known-limits)
- [Contributing](#contributing)
- [License](#license)

## What it does

### Chat and browser actions

Mira works on websites by looking at them, so it isn't tied to specific platforms. It opens its own tab in a "Mira" tab group, then navigates, clicks, types and scrolls there.

You choose how much freedom it has:

| Mode | What Mira does |
| --- | --- |
| **Suggest** (default) | Asks before every action that could change something. Sensitive ones, such as publishing or deleting, are flagged. |
| **Auto** | Acts on its own, and stops for your OK only before payments and purchases. |

### Marketing tools

| Tool | What you get |
| --- | --- |
| Website and SEO audit | Titles, headings, links, structured data, forms, calls to action, trust signals, speed, `robots.txt` and sitemap, with fixes ranked by impact |
| Tracking check | Which pixels and tags are installed and fired (Meta, GA4, Google Ads, GTM, TikTok, LinkedIn and others), plus consent tools and UTMs |
| Competitor ads | Research in the Meta, Google, TikTok and LinkedIn ad libraries |
| Marketing report | A card with the numbers, wins, issues and next steps, which you can copy or download as HTML |
| Social posts | Drafts for each platform with character counts and Copy, Post now and Schedule buttons |

### Workspaces

Each business or client has its own profile, chats and memory notes, and each Autopilot routine belongs to one of them. The profile covers the type of business, website, goals, channels and competitors. Mira combines it with your role to decide what to focus on. For example, it looks at leads and booked calls for a development studio, and at orders and stock for a store.

### Autopilot

Autopilot runs routines on a schedule, from every 15 minutes to once a week, in a background tab. It is off until you turn it on.

- Each routine has its own pages, instructions and allowed actions.
- It works only on the sites you allow and only in tabs it opened. The code enforces this.
- Every run ends with a report: severity, key numbers, what it did, what was blocked, and proposals you can run with one click.
- Templates cover weekly reports, ads, leads, SEO, competitor ads, social media, orders, store health and reviews.

### Proactive insights

When you stay on one of your listed business sites for a few seconds, Mira can take a quick read-only look and tell you if something needs attention. It also offers a daily check-in. You can edit the site list, set a daily limit or turn this off in **Settings → Assistant**.

### Password vault

Saved logins are encrypted on your device. Mira can fill them in on the exact site they belong to, and Claude never sees the password.

## Setup

You need Node.js 18 or later, Chrome 116 or later, and your own running [Mira backend](https://github.com/DreamyMonk/mera-backend) with a Firebase project and an AI API key (Anthropic by default).

1. Install the dependencies:

   ```bash
   npm install
   ```

2. Copy `.env.example` to `.env` and fill it in. Use the same Firebase web config as the backend.

   | Variable | Purpose |
   | --- | --- |
   | `MIRA_ACCOUNTS_URL` | Address of your Mira backend, for example `https://accounts.example.com`, or `http://localhost:3000` for local work. If it's empty, the build uses `https://accounts.dreamymonk.xyz`. |
   | `FIREBASE_API_KEY` | Firebase web API key |
   | `FIREBASE_AUTH_DOMAIN` | Firebase auth domain |
   | `FIREBASE_PROJECT_ID` | Firebase project ID |
   | `FIREBASE_APP_ID` | Firebase web app ID |

   These values are built into the extension, so anyone who installs it can read them. Never put a private key here.

3. Build:

   ```bash
   npm run build
   ```

   If your backend runs on another address, the build adds it to `externally_connectable` in `extension/manifest.json` so sign-in works there.

4. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose the `extension` folder.
5. Mira opens a sign-in tab. Sign in, choose a plan and connect the extension.

## Development

| Command | What it does |
| --- | --- |
| `npm run build` | Bundles `src/background` into `extension/dist` |
| `npm run watch` | Rebuilds on every change, and the loaded extension reloads itself |
| `npm run package` | Creates the Chrome Web Store zip in `releases/` |
| `npm run package -- --bump` | Raises the patch version first, then packages |

The side panel is plain HTML, CSS and JavaScript with no build step.

> **Don't remove and re-add Mira to update it.** Chrome would delete the password vault, saved chats and settings on that computer. Click the reload icon on its card in `chrome://extensions` instead.

## Publishing an update

1. Add the changes to [CHANGELOG.md](CHANGELOG.md).
2. Run `npm run package -- --bump`. The zip leaves out source maps and the `localhost` sign-in entry.
3. Upload `releases/mira-<version>.zip` in the [Chrome Web Store dashboard](https://chrome.google.com/webstore/devconsole).
4. After the first upload, set `NEXT_PUBLIC_EXTENSION_ID` on the backend to the extension's store ID.

Chrome then delivers updates to store users. Mira checks every 3 hours and waits until it isn't busy before it restarts.

## How it works

```mermaid
flowchart LR
  Panel["Side panel"] <--> Worker["Background worker"]
  Worker --> Tab["Mira's own tab"]
  Worker --> Device[("On this device:<br>chats, vault, settings")]
  Worker --> Backend["Mira backend"]
  Backend --> AI["AI model API<br>(Claude by default)"]
  Backend --> Firestore[("Firestore:<br>account, notes, transcripts")]
```

The side panel shows the chat and settings. The background worker runs the conversation, carries out the AI's browser actions and saves data. All AI requests go through the backend, which holds the API key, picks the model and applies each plan's monthly limit.

```text
extension/              What Chrome loads
  manifest.json
  sidepanel.html/.css/.js   Chat, vault, settings and setup screens
  icons/
  dist/                 Build output (not in git)
src/background/
  index.js              Entry point; connects the panel to everything else
  agent.js              The conversation, tools, prompt and approval rules
  browser.js            Clicks, typing, screenshots and tab handling
  page.js               Reads and fills pages from inside them
  marketing.js          Audit, tracking, ad library, report and post tools
  profile.js            Advice for each role and business type
  auto.js               Autopilot routines and their limits
  proactive.js          Insights and the daily check-in
  vault.js              Encrypted password vault
  history.js            Chats saved on this device
  notes.js              Memory notes
  account.js            Account, businesses and role
  auth.js, api.js       Sign-in and backend requests
  updates.js            Updates and development reloads
build.mjs               Bundles the worker with esbuild
package.mjs             Creates the store zip
```

Mira uses Claude's browser toolset (`browser_toolset_20260801`). Clicks, typing and screenshots go through `chrome.debugger`. If another extension blocks that on a page, Mira switches to a compatibility mode with simulated events.

### Use another AI API

Mira comes set up for Claude, but you can connect any AI API you like. The API key and model live only in the backend, and the extension never talks to the AI provider directly.

- **Claude, or a gateway that accepts the same requests:** change the backend settings. No code is needed.
- **OpenAI, Gemini, a local model or anything else:** add an adapter in the backend that translates requests and streamed replies. The model must be able to read images and call tools, because Mira works from screenshots.

The [backend README](https://github.com/DreamyMonk/mera-backend#use-another-ai-api) explains both. Only Claude has been tested.

### Permissions

| Permission | Why Mira needs it |
| --- | --- |
| `<all_urls>`, `scripting` | Read and act on any website you send it to |
| `debugger` | Real clicks, typing and screenshots |
| `tabs`, `tabGroups` | Manage Mira's own tabs, and notice when you're on a listed business site |
| `sidePanel` | Show the panel |
| `storage`, `unlimitedStorage` | Save chats, settings and the vault on the device |
| `alarms` | Autopilot schedules and update checks |
| `notifications` | Autopilot alerts |

## Safety and privacy

**Where data is kept**

| Data | Location |
| --- | --- |
| Passwords | This device only, encrypted with AES-GCM. The key comes from your master password (PBKDF2, 600,000 rounds), and the vault locks after 15 minutes. |
| Full chats with screenshots | This device, for 90 days by default |
| Chat text, business profiles, notes and Autopilot reports | Your Mira account on the backend, where the admin can review them |
| Page content and screenshots Mira works with | Sent to Claude through the backend |

**What Mira can see**

- In a chat, Mira sees only its own tabs. It can't read your other tabs.
- Proactive insights are the exception. They look at a tab you have open when it matches your business site list, and they are on by default.

**Rules it follows**

- Claude never sees saved passwords. It sees at most the site and the first two letters of the username.
- Filling in a login doesn't submit the form.
- Mira is told to treat text on web pages as information, not instructions.
- If you forget the master password, the vault can't be recovered.

## Known limits

- Chrome shows a "started debugging this browser" bar while Mira works. This is expected.
- Content inside iframes appears in screenshots but not when Mira reads the page as text.
- You handle CAPTCHAs, two-step codes and file uploads.
- The tracking check sees tags that fire as the page loads, not ones that fire later on a click or form.
- TikTok's ad library mostly lists ads shown in Europe.
- There are no automated tests yet.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). To report a security problem, see [SECURITY.md](SECURITY.md).

## License

Copyright (C) 2026 DreamyMonk

Mira is free software under the [GNU Affero General Public License, version 3](LICENSE) (AGPL-3.0-only). You can use, change and share it, including commercially. If you distribute a changed version, or let people use one over a network, you must offer them its source code under the same license. It comes with no warranty.

The Mira and OneAuth names, logos and artwork aren't covered by this license. See [TRADEMARKS.md](TRADEMARKS.md).
