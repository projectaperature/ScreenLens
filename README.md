# ScreenLens (Electron Desktop Overlay)

A native Windows floating overlay powered by Electron and the Interactions API. Summon it from anywhere with a global hotkey, let it read your live screen directly in RAM, and get instant streaming Markdown answers — without taking, saving, or storing screenshots anywhere.

## Zero-Storage & Privacy Guarantees

> [!WARNING]
> This app requires a Google Gemini© API token. The app will not work until a token is pasted in the settings.

ScreenLens is built around strict RAM-only live reading:

- No screenshot files written anywhere: Zero fs.writeFile, temp files, downloads, exports, or clipboard writes for screen frames.
- No thumbnails when listing sources: desktopCapturer.getSources is always called with thumbnailSize: { width: 0, height: 0 }.
- No background or unprompted capture: Frames are never sampled at startup, on a timer, or just by opening the hotkey overlay. A single transient frame is read from the live <video> stream into an ephemeral <canvas> only when you submit a question with Read live screen on send enabled. The canvas is wiped immediately (width = 0; height = 0), and all frame references are discarded right after the request begins.
- No saved images in UI or storage: Chat history stores text-only provenance badges (e.g., Live read · Active Display · RAM-only) — no image previews, no localStorage/IndexedDB frames, and no Freeze/Upload/Paste/Save controls.
- No server-side storage: Every ai.interactions.create(...) call enforces store: false and never uses previous_interaction_id. Multi-turn memory sends only text-only prior turns.
- Excluded from its own capture: win.setContentProtection(true) is enabled by default on Windows so the overlay does not capture itself, and live video tracks stop automatically when the overlay is hidden.

## Quick Start

1. Double-click launch.bat — it launches ScreenLens as a frameless always-on-top overlay (installing dependencies automatically if missing).
2. Click Add API Key in the top bar (or copy .env.example to .env and set your API key).
3. Press Ctrl+Shift+Space from any app to show or hide ScreenLens, ask your question, and press Enter.

### Manual Run

# Using system Node or portable Node in ..\tools\node-v20.18.1-win-x64
npm install
npm start

## Controls & Features

- Global Hotkey: Default Ctrl+Shift+Space (configurable in Settings: Ctrl+Shift+Space, Alt+Shift+Space, Ctrl+Alt+L, Ctrl+Shift+L, or F9). Moves cleanly onto the monitor where your cursor is.
- System Tray: Click the tray icon to toggle the overlay, or right-click for Show/Hide, Always on Top, Hide from Capture, Settings, and Quit. Closing the window hides it to the tray so the hotkey stays active.
- Source Picker & Live Peek: Choose Active Display (Auto) or a specific display/window. Toggle Peek to preview the live stream and optionally drag a Region Focus box directly over the live video (never saved or frozen).
- Settings: Manage your API key (session or local .env), test connectivity, rebind the global hotkey, adjust privacy toggles, Image Detail (medium / high / ultra_high), Thinking Effort (low / medium / high), and system instruction.

## Verification

npm test

Runs test/smoke.mjs to verify Markdown/XSS safety, stateless store: false request construction and key masking, a static zero-screenshot privacy audit across all app source files, and an end-to-end headless Electron --smoke-test (confirming isSecureContext, preload bridge, zero console errors, empty-thumbnail desktopCapturer, and global hotkey registration).
