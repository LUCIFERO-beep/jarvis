# Implementation plan

## Discover
- Workspace was empty. GitHub release referenced (techgptoffical/ITACHI v0.9.0) is a C#/.NET 10 WPF cockpit app; no .NET SDK is installed on this machine.
- Decision: rebuild the glass-cockpit look and capability set on Node 26 (built-in SQLite, fetch, streams) so it runs here now with zero installs.

## Plan → executed
1. Core: config paths, event bus, approvals, orchestrator loop. ✅
2. Providers: 9 provider types, 4 chat styles, streaming, discovery, test, fallback. ✅
3. Memory: SQLite schema, sessions, messages, agents, audit, file versions, hashed embeddings + semantic search. ✅
4. Tools/automation: 12 tools with dangerous-action approval gate. ✅
5. MCP: stdio + HTTP clients, manager, auto-connect. ✅
6. Skills: list, create, run, remove, GitHub/URL install, model-based generation. ✅
7. OpenSkydive bridge with probe + local fallback. ✅
8. Storage: classification, cache prune, incremental backup, restore, report. ✅
9. Cloud sync: bundle build, local/WebDAV push-pull, last-write-wins merge. ✅
10. Updater: GitHub release check, dependency report, snapshot + stage. ✅
11. System monitor: CPU/mem/disk/GPU, process list, kill. ✅
12. API server + SSE events + streaming chat. ✅
13. Frontend cockpit: 12 views, HUD eye canvas, streaming chat, approvals, themes, voice input. ✅
14. Tests: 17 `node:test` cases incl. streaming chat through a fake OpenAI-compatible server. ✅
15. Docs: README, ARCHITECTURE, FEATURE_STATUS, CHANGELOG, TEST_REPORT. ✅

## Remaining (ordered)
- Streaming TTS + wake word.
- OpenSkydive real API contract once known.
- Parallel agent fan-out with shared task board.
- Memory compression, summarisation.
- OAuth cloud backends; MCP permissions.
