# ScreenLens (Electron Desktop Overlay)

A native Windows floating overlay powered by Electron and the Gemini Interactions API. Summon it from anywhere with a global hotkey, let it read your live screen directly in RAM, and get instant streaming Markdown answers — without taking, saving, or storing screenshots anywhere locally.

## Zero-Storage & Privacy Guarantees

> [!WARNING]
> This app requires a Google Gemini© API token. The app will not work until a token is pasted in the settings.

ScreenLens is built around strict RAM-only live reading:

- **No screenshot files written anywhere:** Zero `fs.writeFile`, temp files, downloads, exports, or clipboard writes for screen frames.
- **No thumbnails when listing sources:** `desktopCapturer.getSources` is always called with `thumbnailSize: { width: 0, height: 0 }`.
- **No background or unprompted capture:** Frames are never sampled at startup, on a timer, or just by opening the hotkey overlay. A single transient frame is read from the live `<video>` stream into an ephemeral `<canvas>` only when you submit a question with **Read live screen on send** enabled. The canvas is wiped immediately (`width = 0; height = 0`), and all frame references are discarded right after the request begins.
- **No saved images in UI or storage:** Chat history stores text-only provenance badges (e.g., *Live read · Active Display · RAM-only*) — no image previews, no `localStorage`/`IndexedDB` frames, and no Freeze/Upload/Paste/Save controls.
- **Stateless API requests:** Every `ai.interactions.create(...)` call enforces `store: false` and never uses `previous_interaction_id`. Multi-turn memory sends only text-only prior turns. Note that transient screen frames are still transmitted over HTTPS to Google's Gemini API for inference, and server-side handling is governed by Google's Gemini API Terms of Service and data policy for your API key tier.
- **Restricted permissions & crash recovery:** Electron session permission handlers allow only `media`/`display-capture` from the `app://screenlens` origin, with renderer crash recovery and unhandled rejection guards.
- **Excluded from its own capture:** `win.setContentProtection(true)` is enabled by default on Windows so the overlay does not capture itself, and live video tracks stop automatically when the overlay is hidden.

> [!NOTE]
> **Windows SmartScreen warning (`Windows protected your PC`)**
> Because ScreenLens is a free, open-source project demo, `ScreenLens-Setup.exe` is **unsigned** (commercial Windows code-signing certificates typically cost around $200–$400/year). Windows SmartScreen flags most new unsigned executables by default.
>
> To install:
> 1. Click **More info** on the SmartScreen popup.
> 2. Click **Run anyway**.
>
> *Prefer not to run an unsigned installer?* You can inspect the code and run it directly from source with `npm install` and `npm start`.
> 
## Quick Start

1. Download and run **`ScreenLens-Setup.exe`** from the GitHub Releases page (`v2.1.0`).
2. Launch ScreenLens, open **Settings**, and paste your Gemini API key (or copy `.env.example` to `.env` if running from source).
3. Press `Ctrl+Shift+Space` from any app to show or hide ScreenLens, ask your question, and press `Enter`.

### Run from Source

```bash
npm install
npm start
```

## Controls & Features

- **Global Hotkey:** Default `Ctrl+Shift+Space` (configurable in Settings: `Ctrl+Shift+Space`, `Alt+Shift+Space`, `Ctrl+Alt+L`, `Ctrl+Shift+L`, or `F9`). Moves cleanly onto the monitor where your cursor is.
- **System Tray:** Click the tray icon to toggle the overlay, or right-click for Show/Hide, Always on Top, Hide from Capture, Hide on Click Outside, Allow Local File Search, Settings, and Quit. Closing the window hides it to the tray so the hotkey stays active.
- **Scoped Local File Search:** Metadata-only search across standard user folders (Desktop, Documents, Downloads, Pictures, Videos, Music, OneDrive). Never reads file contents, skips sensitive/dev directories (`.env`, `.git`, `node_modules`, etc.), and never sends screenshots with file-search queries.
- **Conversation History (`Ctrl+H`):** Browse, search, reopen, or delete past text-only conversations stored locally (up to 30 sessions, zero screenshots or screen frames saved). Accessible from the clock button in the top bar or the system tray menu.
- **Local App Launcher:** Ask ScreenLens to open an installed app (e.g., `"open Zen browser"`, `"launch Spotify"`, `"/open notepad"`). Resolves strictly against trusted Windows Start Menu/Desktop `.lnk` shortcuts and safe built-in Windows apps (`Notepad`, `Calculator`, `Paint`, `File Explorer`, `Windows Settings`, etc.) — zero shell execution, zero screenshots sent, and toggleable in **Settings** or the tray menu.
- **Accessibility:** Settings include High contrast mode, Larger text, Reduce transparency, and Reduce motion toggles persisted locally.
- **Settings:** Manage your API key (session or local `.env`), test connectivity, rebind the global hotkey, adjust privacy toggles, Image Detail (`medium` / `high` / `ultra_high`), Thinking Effort (`low` / `medium` / `high`), and system instruction.

## Verification

```bash
npm test
```

Runs `test/smoke.mjs` (10 checks) to verify Markdown/XSS safety, key masking and `store: false` request construction, static zero-screenshot privacy audit, scoped metadata-only file search, safe local app launcher allowlist & intent guards, packaging configuration (`compression: maximum`, `.env` exclusion, icon bundling), permission/crash-resilience guards and input edge cases, and an end-to-end headless Electron `--smoke-test` (confirming `isSecureContext`, preload bridge, zero console errors, empty-thumbnail `desktopCapturer`, WebGL2 effects, history & accessibility controls, and global hotkey registration).
