# rokuperf — Agent Build Spec v0.2

> **v0.2 changelog:** Opus review pass. Removed unbuildable Heap tab (no per-object ECP data source). Removed unsourced `renderMs` metric. Replaced Trace tab with minimal drop-zone + link-out (Perfetto protobuf parsing is out of scope for vanilla JS dashboard). Added `sgrendezvous` response shape and agent research note. Tightened adaptive polling ceiling. Raised session frame cap. Clarified differ perf budget units. Added Chart.js CSS variable constraint. Added `RendezvousEvent` type.

## What this is

`rokuperf` is a standalone CLI tool that launches a local web server and opens a browser-based performance dashboard for Roku channel development. It watches a Roku device over ECP (External Control Protocol) and the BrightScript debug console, diffs the SceneGraph UI tree between polls to derive UI events, and correlates those events with performance metrics on a live timeline.

**It has no AI, no external APIs, no cloud dependencies.** It is a Node.js process, an Express server, a WebSocket connection, and a browser dashboard. Its only network target is a Roku device on the local LAN.

---

## Test app

Use **`rokudev/scenegraph-master-sample`** from `https://github.com/rokudev/scenegraph-master-sample` as the test target. It is a full certification-compliant channel with:
- Multiple screens (home, category, detail, video player)
- Task nodes for network I/O
- ContentNode trees
- Navigation flows that produce focus changes, screen transitions, and media playback events

This gives rokuperf a rich set of UI events to detect and correlate. Sideload it to the test device and use it for all development and validation.

---

## Tech stack

| Layer | Choice | Reason |
|---|---|---|
| Language | TypeScript | Consistency with roku-mcp; strong typing for ECP response shapes |
| Runtime | Node.js 18+ | Matches roku-mcp requirement |
| Server | Express + `ws` | Minimal, well-understood |
| XML parsing | `fast-xml-parser` | Fast, low-memory; do NOT use `xml2js` |
| CLI | `commander` | Standard |
| Dashboard | Vanilla HTML/CSS/JS | No framework; served as static files from Express |
| Charts | Chart.js (CDN) | No build step needed in browser |
| Fonts | Share Tech Mono + Orbitron (Google Fonts CDN) | Established in design |

---

## CLI interface

```bash
# Attach to currently running app (no sideload)
rokuperf

# Sideload a zip then profile
rokuperf --load ./out/myapp.zip

# All options
rokuperf \
  --load <path>        # Path to .zip to sideload before starting
  --device <ip>        # Device IP (default: ROKU_DEVICE_IP env var, then 192.168.0.30)
  --port <n>           # Local server port (default: 4080)
  --no-open            # Don't auto-open browser (useful in CI/tmux)
  --poll-ui <ms>       # SceneGraph poll interval (default: 2000)
  --poll-fast <ms>     # Fast poll interval for focus/state (default: 500)
  --dev-password <pw>  # Roku dev password (default: ROKU_DEV_PASSWORD env, then 'rokudev')
```

### Makefile integration example

The agent should generate a `Makefile.rokuperf` snippet the user can include:

```makefile
ROKU_ZIP ?= out/$(shell basename $(PWD)).zip
ROKU_DEVICE ?= $(ROKU_DEVICE_IP)

profile:
	npx rokuperf --load $(ROKU_ZIP) --device $(ROKU_DEVICE)

profile-attach:
	npx rokuperf --device $(ROKU_DEVICE)
```

---

## Repository structure

```
rokuperf/
  bin/
    rokuperf.ts             # CLI entrypoint — parses args, orchestrates startup
  src/
    server.ts               # Express app + WebSocket server
    ecp.ts                  # ECP HTTP client
    console-bridge.ts       # Telnet :8085 → WebSocket bridge
    differ.ts               # SceneGraph tree differ → UI events
    session.ts              # Session recording + export
    chanperf.ts             # chanperf ECP response parser (OS 15.2+)
    sideloader.ts           # Zip sideload via multipart POST to :8080
    types.ts                # Shared TypeScript types
  public/
    index.html              # Dashboard shell
    dashboard.js            # Dashboard logic
    dashboard.css           # Dashboard styles
  package.json
  tsconfig.json
  README.md
  Makefile.rokuperf         # Makefile snippet
```

---

## ECP endpoints used

All requests to `http://{DEVICE_IP}:8060` unless noted.

| Endpoint | Method | Purpose | Poll |
|---|---|---|---|
| `/query/app-ui` | GET | Full SceneGraph XML tree | Slow (2s default) |
| `/query/device-info` | GET | Model, OS version, serial | Once on connect |
| `/query/active-app` | GET | Currently running channel | Fast (500ms) |
| `/query/media-player` | GET | Playback state, position, duration | Fast (500ms) |
| `/query/apps` | GET | Installed channels list | Once on connect |
| `/chanperf` | GET | CPU + heap stats; `<proc-stat>` field requires OS 15.2+ | Slow (2s) |
| `/query/sgrendezvous` | GET | ECP rendezvous tracking (OS 11.5+) | Fast (500ms) |
| `http://{ip}:8080/plugin_install` | POST multipart | Sideload zip | Once |
| `http://{ip}:8085` | Telnet | BrightScript debug console | Streaming |

### chanperf response shape (OS 15.2+)

```xml
<chanperf>
  <channel-id>dev</channel-id>
  <cpu>
    <user>342</user>
    <system>89</system>
  </cpu>
  <memory>
    <physical-memory>524288</physical-memory>
    <used-physical-memory>154321</used-physical-memory>
  </memory>
  <proc-stat>  <!-- OS 15.2+ only -->
    <pid>1234</pid>
    <utime>342</utime>
    <stime>89</stime>
    <vsize>2097152</vsize>
    <rss>38592</rss>
  </proc-stat>
</chanperf>
```

Handle gracefully if `<proc-stat>` is absent (OS < 15.2). Log a one-time warning: `[rokuperf] chanperf proc-stat not available (requires OS 15.2+)`.

### sgrendezvous response shape (OS 11.5+)

**Important: The `sgrendezvous` ECP endpoint is not formally documented by Roku.** It was introduced in OS 11.5 and is used by the RokuCommunity VSCode extension for rendezvous tracking. Before implementing the parser, the agent **must** research the actual response shape by:

1. Checking the RokuCommunity `roku-debug` package source on GitHub for how it parses the `sgrendezvous` response (look for the ECP rendezvous tracker implementation)
2. If a real Roku device is available, running `curl http://{device_ip}:8060/query/sgrendezvous` and inspecting the actual XML response

The expected shape is approximately:

```xml
<sgrendezvous-info>
  <channel-rendezvous>
    <rendezvous>
      <file>pkg:/components/Example.xml</file>
      <lineNumber>42</lineNumber>
      <count>3</count>
      <totalTime>150.5</totalTime>
    </rendezvous>
    <!-- additional rendezvous entries -->
  </channel-rendezvous>
</sgrendezvous-info>
```

**Do not trust this example shape without verifying.** The fields and structure may differ. Parse defensively: if any expected field is missing, degrade gracefully rather than crash. If the endpoint returns 404 (OS < 11.5), disable rendezvous tracking with a one-time log warning: `[rokuperf] sgrendezvous not available (requires OS 11.5+)`.

---

## `ecp.ts` — ECP client

```typescript
export interface EcpClientOptions {
  deviceIp: string;
  devPassword?: string;
  timeout?: number; // ms, default 3000
}

export class EcpClient {
  constructor(options: EcpClientOptions);

  // Returns parsed XML as JS object via fast-xml-parser
  getAppUi(): Promise<SceneGraphTree>;
  getDeviceInfo(): Promise<DeviceInfo>;
  getActiveApp(): Promise<ActiveApp>;
  getMediaPlayer(): Promise<MediaPlayerState>;
  getChanperf(): Promise<ChanperfResult>;
  getSgRendezvous(): Promise<RendezvousResult>;
  getApps(): Promise<InstalledApp[]>;

  // Sideload — delegates to sideloader.ts internally.
  // sideloader.ts owns the multipart POST logic to :8080.
  // EcpClient exposes it here for convenience so callers don't need both modules.
  sideload(zipPath: string): Promise<void>;
}
```

All methods should:
- Timeout after `options.timeout` ms
- Throw typed errors (`EcpTimeoutError`, `EcpParseError`, `EcpHttpError`)
- Never crash the process — callers catch and log

---

## `differ.ts` — SceneGraph tree differ

This is the most important module. It implements a React-style virtual tree diff on the parsed SceneGraph XML.

### Keying strategy

Nodes are keyed by `name` attribute if present. If absent, key by `{parentKey}:{tagName}:{childIndex}`. This handles the common case of unnamed nodes in lists.

### Event types emitted

```typescript
export type UiEventType =
  | 'focus_change'     // focused node changed
  | 'screen_change'    // top-level scene node changed
  | 'node_added'       // new node appeared in tree
  | 'node_removed'     // node disappeared from tree
  | 'attr_changed'     // attribute changed on existing node
  | 'playback_change'  // media player state transition
  | 'app_change';      // active app changed

export interface UiEvent {
  type: UiEventType;
  ts: number;           // Unix ms timestamp
  from?: string;        // Previous value/node descriptor
  to?: string;          // New value/node descriptor
  nodeKey?: string;     // Affected node key
  attrs?: Record<string, string>; // Changed attributes
}
```

### Focus detection

Walk the tree and find the node with `focused="true"`. Compare to previous poll. If different, emit `focus_change`.

### Screen detection

The top-level child of the root `<scene>` node whose tag name ends in `Scene` or `Screen` is the current screen. If it changes, emit `screen_change`.

### Performance contract

The differ must process a ~100KB XML tree (the `sample-app-ui.xml` fixture, which should contain 200+ nodes representative of a real channel) in under 50ms on an Apple Silicon MacBook (M1 or later). Use iterative tree traversal, not recursive. Do not allocate intermediate arrays unnecessarily. Profile against the fixture during development. Log the actual diff time in debug mode so regressions are visible.

---

## `console-bridge.ts` — Telnet bridge

Connects to `{deviceIp}:8085` via Node's `net.Socket`. Streams lines to the WebSocket as console events.

```typescript
export interface ConsoleEvent {
  ts: number;
  raw: string;
  level: 'info' | 'warn' | 'error' | 'crash';
}
```

### Log level classification

| Pattern | Level |
|---|---|
| `^ERROR` or `^BRIGHTSCRIPT ERROR` | `error` |
| `^WARNING` | `warn` |
| `^BrightScript Debugger>` or `^BRIGHTSCRIPT STOP` | `crash` |
| everything else | `info` |

### Reconnection

If the telnet connection drops (app crash, reboot), attempt reconnect with exponential backoff: 1s, 2s, 4s, 8s, max 30s. Emit a `console_disconnected` event to the dashboard while disconnected.

---

## `session.ts` — Recording

Every data point received is appended to an in-memory session log:

```typescript
export interface SessionFrame {
  ts: number;
  cpu?: number;          // percent (derived from chanperf cpuUser + cpuSystem)
  heapMb?: number;       // derived from chanperf usedMemoryKb
  rendezvousPerSec?: number;
  uiEvent?: UiEvent;
  consoleEvent?: ConsoleEvent;
  procStat?: ProcStat;   // OS 15.2+
}
```

### Export

`GET /api/session/export` returns the full session as a JSON file download. Filename: `rokuperf-{timestamp}.json`.

Sessions cap at 50,000 frames in memory. If exceeded, drop the oldest 5,000 frames and log a warning.

---

## `server.ts` — Express + WebSocket

### HTTP routes

| Route | Description |
|---|---|
| `GET /` | Serves `public/index.html` |
| `GET /static/*` | Serves `public/` assets |
| `GET /api/device` | Current device info snapshot |
| `GET /api/session/export` | Download session JSON |
| `POST /api/sideload` | Accept zip upload, proxy to device |

### WebSocket protocol

All messages are JSON. Server → client only (no client → server commands in v1).

```typescript
// Message envelope
{ type: string; ts: number; payload: unknown }

// Message types
'device_info'       // sent once on connect
'metrics'           // chanperf + sgrendezvous snapshot
'ui_event'          // from differ
'console_event'     // from console-bridge
'connection_state'  // 'connected' | 'reconnecting' | 'error'
```

---

## `public/` — Dashboard

### Visual design

Dark theme. Background: `#0a0b0d`. Primary accent: `#4cff91` (phosphor green). Secondary accent: `#7c4dff` (Roku purple). Warning: `#ffcc00`. Error: `#ff4444`. Font: Share Tech Mono (monospace), Orbitron (display/numbers).

**Design reference:** The existing mockup built in conversation establishes the visual language. Implement it faithfully.

### Views (tabs)

#### 1. Live

- **Metric cards (top row):** CPU%, Heap MB, Rendezvous/s. Three cards. Color-coded: green → yellow → red thresholds. If `chanperf` is unavailable, CPU and Heap show "--". If `sgrendezvous` is unavailable, Rendezvous shows "--".
- **Timeline chart:** 60-second rolling window. Dual Y-axis: CPU% (green) and Heap MB (purple). Chart.js line chart, `animation: false`.
- **UI event markers:** Vertical lines overlaid on the timeline at the x-position of each event. Click to see event detail.
- **Memory summary (OS 15.2+ only):** If `proc-stat` is available, show vsize and rss alongside the `chanperf` used/physical memory ratio. This is aggregate data, not per-object. If OS < 15.2, show the `chanperf` used/physical memory ratio only.
- **Console stream:** Scrolling log of BrightScript console output. Color-coded by level. Auto-scrolls unless user has scrolled up.

#### 2. Trace (minimal in v1)

- **Drop zone:** Accept `.perfetto-trace` file drag-and-drop. Display the filename and size.
- **Open in Perfetto button:** Links to `https://ui.perfetto.dev` with instructions to load the file there. Perfetto's web UI handles all trace visualization natively — there is no reason to reimplement it.
- **Session context card:** If a live session is active, show the session start time, duration, and device info so the user can correlate the trace with their rokuperf timeline.
- **No trace parsing in v1.** Perfetto traces are protobuf and parsing them client-side in vanilla JS is non-trivial. Thread timelines, slow span tables, and SQL panels are v2 features. Do not attempt to parse or visualize trace contents.

#### 3. Session

- **Timeline scrubber:** Slider over the full session duration. Scrubbing shows the metric state at that moment.
- **Event list:** All UI events in chronological order. Click to jump timeline to that moment.
- **Export button:** Downloads the session JSON.

#### 4. Memory (replaces "Heap" — available on all OS versions)

Per-object heap breakdown requires Perfetto heap graph traces (protobuf), which are out of scope for v1. This tab shows what's available from `chanperf` and `proc-stat`.

- **Memory trend chart:** Used memory (from `chanperf`) over time. Chart.js line chart. If `proc-stat` is available (OS 15.2+), overlay RSS and vsize as additional lines.
- **Current snapshot:** Card showing: used memory / physical memory (KB and %), and if available: vsize, rss, pid from `proc-stat`.
- **High water mark:** Track and display the peak used memory during the session.
- **Growth alert:** If used memory has grown > 20% since session start and is still trending up (3 consecutive increases), show a yellow warning: "Memory trending upward — possible leak. Consider running a Perfetto heap trace for per-object analysis."
- **OS < 15.2 note:** If `proc-stat` is absent, show a subtle note: "Upgrade to OS 15.2+ for detailed process-level memory stats (vsize, rss)."

### WebSocket handling in dashboard

```javascript
const ws = new WebSocket(`ws://localhost:${PORT}`);

ws.onmessage = (event) => {
  const msg = JSON.parse(event.data);
  switch (msg.type) {
    case 'metrics': updateMetrics(msg.payload); break;
    case 'ui_event': addUiEvent(msg.payload); break;
    case 'console_event': appendConsole(msg.payload); break;
    case 'connection_state': updateConnectionBadge(msg.payload); break;
  }
};
```

Reconnect automatically if WebSocket closes. Show "RECONNECTING" state in the status badge.

---

## Polling architecture

Two polling loops, independent intervals:

```
SLOW LOOP (default 2000ms):
  - GET /query/app-ui → differ → emit ui_events
  - GET /chanperf → emit metrics

FAST LOOP (default 500ms):
  - GET /query/active-app
  - GET /query/media-player → detect playback transitions
  - GET /query/sgrendezvous → rendezvous/s
```

### Adaptive polling

If the slow loop diff produces zero changes for 5 consecutive polls, increase the interval by 50% (max 4000ms). If a change is detected, reset to the configured default immediately. This reduces load during idle periods without creating a noticeable gap when the user resumes interaction.

### Error handling

If any poll fails:
- Log the error
- Emit `connection_state: 'error'` with the error message
- Continue polling — do not crash

---

## Startup sequence

```
1. Parse CLI args
2. Validate device IP is reachable (GET /query/device-info, timeout 3s)
   - If unreachable: print error and exit with code 1
3. If --load: sideload the zip (POST to :8080), wait for success
   - If sideload fails: print error and exit with code 1
4. Start Express server on --port
5. Start WebSocket server
6. Start console-bridge (telnet to :8085)
7. Run initial data fetch (device-info, apps, first chanperf)
8. Start slow poll loop
9. Start fast poll loop
10. Print: "rokuperf running at http://localhost:{port}"
11. If not --no-open: open browser to http://localhost:{port}
```

---

## Error states and UI handling

| State | Dashboard behavior |
|---|---|
| Device unreachable | Red "OFFLINE" badge. All metrics frozen. Console shows last known state. |
| Telnet disconnected | Console panel shows "CONSOLE DISCONNECTED — reconnecting..." in yellow |
| chanperf unavailable | Metrics show "--" for CPU/heap. One-time toast: "chanperf unavailable" |
| sgrendezvous unavailable | Rendezvous/s metric shows "--". One-time toast: "sgrendezvous requires OS 11.5+" |
| OS < 15.2 | Memory tab shows note about proc-stat. All other features work. |
| Session cap hit | Toast: "Session capped at 50,000 frames — oldest frames dropped" |

---

## OS version detection

On connect, parse `software-version` from `/query/device-info`. Extract major.minor (e.g. "15.2.0 build 123" → 15.2).

```typescript
export function parseOsVersion(raw: string): { major: number; minor: number } | null
```

Store as `deviceInfo.osVersion`. Use throughout to gate 15.2+ features.

---

## Types reference (`types.ts`)

```typescript
export interface DeviceInfo {
  model: string;
  modelName: string;
  softwareVersion: string;
  osVersion: { major: number; minor: number } | null;
  serialNumber: string;
  deviceId: string;
  ethernetMac?: string;
  wifiMac?: string;
  userDeviceName?: string;
}

export interface ActiveApp {
  id: string;
  name: string;
  version: string;
}

export interface MediaPlayerState {
  state: 'none' | 'startup' | 'buffering' | 'playing' | 'paused' | 'finished' | 'error';
  positionMs: number;
  durationMs: number;
  format?: string;
  streamUrl?: string;
}

export interface ChanperfResult {
  channelId: string;
  cpuUser: number;
  cpuSystem: number;
  physicalMemoryKb: number;
  usedMemoryKb: number;
  procStat?: ProcStat;
}

export interface ProcStat {
  pid: number;
  utime: number;
  stime: number;
  vsize: number;
  rss: number;
}

// NOTE: This interface shape is an approximation. The sgrendezvous ECP
// endpoint is not formally documented by Roku. Verify the actual response
// shape against a real device or the RokuCommunity roku-debug source
// before implementing the parser. Parse defensively.
export interface RendezvousResult {
  count: number;
  avgMs: number;
  maxMs: number;
  events: RendezvousEvent[];
}

export interface RendezvousEvent {
  file: string;
  lineNumber: number;
  count: number;
  totalTimeMs: number;
}

export interface SceneGraphTree {
  root: SceneGraphNode;
}

export interface SceneGraphNode {
  tag: string;
  attrs: Record<string, string>;
  children: SceneGraphNode[];
  key: string; // computed by differ
}

// HeapObject is intentionally omitted from v1.
// Per-object heap data requires Perfetto heap graph trace parsing (protobuf),
// which is out of scope. The Memory tab uses aggregate chanperf data instead.
```

---

## Testing approach

### Unit tests

- `differ.ts`: Test all event types with synthetic tree snapshots. Test keying stability on reorders. Test the 50ms performance budget against the ~100KB XML fixture (measured on Apple Silicon).
- `chanperf.ts`: Test parsing with and without `<proc-stat>`. Test graceful degradation on missing fields.
- `console-bridge.ts`: Test log level classification against representative BrightScript output strings.
- `ecp.ts`: Mock HTTP responses. Test timeout handling. Test malformed XML responses. Test 404 responses for `sgrendezvous` on older OS versions.

### Integration test

With `scenegraph-master-sample` sideloaded on a real device:
1. Start rokuperf
2. Navigate the channel with the remote
3. Verify UI events appear in the dashboard for: focus changes, screen transitions, playback start/stop
4. Verify console output appears
5. Verify metrics update on schedule
6. Export session JSON and verify it contains all event types

---

## Known constraints and notes

- **XML tree size:** The `/query/app-ui` response can be ~100KB+. The differ must never send this to the browser. Only structured events go over WebSocket.
- **Telnet on port 8085:** Some network configurations block this. If the telnet connection cannot be established after 3 attempts, disable the console panel gracefully with a message.
- **chanperf OS gate:** `chanperf` itself exists in earlier OS versions but `<proc-stat>` is new in 15.2. Parse what's there, skip what isn't.
- **sgrendezvous OS gate:** The `/query/sgrendezvous` ECP endpoint requires OS 11.5+. If the endpoint returns 404, disable rendezvous tracking gracefully. The response shape is not formally documented — verify against real device output or the RokuCommunity `roku-debug` source before relying on any assumed structure.
- **No per-object heap data in v1:** Per-object memory breakdown requires parsing Perfetto heap graph traces (protobuf format). This is complex and out of scope. The Memory tab uses aggregate data from `chanperf` and `proc-stat` only.
- **No Perfetto trace parsing in v1:** The Trace tab is a drop zone + link-out to `ui.perfetto.dev`. It does not parse or visualize `.perfetto-trace` files. Full Perfetto integration is a v2 feature.
- **No auth UI:** Device IP and dev password come from CLI args or env vars only. There is no settings UI in v1.
- **Single device only:** v1 connects to one device. Multi-device support is a future consideration.
- **Browser compatibility:** Target Chrome/Safari current. No IE/legacy support needed.
- **Sideloading implementation lives in `sideloader.ts`.** All multipart POST logic to :8080 with HTTP Basic Auth (username `rokudev`) is encapsulated in the sideloader module. `EcpClient.sideload()` delegates to it.
- **Chart.js and CSS variables:** Chart.js canvas elements cannot resolve CSS custom properties. Use hardcoded hex color values in all Chart.js configurations, not `var(--accent-green)` or similar. Match the hex values to the design tokens documented in the dashboard visual design section.

---

## Out of scope for v1

- MCP server / agent integration of any kind
- Multi-device support
- Perfetto trace parsing (protobuf) — client-side or server-side
- Perfetto SQL execution
- Per-object heap breakdown (requires Perfetto heap graph traces)
- Session comparison (side-by-side diff of two sessions)
- Auth / settings UI
- Packaging as a native app (Electron etc.)
- Any network calls outside the local LAN

---

## Deliverables

1. All source files in the structure above
2. `package.json` with correct dependencies and `bin` entry
3. `README.md` with: install, quickstart, all CLI flags, Makefile integration snippet, OS compatibility notes
4. `Makefile.rokuperf` snippet
5. Unit tests for `differ.ts`, `chanperf.ts`, `console-bridge.ts`, `ecp.ts`
6. A `fixtures/` directory with:
   - `sample-app-ui.xml` — representative ~100KB SceneGraph XML (200+ nodes) for differ testing
   - `sample-chanperf-152.xml` — chanperf response with proc-stat
   - `sample-chanperf-old.xml` — chanperf response without proc-stat
   - `sample-console.txt` — representative BrightScript console output with errors, warnings, and crashes
   - `sample-sgrendezvous.xml` — sgrendezvous response (create this AFTER verifying the real response shape from a device or the RokuCommunity source; do not fabricate)
