# VaYu Prism Assist v1.06

Offline help desk for the VaYu Prism360 EA, for Chrome or Safari on your Mac.
It answers questions only from your own Prism360 knowledge base file, using an
AI model that runs on the Mac itself. After the first setup it needs no internet.

© 2026 VaYu Trade · www.vayutrade.com

---

## What is in this folder

| File / folder | What it is |
|---|---|
| `index.html`, `app.js`, `app.css`, `search.js` | The app |
| `sw.js`, `manifest.webmanifest` | Make it work offline and installable |
| `icons/` | App icon |
| `vendor/` | Google's on-device AI runtime (LiteRT-LM), about 125 MB |

Your knowledge base and the AI model are **not** in this folder. You load them
inside the app, and they stay in the browser on your Mac.

---

## 1. Put the app online once (GitHub Pages, free)

The browser only allows the AI and offline mode on a secure (`https://`) page,
so the app is hosted on GitHub Pages. After the first visit it runs from the
Mac's own storage.

The runtime files in `vendor/wasm/` are 24–36 MB each, which is more than
GitHub's website upload allows (25 MB). So upload with **GitHub Desktop**
(free) instead of the website:

1. Install GitHub Desktop from desktop.github.com and sign in.
2. On github.com, create a new repository named `vayu-prism-assist`.
   Choose **Public**: GitHub Pages on a free account works only for public
   repositories. Only the app code goes in it, never your knowledge base or
   the model.
3. In GitHub Desktop: **File → Clone repository** → `vayu-prism-assist` →
   choose a place on the Mac.
4. Copy everything from this folder into the cloned folder.
5. In GitHub Desktop, type a summary such as `v1.00`, then **Commit to main**
   and **Push origin**.
6. On github.com → the repository → **Settings → Pages** → Source:
   **Deploy from a branch**, Branch: **main** / **(root)** → **Save**.
7. After a minute or two, the app is at
   `https://<your-github-name>.github.io/vayu-prism-assist/`

## 2. First run on each Mac

1. Open the address in **Chrome** (recommended) or **Safari 26 / macOS Tahoe**.
2. **Load the knowledge base:** click **Choose knowledge base…** (or drop
   the file on the window) and pick the newest
   `VaYu_Prism360_v5_<build>_KnowledgeBase.md` from your VaYuClient folder.
3. **Get the AI model:** Settings (gear, or press `,`) → On-device AI model:
   - **Gemma 4 E2B: Fast, 2.3 GB.** Good on the M4.
   - **Gemma 4 E4B: Accurate, 3.3 GB.** Best on the M5 Pro.
   Click **Download**. It's a one-time download, kept in the browser's storage.
   If you already have a `.litertlm` model file, use **Load file…** instead.
4. **Install it as an app** so it opens like any Mac app, offline too:
   - Chrome: the install icon at the right of the address bar, or ⋮ →
     **Cast, save and share → Install page as app**.
   - Safari: **File → Add to Dock**.

From then on: open the app, wait for **AI ready** (a few seconds to load
the model), and ask.

## 2b. Knowledge base on the link (any computer, password-locked)

So that any of your computers only needs the link and a password:

1. In the app: Settings → **Put a knowledge base on the link** → **Choose .md…**
   (the newest knowledge base) → type your password twice → **Create kb.json**.
   It goes to Downloads.
2. Move `kb.json` into this folder's `kb` folder (replace the old one).
3. GitHub Desktop → summary such as `KB 5.40` → **Commit to main** → **Push origin**.

On any computer, the link then shows **Unlock the knowledge base**. Enter the
password once, with **Remember on this computer** ticked, and later builds
unlock by themselves. Use the same password every time. The file on the link
is encrypted (AES-256-GCM, key from the password with PBKDF2, 600,000 rounds);
never put the plain `.md` in the repository.

## 3. Using it

- Type a question and press **Enter**. Shift+Enter adds a new line. Press `/`
  to jump to the question box, and **Esc** to stop an answer.
- **AI answer** mode: the AI reads the best-matching knowledge base sections
  and answers only from them. Each fact carries a label such as `S2`; click
  it to see that section in the **Sources** panel. If the knowledge base
  doesn't cover the question, it says **Not in the knowledge base.**
- **Smart section finder** (on by default): before answering, the AI reads the
  list of all sections and picks the ones that fit, so your own words ("flips
  with a growing lot") find the knowledge base's terms (FLIP ON LOOP). Its picks
  are marked **AI pick** in Sources. Settings → Answers can turn it off.
- **Search only** mode: instant, shows the matching sections themselves.
  It is also used automatically while the AI is loading or when it can't run.
- **Browse KB**: every section, with a filter box.
- **Copy for Claude** copies the question and its extracts, ready to paste into
  a Claude chat when you want the answer checked against the EA code.
- Settings → Answers: number of extracts (default 8), answer length (default Long), AI memory (default 8K), answer length, and AI
  memory (context).

**New knowledge base build:** Settings → **Load / replace…** and pick the new
`.md`. The old one is replaced.

## 3b. On a phone

The same link works on a phone (Chrome on Android, Safari on iPhone with iOS 26). The
layout switches to a phone view: the answer fills the screen and **Sources** /
**Browse KB** open from the bar at the bottom. Use **Gemma 4 E2B** on a phone; on
first use the phone starts with 6 extracts and 6K AI memory. Install it with
Chrome ⋮ → **Add to Home screen**.

## 4. Which Mac, which browser

| Mac | Use |
|---|---|
| M5 Pro | E4B (accurate), Chrome |
| M4 | E2B (fast). E4B if it has 16 GB of memory or more |
| Intel | Search only. Its graphics are too slow for the AI |

Chrome is recommended: it reads the saved model from disk. Safari keeps the
saved model in memory, so it uses more RAM.

## 5. Good to know

- The AI is a small on-device model. It is reliable for lookups (defaults,
  hotkeys, what a button does, when something fires) because the answer sits in
  the sections it is given. On long multi-step logic it can misread things, so
  always glance at the source labels and check anything critical against the EA
  code.
- Everything stays on the Mac: the knowledge base, your questions and the
  answers. Nothing is sent anywhere.
- If you clear the browser's website data for the app's address, the
  knowledge base and model are removed too. Load them again.
- Updating the app: replace the files in the repository and push. The app
  switches to the new version by itself the next time it is opened online (it reloads once). Bump `VERSION`
  in `sw.js` and `APP_VERSION` in `app.js` with each release.

## 6. Troubleshooting

| What you see | What to do |
|---|---|
| "Search only (no WebGPU)" | Use Chrome, or Safari on macOS Tahoe 26. Make sure the address starts with `https://`. |
| AI could not start: memory | Use E2B, or set AI memory to 4K in Settings. Close other heavy apps. |
| AI could not start: storage / quota | Free disk space; the model needs 2.3–3.3 GB plus room to spare. |
| Download stops | Check the connection and click Download again. |
| Settings → System check | Shows browser, WebGPU (graphics chip), storage, and offline status. |

Built with Google LiteRT-LM and Gemma 4 (Apache License 2.0). See `vendor/NOTICE.txt`.
