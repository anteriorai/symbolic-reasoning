import type { Aggregator, Citation, Edge, Node, Outcome, Predicate, SRG, Strategy } from '@anteriorai/srg-types';
import { ROOT_ID, isGraphId, loadSrg } from './validation.js';

type SymbolKind = 'Predicate' | 'Aggregator' | 'Outcome';

/** Optional fields of a predicate, and an ID to use instead of a generated one. */
export type PredicateOptions = Partial<Omit<Predicate, 'type' | 'question'>>;
/** Optional fields of an aggregator, and an ID to use instead of a generated one. */
export type AggregatorOptions = Partial<Omit<Aggregator, 'type' | 'strategy' | 'truth_value' | 'argument_ids'>>;
/** Optional fields of an outcome, and an ID to use instead of a generated one. */
export type OutcomeOptions = Partial<Omit<Outcome, 'type' | 'description'>>;

/**
 * A mutable draft of an SRG; `build()` validates it into an `SRG`.
 *
 * Generated IDs are the next free `P1`, `A1`, `O1` or `SN_1`, counted across
 * every store so they never shadow an ID chosen elsewhere.
 */
export class SrgBuilder {
  policyContext: string | null = null;
  citations: Record<string, Citation> = {};
  readonly #predicates: Record<string, Predicate> = {};
  readonly #aggregators: Record<string, Aggregator> = {};
  readonly #outcomes: Record<string, Outcome> = {};
  readonly #nodes: Record<string, Node> = { [ROOT_ID]: { id: ROOT_ID, item_id: ROOT_ID } };
  readonly #edges: Record<string, Edge> = {};

  /** A draft holding a copy of an existing graph. */
  static from(srg: SRG): SrgBuilder {
    const copy = structuredClone(srg);
    const builder = new SrgBuilder();
    builder.policyContext = copy.policy_context ?? null;
    builder.citations = copy.citations ?? {};
    Object.assign(builder.#predicates, copy.predicates);
    Object.assign(builder.#aggregators, copy.aggregators);
    Object.assign(builder.#outcomes, copy.outcomes);
    Object.assign(builder.#nodes, copy.nodes);
    Object.assign(builder.#edges, copy.edges);
    return builder;
  }

  /** Validate the draft and return it as an `SRG`. Throws `SrgValidationError`. */
  build(): SRG {
    return loadSrg({
      predicates: this.#predicates,
      aggregators: this.#aggregators,
      outcomes: this.#outcomes,
      nodes: this.#nodes,
      edges: this.#edges,
      ...(this.policyContext !== null && { policy_context: this.policyContext }),
      ...(Object.keys(this.citations).length > 0 && { citations: this.citations }),
    });
  }

  /** Add a predicate and return its ID. */
  addPredicate(question: string, options: PredicateOptions = {}): string {
    const predicate: Predicate = { ...options, type: 'Predicate', id: options.id ?? this.#nextId('P'), question };
    this.#requireFreeId(predicate.id, 'Predicate');
    const existing = this.#predicates[predicate.id];
    if (existing !== undefined) {
      throw new Error(
        `Predicate with ID '${predicate.id}' already exists. Existing question: '${existing.question}'`,
      );
    }
    this.#predicates[predicate.id] = predicate;
    return predicate.id;
  }

  /**
   * Add an aggregator and return its ID.
   *
   * An aggregator equal to an existing one in everything but its ID returns
   * that one's ID instead.
   */
  addAggregator(
    strategy: Strategy,
    truthValue: boolean,
    argumentIds: readonly string[],
    options: AggregatorOptions = {},
  ): string {
    const [first, ...rest] = argumentIds;
    if (first === undefined) {
      throw new Error('Cannot create aggregator with empty argument_ids - aggregators must have at least one argument');
    }
    const aggregator: Aggregator = {
      name: '',
      ...options,
      type: 'Aggregator',
      id: options.id ?? this.#nextId('A'),
      strategy,
      truth_value: truthValue,
      argument_ids: [first, ...rest],
    };
    for (const argumentId of argumentIds) {
      if (argumentId === ROOT_ID || argumentId in this.#outcomes) {
        throw new Error(
          `Aggregator '${aggregator.id}' takes '${argumentId}' as an argument, ` +
            'but only predicates and aggregators can be decided',
        );
      }
    }
    const equivalent = this.#findEquivalentAggregator(aggregator);
    if (equivalent !== undefined) return equivalent;
    this.#requireFreeId(aggregator.id, 'Aggregator');
    if (aggregator.id in this.#aggregators) {
      throw new Error(`Aggregator with ID '${aggregator.id}' already exists with different parameters`);
    }
    this.#aggregators[aggregator.id] = aggregator;
    return aggregator.id;
  }

  /** Add an outcome and return its ID. */
  addOutcome(description: string, options: OutcomeOptions = {}): string {
    const outcome: Outcome = { ...options, type: 'Outcome', id: options.id ?? this.#nextId('O'), description };
    this.#requireFreeId(outcome.id, 'Outcome');
    const existing = this.#outcomes[outcome.id];
    if (existing !== undefined) {
      throw new Error(
        `Outcome with ID '${outcome.id}' already exists. Existing description: '${existing.description}'`,
      );
    }
    for (const aggregator of Object.values(this.#aggregators)) {
      if (aggregator.argument_ids.includes(outcome.id)) {
        throw new Error(
          `Aggregator '${aggregator.id}' takes '${outcome.id}' as an argument, ` +
            'but only predicates and aggregators can be decided',
        );
      }
    }
    this.#outcomes[outcome.id] = outcome;
    return outcome.id;
  }

  /** Add a node wrapping a predicate, aggregator or outcome, and return the node's ID. */
  addNode(itemId: string): string {
    if (itemId === ROOT_ID) throw new Error("Only the 'Root' node can wrap Root; start other rules from it");
    if (!(itemId in this.#predicates || itemId in this.#aggregators || itemId in this.#outcomes)) {
      throw new Error(
        `Cannot add node for unknown item ID '${itemId}'. Add the predicate, aggregator, or outcome first.`,
      );
    }
    const id = this.#nextId('SN_');
    this.#nodes[id] = { id, item_id: itemId };
    return id;
  }

  /**
   * Add an edge followed when the source's verdict equals `condition`.
   *
   * Opposite conditions may connect the same nodes; an identical edge is rejected.
   */
  addEdge(source: string, target: string, condition = true): this {
    if (!(source in this.#nodes)) throw new Error(`Cannot add edge from unknown source node '${source}'`);
    if (!(target in this.#nodes)) throw new Error(`Cannot add edge to unknown target node '${target}'`);
    const edges = Object.values(this.#edges);
    if (edges.some(e => e.source === source && e.target === target && e.condition === condition)) {
      throw new Error(`Cannot add duplicate edge '${source}' -> '${target}'`);
    }
    const preferred = `E_${source}->${target}${condition ? '' : ':false'}`;
    let key = preferred;
    for (let suffix = 1; key in this.#edges; suffix++) key = `${preferred}:${suffix}`;
    this.#edges[key] = { source, target, condition };
    return this;
  }

  #nextId(prefix: string): string {
    const taken = [this.#nodes, this.#predicates, this.#aggregators, this.#outcomes]
      .flatMap(store => Object.keys(store))
      .filter(id => id.startsWith(prefix) && /^\d+$/.test(id.slice(prefix.length)))
      .map(id => Number(id.slice(prefix.length)));
    return `${prefix}${Math.max(0, ...taken) + 1}`;
  }

  #requireFreeId(id: string, kind: SymbolKind): void {
    if (kind !== 'Aggregator' && isGraphId(id)) throw new Error(`${kind} ID '${id}' is reserved for graph IDs`);
    const stores: [SymbolKind, string, Record<string, unknown>][] = [
      ['Predicate', 'a predicate', this.#predicates],
      ['Aggregator', 'an aggregator', this.#aggregators],
      ['Outcome', 'an outcome', this.#outcomes],
    ];
    for (const [other, owner, store] of stores) {
      if (other !== kind && id in store) throw new Error(`${kind} ID '${id}' is already used by ${owner}`);
    }
  }

  #findEquivalentAggregator(aggregator: Aggregator): string | undefined {
    const signature = aggregatorSignature(aggregator);
    const own = this.#aggregators[aggregator.id];
    if (own !== undefined && aggregatorSignature(own) === signature) return aggregator.id;
    return Object.values(this.#aggregators).find(existing => aggregatorSignature(existing) === signature)?.id;
  }
}

/** Every field but the ID, with object keys sorted so key order does not count. */
function aggregatorSignature({ id: _id, ...fields }: Aggregator): string {
  return JSON.stringify(fields, (_key, value: unknown) =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
      : value,
  );
}
