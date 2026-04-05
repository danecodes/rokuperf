// rokuperf — shared TypeScript types

// ── Device ──────────────────────────────────────────────────────────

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

export interface InstalledApp {
  id: string;
  name: string;
  version: string;
}

// ── Media Player ────────────────────────────────────────────────────

export type PlaybackState =
  | 'none'
  | 'startup'
  | 'buffering'
  | 'playing'
  | 'paused'
  | 'finished'
  | 'error';

export interface MediaPlayerState {
  state: PlaybackState;
  positionMs: number;
  durationMs: number;
  format?: string;
  streamUrl?: string;
}

// ── Chanperf ────────────────────────────────────────────────────────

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

// ── Rendezvous (verified from RokuCommunity roku-debug source) ──────
// Response shape: <sgrendezvous><data><tracking-enabled>bool</tracking-enabled><item>...</item></data></sgrendezvous>
// Each <item> has: <id>, <start-tm>, <end-tm>, <line-number>, <file>
// start-tm and end-tm are millisecond timestamps

export interface RendezvousItem {
  id: number;
  startTm: number;   // ms timestamp
  endTm: number;     // ms timestamp
  durationMs: number; // computed: endTm - startTm
  lineNumber: number;
  file: string;
}

export interface RendezvousResult {
  trackingEnabled: boolean;
  items: RendezvousItem[];
  // Aggregated stats (computed by parser)
  totalCount: number;
  totalDurationMs: number;
}

// ── Graphics Frame Rate ─────────────────────────────────────────────

export interface GraphicsFrameRate {
  fps: number;
  timestamp: number;
}

// ── Texture Memory (r2d2-bitmaps) ───────────────────────────────────

export interface BitmapInfo {
  name: string;
  width: number;
  height: number;
  bpp: number;    // bytes per pixel
  size: number;   // bytes
}

export interface TextureMemoryResult {
  systemMemoryUsed: number;   // bytes
  textureUsed: number;        // bytes
  textureAvailable: number;   // bytes
  textureMax: number;         // bytes
  bitmaps: BitmapInfo[];
}

// ── SG Nodes ────────────────────────────────────────────────────────

export interface SgNodesResult {
  nodeCount: number;
  channelId: string;
  channelTitle: string;
}

// ── SceneGraph Tree ─────────────────────────────────────────────────

export interface SceneGraphNode {
  tag: string;
  attrs: Record<string, string>;
  children: SceneGraphNode[];
  key: string; // computed during parsing
}

export interface SceneGraphTree {
  root: SceneGraphNode;
}

// ── UI Events ───────────────────────────────────────────────────────

export type UiEventType =
  | 'focus_change'
  | 'screen_change'
  | 'node_added'
  | 'node_removed'
  | 'attr_changed'
  | 'playback_change'
  | 'app_change';

export interface UiEvent {
  type: UiEventType;
  ts: number;
  from?: string;
  to?: string;
  nodeKey?: string;
  attrs?: Record<string, string>;
}

// ── Console ─────────────────────────────────────────────────────────

export type ConsoleLevel = 'info' | 'warn' | 'error' | 'crash';

export interface ConsoleEvent {
  ts: number;
  raw: string;
  level: ConsoleLevel;
}

// ── Session ─────────────────────────────────────────────────────────

export interface SessionFrame {
  ts: number;
  cpu?: number;
  heapMb?: number;
  rendezvousPerSec?: number;
  uiEvent?: UiEvent;
  consoleEvent?: ConsoleEvent;
  procStat?: ProcStat;
  fps?: number;
  textureUsedBytes?: number;
  nodeCount?: number;
}

// ── Rendezvous Hotspot ──────────────────────────────────────────────

export interface RendezvousHotspot {
  file: string;
  lineNumber: number;
  count: number;
  totalDurationMs: number;
}

// ── WebSocket Messages ──────────────────────────────────────────────

export type WsMessageType =
  | 'device_info'
  | 'metrics'
  | 'ui_event'
  | 'console_event'
  | 'connection_state'
  | 'rendezvous_hotspots';

export interface WsMessage {
  type: WsMessageType;
  ts: number;
  payload: unknown;
}

export interface MetricsPayload {
  cpu: number | null;       // percent
  heapMb: number | null;
  rendezvousPerSec: number | null;
  physicalMemoryKb: number | null;
  usedMemoryKb: number | null;
  procStat?: ProcStat;
  fps?: number;
  textureUsedBytes?: number;
  textureMaxBytes?: number;
  nodeCount?: number;
}

export type ConnectionState = 'connected' | 'reconnecting' | 'error';

// ── ECP Errors ──────────────────────────────────────────────────────

export class EcpTimeoutError extends Error {
  constructor(endpoint: string, timeoutMs: number) {
    super(`ECP request to ${endpoint} timed out after ${timeoutMs}ms`);
    this.name = 'EcpTimeoutError';
  }
}

export class EcpParseError extends Error {
  constructor(endpoint: string, cause: string) {
    super(`Failed to parse ECP response from ${endpoint}: ${cause}`);
    this.name = 'EcpParseError';
  }
}

export class EcpHttpError extends Error {
  public statusCode: number;
  constructor(endpoint: string, statusCode: number, statusText: string) {
    super(`ECP request to ${endpoint} failed: ${statusCode} ${statusText}`);
    this.name = 'EcpHttpError';
    this.statusCode = statusCode;
  }
}

// ── ECP Client Options ──────────────────────────────────────────────

export interface EcpClientOptions {
  deviceIp: string;
  devPassword?: string;
  timeout?: number; // ms, default 3000
}

// ── OS Version Helper ───────────────────────────────────────────────

export function parseOsVersion(raw: string): { major: number; minor: number } | null {
  // Formats seen: "15.2.0 build 123", "11.5.0", "15.2"
  const match = raw.match(/(\d+)\.(\d+)/);
  if (!match) return null;
  return { major: parseInt(match[1], 10), minor: parseInt(match[2], 10) };
}

export function osVersionAtLeast(
  osVersion: { major: number; minor: number } | null,
  major: number,
  minor: number,
): boolean {
  if (!osVersion) return false;
  if (osVersion.major > major) return true;
  if (osVersion.major === major) return osVersion.minor >= minor;
  return false;
}
