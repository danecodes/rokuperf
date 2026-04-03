import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { createServer, type Server as HttpServer } from 'node:http';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
import { EcpClient } from './ecp.js';
import { ConsoleBridge } from './console-bridge.js';
import { diffTrees } from './differ.js';
import { Session } from './session.js';
import type {
  DeviceInfo,
  SceneGraphTree,
  MetricsPayload,
  WsMessage,
  ActiveApp,
  MediaPlayerState,
  ChanperfResult,
  RendezvousResult,
  UiEvent,
} from './types.js';
import { osVersionAtLeast } from './types.js';

export interface ServerOptions {
  port: number;
  ecp: EcpClient;
  pollUiMs: number;
  pollFastMs: number;
}

export class RokuperfServer {
  private app: express.Express;
  private httpServer: HttpServer;
  private wss: WebSocketServer;
  private ecp: EcpClient;
  private session: Session;
  private consoleBridge: ConsoleBridge;

  private pollUiMs: number;
  private pollFastMs: number;
  private defaultPollUiMs: number;

  private deviceInfo: DeviceInfo | null = null;
  private prevTree: SceneGraphTree | null = null;
  private prevActiveApp: ActiveApp | null = null;
  private prevMediaState: MediaPlayerState | null = null;
  private prevRendezvousCount = 0;
  private prevRendezvousTs = 0;

  private slowTimer: ReturnType<typeof setTimeout> | null = null;
  private fastTimer: ReturnType<typeof setTimeout> | null = null;
  private noChangeCycles = 0;

  private sgrendezvousDisabled = false;
  private chanperfWarned = false;
  private sgrendezvousWarned = false;

  constructor(options: ServerOptions) {
    this.ecp = options.ecp;
    this.pollUiMs = options.pollUiMs;
    this.pollFastMs = options.pollFastMs;
    this.defaultPollUiMs = options.pollUiMs;

    this.session = new Session({
      onCap: () => this.broadcast({ type: 'connection_state', ts: Date.now(), payload: { state: 'warning', message: 'Session capped at 50,000 frames — oldest frames dropped' } }),
    });

    this.consoleBridge = new ConsoleBridge({
      deviceIp: options.ecp.deviceIp,
      onEvent: (event) => {
        this.session.addConsoleEvent(event);
        this.broadcast({ type: 'console_event', ts: event.ts, payload: event });
      },
      onConnect: () => {
        this.broadcast({ type: 'connection_state', ts: Date.now(), payload: { state: 'connected', component: 'console' } });
      },
      onDisconnect: () => {
        this.broadcast({ type: 'connection_state', ts: Date.now(), payload: { state: 'reconnecting', component: 'console' } });
      },
    });

    // Express setup
    this.app = express();
    this.httpServer = createServer(this.app);
    this.wss = new WebSocketServer({ server: this.httpServer });

    this.setupRoutes();
    this.setupWebSocket();
  }

  private setupRoutes(): void {
    // Serve dashboard static files
    const publicDir = path.join(__dirname, '..', '..', 'public');
    this.app.use('/static', express.static(publicDir));
    this.app.get('/', (_req, res) => {
      res.sendFile(path.join(publicDir, 'index.html'));
    });

    // API routes
    this.app.get('/api/device', (_req, res) => {
      res.json(this.deviceInfo ?? {});
    });

    this.app.get('/api/session/export', (_req, res) => {
      const data = this.session.export();
      const filename = `rokuperf-${Date.now()}.json`;
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Content-Type', 'application/json');
      res.json(data);
    });

    // Sideload endpoint — accepts multipart zip upload from dashboard
    this.app.post('/api/sideload', express.raw({ type: 'application/zip', limit: '50mb' }), async (req, res) => {
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        res.status(400).json({ error: 'No zip body provided' });
        return;
      }

      // Write to temp file, sideload, clean up
      const tmpPath = path.join(import.meta.dirname ?? __dirname, '..', `_sideload_${Date.now()}.zip`);
      try {
        const fs = await import('node:fs');
        fs.writeFileSync(tmpPath, req.body);
        await this.ecp.sideload(tmpPath);
        fs.unlinkSync(tmpPath);
        this.broadcast({ type: 'connection_state', ts: Date.now(), payload: { state: 'connected', message: 'Sideload complete — restarting polls' } });
        // Reset state for new app
        this.prevTree = null;
        this.prevActiveApp = null;
        this.prevMediaState = null;
        this.noChangeCycles = 0;
        this.pollUiMs = this.defaultPollUiMs;
        res.json({ ok: true });
      } catch (e) {
        try { (await import('node:fs')).unlinkSync(tmpPath); } catch { /* ignore */ }
        res.status(500).json({ error: (e as Error).message });
      }
    });
  }

  private setupWebSocket(): void {
    this.wss.on('connection', (ws) => {
      // Send current device info to new clients
      if (this.deviceInfo) {
        this.send(ws, { type: 'device_info', ts: Date.now(), payload: this.deviceInfo });
      }
      this.send(ws, { type: 'connection_state', ts: Date.now(), payload: { state: 'connected' } });
    });
  }

  async start(port: number): Promise<void> {
    // Fetch initial data
    try {
      this.deviceInfo = await this.ecp.getDeviceInfo();
      console.log(`[rokuperf] Connected to ${this.deviceInfo.modelName} (${this.deviceInfo.model}) running OS ${this.deviceInfo.softwareVersion}`);
    } catch (e) {
      throw new Error(`Cannot connect to device: ${(e as Error).message}`);
    }

    // Start console bridge
    this.consoleBridge.start();

    // Initial data fetch
    await this.initialFetch();

    // Start polling loops
    this.startSlowLoop();
    this.startFastLoop();

    // Start HTTP server
    return new Promise((resolve) => {
      this.httpServer.listen(port, () => {
        console.log(`[rokuperf] Dashboard: http://localhost:${port}`);
        resolve();
      });
    });
  }

  stop(): void {
    if (this.slowTimer) clearTimeout(this.slowTimer);
    if (this.fastTimer) clearTimeout(this.fastTimer);
    this.consoleBridge.stop();
    this.wss.close();
    this.httpServer.close();
  }

  private async initialFetch(): Promise<void> {
    // Fetch apps list (fire and forget)
    this.ecp.getApps().catch((e) => {
      console.warn(`[rokuperf] Failed to fetch apps: ${(e as Error).message}`);
    });

    // First chanperf
    try {
      const chanperf = await this.ecp.getChanperf();
      this.broadcastMetrics(chanperf, null);
    } catch (e) {
      console.warn(`[rokuperf] chanperf unavailable: ${(e as Error).message}`);
    }
  }

  // ── Slow Loop (app-ui diff + chanperf) ──────────────────────────

  private startSlowLoop(): void {
    const tick = async () => {
      try {
        await this.pollSlow();
      } catch (e) {
        console.error(`[rokuperf] Slow poll error: ${(e as Error).message}`);
        this.broadcast({ type: 'connection_state', ts: Date.now(), payload: { state: 'error', message: (e as Error).message } });
      }
      this.slowTimer = setTimeout(tick, this.pollUiMs);
    };
    this.slowTimer = setTimeout(tick, this.pollUiMs);
  }

  private async pollSlow(): Promise<void> {
    const ts = Date.now();

    // Fetch app-ui and chanperf in parallel
    const [treeResult, chanperfResult] = await Promise.allSettled([
      this.ecp.getAppUi(),
      this.ecp.getChanperf(),
    ]);

    // Process app-ui diff
    if (treeResult.status === 'fulfilled') {
      const tree = treeResult.value;
      const { events, diffTimeMs } = diffTrees(this.prevTree, tree, ts);
      this.prevTree = tree;

      if (events.length > 0) {
        this.noChangeCycles = 0;
        this.pollUiMs = this.defaultPollUiMs; // Reset to default on change
        for (const event of events) {
          this.session.addUiEvent(event);
          this.broadcast({ type: 'ui_event', ts: event.ts, payload: event });
        }
      } else {
        this.noChangeCycles++;
        if (this.noChangeCycles >= 5) {
          // Adaptive: increase interval by 50%, max 4000ms
          this.pollUiMs = Math.min(this.pollUiMs * 1.5, 4000);
        }
      }

      if (diffTimeMs > 50) {
        console.warn(`[rokuperf] Diff took ${diffTimeMs.toFixed(1)}ms (budget: 50ms)`);
      }
    }

    // Process chanperf
    let chanperf: ChanperfResult | null = null;
    if (chanperfResult.status === 'fulfilled') {
      chanperf = chanperfResult.value;
    } else if (!this.chanperfWarned) {
      this.chanperfWarned = true;
      console.warn(`[rokuperf] chanperf unavailable: ${chanperfResult.reason}`);
      this.broadcast({ type: 'connection_state', ts: Date.now(), payload: { state: 'warning', message: 'chanperf unavailable — CPU/memory metrics may be missing' } });
    }

    this.broadcastMetrics(chanperf, null);
  }

  // ── Fast Loop (active-app, media-player, sgrendezvous) ──────────

  private startFastLoop(): void {
    const tick = async () => {
      try {
        await this.pollFast();
      } catch (e) {
        console.error(`[rokuperf] Fast poll error: ${(e as Error).message}`);
      }
      this.fastTimer = setTimeout(tick, this.pollFastMs);
    };
    this.fastTimer = setTimeout(tick, this.pollFastMs);
  }

  private async pollFast(): Promise<void> {
    const ts = Date.now();

    // Build promise list — skip sgrendezvous if disabled
    const promises: Promise<unknown>[] = [
      this.ecp.getActiveApp(),
      this.ecp.getMediaPlayer(),
    ];
    if (!this.sgrendezvousDisabled) {
      promises.push(this.ecp.getSgRendezvous());
    }

    const results = await Promise.allSettled(promises);

    // Active app
    if (results[0]!.status === 'fulfilled') {
      const activeApp = results[0]!.value as ActiveApp;
      if (this.prevActiveApp && activeApp.id !== this.prevActiveApp.id) {
        const event: UiEvent = {
          type: 'app_change',
          ts,
          from: `${this.prevActiveApp.name} (${this.prevActiveApp.id})`,
          to: `${activeApp.name} (${activeApp.id})`,
        };
        this.session.addUiEvent(event);
        this.broadcast({ type: 'ui_event', ts, payload: event });
      }
      this.prevActiveApp = activeApp;
    }

    // Media player
    if (results[1]!.status === 'fulfilled') {
      const mediaState = results[1]!.value as MediaPlayerState;
      if (this.prevMediaState && mediaState.state !== this.prevMediaState.state) {
        const event: UiEvent = {
          type: 'playback_change',
          ts,
          from: this.prevMediaState.state,
          to: mediaState.state,
        };
        this.session.addUiEvent(event);
        this.broadcast({ type: 'ui_event', ts, payload: event });
      }
      this.prevMediaState = mediaState;
    }

    // Rendezvous
    if (results.length > 2) {
      if (results[2]!.status === 'fulfilled') {
        const rendezvous = results[2]!.value as RendezvousResult;
        this.processRendezvous(rendezvous, ts);
      } else {
        const err = results[2]!.reason;
        // Check for 404 — means OS < 11.5
        if (err && typeof err === 'object' && 'statusCode' in err && (err as { statusCode: number }).statusCode === 404) {
          if (!this.sgrendezvousWarned) {
            this.sgrendezvousWarned = true;
            console.warn('[rokuperf] sgrendezvous not available (requires OS 11.5+)');
            this.broadcast({ type: 'connection_state', ts: Date.now(), payload: { state: 'warning', message: 'Rendezvous tracking unavailable — requires OS 11.5+' } });
          }
          this.sgrendezvousDisabled = true;
        }
      }
    }
  }

  private processRendezvous(result: RendezvousResult, ts: number): void {
    if (this.prevRendezvousTs > 0) {
      const elapsed = (ts - this.prevRendezvousTs) / 1000;
      const delta = result.totalCount - this.prevRendezvousCount;
      const perSec = elapsed > 0 ? delta / elapsed : 0;

      this.session.addMetrics({
        ts,
        rendezvousPerSec: Math.max(0, perSec),
      });

      // Broadcast rendezvous rate separately (metrics are also broadcast from slow loop)
      this.broadcast({
        type: 'metrics',
        ts,
        payload: { rendezvousPerSec: Math.max(0, perSec) } satisfies Partial<MetricsPayload>,
      });
    }

    this.prevRendezvousCount = result.totalCount;
    this.prevRendezvousTs = ts;
  }

  // ── Broadcasting ────────────────────────────────────────────────

  private broadcastMetrics(chanperf: ChanperfResult | null, _rendezvousPerSec: number | null): void {
    const ts = Date.now();
    const cpu = chanperf ? chanperf.cpuUser + chanperf.cpuSystem : null;
    const heapMb = chanperf ? chanperf.usedMemoryKb / 1024 : null;

    const payload: MetricsPayload = {
      cpu,
      heapMb,
      rendezvousPerSec: null, // Set separately from fast loop
      physicalMemoryKb: chanperf?.physicalMemoryKb ?? null,
      usedMemoryKb: chanperf?.usedMemoryKb ?? null,
      procStat: chanperf?.procStat,
    };

    this.session.addMetrics({
      ts,
      cpu: cpu ?? undefined,
      heapMb: heapMb ?? undefined,
      procStat: chanperf?.procStat,
      usedMemoryKb: chanperf?.usedMemoryKb,
    });

    // Check proc-stat availability
    if (chanperf && !chanperf.procStat && this.deviceInfo?.osVersion) {
      if (!osVersionAtLeast(this.deviceInfo.osVersion, 15, 2)) {
        // Expected — OS < 15.2
      } else if (!this.chanperfWarned) {
        console.warn('[rokuperf] chanperf proc-stat not available (requires OS 15.2+)');
      }
    }

    this.broadcast({ type: 'metrics', ts, payload });
  }

  private broadcast(msg: WsMessage): void {
    const data = JSON.stringify(msg);
    for (const client of this.wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(data);
      }
    }
  }

  private send(ws: WebSocket, msg: WsMessage): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }
}
