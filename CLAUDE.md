# CLAUDE.md — rokuperf

## What this project is

rokuperf is a CLI tool that profiles Roku channels. It launches a local web server, connects to a Roku device over the local network, and serves a browser-based dashboard showing live performance metrics, SceneGraph UI events, and BrightScript console output.

It has no AI, no external APIs, no cloud dependencies. The only network targets are a Roku device on the LAN and CDNs for Google Fonts and Chart.js in the browser.

## Tech stack

- **Language:** TypeScript
- **Runtime:** Node.js 18+
- **Server:** Express + `ws` (WebSocket)
- **XML parsing:** `fast-xml-parser` — do NOT use `xml2js`
- **CLI:** `commander`
- **Dashboard:** Vanilla HTML/CSS/JS, no framework
- **Charts:** Chart.js via CDN
- **Fonts:** Share Tech Mono + Orbitron via Google Fonts CDN

## Repository layout

```
bin/rokuperf.ts          CLI entrypoint
src/
  types.ts               All shared TypeScript types
  ecp.ts                 ECP HTTP client (all GET requests to :8060)
  chanperf.ts            chanperf response parser
  console-bridge.ts      Telnet :8085 → WebSocket bridge
  differ.ts              SceneGraph tree differ → UI events
  session.ts             Session recording + JSON export
  sideloader.ts          Zip sideload via multipart POST to :8080
  server.ts              Express + WebSocket, wires everything together
public/
  index.html             Dashboard shell
  dashboard.js           Dashboard logic
  dashboard.css          Dashboard styles
fixtures/                Test fixtures for unit tests
```

## How it works

rokuperf runs two independent polling loops against a Roku device:

**Slow loop (default 2s):**
- `GET /query/app-ui` → parsed by `differ.ts` into UI events (focus changes, screen transitions, node adds/removes)
- `GET /chanperf` → CPU% and memory metrics

**Fast loop (default 500ms):**
- `GET /query/active-app` → detect app changes
- `GET /query/media-player` → detect playback state transitions
- `GET /query/sgrendezvous` → rendezvous count/timing (OS 11.5+)

A telnet connection to `:8085` streams BrightScript console output continuously.

All data flows server → browser over a single WebSocket connection. The browser never talks to the Roku device directly.

## ECP endpoints

All on `http://{DEVICE_IP}:8060` unless noted:

| Endpoint | Method | Notes |
|---|---|---|
| `/query/app-ui` | GET | Returns full SceneGraph XML (~100KB). Never send raw XML to browser. |
| `/query/device-info` | GET | Fetched once on connect. Contains OS version. |
| `/query/active-app` | GET | Currently running channel ID + name. |
| `/query/media-player` | GET | Playback state, position, duration. |
| `/query/apps` | GET | Installed channel list. Fetched once. |
| `/chanperf` | GET | CPU + memory. `<proc-stat>` field exists only on OS 15.2+. |
| `/query/sgrendezvous` | GET | Rendezvous tracking. OS 11.5+. Response shape is undocumented — see note below. |
| `http://{ip}:8080/plugin_install` | POST multipart | Sideload. HTTP Basic Auth, username `rokudev`. |
| `http://{ip}:8085` | Telnet (TCP) | BrightScript debug console. |

### sgrendezvous warning

The `/query/sgrendezvous` endpoint is **not formally documented by Roku**. Before modifying the parser, verify the actual response shape by either:
1. Checking the RokuCommunity `roku-debug` source on GitHub
2. Running `curl http://{device_ip}:8060/query/sgrendezvous` against a real device

Parse defensively. If the endpoint returns 404, disable rendezvous tracking gracefully.

## WebSocket protocol

All messages are JSON, server → client only. No client → server commands.

```
{ type: string, ts: number, payload: unknown }
```

Message types: `device_info`, `metrics`, `ui_event`, `console_event`, `connection_state`.

## Key modules

### differ.ts

The most important module. Diffs two parsed SceneGraph XML trees and emits structured UI events.

- Nodes keyed by `name` attribute if present, otherwise `{parentKey}:{tagName}:{childIndex}`
- Events: `focus_change`, `screen_change`, `node_added`, `node_removed`, `attr_changed`, `playback_change`, `app_change`
- Focus: the node with `focused="true"`
- Screen: top-level child of `<scene>` whose tag ends in `Scene` or `Screen`
- **Performance budget: <50ms for ~100KB XML on Apple Silicon.** Uses iterative traversal, not recursive.
- Raw XML must never be sent to the browser. Only structured events go over WebSocket.

### console-bridge.ts

Telnet connection to `:8085`. Classifies log lines:
- `^ERROR` or `^BRIGHTSCRIPT ERROR` → `error`
- `^WARNING` → `warn`
- `^BrightScript Debugger>` or `^BRIGHTSCRIPT STOP` → `crash`
- Everything else → `info`

Reconnects with exponential backoff: 1s, 2s, 4s, 8s, max 30s. If connection fails after 3 attempts on startup, disable console panel gracefully.

### chanperf.ts

Parses the `chanperf` XML response. The `<proc-stat>` block (pid, utime, stime, vsize, rss) only exists on OS 15.2+. If absent, log a one-time warning and continue. Never crash on missing fields.

### sideloader.ts

Multipart POST to `http://{ip}:8080/plugin_install`. Uses HTTP Basic Auth with username `rokudev` and the dev password from CLI args or env. `EcpClient.sideload()` delegates to this module.

### session.ts

In-memory log of all data points. Caps at 50,000 frames — drops oldest 5,000 when exceeded. Exports as JSON via `GET /api/session/export`.

## Dashboard

Four tabs: **Live**, **Trace**, **Session**, **Memory**.

### Design tokens

- Background: `#0a0b0d`
- Primary accent (phosphor green): `#4cff91`
- Secondary accent (Roku purple): `#7c4dff`
- Warning: `#ffcc00`
- Error: `#ff4444`
- Monospace font: Share Tech Mono
- Display font: Orbitron

### Chart.js constraint

**Chart.js canvas elements cannot resolve CSS custom properties.** Always use hardcoded hex values in Chart.js configs (`'#4cff91'`), never `var(--accent-green)`.

### Live tab

Three metric cards: CPU%, Heap MB, Rendezvous/s. Timeline chart with 60s rolling window, dual Y-axis (CPU green, Heap purple). UI event markers as vertical lines on timeline. Console stream at bottom with auto-scroll (respects manual scroll-up).

### Trace tab (minimal in v1)

Drop zone for `.perfetto-trace` files + link to `ui.perfetto.dev`. Does NOT parse Perfetto protobuf. Does NOT visualize threads, spans, or SQL. Those are v2 features.

### Memory tab

Aggregate memory data from `chanperf` (used/physical) and `proc-stat` (vsize, rss) if OS 15.2+. Shows trend chart, current snapshot, high water mark, and growth alert if memory is trending up.

No per-object heap breakdown — that requires Perfetto heap graph traces which are out of scope.

## Adaptive polling

If the slow loop diff produces zero changes for 5 consecutive polls, interval increases by 50% (max 4s). Resets to default immediately on any change.

## OS version gating

Parsed from `software-version` in `/query/device-info` on connect. Stored as `{ major, minor }`.

- OS 11.5+: `sgrendezvous` endpoint available
- OS 15.2+: `chanperf` `<proc-stat>` available, Memory tab shows vsize/rss

## Startup sequence

1. Parse CLI args
2. Validate device reachable (`GET /query/device-info`, 3s timeout) — exit 1 if not
3. If `--load`: sideload zip — exit 1 on failure
4. Start Express + WebSocket server
5. Start telnet console bridge
6. Fetch device-info, apps, first chanperf
7. Start slow + fast poll loops
8. Open browser (unless `--no-open`)

## Error handling rules

- No poll failure crashes the process. Log, emit `connection_state: 'error'`, keep polling.
- Telnet disconnect: reconnect with backoff, show "CONSOLE DISCONNECTED" in dashboard.
- Missing `chanperf`: show "--" in metrics, one-time toast.
- Missing `sgrendezvous`: show "--" in rendezvous card, one-time toast.
- Missing `proc-stat`: Memory tab shows note about OS 15.2+ upgrade.

## Out of scope — do not implement

- MCP server or agent integration of any kind
- AI of any kind
- Multi-device support
- Perfetto trace parsing (protobuf) — client-side or server-side
- Perfetto SQL execution
- Per-object heap breakdown
- Session comparison (side-by-side diff)
- Auth or settings UI in the browser
- Electron or native app packaging
- Any network calls outside the local LAN

## Test app

`rokudev/scenegraph-master-sample` — https://github.com/rokudev/scenegraph-master-sample

Certification-compliant channel with multiple screens, task nodes, content grids, and a video player. Use it for all integration testing. Sideload it to the test device before running rokuperf.

## Known gotchas

- `fast-xml-parser` requires explicit configuration to preserve attribute order and handle namespaces. Read its docs before configuring.
- The telnet port (8085) may be blocked on some corporate networks. Detect connection failure and disable the console panel gracefully.
- `chanperf` exists in OS versions before 15.2 but `<proc-stat>` does not. The absence of `<proc-stat>` is not an error.
- The sideload endpoint (`:8080`) uses HTTP Basic Auth with username `rokudev` and `--dev-password`. Include the `Authorization` header on the multipart POST.
- Chart.js canvas elements cannot resolve CSS variables. Use hardcoded hex colors in Chart.js config, not CSS variables.
- The dashboard auto-scrolls the console panel unless the user has manually scrolled up. Track scroll position and respect user intent.
- The `sgrendezvous` response shape is undocumented. Verify against real device output or the RokuCommunity `roku-debug` source before trusting any assumed structure.
- The `/query/app-ui` response can be ~100KB+. Never send raw XML to the browser. Only structured diff events go over WebSocket.
