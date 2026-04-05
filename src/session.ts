import type { SessionFrame, UiEvent, ConsoleEvent, ProcStat } from './types.js';

const MAX_FRAMES = 50_000;
const DROP_COUNT = 5_000;

export class Session {
  private frames: SessionFrame[] = [];
  private startTs: number = Date.now();
  private highWaterMarkMemKb = 0;
  private capped = false;
  private onCap?: () => void;

  constructor(options?: { onCap?: () => void }) {
    this.onCap = options?.onCap;
  }

  get startTime(): number {
    return this.startTs;
  }

  get frameCount(): number {
    return this.frames.length;
  }

  get highWaterMark(): number {
    return this.highWaterMarkMemKb;
  }

  addMetrics(data: {
    ts: number;
    cpu?: number;
    heapMb?: number;
    rendezvousPerSec?: number;
    procStat?: ProcStat;
    usedMemoryKb?: number;
    fps?: number;
    textureUsedBytes?: number;
    nodeCount?: number;
  }): void {
    if (data.usedMemoryKb !== undefined && data.usedMemoryKb > this.highWaterMarkMemKb) {
      this.highWaterMarkMemKb = data.usedMemoryKb;
    }
    this.push({
      ts: data.ts,
      cpu: data.cpu,
      heapMb: data.heapMb,
      rendezvousPerSec: data.rendezvousPerSec,
      procStat: data.procStat,
      fps: data.fps,
      textureUsedBytes: data.textureUsedBytes,
      nodeCount: data.nodeCount,
    });
  }

  addUiEvent(event: UiEvent): void {
    this.push({ ts: event.ts, uiEvent: event });
  }

  addConsoleEvent(event: ConsoleEvent): void {
    this.push({ ts: event.ts, consoleEvent: event });
  }

  private push(frame: SessionFrame): void {
    this.frames.push(frame);
    if (this.frames.length > MAX_FRAMES) {
      this.frames.splice(0, DROP_COUNT);
      if (!this.capped) {
        this.capped = true;
        console.warn(`[rokuperf] Session capped at ${MAX_FRAMES} frames — oldest ${DROP_COUNT} frames dropped`);
        this.onCap?.();
      }
    }
  }

  /**
   * Export the full session as a JSON-serializable object.
   */
  export(): { startTime: number; frames: SessionFrame[]; highWaterMarkMemKb: number } {
    return {
      startTime: this.startTs,
      frames: this.frames,
      highWaterMarkMemKb: this.highWaterMarkMemKb,
    };
  }

  /**
   * Get recent metric frames for trend analysis.
   */
  getRecentMetricFrames(count: number): SessionFrame[] {
    const metrics = this.frames.filter((f) => f.cpu !== undefined || f.heapMb !== undefined);
    return metrics.slice(-count);
  }

  reset(): void {
    this.frames = [];
    this.startTs = Date.now();
    this.highWaterMarkMemKb = 0;
    this.capped = false;
  }
}
