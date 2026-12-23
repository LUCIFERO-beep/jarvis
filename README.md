# J.A.R.V.I.S

A modular, self-extending AI operating assistant for Windows with a glass-cockpit web UI.
Zero runtime dependencies: Node.js 22.5+ only (built-in SQLite, fetch, streams).

## Install (Windows one-command setup)

Let the installer download the latest release, install everything recommended, and create a Desktop shortcut:

```powershell
irm https://raw.githubusercontent.com/LUCIFERO-beep/jarvis/main/install.ps1 | iex
```

Or pick a release zip yourself: download **`jarvis-<version>-setup.zip`** from [Releases](https://github.com/LUCIFERO-beep/jarvis/releases) (attached to every release since v1.8.0: 1.8.0, 1.8.1, 1.9.0, 1.9.1, 1.9.2, 1.9.3, 1.9.4, 1.9.5, 1.9.6), extract it, and double-click **SETUP.cmd** (runs `setup.ps1`).

**Recommended profile** - installs all recommended components; anything already on the PC is skipped, so it is safe to re-run:

| Component | Why | Installed via |
| --- | --- | --- |
| Node.js 22.5+ | J.A.R.V.I.S runtime (required) | `winget install OpenJS.NodeJS.LTS` |
| npm dependencies | Electron transparent desktop overlay (`npm install`, ~120 MB) | `npm install` |
| Ollama + `qwen2.5:1.5b` | free local chat + voice model, runs on the NVIDIA GPU, no API key | `winget install Ollama.Ollama`, then `ollama pull qwen2.5:1.5b` |
| uv / uvx + Python 3.12 | MCP tool servers (e.g. KiCad MCP) | `winget install astral-sh.uv`, `Python.Python.3.12` |
| KiCad | PCB design feature (optional; skip with `-NoKiCad`) | `winget install KiCad.KiCad` |
| Desktop shortcut | `J.A.R.V.I.S.lnk` -> `JARVIS.exe` | created by setup |

Options (same switches on `SETUP.cmd`, `setup.ps1` and `install.ps1`):

```powershell
.\SETUP.cmd -Minimal          # Node.js + npm dependencies + Desktop shortcut only
.\SETUP.cmd -NoKiCad          # recommended profile without KiCad
.\SETUP.cmd -DryRun           # show what would be installed, change nothing
.\SETUP.cmd -Model qwen2.5:3b # pull a different Ollama model
.\SETUP.cmd -NoShortcut -NoLaunch
powershell -ExecutionPolicy Bypass -File .\install.ps1 -Version 1.9.0   # install a specific release
```

After setup: J.A.R.V.I.S opens on its own (or double-click the Desktop shortcut / `JARVIS.exe`). For cloud models open **Providers** -> **Add provider** and add your own key; the local Ollama model installed by setup is already usable with no key.

## Run

```powershell
npm start                      # http://127.0.0.1:7700
# or double-click Start JARVIS.cmd / JARVIS.exe — opens the desktop app window
```

`JARVIS.exe` starts the server hidden first if nothing answers on port 7700, then opens the **transparent Electron desktop overlay** (`desktop\electron\`, always-on-top, per-pixel click-through, runs on the NVIDIA GPU) when `node_modules\electron\dist\electron.exe` is present (`npm install` fetches it). Without Electron it falls back to a full-screen Edge `--app` window (`JARVIS_WINDOW=edge` forces the fallback).

**Hotkeys** (Electron overlay; the installed ITACHI app already owns `Ctrl+Alt+H/X/V`, so JARVIS uses the Shift combos): `Ctrl+Alt+Shift+H` minimize to / restore from the voice line at the top of the screen (ITACHI's ambient-line resting form), `Ctrl+Alt+Shift+X` hide completely, `Ctrl+Alt+Shift+E` exit voice mode, `Ctrl+Alt+J` or `Ctrl+Alt+Shift+V` talk (in voice mode: skip the wake word for one turn; while speaking: interrupt). Registration status is logged to `logs\overlay.log`.

**Minimize & voice mode** (v1.6.0, like ITACHI): the chevron in the top bar, **MINIMIZE** in the Voice panel, or `Ctrl+Alt+Shift+H` shrinks the overlay to a small always-on-top strip at the top-centre of the screen showing one line of 41 fine strokes — still dots when idle, an amber runner in voice-mode standby, a pulse while thinking, and a live voice waveform while listening or speaking, with a caption beneath. Click the line (or `Esc` / `Ctrl+Alt+Shift+H`) to bring the cockpit back; the minimized state is remembered. **VOICE MODE** in the Voice panel (or `Ctrl+Alt+Shift+E` to leave) keeps JARVIS in a spoken loop: say “Jarvis …” (wake word, default on) or press the talk key, it answers aloud through Windows' speech voices and listens again; turn off *Speak replies* for listen-only or *Wake word* to talk freely. It keeps working while minimized. Speech is English or Tamil (`EN`/`தமிழ்`); Tamil replies use an installed Tamil voice if present, otherwise the English voice with a notice.

**Voice input** recognises **English** or **Tamil** — switch with the `EN` / `தமிழ்` buttons in the Voice Assistant panel or Settings → Identity → "Speech recognition". In the Electron overlay, recognition runs through a hidden Edge helper page (`public/voice-helper.html`); in a normal browser tab it uses the browser's own `SpeechRecognition`. There is no Hindi option.

**Assistant modes** (top-bar toggle or Settings → Identity): **Computer Safe Mode** (default) lets routine actions run (opening a web page or search, launching an installed app, read-only MCP queries) and asks before **important** ones only - shell commands, file writes/deletes, computer-use clicks/typing, MCP writes, Skydive runs - and blocks catastrophic commands such as drive formatting, shutdown/restart, machine-registry deletion and recursive deletion of system folders; **No Restriction Mode** runs every tool without asking; **Sharingan Mode** runs every tool without asking and adds reverse engineering — `re_analyze` (PE/.NET/ELF/Mach-O/APK/JAR/ZIP/DEX/WASM analysis, hashes, entropy, sections, imports/exports, packer and risk indicators), `re_strings` (ASCII + UTF-16 strings with grouped URLs, IPs, registry paths, secrets and APIs) and `re_disasm` (uses installed `ilspycmd`/`ildasm`, MSVC `dumpbin`, `objdump`/`llvm-objdump`/`radare2` or `javap`; falls back to entry-point hex plus tool inventory). The eye and cockpit repaint per mode/state — emerald + lock brackets (Computer Safe idle), ice-cyan (listening), amber (thinking), mint (speaking), the crimson Kira / Light Yagami eye with a pulsing halo, electron-style orbits and red cross-flare (No Restriction; Awakened Kira in the awakened form: deeper crimson, four blades, halo and cross-flare always lit), and Sharingan's two forms: Mangekyō (Kakashi's spinning three-blade black pinwheel) and Eternal (Madara Uchiha's Mangekyō — three pinwheel arms with ringed eyes around a black pupil, iris border split by three gap bars), violet-magenta cockpit and red slash-flares. Each mode has a second form toggle (Guard/Lockdown, Kira/Awakened, Mangekyō/Eternal). To rebuild the launcher (`csc.exe` ships with Windows):

**Features are things you ask for, not modes** (v1.7.0). One **Features** button in the dock opens a hub with live readiness (Browser, Computer use, Video editor, Apps, Automation, MCP, KiCad, Skills, Skydive); the old Skills/MCP/Skydive/Computer/Automation pages now live under it. Talk or type naturally:

- **Web & apps**: "open youtube and search iron man" (also "youtube search iron man", "play iron man on youtube"), "search for best laptops", "open notepad". Each site uses its own search URL; the page opens in your default browser.
- **Video editor**: "open video editor put this effect here" / "open capcut and add a glow effect here". No editor is installed on this PC right now, so JARVIS says which editors it looked for and does not pretend; install one and it will open it and drive the effect with computer use.
- **KiCad PCB design**: "connect MCP with KiCad" (bundled `uvx --from kicad-mcp-pro kicad-mcp-pro` preset, 293 tools, needs uv/uvx) then "design a pcb with kicad for an esp32 blinking led" - creates a real KiCad project (`<data>/projects/kicad/<slug>/`) with `.kicad_pro/.kicad_sch/.kicad_pcb` and `JARVIS_DESIGN_BRIEF.md` with the real next step. It stops at the scaffold for now and does not auto-place symbols or route the board.
- **skills.sh**: "search skills.sh for kicad", "install aklofas/kicad-happy@kicad" or "install react best practices from skills.sh". JARVIS searches `skills.sh`, downloads the skill's `SKILL.md` from its GitHub repo and stores it as an instructions-only skill (no third-party code is run); installed skill excerpts are fed to the model so it answers with that knowledge. The Skills page has the same search + install forms.
- **Automations**: "remind me in 10 minutes to check the build", "set a timer for 5 minutes", "remind me tomorrow at 7 am to call mom", "every day at 8 am check the weather", "list automations", "cancel all automations". Stored in `<data>/config/automations.json`; the server checks every 15 s and runs due tasks through a normal chat turn (same tools, Guard prompts, Lockdown blocks).
- **Skydive**: "skydive status", "skydive open Notepad and type hello" (drives the installed OpenSkydive brain natively on Windows with a local Ollama vision planner such as `qwen3-vl:4b-instruct`; falls back to an OpenSkydive REST bridge on `http://127.0.0.1:3000` if one is running, then the local agent loop). `skydive status` shows the native runner and planner model; pull the planner with `ollama pull qwen3-vl:4b-instruct`.

```powershell
C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe /target:winexe /optimize+ /r:System.Drawing.dll /r:System.Windows.Forms.dll /out:JARVIS.exe desktop\JarvisLauncher.cs
```

ITACHI V2's feature list, transparency model and remaining gaps are recorded in [ITACHI_FEATURES.md](ITACHI_FEATURES.md).

Data lives in `C:\JARVIS_DATA\` by default (override with `JARVIS_DATA_DIR`).

## Bring your own AI provider

JARVIS does not ship API keys, accounts or shared proxy credentials. You connect whatever model you already use:

1. Open **Providers** → the **Add provider** form.
2. Pick a **Type**: OpenAI, Anthropic, **Google AI Studio (Gemini)** (free key at https://aistudio.google.com/apikey, OpenAI-compatible endpoint preconfigured), Google Gemini (native API), OpenRouter, Groq, Ollama (local, no key), or Custom (any OpenAI-compatible endpoint such as LM Studio, llama.cpp, vLLM, KoboldCpp). A one-line setup hint for the chosen type appears under the selector.
3. Paste your own key, leave Base URL / Default model blank to use the preset (or type them for Custom), press **Add Provider** → **Test** → **Use**.
4. For a fully local setup with no key: install Ollama, run `ollama pull qwen2.5:1.5b`, press **Detect local servers**, then **Use** it. Voice turns pick the local model automatically.

Keys are encrypted with Windows DPAPI (`src/security/vault.js`) and stay on your PC; they are never written to the repo or sent anywhere except the provider you chose. The **Task router** (Providers → Task Router) can stay off if you have no reasoning model; normal chat then goes to whichever provider you pressed **Use** on.

## First steps

1. Open **Providers**, paste a key for OpenAI / Anthropic / Gemini / OpenRouter / Groq, or click **Detect local servers** with Ollama / llama.cpp running. This machine ships with two local providers already registered: **Ollama (local, fast)** — `qwen2.5:1.5b` on `http://127.0.0.1:11434`, active, ~0.3 s warm replies on the RTX 3050 — and **Arcode (local gateway)** — `http://127.0.0.1:8768/v1` (the Arcode desktop app's AI Horde relay; kept as fallback).
2. Press **Test**, then **Use**. Every provider type shows a one-line setup hint under its Type selector (e.g. **Google AI Studio (Gemini)** - key from https://aistudio.google.com/apikey, leave Base URL and Default model blank). Nothing ships with a key or a shared proxy: each user adds their own provider(s); keys are encrypted with Windows DPAPI on that PC only. See **Bring your own AI provider** below.
3. Go to **Chat** and ask. Tools (`shell`, files, processes, ADB, web fetch, `computer_*`) run after you approve them in the modal; the chat shows a live status bar, the model that planned each step and per-tool cards with risk labels and screenshot thumbnails.
4. **Task router** (Providers → Task Router): simple turns stay on the fast local model; complex or multi-step tasks and computer-use turns are routed to DeepSeek V4.1 Flash through the Arcode desktop app's Freebuff bridge (`http://127.0.0.1:4699/v1`, models `deepseek/deepseek-v4-flash-fast` → `-flash` → `-slow`). The bridge must have Freebuff connected inside the Arcode app — until then Probe shows `endpoint up, model not ready · Freebuff is not connected` and JARVIS visibly falls back to the local model. Mode: `auto` (default) or `always`; optional vision model for screenshot analysis.
5. **Computer** view: live screenshot (with optional annotated controls), Screenshot + OCR, click-on-image / d-pad / type / key / paste to drive the desktop yourself, window list, action log. The model uses the same engine through `computer_info`, `computer_windows`, `computer_screen`, `computer_ocr`, `computer_ui`, `computer_focus`, `computer_act`, `computer_sequence` — observation is free, pointer/keyboard actions follow the mode policy (Guard asks, Lockdown blocks, No Restriction/Sharingan run directly).
6. Optional: add MCP servers, install or generate skills, point **Storage → Cloud sync** at a synced folder or WebDAV.

## What is real

See [FEATURE_STATUS.md](FEATURE_STATUS.md) for the honest per-feature matrix and [ARCHITECTURE.md](ARCHITECTURE.md) for the module map.
Tests: `npm test` (35 tests: store, memory ranking, tool parsing, API + streaming chat against a fake OpenAI-compatible provider, speech-language validation and voice job lifecycle, assistant-mode policy, two forms per mode, task router, computer use, and the v1.7.0 feature tests: plain-language feature detection, apps/skills-ref/scheduler parsers, `/api/features`, automations API, feature fast-path chat, Guard approval + Lockdown block, frontend hub wiring, voice-turn flag + transcript-tail sanitiser, Sharingan RE toolkit, eye-mode sentinel and mode-specific deep-animation regressions, Arcode provider + eye canvas-fit, v1.5.9 task-router classification/defaults and computer-use tools + router API round-trip, v1.6.0 voice-mode settings + microphone level meter + minimize/voice-mode wiring).

## Layout

```
src/core        orchestrator, event bus, approvals, local-ai (Ollama auto-start)
src/features    natural-language features: apps/browser, KiCad MCP, scheduler (automations), tool registry entries, detect/run/status/prompt
src/providers   universal provider adapters (OpenAI-style, Ollama, Anthropic, Gemini)
src/agents      built-in + custom agent definitions (SQLite)
src/skills      install / generate / run / remove + skills.sh registry (search, SKILL.md install)
src/mcp         stdio + HTTP MCP client and connection manager
src/skydive     OpenSkydive bridge + native brain runner (CLI agent loop, local vision planner, SSE keep-alive relay)
src/memory      SQLite sessions, messages, memories, vectors, audit
src/storage     storage report, cache prune, incremental backup/restore
src/cloud       bundle sync to local/WebDAV folders
src/automation  tool registry (shell, fs, processes, apps, ADB, memory, computer_*)
src/computer    computer-use engine + model tools (screenshots, OCR, UI Automation, input)
src/core/router.js  task router (local fast model vs DeepSeek V4.1 Flash reasoning model)
src/system      CPU/mem/disk/GPU/process monitor
src/updater     GitHub release check, dependency health, staged updates
src/security    AES-256-GCM vault for API keys
src/api         HTTP JSON API, SSE event stream and chat streaming
public          glass HUD UI: home with the WebGL2 ITACHI Aperture eye (eye.js), telemetry canvas HUD (hud.js), overlay click-through (overlay.js), Features hub + 12 rail pages; fonts + optional sounds + manifest
desktop         C# desktop launcher source for JARVIS.exe + electron/ transparent overlay host (main.cjs, preload.cjs) + computer.py / ocr.ps1 computer-use driver
node_modules    dev dependency electron (binary needed for the transparent overlay; optional)
ITACHI_FEATURES.md  recorded ITACHI V2 features, transparency/GPU notes and gap list
tests           node:test suite + fake provider fixture
```
