import { AGGREGATOR_ID_PATTERN, NODE_ID_PATTERN, type SRG } from '@anteriorai/srg-types';
import * as z from 'zod';
import { SrgValidationError, validationProblems } from './errors.js';
import { SRG_SCHEMA } from './generated/srg-schema.js';
import { CycleError, topologicalOrder } from './graph.js';

/** The ID of the Root node and of the Root symbol it wraps. */
export const ROOT_ID = 'Root';

const srgSchema = z.fromJSONSchema(SRG_SCHEMA);

/** Whether the ID takes the schema's aggregator or node ID format, Root included. */
export function isGraphId(id: string): boolean {
  return AGGREGATOR_ID_PATTERN.test(id) || NODE_ID_PATTERN.test(id);
}

/**
 * Validate graph data, an object or JSON text, into an `SRG`.
 *
 * Checks every field against the SRG schema, then the structure as
 * `validateSrg` does. Returns a copy, so later changes to `data` do not reach
 * it. Throws `SrgValidationError`.
 *
 * Graphs saved by the Python runtime write unset optional fields of symbols
 * and citations as `null`; they are read as absent.
 */
export function loadSrg(data: unknown): SRG {
  const srg = withoutUnsetFields(structuredClone(typeof data === 'string' ? parseJson(data) : data));
  assertSrgFields(srg);
  validateSrg(srg);
  return srg;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new SrgValidationError(`Graph is not valid JSON: ${String(error)}`);
  }
}

const SYMBOL_STORES = ['predicates', 'aggregators', 'outcomes', 'citations'];

function withoutUnsetFields(data: unknown): unknown {
  if (!isRecord(data)) return data;
  const stores = SYMBOL_STORES.flatMap(name => {
    const store = data[name];
    return isRecord(store) ? [[name, Object.fromEntries(Object.entries(store).map(([id, item]) => [id, withoutNulls(item)]))]] : [];
  });
  return { ...data, ...Object.fromEntries(stores) };
}

function withoutNulls(item: unknown): unknown {
  return isRecord(item) ? Object.fromEntries(Object.entries(item).filter(([, value]) => value !== null)) : item;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertSrgFields(data: unknown): asserts data is SRG {
  const result = srgSchema.safeParse(data);
  if (!result.success) {
    throw new SrgValidationError(`Invalid graph: ${validationProblems(result.error.issues)}`);
  }
}

/**
 * Throw `SrgValidationError` for an invalid root, symbol, reference or cycle.
 *
 * Checks aggregator dependencies and graph edges, including disconnected
 * components. Nodes must reference a predicate, aggregator, outcome or Root,
 * and only the Root node may reference Root; aggregator arguments must be
 * predicates or aggregators, since an outcome or Root is never decided. Each
 * symbol and node is stored under its own ID, symbol IDs are unique across
 * stores, and predicate and outcome IDs must not take a graph ID format.
 *
 * It does not check fields (see `loadSrg`) or require every symbol to be
 * reachable.
 */
export function validateSrg(srg: SRG): void {
  validateRoot(srg);
  validateKeys(srg);
  const symbols = validateSymbolIds(srg);
  validateAggregators(srg, symbols);
  validateNodes(srg, symbols);
  validateCitations(srg);
  validateEdges(srg);
}

function validateRoot(srg: SRG): void {
  const root = srg.nodes[ROOT_ID];
  if (root === undefined) throw new SrgValidationError('Graph is missing its Root node');
  if (root.id !== ROOT_ID) throw new SrgValidationError(`Root node must have id 'Root'; got '${root.id}'`);
  if (root.item_id !== ROOT_ID) {
    throw new SrgValidationError(`Root node must have item_id 'Root'; got '${root.item_id}'`);
  }
}

function validateKeys(srg: SRG): void {
  for (const [name, store] of Object.entries({
    predicates: srg.predicates,
    aggregators: srg.aggregators,
    outcomes: srg.outcomes,
    nodes: srg.nodes,
  })) {
    for (const [key, item] of Object.entries(store)) {
      if (key !== item.id) {
        throw new SrgValidationError(`Key '${key}' in ${name} does not match the ID '${item.id}' it holds`);
      }
    }
  }
}

function validateSymbolIds(srg: SRG): Set<string> {
  const owners = new Map([[ROOT_ID, 'reserved Root symbol']]);
  for (const [name, store] of Object.entries({
    predicates: srg.predicates,
    aggregators: srg.aggregators,
    outcomes: srg.outcomes,
  })) {
    for (const id of Object.keys(store)) {
      const owner = owners.get(id);
      if (owner !== undefined) {
        throw new SrgValidationError(`Symbol ID '${id}' appears in both ${owner} and ${name}`);
      }
      if (name !== 'aggregators' && isGraphId(id)) {
        throw new SrgValidationError(`Symbol ID '${id}' in ${name} is reserved for graph IDs`);
      }
      owners.set(id, name);
    }
  }
  return new Set(owners.keys());
}

function validateAggregators(srg: SRG, symbols: ReadonlySet<string>): void {
  const dependencies = new Map<string, readonly string[]>();
  for (const [id, aggregator] of Object.entries(srg.aggregators)) {
    for (const argumentId of aggregator.argument_ids) {
      if (!symbols.has(argumentId)) {
        throw new SrgValidationError(`Aggregator '${id}' refers to unknown symbol '${argumentId}'`);
      }
      if (argumentId === ROOT_ID || argumentId in srg.outcomes) {
        throw new SrgValidationError(
          `Aggregator '${id}' takes '${argumentId}' as an argument, ` +
            'but only predicates and aggregators can be decided',
        );
      }
    }
    dependencies.set(id, aggregator.argument_ids);
  }
  checkAcyclic(dependencies, 'Aggregator dependency cycle');
}

function validateNodes(srg: SRG, symbols: ReadonlySet<string>): void {
  for (const [id, node] of Object.entries(srg.nodes)) {
    if (node.item_id === ROOT_ID && id !== ROOT_ID) {
      throw new SrgValidationError(`Only the 'Root' node can wrap Root; '${id}' does too`);
    }
    if (!symbols.has(node.item_id)) {
      throw new SrgValidationError(`Node '${id}' refers to unknown symbol '${node.item_id}'`);
    }
  }
}

function validateCitations(srg: SRG): void {
  const citations = srg.citations ?? {};
  for (const store of [srg.predicates, srg.aggregators, srg.outcomes]) {
    for (const [id, symbol] of Object.entries(store)) {
      for (const citationId of symbol.citation_ids ?? []) {
        if (!(citationId in citations)) {
          throw new SrgValidationError(`'${id}' cites '${citationId}', which is not a citation in the graph`);
        }
      }
    }
  }
}

function validateEdges(srg: SRG): void {
  const children = new Map(Object.keys(srg.nodes).map(id => [id, new Array<string>()]));
  for (const [id, edge] of Object.entries(srg.edges)) {
    const endpoints: [string, string][] = [['source', edge.source], ['target', edge.target]];
    for (const [role, endpoint] of endpoints) {
      if (!children.has(endpoint)) {
        throw new SrgValidationError(`Edge '${id}' ${role} refers to unknown graph node '${endpoint}'`);
      }
    }
    children.get(edge.source)?.push(edge.target);
  }
  checkAcyclic(children, 'Graph edge cycle');
}

function checkAcyclic(dependencies: ReadonlyMap<string, readonly string[]>, label: string): void {
  try {
    topologicalOrder(dependencies);
  } catch (error) {
    if (error instanceof CycleError) throw new SrgValidationError(`${label}: ${error.cycle.join(' → ')}`);
    throw error;
  }
}
