import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { XMLParser } from 'fast-xml-parser';
import { parseRendezvous, buildSceneGraphNode } from '../src/ecp.js';
import { parseOsVersion, osVersionAtLeast } from '../src/types.js';

const FIXTURES = path.join(import.meta.dirname, '..', 'fixtures');

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseAttributeValue: false,
  parseTagValue: false,
  processEntities: false,
  ignoreDeclaration: true,
  isArray: (_name, jpath, _isLeafNode, isAttribute) => {
    if (isAttribute) return false;
    if (jpath === 'sgrendezvous.data.item') return true;
    return false;
  },
});

describe('parseRendezvous', () => {
  it('parses the sgrendezvous fixture correctly', () => {
    const xml = fs.readFileSync(path.join(FIXTURES, 'sample-sgrendezvous.xml'), 'utf-8');
    const data = xmlParser.parse(xml) as Record<string, unknown>;
    const result = parseRendezvous(data);

    expect(result.trackingEnabled).toBe(true);
    expect(result.totalCount).toBe(5);
    expect(result.items).toHaveLength(5);

    // First item
    const first = result.items[0]!;
    expect(first.id).toBe(1001);
    expect(first.startTm).toBe(97771301);
    expect(first.endTm).toBe(97771319);
    expect(first.durationMs).toBe(18);
    expect(first.lineNumber).toBe(11);
    expect(first.file).toBe('pkg:/components/Tasks/GetContentTask.brs');
  });

  it('handles empty item list', () => {
    const xml = `<sgrendezvous><data><tracking-enabled>true</tracking-enabled></data></sgrendezvous>`;
    const data = xmlParser.parse(xml) as Record<string, unknown>;
    const result = parseRendezvous(data);

    expect(result.trackingEnabled).toBe(true);
    expect(result.items).toHaveLength(0);
    expect(result.totalCount).toBe(0);
  });

  it('handles missing data element', () => {
    const xml = `<sgrendezvous></sgrendezvous>`;
    const data = xmlParser.parse(xml) as Record<string, unknown>;
    const result = parseRendezvous(data);

    expect(result.trackingEnabled).toBe(false);
    expect(result.items).toHaveLength(0);
  });

  it('throws on missing sgrendezvous root', () => {
    const data = { other: {} };
    expect(() => parseRendezvous(data)).toThrow('missing <sgrendezvous> root');
  });
});

describe('buildSceneGraphNode', () => {
  it('builds a tree from the full fixture', () => {
    const xml = fs.readFileSync(path.join(FIXTURES, 'sample-app-ui.xml'), 'utf-8');
    const data = xmlParser.parse(xml) as Record<string, unknown>;
    const appUi = data['app-ui'] as Record<string, unknown>;
    const rootKey = Object.keys(appUi).find((k) => !k.startsWith('@_'))!;
    const root = buildSceneGraphNode(rootKey, appUi[rootKey] as Record<string, unknown>, 'root');

    expect(root.tag).toBe(rootKey);
    expect(root.children.length).toBeGreaterThan(0);

    // Count total nodes
    let count = 0;
    const stack = [root];
    while (stack.length > 0) {
      const node = stack.pop()!;
      count++;
      stack.push(...node.children);
    }
    expect(count).toBeGreaterThan(50); // Should have many nodes
  });

  it('preserves attributes', () => {
    const xml = `<app-ui><Scene name="MyScene" visible="true" opacity="1.0"><Label name="title" text="Hello"/></Scene></app-ui>`;
    const data = xmlParser.parse(xml) as Record<string, unknown>;
    const appUi = data['app-ui'] as Record<string, unknown>;
    const root = buildSceneGraphNode('Scene', appUi['Scene'] as Record<string, unknown>, 'root');

    expect(root.attrs['name']).toBe('MyScene');
    expect(root.attrs['visible']).toBe('true');
    expect(root.attrs['opacity']).toBe('1.0');
  });
});

describe('parseOsVersion', () => {
  it('parses standard version strings', () => {
    expect(parseOsVersion('15.2.0 build 123')).toEqual({ major: 15, minor: 2 });
    expect(parseOsVersion('11.5.0')).toEqual({ major: 11, minor: 5 });
    expect(parseOsVersion('15.2')).toEqual({ major: 15, minor: 2 });
  });

  it('returns null for unparseable strings', () => {
    expect(parseOsVersion('')).toBeNull();
    expect(parseOsVersion('unknown')).toBeNull();
  });
});

describe('osVersionAtLeast', () => {
  it('compares versions correctly', () => {
    expect(osVersionAtLeast({ major: 15, minor: 2 }, 15, 2)).toBe(true);
    expect(osVersionAtLeast({ major: 15, minor: 3 }, 15, 2)).toBe(true);
    expect(osVersionAtLeast({ major: 16, minor: 0 }, 15, 2)).toBe(true);
    expect(osVersionAtLeast({ major: 11, minor: 5 }, 15, 2)).toBe(false);
    expect(osVersionAtLeast({ major: 15, minor: 1 }, 15, 2)).toBe(false);
    expect(osVersionAtLeast(null, 15, 2)).toBe(false);
  });
});
