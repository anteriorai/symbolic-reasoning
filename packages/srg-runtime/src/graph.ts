/** A dependency cycle, listed from its first node back to that node. */
export class CycleError extends Error {
  constructor(readonly cycle: readonly string[]) {
    super(`Cycle: ${cycle.join(' → ')}`);
  }
}

/**
 * Order a graph so every node follows the nodes it depends on.
 *
 * `dependencies` maps each node to the nodes it depends on; a dependency with
 * no entry of its own is a node with none. Throws `CycleError` on a cycle.
 */
export function topologicalOrder(dependencies: ReadonlyMap<string, readonly string[]>): string[] {
  const order: string[] = [];
  const done = new Set<string>();
  const visiting: string[] = [];

  const visit = (node: string): void => {
    if (done.has(node)) return;
    const start = visiting.indexOf(node);
    if (start >= 0) throw new CycleError([...visiting.slice(start), node]);
    visiting.push(node);
    for (const dependency of dependencies.get(node) ?? []) visit(dependency);
    visiting.pop();
    done.add(node);
    order.push(node);
  };

  for (const node of dependencies.keys()) visit(node);
  return order;
}
