import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseChanperfXml } from '../src/chanperf.js';

const FIXTURES = path.join(import.meta.dirname, '..', 'fixtures');

describe('chanperf parser', () => {
  it('parses OS 15.2+ response with proc-stat', () => {
    const xml = fs.readFileSync(path.join(FIXTURES, 'sample-chanperf-152.xml'), 'utf-8');
    const result = parseChanperfXml(xml);

    expect(result.channelId).toBe('dev');
    expect(result.cpuUser).toBe(342);
    expect(result.cpuSystem).toBe(89);
    expect(result.physicalMemoryKb).toBe(524288);
    expect(result.usedMemoryKb).toBe(154321);

    expect(result.procStat).toBeDefined();
    expect(result.procStat!.pid).toBe(1234);
    expect(result.procStat!.utime).toBe(342);
    expect(result.procStat!.stime).toBe(89);
    expect(result.procStat!.vsize).toBe(2097152);
    expect(result.procStat!.rss).toBe(38592);
  });

  it('parses older OS response without proc-stat', () => {
    const xml = fs.readFileSync(path.join(FIXTURES, 'sample-chanperf-old.xml'), 'utf-8');
    const result = parseChanperfXml(xml);

    expect(result.channelId).toBe('dev');
    expect(result.cpuUser).toBe(215);
    expect(result.cpuSystem).toBe(67);
    expect(result.physicalMemoryKb).toBe(524288);
    expect(result.usedMemoryKb).toBe(98765);
    expect(result.procStat).toBeUndefined();
  });

  it('handles missing fields gracefully', () => {
    const xml = `<chanperf><channel-id>dev</channel-id></chanperf>`;
    const result = parseChanperfXml(xml);

    expect(result.channelId).toBe('dev');
    expect(result.cpuUser).toBe(0);
    expect(result.cpuSystem).toBe(0);
    expect(result.physicalMemoryKb).toBe(0);
    expect(result.usedMemoryKb).toBe(0);
    expect(result.procStat).toBeUndefined();
  });

  it('throws on missing chanperf root', () => {
    expect(() => parseChanperfXml('<other>data</other>')).toThrow('missing <chanperf> root');
  });
});
