import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { XMLParser } from 'fast-xml-parser';
import { diffTrees } from '../src/differ.js';
import { buildSceneGraphNode } from '../src/ecp.js';
import type { SceneGraphTree, SceneGraphNode } from '../src/types.js';

const FIXTURES = path.join(import.meta.dirname, '..', 'fixtures');

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseAttributeValue: false,
  parseTagValue: false,
  processEntities: false,
  ignoreDeclaration: true,
  allowBooleanAttributes: true,
});

function parseAppUi(xml: string): SceneGraphTree {
  const data = xmlParser.parse(xml) as Record<string, unknown>;
  const appUi = data['app-ui'] as Record<string, unknown>;
  const rootKey = Object.keys(appUi).find((k) => !k.startsWith('@_'))!;
  const root = buildSceneGraphNode(rootKey, appUi[rootKey] as Record<string, unknown>, 'root');
  return { root };
}

function makeNode(tag: string, key: string, attrs: Record<string, string> = {}, children: SceneGraphNode[] = []): SceneGraphNode {
  return { tag, key, attrs, children };
}

describe('differ', () => {
  describe('first poll (prev=null)', () => {
    it('detects initial focus and screen', () => {
      const tree: SceneGraphTree = {
        root: makeNode('HomeScene', 'root', {}, [
          makeNode('HomeScreen', 'HomeScreen', { visible: 'true' }, [
            makeNode('Button', 'PlayButton', { focused: 'true' }),
          ]),
        ]),
      };

      const result = diffTrees(null, tree, 1000);
      expect(result.events).toHaveLength(2);

      const focus = result.events.find((e) => e.type === 'focus_change');
      expect(focus).toBeDefined();
      expect(focus!.to).toBe('PlayButton');

      const screen = result.events.find((e) => e.type === 'screen_change');
      expect(screen).toBeDefined();
      expect(screen!.to).toBe('HomeScreen');
    });
  });

  describe('focus_change', () => {
    it('detects focus moving to a different node', () => {
      const prev: SceneGraphTree = {
        root: makeNode('Scene', 'root', {}, [
          makeNode('Button', 'A', { focused: 'true' }),
          makeNode('Button', 'B', { focused: 'false' }),
        ]),
      };
      const curr: SceneGraphTree = {
        root: makeNode('Scene', 'root', {}, [
          makeNode('Button', 'A', { focused: 'false' }),
          makeNode('Button', 'B', { focused: 'true' }),
        ]),
      };

      const result = diffTrees(prev, curr, 1000);
      const focus = result.events.find((e) => e.type === 'focus_change');
      expect(focus).toBeDefined();
      expect(focus!.from).toBe('A');
      expect(focus!.to).toBe('B');
    });
  });

  describe('screen_change', () => {
    it('detects screen transition', () => {
      const prev: SceneGraphTree = {
        root: makeNode('App', 'root', {}, [
          makeNode('HomeScreen', 'HomeScreen', { visible: 'true' }),
          makeNode('DetailScreen', 'DetailScreen', { visible: 'false' }),
        ]),
      };
      const curr: SceneGraphTree = {
        root: makeNode('App', 'root', {}, [
          makeNode('HomeScreen', 'HomeScreen', { visible: 'false' }),
          makeNode('DetailScreen', 'DetailScreen', { visible: 'true' }),
        ]),
      };

      const result = diffTrees(prev, curr, 1000);
      const screenEvt = result.events.find((e) => e.type === 'screen_change');
      expect(screenEvt).toBeDefined();
      expect(screenEvt!.from).toBe('HomeScreen');
      expect(screenEvt!.to).toBe('DetailScreen');
    });
  });

  describe('node_added / node_removed', () => {
    it('detects added nodes', () => {
      const prev: SceneGraphTree = {
        root: makeNode('Scene', 'root', {}, [
          makeNode('Group', 'A'),
        ]),
      };
      const curr: SceneGraphTree = {
        root: makeNode('Scene', 'root', {}, [
          makeNode('Group', 'A'),
          makeNode('Label', 'B'),
        ]),
      };

      const result = diffTrees(prev, curr, 1000);
      const added = result.events.find((e) => e.type === 'node_added');
      expect(added).toBeDefined();
      expect(added!.nodeKey).toBe('B');
      expect(added!.to).toBe('Label');
    });

    it('detects removed nodes', () => {
      const prev: SceneGraphTree = {
        root: makeNode('Scene', 'root', {}, [
          makeNode('Group', 'A'),
          makeNode('Label', 'B'),
        ]),
      };
      const curr: SceneGraphTree = {
        root: makeNode('Scene', 'root', {}, [
          makeNode('Group', 'A'),
        ]),
      };

      const result = diffTrees(prev, curr, 1000);
      const removed = result.events.find((e) => e.type === 'node_removed');
      expect(removed).toBeDefined();
      expect(removed!.nodeKey).toBe('B');
      expect(removed!.from).toBe('Label');
    });
  });

  describe('attr_changed', () => {
    it('detects attribute changes on existing nodes', () => {
      const prev: SceneGraphTree = {
        root: makeNode('Scene', 'root', {}, [
          makeNode('Label', 'title', { text: 'Hello', visible: 'true' }),
        ]),
      };
      const curr: SceneGraphTree = {
        root: makeNode('Scene', 'root', {}, [
          makeNode('Label', 'title', { text: 'World', visible: 'true' }),
        ]),
      };

      const result = diffTrees(prev, curr, 1000);
      const changed = result.events.find((e) => e.type === 'attr_changed');
      expect(changed).toBeDefined();
      expect(changed!.nodeKey).toBe('title');
      expect(changed!.attrs).toEqual({ text: 'World' });
    });
  });

  describe('performance budget', () => {
    it('diffs the ~100KB fixture in under 50ms', () => {
      const xml = fs.readFileSync(path.join(FIXTURES, 'sample-app-ui.xml'), 'utf-8');
      const tree1 = parseAppUi(xml);

      // Modify a few nodes to create a realistic diff
      const xml2 = xml.replace('focused="true"', 'focused="false"');
      const tree2 = parseAppUi(xml2);

      // Warm up
      diffTrees(tree1, tree2, 1000);

      // Measure
      const runs = 10;
      let totalMs = 0;
      for (let i = 0; i < runs; i++) {
        const result = diffTrees(tree1, tree2, 1000);
        totalMs += result.diffTimeMs;
      }

      const avgMs = totalMs / runs;
      console.log(`Average diff time: ${avgMs.toFixed(2)}ms over ${runs} runs`);
      expect(avgMs).toBeLessThan(50);
    });
  });

  describe('keying strategy', () => {
    it('keys named nodes by name attribute', () => {
      const xml = `<app-ui><Scene><Group name="myGroup"><Label name="myLabel" text="hi"/></Group></Scene></app-ui>`;
      const tree = parseAppUi(xml);

      // Find myLabel in the tree
      const stack = [tree.root];
      let found: SceneGraphNode | null = null;
      while (stack.length > 0) {
        const node = stack.pop()!;
        if (node.key === 'myLabel') { found = node; break; }
        stack.push(...node.children);
      }

      expect(found).not.toBeNull();
      expect(found!.key).toBe('myLabel');
    });

    it('keys unnamed nodes by parent:tag:index', () => {
      const xml = `<app-ui><Scene><Group name="parent"><Label text="a"/><Label text="b"/></Group></Scene></app-ui>`;
      const tree = parseAppUi(xml);

      // Find the Label nodes
      const labels: SceneGraphNode[] = [];
      const stack = [tree.root];
      while (stack.length > 0) {
        const node = stack.pop()!;
        if (node.tag === 'Label') labels.push(node);
        stack.push(...node.children);
      }

      expect(labels.length).toBe(2);
      // Unnamed nodes should be keyed by parent:tag:index
      expect(labels[0]!.key).toMatch(/parent:Label:\d/);
      expect(labels[1]!.key).toMatch(/parent:Label:\d/);
      expect(labels[0]!.key).not.toBe(labels[1]!.key);
    });
  });
});
