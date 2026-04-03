import * as net from 'node:net';
import type { ConsoleEvent, ConsoleLevel } from './types.js';

export interface ConsoleBridgeOptions {
  deviceIp: string;
  port?: number; // default 8085
  onEvent: (event: ConsoleEvent) => void;
  onConnect?: () => void;
  onDisconnect?: () => void;
}

const MAX_BACKOFF_MS = 30_000;
const INITIAL_BACKOFF_MS = 1_000;
const MAX_STARTUP_RETRIES = 3;

export class ConsoleBridge {
  private deviceIp: string;
  private port: number;
  private onEvent: (event: ConsoleEvent) => void;
  private onConnect?: () => void;
  private onDisconnect?: () => void;
  private socket: net.Socket | null = null;
  private buffer = '';
  private backoffMs = INITIAL_BACKOFF_MS;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private startupRetries = 0;
  private isStartup = true;
  private stopped = false;

  constructor(options: ConsoleBridgeOptions) {
    this.deviceIp = options.deviceIp;
    this.port = options.port ?? 8085;
    this.onEvent = options.onEvent;
    this.onConnect = options.onConnect;
    this.onDisconnect = options.onDisconnect;
  }

  start(): void {
    this.stopped = false;
    this.isStartup = true;
    this.startupRetries = 0;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.socket) {
      this.socket.removeAllListeners();
      this.socket.destroy();
      this.socket = null;
    }
  }

  private connect(): void {
    if (this.stopped) return;

    const socket = net.createConnection({ host: this.deviceIp, port: this.port });
    this.socket = socket;

    socket.setEncoding('utf-8');
    socket.setTimeout(5000);

    socket.on('connect', () => {
      this.isStartup = false;
      this.startupRetries = 0;
      this.backoffMs = INITIAL_BACKOFF_MS;
      this.buffer = '';
      this.onConnect?.();
    });

    socket.on('data', (chunk: string) => {
      this.buffer += chunk;
      this.processBuffer();
    });

    socket.on('timeout', () => {
      // Timeout only matters during connection attempt
      socket.destroy();
    });

    socket.on('error', () => {
      // Error handling is in the 'close' event
    });

    socket.on('close', () => {
      this.socket = null;

      if (this.stopped) return;

      if (this.isStartup) {
        this.startupRetries++;
        if (this.startupRetries >= MAX_STARTUP_RETRIES) {
          console.warn('[rokuperf] Console bridge: failed to connect after 3 attempts, disabling console panel');
          this.onDisconnect?.();
          return;
        }
      }

      this.onDisconnect?.();
      this.scheduleReconnect();
    });
  }

  private scheduleReconnect(): void {
    if (this.stopped) return;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, this.backoffMs);

    // Exponential backoff: 1s, 2s, 4s, 8s, ... max 30s
    this.backoffMs = Math.min(this.backoffMs * 2, MAX_BACKOFF_MS);
  }

  private processBuffer(): void {
    let newlineIdx: number;
    while ((newlineIdx = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, newlineIdx).replace(/\r$/, '');
      this.buffer = this.buffer.slice(newlineIdx + 1);

      if (line.length === 0) continue;

      this.onEvent({
        ts: Date.now(),
        raw: line,
        level: classifyLine(line),
      });
    }
  }
}

/**
 * Classify a BrightScript console line into a log level.
 * Exported for unit testing.
 */
export function classifyLine(line: string): ConsoleLevel {
  if (/^ERROR/i.test(line) || /^BRIGHTSCRIPT ERROR/i.test(line)) return 'error';
  if (/^WARNING/i.test(line)) return 'warn';
  if (/^BrightScript Debugger>/i.test(line) || /^BRIGHTSCRIPT STOP/i.test(line)) return 'crash';
  return 'info';
}
