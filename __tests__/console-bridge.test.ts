import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { classifyLine } from '../src/console-bridge.js';

const FIXTURES = path.join(import.meta.dirname, '..', 'fixtures');

describe('console line classification', () => {
  it('classifies ERROR lines', () => {
    expect(classifyLine('ERROR: Failed to load poster image')).toBe('error');
    expect(classifyLine('ERROR: Image load failed')).toBe('error');
  });

  it('classifies BRIGHTSCRIPT ERROR lines', () => {
    expect(classifyLine('BRIGHTSCRIPT ERROR: runtime error &hf4')).toBe('error');
  });

  it('classifies WARNING lines', () => {
    expect(classifyLine('WARNING: Content item missing poster_url field at index 12')).toBe('warn');
    expect(classifyLine('WARNING: Slow rendezvous detected')).toBe('warn');
    expect(classifyLine('WARNING: Analytics beacon failed')).toBe('warn');
  });

  it('classifies crash lines', () => {
    expect(classifyLine('BrightScript Debugger> bt')).toBe('crash');
    expect(classifyLine('BrightScript Debugger> cont')).toBe('crash');
    expect(classifyLine('BRIGHTSCRIPT STOP: runtime error &hf4')).toBe('crash');
  });

  it('classifies info lines', () => {
    expect(classifyLine('HomeScene init called')).toBe('info');
    expect(classifyLine('Loading content from API...')).toBe('info');
    expect(classifyLine('Content loaded: 48 items in 3 categories')).toBe('info');
    expect(classifyLine('01-01 00:00:00.000 [beacon.signal] |AppLaunchInitiate')).toBe('info');
  });

  it('classifies all lines in the sample console fixture', () => {
    const text = fs.readFileSync(path.join(FIXTURES, 'sample-console.txt'), 'utf-8');
    const lines = text.split('\n').filter((l) => l.length > 0);

    const counts = { info: 0, warn: 0, error: 0, crash: 0 };
    for (const line of lines) {
      counts[classifyLine(line)]++;
    }

    // Verify we found some of each type
    expect(counts.error).toBeGreaterThanOrEqual(2);
    expect(counts.warn).toBeGreaterThanOrEqual(3);
    expect(counts.crash).toBeGreaterThanOrEqual(2);
    expect(counts.info).toBeGreaterThan(10);
  });
});
