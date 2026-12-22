import type { Aggregator, Outcome, Predicate, Root, SRG } from '@anteriorai/srg-types';
import * as z from 'zod';
import { ExecutionNotResolvedError, InvalidAnswerError, validationProblems } from './errors.js';
import { topologicalOrder } from './graph.js';
import {
  AnswersSchema,
  type Answers,
  type Coverage,
  type OutcomePath,
  type ReasoningTrace,
  type SrgExecution,
  type TraceStep,
} from './models.js';
import { evaluateStrategy, type Verdict } from './strategy.js';
import { ROOT_ID, loadSrg } from './validation.js';

/**
 * Start an execution of a graph, optionally with answers already known.
 *
 * Validates the graph as `loadSrg` does and the answers as `applyAnswers` does.
 */
export function createExecution(srg: SRG, answers: Answers = {}): SrgExecution {
  return applyAnswers({ srg: loadSrg(srg), answers: {} }, answers);
}

/** Restore an execution saved with `JSON.stringify`, from JSON text or parsed data. */
export function loadExecution(data: unknown): SrgExecution {
  const { srg, answers } = z
    .strictObject({ srg: z.unknown(), answers: AnswersSchema.default({}) })
    .parse(typeof data === 'string' ? JSON.parse(data) : data);
  return applyAnswers({ srg: loadSrg(srg), answers: {} }, answers);
}

/**
 * Return a new execution with these answers merged in.
 *
 * Answers replace earlier ones for the same predicates; partial and empty
 * batches are accepted. IDs absent from the graph or malformed answers throw
 * `InvalidAnswerError` naming each problem but never a submitted value, and
 * leave the execution unchanged. Call `nextRequest` to see what remains.
 */
export function applyAnswers(execution: SrgExecution, answers: Answers): SrgExecution {
  const result = AnswersSchema.safeParse(answers);
  if (!result.success) throw new InvalidAnswerError(`Invalid answers: ${validationProblems(result.error.issues)}`);
  const unknown = Object.keys(result.data).filter(id => !(id in execution.srg.predicates));
  if (unknown.length > 0) throw new InvalidAnswerError(`Answers for predicates not in the SRG (${unknown.length})`);
  return { srg: execution.srg, answers: { ...execution.answers, ...result.data } };
}

type GraphSymbol = Predicate | Aggregator | Outcome | Root;

/** The symbol an ID names; a node ID names the symbol it wraps, and Root is its own symbol. */
function symbolOf(srg: SRG, id: string): GraphSymbol {
  if (id === ROOT_ID) return { type: 'Root', id: ROOT_ID };
  const symbol = srg.predicates[id] ?? srg.aggregators[id] ?? srg.outcomes[id];
  if (symbol !== undefined) return symbol;
  const node = srg.nodes[id];
  if (node === undefined) throw new Error(`Unknown graph ID '${id}'`);
  return symbolOf(srg, node.item_id);
}

/** Answers questions about one execution, reusing verdicts it has reached. */
class Walker {
  readonly #verdicts = new Map<string, Verdict>();
  readonly #targets = new Map<string, [target: string, condition: boolean][]>();

  constructor(readonly execution: SrgExecution) {
    for (const { source, target, condition } of Object.values(execution.srg.edges)) {
      const targets = this.#targets.get(source) ?? [];
      targets.push([target, condition]);
      this.#targets.set(source, targets);
    }
    for (const targets of this.#targets.values()) targets.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  }

  /** A node's outgoing edges as `[target, condition]`, sorted by target. */
  targets(nodeId: string): readonly [string, boolean][] {
    return this.#targets.get(nodeId) ?? [];
  }

  /** The verdict of a symbol or node; outcomes are terminal, so never decided. */
  evaluate(id: string): Verdict {
    const cached = this.#verdicts.get(id);
    if (cached !== undefined) return cached;
    const symbol = symbolOf(this.execution.srg, id);
    let verdict: Verdict;
    switch (symbol.type) {
      case 'Root':
        verdict = true;
        break;
      case 'Predicate':
        verdict = this.execution.answers[symbol.id]?.is_met ?? null;
        break;
      case 'Aggregator': {
        const verdicts = symbol.argument_ids.map(argumentId => {
          const v = this.evaluate(argumentId);
          return v === null || symbol.truth_value ? v : !v;
        });
        verdict = evaluateStrategy(symbol.strategy, verdicts);
        break;
      }
      case 'Outcome':
        verdict = null;
        break;
    }
    this.#verdicts.set(id, verdict);
    return verdict;
  }

  /**
   * The next predicate an item needs under this coverage, if any.
   *
   * Arguments are walked in order, one predicate at a time. `minimal` stops
   * once the verdict is decided; `reachable` goes on until the subtree has no
   * unanswered predicate.
   */
  nextNeeded(id: string, coverage: Coverage): Predicate | undefined {
    const symbol = symbolOf(this.execution.srg, id);
    switch (symbol.type) {
      case 'Predicate':
        return symbol.id in this.execution.answers ? undefined : symbol;
      case 'Aggregator':
        if (coverage === 'minimal' && this.evaluate(symbol.id) !== null) return undefined;
        for (const argumentId of symbol.argument_ids) {
          const needed = this.nextNeeded(argumentId, coverage);
          if (needed !== undefined) return needed;
        }
        return undefined;
      default:
        return undefined;
    }
  }

  /** Every answered predicate under an item, depth first in argument order. */
  answeredUnder(id: string): Predicate[] {
    const predicates: Predicate[] = [];
    const seen = new Set<string>();
    const collect = (id: string): void => {
      if (seen.has(id)) return;
      seen.add(id);
      const symbol = symbolOf(this.execution.srg, id);
      if (symbol.type === 'Predicate' && symbol.id in this.execution.answers) predicates.push(symbol);
      if (symbol.type === 'Aggregator') symbol.argument_ids.forEach(collect);
    };
    collect(id);
    return predicates;
  }

  /** A path's steps extended with this item's answers, without repeating earlier ones. */
  extend(steps: readonly TraceStep[], id: string): TraceStep[] {
    const seen = new Set(steps.map(step => step.predicate_id));
    const added = this.answeredUnder(id)
      .filter(predicate => !seen.has(predicate.id))
      .map(predicate => ({ predicate_id: predicate.id, is_met: this.#answer(predicate.id).is_met }));
    return [...steps, ...added];
  }

  #answer(predicateId: string) {
    const answer = this.execution.answers[predicateId];
    if (answer === undefined) throw new Error(`No answer for '${predicateId}'`);
    return answer;
  }
}

/**
 * Map each predicate ready to be answered to the answered predicates on the
 * way to it, in breadth-first order.
 *
 * A node is entered only along edges whose condition matches its verdict, so
 * predicates behind a branch the answers do not take are never ready. Each
 * node's context merges the contexts of every parent, in topological order.
 */
export function readyPredicates(execution: SrgExecution, coverage: Coverage): Map<string, string[]> {
  const walker = new Walker(execution);
  const parents = new Map<string, string[]>([[ROOT_ID, []]]);
  const pending = new Map<string, Predicate>();
  const queue = [ROOT_ID];

  for (let nodeId = queue.shift(); nodeId !== undefined; nodeId = queue.shift()) {
    const needed = walker.nextNeeded(nodeId, coverage);
    if (needed !== undefined) {
      pending.set(nodeId, needed);
      continue;
    }
    const verdict = walker.evaluate(nodeId);
    for (const [targetId, condition] of walker.targets(nodeId)) {
      if (condition !== verdict) continue;
      const targetParents = parents.get(targetId);
      if (targetParents === undefined) {
        parents.set(targetId, [nodeId]);
        queue.push(targetId);
      } else {
        targetParents.push(nodeId);
      }
    }
  }

  const contexts = new Map<string, Set<string>>();
  for (const nodeId of topologicalOrder(parents)) {
    const context = new Set<string>();
    for (const parentId of parents.get(nodeId) ?? []) contexts.get(parentId)?.forEach(id => context.add(id));
    for (const predicate of walker.answeredUnder(nodeId)) context.add(predicate.id);
    contexts.set(nodeId, context);
  }

  const ready = new Map<string, Set<string>>();
  for (const [nodeId, predicate] of pending) {
    const context = ready.get(predicate.id) ?? new Set();
    contexts.get(nodeId)?.forEach(id => context.add(id));
    ready.set(predicate.id, context);
  }
  return new Map([...ready].map(([id, context]) => [id, [...context]]));
}

/**
 * Whether the graph is decided and needs no further answers.
 *
 * Judged on what deciding requires, whatever the coverage: a `minimal` solve
 * is resolved even though `reachable` would ask more.
 */
export function isResolved(execution: SrgExecution): boolean {
  return readyPredicates(execution, 'minimal').size === 0;
}

function requireResolved(execution: SrgExecution): void {
  const [first, ...rest] = readyPredicates(execution, 'minimal').keys();
  if (first !== undefined) {
    throw new ExecutionNotResolvedError(
      `Execution is not resolved: ${rest.length + 1} predicate(s) still need answers (first: ${first}). ` +
        'Finish solving before interpreting it; nextRequest(execution) returns what to ask next.',
    );
  }
}

function outcomePaths(execution: SrgExecution): [Outcome, TraceStep[]][] {
  requireResolved(execution);
  const walker = new Walker(execution);
  const paths: [Outcome, TraceStep[]][] = [];
  const stack: [string, TraceStep[]][] = [[ROOT_ID, []]];
  for (let top = stack.pop(); top !== undefined; top = stack.pop()) {
    const [nodeId, steps] = top;
    const symbol = symbolOf(execution.srg, nodeId);
    if (symbol.type === 'Outcome') {
      paths.push([symbol, steps]);
      continue;
    }
    const verdict = walker.evaluate(nodeId);
    if (verdict === null) continue;
    const extended = walker.extend(steps, nodeId);
    for (const [targetId, condition] of walker.targets(nodeId)) {
      if (condition === verdict) stack.push([targetId, extended]);
    }
  }
  return paths;
}

function allPaths(execution: SrgExecution): TraceStep[][] {
  requireResolved(execution);
  const walker = new Walker(execution);
  const paths: TraceStep[][] = [];
  const stack: [string, TraceStep[]][] = [[ROOT_ID, []]];
  for (let top = stack.pop(); top !== undefined; top = stack.pop()) {
    const [nodeId, steps] = top;
    const extended = walker.extend(steps, nodeId);
    const verdict = walker.evaluate(nodeId);
    const next = walker.targets(nodeId).filter(([, condition]) => verdict !== null && condition === verdict);
    if (next.length === 0) paths.push(extended);
    for (const [targetId] of next) stack.push([targetId, extended]);
  }
  return paths;
}

/** The distinct outcomes a resolved execution reached. Throws `ExecutionNotResolvedError`. */
export function outcomes(execution: SrgExecution): Outcome[] {
  return [...new Map(outcomePaths(execution).map(([outcome]) => [outcome.id, outcome])).values()];
}

/**
 * Explain a resolved execution. Throws `ExecutionNotResolvedError`.
 *
 * `outcome_paths` lists each reached outcome with the verdicts that led to it;
 * `all_paths` lists every path explored, dead ends included.
 */
export function reasoningTrace(execution: SrgExecution): ReasoningTrace {
  return {
    outcome_paths: outcomePaths(execution).map(([outcome, steps]): OutcomePath => ({ outcome_id: outcome.id, steps })),
    all_paths: allPaths(execution).map(steps => ({ steps })),
  };
}

/** The verdict of a symbol or node, or `null` while it is undecided. */
export function evaluateSymbol(execution: SrgExecution, id: string): Verdict {
  return new Walker(execution).evaluate(id);
}
