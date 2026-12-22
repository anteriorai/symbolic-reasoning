import { applyAnswers, createExecution, readyPredicates } from './execution.js';
import type { Answers, Coverage, OracleRequest, SrgExecution } from './models.js';
import type { SRG } from '@anteriorai/srg-types';

/** Answers a round of questions, synchronously or not. */
export type Oracle = (request: OracleRequest) => Answers | PromiseLike<Answers>;

export interface RequestOptions {
  /** How much of the graph to answer. Defaults to `minimal`. */
  coverage?: Coverage;
  /**
   * List each contextual predicate's definition and answer in the request, for
   * oracles that see nothing else. Defaults to `true`.
   */
  hydrateContext?: boolean;
}

/**
 * The next round of questions for an execution, or `null` when none remain.
 *
 * Includes every ready predicate across the branches the answers reach, each
 * with the answers given on the way to it.
 */
export function nextRequest(
  execution: SrgExecution,
  { coverage = 'minimal', hydrateContext = true }: RequestOptions = {},
): OracleRequest | null {
  const ready = readyPredicates(execution, coverage);
  if (ready.size === 0) return null;
  const { srg, answers } = execution;
  const contextual = hydrateContext ? [...new Set([...ready.values()].flat())] : [];
  return {
    predicate_requests: [...ready].map(([id, context]) => ({
      predicate: lookup(srg.predicates, id),
      contextual_predicates: context.map(predicate_id => ({
        predicate_id,
        is_met: lookup(answers, predicate_id).is_met,
      })),
    })),
    policy_context: srg.policy_context ?? '',
    predicates: Object.fromEntries(contextual.map(id => [id, lookup(srg.predicates, id)])),
    answers: Object.fromEntries(contextual.map(id => [id, lookup(answers, id)])),
  };
}

function lookup<T>(record: Readonly<Record<string, T>>, id: string): T {
  const value = record[id];
  if (value === undefined) throw new Error(`Unknown ID '${id}'`);
  return value;
}

/**
 * Solve a graph, or continue an execution, by asking the oracle each round.
 *
 * Throws `InvalidAnswerError` for a malformed answer or one for a predicate not
 * in the graph, and an `Error` when a round answers none of its questions.
 *
 * @example
 * const execution = await solve(srg, async request =>
 *   Object.fromEntries(request.predicate_requests.map(({ predicate }) =>
 *     [predicate.id, { is_met: true, reasoning: '...' }])));
 */
export async function solve(
  start: SRG | SrgExecution,
  oracle: Oracle,
  { coverage = 'minimal' }: Pick<RequestOptions, 'coverage'> = {},
): Promise<SrgExecution> {
  let execution = 'srg' in start ? start : createExecution(start);
  for (let request = nextRequest(execution, { coverage }); request !== null; request = nextRequest(execution, { coverage })) {
    const answers = await oracle(request);
    const requested = request.predicate_requests.map(({ predicate }) => predicate.id);
    if (!requested.some(id => id in answers)) {
      throw new Error(
        `Oracle answered none of the requested predicates [${requested.join(', ')}], so the solve cannot advance`,
      );
    }
    execution = applyAnswers(execution, answers);
  }
  return execution;
}
