// differ.ts — SceneGraph tree differ
//
// Diffs two parsed SceneGraph XML trees and emits structured UI events.
// Uses iterative traversal (explicit stack) for performance.
// Performance budget: <50ms for ~100KB XML on Apple Silicon.

import type { SceneGraphNode, SceneGraphTree, UiEvent } from './types.js';

export interface DiffResult {
  events: UiEvent[];
  diffTimeMs: number;
}

/**
 * Diff two SceneGraph trees and return structured UI events.
 * Pass null for `prev` on the first poll.
 */
export function diffTrees(
  prev: SceneGraphTree | null,
  curr: SceneGraphTree,
  ts: number = Date.now(),
): DiffResult {
  const start = performance.now();
  const events: UiEvent[] = [];

  if (!prev) {
    // First poll — no diff, just detect initial state
    const focused = findFocusedNode(curr.root);
    if (focused) {
      events.push({
        type: 'focus_change',
        ts,
        to: focused.key,
      });
    }
    const screen = findCurrentScreen(curr.root);
    if (screen) {
      events.push({
        type: 'screen_change',
        ts,
        to: screen.key,
      });
    }
    return { events, diffTimeMs: performance.now() - start };
  }

  // Build key→node maps for both trees using iterative traversal
  const prevMap = buildNodeMap(prev.root);
  const currMap = buildNodeMap(curr.root);

  // Detect added and removed nodes
  for (const key of currMap.keys()) {
    if (!prevMap.has(key)) {
      const node = currMap.get(key)!;
      events.push({
        type: 'node_added',
        ts,
        nodeKey: key,
        to: node.tag,
      });
    }
  }

  for (const key of prevMap.keys()) {
    if (!currMap.has(key)) {
      const node = prevMap.get(key)!;
      events.push({
        type: 'node_removed',
        ts,
        nodeKey: key,
        from: node.tag,
      });
    }
  }

  // Detect attribute changes on existing nodes
  for (const [key, currNode] of currMap) {
    const prevNode = prevMap.get(key);
    if (!prevNode) continue;

    const changedAttrs: Record<string, string> = {};
    let hasChanges = false;

    // Check for changed or added attrs
    for (const [attr, val] of Object.entries(currNode.attrs)) {
      if (prevNode.attrs[attr] !== val) {
        changedAttrs[attr] = val;
        hasChanges = true;
      }
    }

    // Check for removed attrs
    for (const attr of Object.keys(prevNode.attrs)) {
      if (!(attr in currNode.attrs)) {
        changedAttrs[attr] = '';
        hasChanges = true;
      }
    }

    if (hasChanges) {
      events.push({
        type: 'attr_changed',
        ts,
        nodeKey: key,
        attrs: changedAttrs,
      });
    }
  }

  // Detect focus change
  const prevFocused = findFocusedNode(prev.root);
  const currFocused = findFocusedNode(curr.root);
  const prevKey = prevFocused?.key ?? null;
  const currKey = currFocused?.key ?? null;
  if (prevKey !== currKey) {
    events.push({
      type: 'focus_change',
      ts,
      from: prevKey ?? undefined,
      to: currKey ?? undefined,
    });
  }

  // Detect screen change
  const prevScreen = findCurrentScreen(prev.root);
  const currScreen = findCurrentScreen(curr.root);
  const prevScreenKey = prevScreen?.key ?? null;
  const currScreenKey = currScreen?.key ?? null;
  if (prevScreenKey !== currScreenKey) {
    events.push({
      type: 'screen_change',
      ts,
      from: prevScreenKey ?? undefined,
      to: currScreenKey ?? undefined,
    });
  }

  return { events, diffTimeMs: performance.now() - start };
}

/**
 * Build a Map<key, node> from a tree using iterative traversal.
 */
function buildNodeMap(root: SceneGraphNode): Map<string, SceneGraphNode> {
  const map = new Map<string, SceneGraphNode>();
  const stack: SceneGraphNode[] = [root];

  while (stack.length > 0) {
    const node = stack.pop()!;
    map.set(node.key, node);
    // Push children in reverse so first child is processed first
    for (let i = node.children.length - 1; i >= 0; i--) {
      stack.push(node.children[i]!);
    }
  }

  return map;
}

/**
 * Find the node with focused="true" using iterative traversal.
 */
function findFocusedNode(root: SceneGraphNode): SceneGraphNode | null {
  const stack: SceneGraphNode[] = [root];

  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.attrs['focused'] === 'true') return node;
    for (let i = node.children.length - 1; i >= 0; i--) {
      stack.push(node.children[i]!);
    }
  }

  return null;
}

/**
 * Find the current screen — top-level child of the scene root
 * whose tag ends in "Scene" or "Screen" and is visible.
 */
function findCurrentScreen(root: SceneGraphNode): SceneGraphNode | null {
  // The root is the scene component. Look at its direct children.
  // Find the last visible child whose tag ends in Scene or Screen.
  let current: SceneGraphNode | null = null;

  for (const child of root.children) {
    if (child.tag.endsWith('Scene') || child.tag.endsWith('Screen')) {
      // Prefer visible ones, but if none are explicitly visible, take the last one
      if (child.attrs['visible'] !== 'false') {
        current = child;
      }
    }
  }

  // If no Screen/Scene children found, try looking one level deeper
  // (some apps wrap screens in a ScreenStack or Group)
  if (!current) {
    for (const child of root.children) {
      for (const grandchild of child.children) {
        if (grandchild.tag.endsWith('Scene') || grandchild.tag.endsWith('Screen')) {
          if (grandchild.attrs['visible'] !== 'false') {
            current = grandchild;
          }
        }
      }
    }
  }

  return current;
}
