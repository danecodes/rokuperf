import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { XMLParser } from 'fast-xml-parser';
import { parseGraphicsFrameRate, parseR2d2Bitmaps, parseSgNodes } from '../src/ecp.js';

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseAttributeValue: false,
  parseTagValue: false,
  processEntities: false,
  ignoreDeclaration: true,
  allowBooleanAttributes: true,
  isArray: (_name: string, jpath: string, _isLeafNode: boolean, isAttribute: boolean) => {
    if (isAttribute) return false;
    if (jpath === 'r2d2-bitmaps.graphics-instances.rographics.bitmap') return true;
    return false;
  },
});

function loadFixture(name: string): Record<string, unknown> {
  const xml = fs.readFileSync(path.join(__dirname, '..', 'fixtures', name), 'utf-8');
  return xmlParser.parse(xml) as Record<string, unknown>;
}

describe('graphics-frame-rate parser', () => {
  it('parses FPS and timestamp', () => {
    const data = loadFixture('sample-graphics-frame-rate.xml');
    const result = parseGraphicsFrameRate(data);
    expect(result.fps).toBeCloseTo(59.941, 2);
    expect(result.timestamp).toBe(1775426893567);
  });

  it('throws on missing root', () => {
    expect(() => parseGraphicsFrameRate({})).toThrow('missing <graphics-frame-rate> root');
  });
});

describe('r2d2-bitmaps parser', () => {
  it('parses texture memory and bitmap list', () => {
    const data = loadFixture('sample-r2d2-bitmaps.xml');
    const result = parseR2d2Bitmaps(data);
    expect(result.textureUsed).toBe(39854080);
    expect(result.textureAvailable).toBe(80145920);
    expect(result.textureMax).toBe(120000000);
    expect(result.systemMemoryUsed).toBe(3154164);
    expect(result.bitmaps).toHaveLength(3);
  });

  it('parses individual bitmap info', () => {
    const data = loadFixture('sample-r2d2-bitmaps.xml');
    const result = parseR2d2Bitmaps(data);
    const first = result.bitmaps[0]!;
    expect(first.name).toBe('imageFootprint.9.png');
    expect(first.width).toBe(150);
    expect(first.height).toBe(150);
    expect(first.bpp).toBe(4);
    expect(first.size).toBe(102400);
  });

  it('returns empty on missing root', () => {
    expect(() => parseR2d2Bitmaps({})).toThrow('missing <r2d2-bitmaps> root');
  });

  it('handles missing rographics gracefully', () => {
    const data = { 'r2d2-bitmaps': { timestamp: '123' } };
    const result = parseR2d2Bitmaps(data);
    expect(result.bitmaps).toHaveLength(0);
    expect(result.textureUsed).toBe(0);
  });
});

describe('sgnodes parser', () => {
  it('parses node count and channel info', () => {
    const data = loadFixture('sample-sgnodes.xml');
    const result = parseSgNodes(data);
    expect(result.nodeCount).toBe(26);
    expect(result.channelId).toBe('dev');
    expect(result.channelTitle).toBe('TestApp');
  });

  it('throws on missing root', () => {
    expect(() => parseSgNodes({})).toThrow('missing <sgnodes> root');
  });

  it('returns 0 nodes when All_Nodes missing', () => {
    const data = { sgnodes: { status: 'OK' } };
    const result = parseSgNodes(data);
    expect(result.nodeCount).toBe(0);
  });
});
