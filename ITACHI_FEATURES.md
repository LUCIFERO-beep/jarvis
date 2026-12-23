# ITACHI V2 vs J.A.R.V.I.S — feature record

Recorded 2026-12-22 from the installed **ITACHI V2** desktop app (`ItachiSpatial.exe` 0.9.x, pid 27928; `C:\Users\SUGAS D\AppData\Local\Programs\ITACHI\app`), its bundled `README.md`, `ARCHITECTURE.md`, `Spatial-*.cs`, `Panel.cs`, `Ambient.cs`, `Oculus.cs`, `Fx.hlsl` and live computer-control sessions. "Observed" means seen on screen; "docs" means read in ITACHI's own documentation/source.

## 1. What ITACHI is

An always-visible **glass cockpit drawn directly over the live desktop** by a C#/.NET 10 app, answering a voice/text assistant that can plan the day, research, and operate the PC. Split into `ItachiSpatial.exe` (the transparent full-screen overlay; knows nothing and decides nothing) and `ItachiCore.exe` (memory, planning, permissions, voice, models, accounts), talking over a per-user named pipe; no network port is opened. Data lives in `%LOCALAPPDATA%\Itachi` (one SQLite DB, encrypted keys, logs, 7 daily backups).

## 2. Features available in ITACHI V2

| Area | Feature | Source |
|---|---|---|
| **Transparency** | Borderless full-screen surface that draws real 3D geometry and leaves everything else fully transparent, so the real desktop, windows, video and wallpaper show through *and between* the HUD elements. No opaque background, no window chrome, no taskbar button. | docs (`Spatial-Engine.cs`: "One transparent full-screen surface holds real 3D geometry; whatever isn't drawn is simply the desktop") + observed |
| **Cockpit UI** | Octagonal screen frame (chamfered rim, bright edge bars, corner bracket flares, vertical tick rails, bottom scan line, corner meters); cut-corner glass panels with volumetric/HDR shader glass (`Fx.Glass`, bloom); panels: left System Status / Voice Assistant / Processor Cores, right Answer / Storage / Accounts; free-standing centre eye (~470 px) with reticle brackets and a horizontal hairline through its centre; capsule-octagon dock with 9 circular icon buttons (1 active underline). | observed + docs (`Spatial-Hud.cs`, `Panel.cs`) |
| **The eye** | GPU-rendered aperture: boot animation (cage parts leave, gimbal/lens dock, ignite, travel), idle drift, gaze follows the cursor, talk/listen/think reactions, voice-ring; **Deep focus / Sharingan** turns the whole cockpit red, floods the eye red with a three-blade wheel and orbits, and returns after ~2–4 s; an original **gold eye** option replaces the Sharingan design. | docs (`Oculus.cs`, `Fx.hlsl`, `cues.json`, `Aperture.cs`) + observed click on Sharingan |
| **Hotkeys** | `Ctrl+Alt+H` open/close cockpit, `Ctrl+Alt+V` talk, `Ctrl+Alt+Space` type (`Ctrl+Alt+I` alt), `Ctrl+Alt+X` dismiss/stop speaking, `Ctrl+Alt+Y`/`N` approve/deny, `Ctrl+Alt+End` emergency stop (`resume` to continue). | docs + observed `Ctrl+Alt+H` toggling the cockpit |
| **Voice & language** | Talk or type in **English, Hindi or Hinglish**; answers to its name or waits for a key; on-screen mic pill and voice assistant panel; speech via Gemini Live, or fully offline Silero VAD + Whisper large-v3-turbo + llama.cpp + Kokoro, or Windows voice fallback; approval yes/no taken from transcribed user words. | docs |
| **Day planning** | Plan the day around deadlines, add tasks ("add a task: edit the video by Friday"), reminders/timers, notes; Today/timeline view with real times and leaders. | docs (`Spatial-Kinds.cs`) |
| **Research & explanation** | Answers with sources, pictures, and a guided visual tour; Knowledge/Research modules. | docs |
| **PC control** | Opens apps/files, controls media, presses buttons in other windows via Windows UI Automation first, then recognised text, then pointer/keyboard; vision of the front window and activity. | docs (`Hands/Hands.cs`, `Hands/Eyes.cs`) |
| **Video / AVIE** | Video-aware features, silence cutting and subtitles (needs FFmpeg for those two; not bundled). | docs |
| **Safety** | Guardian: allow / ask / refuse; append-only fingerprinted action history (tamper-evident chain); emergency stop; approval key answers; checks results by reading them back. | docs (`Guardian`, `ARCHITECTURE.md`) |
| **AI providers** | Google Gemini, OpenAI (ChatGPT), Anthropic (Claude), OpenRouter, Groq, any OpenAI-compatible address (Ollama/LM Studio); own key or local; keys encrypted for the Windows account; offline downloads for voice + speech + local model (local model/speech need an NVIDIA GPU). | docs |
| **Accounts & phone** | Accounts page (Google, GitHub, etc.); phone + Cloudflare Worker encrypted mailbox node: phone can add tasks, finish tasks, leave notes; PC posts an encrypted day summary; key only on PC and phone. | docs (`Spatial-Kinds.cs` Accounts, `cloud/worker.js`) |
| **Ambient extras** | Ambient sound/level sprites, small always-on-top typing bar, settings window, `itachi-cli.exe` for scripts and MCP. | docs (`Ambient.cs`, `Spatial-Typing.cs`) |
| **Privacy / data** | Local SQLite, 7 daily backups, no account or tracking, no admin rights, MIT licence (name/eye excluded by NOTICE). | docs |

## 3. Transparency & GPU — how ITACHI does it, how JARVIS does it now

**ITACHI**: a native full-screen per-pixel-alpha window (DirectComposition/D3D) renders the HUD into an alpha-aware swapchain; undrawn pixels are the desktop itself, and clicks on undrawn areas go to whatever is underneath. The eye, glass and bloom are HLSL compute/pixel shaders on the GPU.

**J.A.R.V.I.S 1.5.0** adopts the same model with an **Electron overlay host**:

- `desktop/electron/main.cjs` creates a frameless, `transparent: true`, `backgroundColor: '#00000000'` `BrowserWindow` covering the primary display, sitting above normal windows (`alwaysOnTop('screen-saver')`, hidden from nothing, no menu), single-instance. `package.json` at the repo root now declares `electron` as a dev dependency (`npm install`), with the binary from the npmmirror mirror when GitHub is unreachable.
- `public/overlay.js` + `desktop/electron/preload.cjs`: the page polls the host's real cursor (`screen.getCursorScreenPoint()` via IPC), hit-tests `elementFromPoint` against the HUD panels/dock/buttons/eye, and toggles `win.setIgnoreMouseEvents(true, { forward: true })` for gaps vs `false` over controls. Undrawn areas are genuinely click-through to the desktop.
- `public/index.html` adds `html.overlay` early (`?overlay=1` or the preload bridge); `public/styles.css` drops the page background in overlay mode and gives panels, clock, pills, dock, composer, bubbles and inputs slightly stronger translucent glass with `backdrop-filter: blur()` so they read on bright content while still showing what is behind. The 3D eye stays a WebGL2 canvas clearing to `rgba(0,0,0,0)`, so its undrawn pixels are transparent too.
- **GPU**: the host enables `ignore-gpu-blocklist`, `enable-gpu-rasterization`, `enable-zero-copy`, `use-angle=d3d11`, `force_high_performance_gpu` and sets the Windows per-app preference `HKCU\Software\Microsoft\DirectX\UserGpuPreferences\…\electron.exe = "GpuPreference=2;"` (high performance). Verified on this RTX 3050 Laptop: `logs/gpu-info.json` lists `NVIDIA GeForce RTX 3050 Laptop GPU` first; `logs/gpu-webgl.json` reports WebGL2 renderer `ANGLE (NVIDIA, NVIDIA GeForce RTX 3050 Laptop GPU (0x000025A2) Direct3D11 vs_5_0 ps_5_0, D3D11)` with the eye booted and ambient; `gpu_compositing`, `webgl`, `webgpu`, `opengl`, `rasterization`, `video_decode`, `video_encode` all enabled (`trees_in_viz` disabled).
- `JARVIS.exe` (launcher) now starts the Electron overlay when `node_modules\electron\dist\electron.exe` exists, falling back to the old full-screen Edge `--app` window (`JARVIS_WINDOW=edge` forces the fallback). It still starts the server hidden first and stays single-instance.
- `Ctrl+Alt+Shift+H` now **minimizes to the ambient voice line** (ITACHI parity, v1.6.0): the overlay window shrinks to a 240–300 × 58 DIP always-on-top strip at the top-centre of the screen showing ITACHI's resting form — 41 fine strokes that stay still when idle, run amber in voice-mode standby, pulse while thinking and rise into a voice from the microphone RMS or the spoken word boundaries, with a mic glyph and caption. Click / `Esc` / `Ctrl+Alt+Shift+H` restores. `Ctrl+Alt+Shift+X` still hides it completely; `Ctrl+H` remains ITACHI's own key.
- Logs: `logs/overlay.log` (mouse capture toggles, GPU devices, renderer), `logs/gpu-info.json`, `logs/gpu-webgl.json`.

## 4. Feature gap — what ITACHI has that JARVIS still does not

| ITACHI feature | JARVIS status |
|---|---|
| Native D3D/HDR shader glass, bloom | CSS glass + `backdrop-filter`; WebGL2 eye with simplified bloom |
| Voice in Hindi/Hinglish, wake name, local Whisper/Kokoro/llama.cpp | Speech recognition for **English + Tamil** (`EN`/`தமிழ்`, online: browser `SpeechRecognition` or the overlay's hidden Edge helper), no Hindi, no local voice models. v1.6.0 adds **voice mode** (wake name “Jarvis”/“Hey Jarvis”/“ஜார்விஸ்”, optional wake-word gating, replies spoken aloud through Windows `speechSynthesis` voices, interrupt by talk key/click, live microphone RMS waveform in the panel, eye and ambient line) and **minimize to the ambient voice line** (ITACHI's resting form). No offline Whisper/Kokoro; TTS is per finished reply, not per streamed sentence; barge-in by voice is not implemented. |
| Day planner / reminders UI, Today timeline | Automation jobs + Memory, no dedicated Today view |
| Research with sources/pictures/guided tour | Web fetch + tools, no visual tour |
| Press buttons in other windows (UI Automation) | `shell`, files, processes, ADB, apps — no UI Automation |
| Accounts (Google/GitHub), phone via Cloudflare node | Connections panel (Provider/Agents/Skills/MCP/Memory/Sessions); local/WebDAV sync only |
| Video silence cut + subtitles (AVIE) | Not implemented |
| `itachi-cli` + bundled MCP surface | JARVIS has its own HTTP API/SSE, MCP client, automation scheduler, OpenSkydive bridge |
| 9-button dock, Accounts bottom-right | 12-button dock, Connections bottom-right (JARVIS views) |
| Separate Core/Spatial processes over named pipe | One Node server + Electron host (no network exposure beyond localhost) |

JARVIS-only features added: three assistant modes — Computer Safe (approval gate + destructive-command block), No Restriction (Madara Uchiha's Mangekyō pinwheel, v1.8.0; previously a plain crimson Kira eye), Sharingan (Kakashi Mangekyō eye + reverse-engineering tools `re_analyze` / `re_strings` / `re_disasm`); eye and cockpit repaint per mode and per state (emerald/ice-cyan/amber/mint/crimson/violet-magenta).

JARVIS-only features kept: 12 rail pages with one **Features** hub for the capabilities that used to be dock modes (Features, Chat, Dashboard, Providers, Agents, Memory, Storage, Updates, Settings - Skills, MCP, Skydive, Computer and Automation open under Features), editable Dashboard widgets, skill generator, skills.sh registry search + SKILL.md install, KiCad MCP project scaffold, scheduled automations, OpenSkydive probe, updater, apps launcher, approvals modal, SSE chat streaming.
