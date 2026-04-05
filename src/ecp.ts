import { XMLParser } from 'fast-xml-parser';
import {
  type EcpClientOptions,
  type DeviceInfo,
  type ActiveApp,
  type InstalledApp,
  type MediaPlayerState,
  type ChanperfResult,
  type RendezvousResult,
  type RendezvousItem,
  type GraphicsFrameRate,
  type TextureMemoryResult,
  type BitmapInfo,
  type SgNodesResult,
  type SceneGraphTree,
  type SceneGraphNode,
  type PlaybackState,
  EcpTimeoutError,
  EcpParseError,
  EcpHttpError,
  parseOsVersion,
} from './types.js';
import { sideload } from './sideloader.js';

// XML parser configured for ECP responses.
// Attributes preserved, values kept as strings (we coerce explicitly).
const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseAttributeValue: false,
  parseTagValue: false,
  processEntities: false,
  ignoreDeclaration: true,
  allowBooleanAttributes: true,
  isArray: (_name, jpath, _isLeafNode, isAttribute) => {
    if (isAttribute) return false;
    // Tags that can appear 0-or-more times — force to always be arrays
    if (jpath === 'sgrendezvous.data.item') return true;
    if (jpath === 'apps.app') return true;
    if (jpath === 'r2d2-bitmaps.graphics-instances.rographics.bitmap') return true;
    return false;
  },
});

export class EcpClient {
  private baseUrl: string;
  private devPassword: string;
  private timeout: number;
  public deviceIp: string;

  constructor(options: EcpClientOptions) {
    this.deviceIp = options.deviceIp;
    this.baseUrl = `http://${options.deviceIp}:8060`;
    this.devPassword = options.devPassword ?? 'rokudev';
    this.timeout = options.timeout ?? 3000;
  }

  private async fetchXml(endpoint: string): Promise<Record<string, unknown>> {
    const url = `${this.baseUrl}${endpoint}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeout);

    try {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) {
        throw new EcpHttpError(endpoint, res.status, res.statusText);
      }
      const text = await res.text();
      try {
        return xmlParser.parse(text) as Record<string, unknown>;
      } catch (e) {
        throw new EcpParseError(endpoint, (e as Error).message);
      }
    } catch (e) {
      if (e instanceof EcpHttpError || e instanceof EcpParseError) throw e;
      if ((e as Error).name === 'AbortError') {
        throw new EcpTimeoutError(endpoint, this.timeout);
      }
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  // ── Device Info ─────────────────────────────────────────────────

  async getDeviceInfo(): Promise<DeviceInfo> {
    const data = await this.fetchXml('/query/device-info');
    const info = data['device-info'] as Record<string, string> | undefined;
    if (!info) throw new EcpParseError('/query/device-info', 'missing <device-info> root');

    const softwareVersion = info['software-version'] ?? '';
    return {
      model: info['model-number'] ?? '',
      modelName: info['model-name'] ?? '',
      softwareVersion,
      osVersion: parseOsVersion(softwareVersion),
      serialNumber: info['serial-number'] ?? '',
      deviceId: info['device-id'] ?? '',
      ethernetMac: info['ethernet-mac'] || undefined,
      wifiMac: info['wifi-mac'] || undefined,
      userDeviceName: info['user-device-name'] || undefined,
    };
  }

  // ── Active App ──────────────────────────────────────────────────

  async getActiveApp(): Promise<ActiveApp> {
    const data = await this.fetchXml('/query/active-app');
    const apps = data['active-app'] as Record<string, unknown> | undefined;
    if (!apps) throw new EcpParseError('/query/active-app', 'missing <active-app> root');

    const app = apps['app'] as Record<string, string> | undefined;
    if (!app) {
      // Some devices return the app info directly as text + attributes
      return { id: '', name: '', version: '' };
    }

    return {
      id: app['@_id'] ?? '',
      name: app['#text'] ?? '',
      version: app['@_version'] ?? '',
    };
  }

  // ── Installed Apps ──────────────────────────────────────────────

  async getApps(): Promise<InstalledApp[]> {
    const data = await this.fetchXml('/query/apps');
    const apps = data['apps'] as Record<string, unknown> | undefined;
    if (!apps) throw new EcpParseError('/query/apps', 'missing <apps> root');

    const appList = apps['app'];
    if (!Array.isArray(appList)) return [];

    return appList.map((app: Record<string, string>) => ({
      id: app['@_id'] ?? '',
      name: app['#text'] ?? '',
      version: app['@_version'] ?? '',
    }));
  }

  // ── Media Player ────────────────────────────────────────────────

  async getMediaPlayer(): Promise<MediaPlayerState> {
    const data = await this.fetchXml('/query/media-player');
    const player = data['player'] as Record<string, unknown> | undefined;
    if (!player) {
      return { state: 'none', positionMs: 0, durationMs: 0 };
    }

    const state = (player['@_state'] as string) ?? 'none';
    const validStates: PlaybackState[] = ['none', 'startup', 'buffering', 'playing', 'paused', 'finished', 'error'];
    const playbackState: PlaybackState = validStates.includes(state as PlaybackState)
      ? (state as PlaybackState)
      : 'none';

    // Position and duration may be in "xxx ms" format or just numbers
    const posStr = String((player['position'] as string) ?? '0');
    const durStr = String((player['duration'] as string) ?? '0');

    return {
      state: playbackState,
      positionMs: parseMs(posStr),
      durationMs: parseMs(durStr),
      format: (player['format'] as string) || undefined,
      streamUrl: (player['stream_url'] as string) || undefined,
    };
  }

  // ── Chanperf ────────────────────────────────────────────────────

  async getChanperf(): Promise<ChanperfResult> {
    const data = await this.fetchXml('/query/chanperf');
    return parseChanperf(data);
  }

  // ── SceneGraph Rendezvous ───────────────────────────────────────

  async getSgRendezvous(): Promise<RendezvousResult> {
    const data = await this.fetchXml('/query/sgrendezvous');
    return parseRendezvous(data);
  }

  // ── App UI (SceneGraph tree) ────────────────────────────────────

  async getAppUi(): Promise<SceneGraphTree> {
    const data = await this.fetchXml('/query/app-ui');
    const appUi = data['app-ui'] as Record<string, unknown> | undefined;
    if (!appUi) throw new EcpParseError('/query/app-ui', 'missing <app-ui> root');

    // Real device shape: <app-ui><status>OK</status><topscreen><plugin .../><screen type="SGScreen"><MainScene ...>
    // Fixture shape:     <app-ui><HomeScene ...>
    // Navigate to the scene root in either case.
    let sceneKey: string | undefined;
    let sceneObj: unknown;

    const topscreen = appUi['topscreen'] as Record<string, unknown> | undefined;
    if (topscreen) {
      const screen = topscreen['screen'] as Record<string, unknown> | undefined;
      if (screen) {
        // Find the scene component inside <screen> (first non-@_ key)
        sceneKey = Object.keys(screen).find((k) => !k.startsWith('@_'));
        sceneObj = sceneKey ? screen[sceneKey] : undefined;
      }
    }

    if (!sceneKey || !sceneObj) {
      // Fixture/fallback: first non-@_ child of <app-ui> that isn't <status> or <topscreen>
      sceneKey = Object.keys(appUi).find((k) => !k.startsWith('@_') && k !== 'status' && k !== 'topscreen');
      sceneObj = sceneKey ? appUi[sceneKey] : undefined;
    }

    if (!sceneKey || !sceneObj) {
      throw new EcpParseError('/query/app-ui', 'no scene root found in <app-ui>');
    }

    const root = buildSceneGraphNode(sceneKey, sceneObj as Record<string, unknown>, 'root');
    return { root };
  }

  // ── Graphics Frame Rate ────────────────────────────────────────

  async getGraphicsFrameRate(): Promise<GraphicsFrameRate> {
    const data = await this.fetchXml('/query/graphics-frame-rate');
    return parseGraphicsFrameRate(data);
  }

  // ── Texture Memory (r2d2-bitmaps) ────────────────────────────

  async getR2d2Bitmaps(): Promise<TextureMemoryResult> {
    const data = await this.fetchXml('/query/r2d2-bitmaps');
    return parseR2d2Bitmaps(data);
  }

  // ── SG Nodes ─────────────────────────────────────────────────

  async getSgNodes(): Promise<SgNodesResult> {
    const data = await this.fetchXml('/query/sgnodes/all');
    return parseSgNodes(data);
  }

  // ── Sideload ────────────────────────────────────────────────────

  async sideload(zipPath: string): Promise<void> {
    return sideload(this.deviceIp, zipPath, this.devPassword);
  }
}

// ── Parsers (exported for unit testing) ───────────────────────────

export function parseChanperf(data: Record<string, unknown>): ChanperfResult {
  const cp = data['chanperf'] as Record<string, unknown> | undefined;
  if (!cp) throw new EcpParseError('/query/chanperf', 'missing <chanperf> root');

  // Device returns <status>FAILED</status> when no channel is running
  if (cp['status'] === 'FAILED') {
    throw new EcpParseError('/query/chanperf', String(cp['error'] ?? 'Channel not running'));
  }

  // The real device response has two shapes:
  // Spec shape:   <chanperf><channel-id>dev</channel-id><cpu><user>342</user><system>89</system></cpu><memory><physical-memory>524288</physical-memory>...
  // Device shape:  <chanperf><plugin><cpu-percent><user>0.5</user><sys>0.2</sys></cpu-percent><memory><used>66490368</used><limit>343932928</limit>...
  // We handle both.

  const plugin = cp['plugin'] as Record<string, unknown> | undefined;

  if (plugin) {
    // Real device shape: <plugin><cpu-percent><user>0.5</user><sys>0.2</sys></cpu-percent><memory><used>bytes</used><res>bytes</res><limit>bytes</limit></memory>
    const cpuPct = plugin['cpu-percent'] as Record<string, string> | undefined;
    const mem = plugin['memory'] as Record<string, string> | undefined;

    const usedBytes = parseFloat(String(mem?.['used'] ?? '0'));
    const resBytes = parseFloat(String(mem?.['res'] ?? '0'));
    const limitBytes = parseFloat(String(mem?.['limit'] ?? '0'));

    const result: ChanperfResult = {
      channelId: String(plugin['id'] ?? ''),
      cpuUser: parseFloat(String(cpuPct?.['user'] ?? '0')),
      cpuSystem: parseFloat(String(cpuPct?.['sys'] ?? '0')),
      physicalMemoryKb: Math.round(limitBytes / 1024),
      usedMemoryKb: Math.round(usedBytes / 1024),
    };

    // res (resident) maps to rss, used maps conceptually to vsize
    if (resBytes > 0) {
      result.procStat = {
        pid: 0,
        utime: 0,
        stime: 0,
        vsize: Math.round(usedBytes / 1024),
        rss: Math.round(resBytes / 1024),
      };
    }

    return result;
  }

  // Spec/fixture shape: <cpu><user>342</user><system>89</system></cpu>
  const cpu = cp['cpu'] as Record<string, string> | undefined;
  const memory = cp['memory'] as Record<string, string> | undefined;
  const procStatRaw = cp['proc-stat'] as Record<string, string> | undefined;

  const result: ChanperfResult = {
    channelId: String(cp['channel-id'] ?? ''),
    cpuUser: parseInt(String(cpu?.['user'] ?? '0'), 10),
    cpuSystem: parseInt(String(cpu?.['system'] ?? '0'), 10),
    physicalMemoryKb: parseInt(String(memory?.['physical-memory'] ?? '0'), 10),
    usedMemoryKb: parseInt(String(memory?.['used-physical-memory'] ?? '0'), 10),
  };

  if (procStatRaw) {
    result.procStat = {
      pid: parseInt(String(procStatRaw['pid'] ?? '0'), 10),
      utime: parseInt(String(procStatRaw['utime'] ?? '0'), 10),
      stime: parseInt(String(procStatRaw['stime'] ?? '0'), 10),
      vsize: parseInt(String(procStatRaw['vsize'] ?? '0'), 10),
      rss: parseInt(String(procStatRaw['rss'] ?? '0'), 10),
    };
  }

  return result;
}

export function parseRendezvous(data: Record<string, unknown>): RendezvousResult {
  const sg = data['sgrendezvous'];
  if (sg === undefined || sg === null) {
    throw new EcpParseError('/query/sgrendezvous', 'missing <sgrendezvous> root');
  }
  // Empty <sgrendezvous></sgrendezvous> parses as "" — treat as empty result
  if (typeof sg !== 'object') {
    return { trackingEnabled: false, items: [], totalCount: 0, totalDurationMs: 0 };
  }

  const sgObj = sg as Record<string, unknown>;
  const sgData = sgObj['data'] as Record<string, unknown> | undefined;
  if (!sgData) {
    return { trackingEnabled: false, items: [], totalCount: 0, totalDurationMs: 0 };
  }

  const trackingEnabled = String(sgData['tracking-enabled']) === 'true';
  const rawItems = sgData['item'];
  const items: RendezvousItem[] = [];

  if (Array.isArray(rawItems)) {
    for (const raw of rawItems) {
      const r = raw as Record<string, string>;
      const startTm = parseInt(String(r['start-tm'] ?? '0'), 10);
      const endTm = parseInt(String(r['end-tm'] ?? '0'), 10);
      items.push({
        id: parseInt(String(r['id'] ?? '0'), 10),
        startTm,
        endTm,
        durationMs: endTm - startTm,
        lineNumber: parseInt(String(r['line-number'] ?? '0'), 10),
        file: String(r['file'] ?? ''),
      });
    }
  }

  let totalDurationMs = 0;
  for (const item of items) {
    totalDurationMs += item.durationMs;
  }

  return {
    trackingEnabled,
    items,
    totalCount: items.length,
    totalDurationMs,
  };
}

// ── Graphics Frame Rate parser ─────────────────────────────────────

export function parseGraphicsFrameRate(data: Record<string, unknown>): GraphicsFrameRate {
  const gfr = data['graphics-frame-rate'] as Record<string, string> | undefined;
  if (!gfr) throw new EcpParseError('/query/graphics-frame-rate', 'missing <graphics-frame-rate> root');

  return {
    fps: parseFloat(String(gfr['fps'] ?? '0')),
    timestamp: parseInt(String(gfr['timestamp'] ?? '0'), 10),
  };
}

// ── r2d2-bitmaps parser ───────────────────────────────────────────

export function parseR2d2Bitmaps(data: Record<string, unknown>): TextureMemoryResult {
  const root = data['r2d2-bitmaps'] as Record<string, unknown> | undefined;
  if (!root) throw new EcpParseError('/query/r2d2-bitmaps', 'missing <r2d2-bitmaps> root');

  const gi = root['graphics-instances'] as Record<string, unknown> | undefined;
  const rg = gi?.['rographics'] as Record<string, unknown> | undefined;

  if (!rg) {
    return { systemMemoryUsed: 0, textureUsed: 0, textureAvailable: 0, textureMax: 0, bitmaps: [] };
  }

  // Note: Roku spells it "sytem-memory" (missing 's') in the actual response
  const sysMem = rg['sytem-memory'] as Record<string, string> | undefined;
  const texMem = rg['texture-memory'] as Record<string, string> | undefined;

  const bitmaps: BitmapInfo[] = [];
  const rawBitmaps = rg['bitmap'];
  if (Array.isArray(rawBitmaps)) {
    for (const b of rawBitmaps) {
      const bm = b as Record<string, string>;
      bitmaps.push({
        name: String(bm['name'] ?? ''),
        width: parseInt(String(bm['width'] ?? '0'), 10),
        height: parseInt(String(bm['height'] ?? '0'), 10),
        bpp: parseInt(String(bm['bpp'] ?? '0'), 10),
        size: parseInt(String(bm['size'] ?? '0'), 10),
      });
    }
  } else if (rawBitmaps && typeof rawBitmaps === 'object') {
    // Single bitmap — not wrapped in array
    const bm = rawBitmaps as Record<string, string>;
    bitmaps.push({
      name: String(bm['name'] ?? ''),
      width: parseInt(String(bm['width'] ?? '0'), 10),
      height: parseInt(String(bm['height'] ?? '0'), 10),
      bpp: parseInt(String(bm['bpp'] ?? '0'), 10),
      size: parseInt(String(bm['size'] ?? '0'), 10),
    });
  }

  return {
    systemMemoryUsed: parseInt(String(sysMem?.['used'] ?? '0'), 10),
    textureUsed: parseInt(String(texMem?.['used'] ?? '0'), 10),
    textureAvailable: parseInt(String(texMem?.['available'] ?? '0'), 10),
    textureMax: parseInt(String(texMem?.['max'] ?? '0'), 10),
    bitmaps,
  };
}

// ── sgnodes parser ────────────────────────────────────────────────

export function parseSgNodes(data: Record<string, unknown>): SgNodesResult {
  const root = data['sgnodes'] as Record<string, unknown> | undefined;
  if (!root) throw new EcpParseError('/query/sgnodes/all', 'missing <sgnodes> root');

  const allNodes = root['All_Nodes'] as Record<string, unknown> | undefined;
  const nodeCount = allNodes ? parseInt(String(allNodes['@_node-count'] ?? '0'), 10) : 0;

  return {
    nodeCount,
    channelId: String(root['channel-id'] ?? ''),
    channelTitle: String(root['channel-title'] ?? ''),
  };
}

// ── SceneGraph XML → Node tree builder ────────────────────────────

export function buildSceneGraphNode(
  tag: string,
  raw: unknown,
  parentKey: string,
): SceneGraphNode {
  // Use iterative traversal with an explicit stack to avoid stack overflow on deep trees.
  // Each stack entry is processed once: extract attrs, compute key, then push children.
  const rootNode: SceneGraphNode = { tag, attrs: {}, children: [], key: '' };

  interface StackFrame {
    node: SceneGraphNode;
    raw: unknown;
    parentKey: string;
    childIndex: number;
  }

  const stack: StackFrame[] = [{ node: rootNode, raw, parentKey, childIndex: 0 }];

  while (stack.length > 0) {
    const frame = stack.pop()!;
    const obj = frame.raw;
    const node = frame.node;

    if (typeof obj === 'object' && obj !== null) {
      const rec = obj as Record<string, unknown>;
      const name = rec['@_name'] as string | undefined;
      node.key = name ? name : `${frame.parentKey}:${node.tag}:${frame.childIndex}`;

      // Extract attributes
      for (const k of Object.keys(rec)) {
        if (k.startsWith('@_')) {
          node.attrs[k.slice(2)] = String(rec[k]);
        }
      }

      // Collect child elements (non-attribute, non-text keys)
      const childFrames: StackFrame[] = [];
      let childIdx = 0;
      for (const k of Object.keys(rec)) {
        if (k.startsWith('@_') || k === '#text') continue;
        const val = rec[k];
        if (Array.isArray(val)) {
          for (const item of val) {
            const childNode: SceneGraphNode = { tag: k, attrs: {}, children: [], key: '' };
            node.children.push(childNode);
            childFrames.push({ node: childNode, raw: item, parentKey: node.key, childIndex: childIdx++ });
          }
        } else if (typeof val === 'object' && val !== null) {
          const childNode: SceneGraphNode = { tag: k, attrs: {}, children: [], key: '' };
          node.children.push(childNode);
          childFrames.push({ node: childNode, raw: val, parentKey: node.key, childIndex: childIdx++ });
        }
        // Skip primitive children (text content of child tags) — they're leaf values
      }

      // Push children in reverse order so first child is processed first (stack is LIFO)
      for (let i = childFrames.length - 1; i >= 0; i--) {
        stack.push(childFrames[i]!);
      }
    } else {
      // Primitive value — leaf node
      node.key = `${frame.parentKey}:${node.tag}:${frame.childIndex}`;
    }
  }

  return rootNode;
}

// ── Helpers ───────────────────────────────────────────────────────

function parseMs(val: string): number {
  // Handle "1234 ms", "1234ms", or just "1234"
  const num = parseInt(val.replace(/[^0-9-]/g, ''), 10);
  return isNaN(num) ? 0 : num;
}
