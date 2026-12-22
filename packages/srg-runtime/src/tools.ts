import * as z from 'zod';
import { InvalidAnswerError, ExecutionNotResolvedError, validationProblems } from './errors.js';
import { applyAnswers, isResolved, outcomes, reasoningTrace } from './execution.js';
import {
  AnswersSchema,
  ExecutionProgressSchema,
  PredicateLookupSchema,
  ReasoningTraceSchema,
  type Answers,
  type Coverage,
  type ExecutionProgress,
  type PredicateLookup,
  type ReasoningTrace,
  type SrgExecution,
} from './models.js';
import { nextRequest } from './solver.js';

/** Instructions for an agent using the tools, for its system prompt or an MCP server. */
export const INSTRUCTIONS =
  'Each tool acts on one execution of an SRG, named by its execution ID. ' +
  'Starting an execution returns its ID and first request. ' +
  "Answer each predicate's question using its context, the policy_context and contextual_predicates, " +
  "which list the answers already given on the way to it. A request's predicates and answers are empty; " +
  'call get_predicates for questions and answers you have already seen. ' +
  'Answer every requested predicate, keyed by predicate ID; unanswered ones are asked again. ' +
  'You may split a request across several submissions. Resubmitting a predicate replaces its answer, ' +
  'and changing an answer can change the outcome or reopen a resolved decision. ' +
  'Keep answering until request is null. outcomes is null until the decision is resolved, then lists ' +
  'the reached outcomes; they can arrive before the last request. ' +
  'Reaching no outcome is not an approval or a denial. ' +
  'After an interrupted submission, resubmit the batch or call get_predicate_requests with the same ID. ' +
  'get_reasoning_trace explains a resolved decision with paths that reference predicates by ID; ' +
  'call get_predicates for their questions and saved answers.';

/** A tool call the agent can correct, with a message addressed to the agent. */
export class ToolError extends Error {
  override name = 'ToolError';
}

/** An execution and the coverage it is solved to, as the host keeps them. */
export interface StoredExecution {
  readonly execution: SrgExecution;
  readonly coverage: Coverage;
}

/**
 * The host's executions, named by the IDs it gives the agent.
 *
 * Starting executions and choosing their IDs and coverage are the host's.
 */
export interface ExecutionStore {
  /** Return the execution; throw `ToolError` when the ID is unknown. */
  load(executionId: string): Promise<StoredExecution>;
  /**
   * Save validated answers, replacing earlier answers to the same predicates.
   * Return the execution as committed, with any answers other writers saved first.
   */
  saveAnswers(executionId: string, answers: Answers): Promise<StoredExecution>;
}

/** How a tool affects its execution, for hosts that surface it to the agent. */
export interface ToolHints {
  readOnly: boolean;
  destructive: boolean;
  idempotent: boolean;
}

const READ_ONLY: ToolHints = { readOnly: true, destructive: false, idempotent: true };
// Resubmitting a predicate replaces its answer; the same batch twice changes nothing.
const OVERWRITING: ToolHints = { readOnly: false, destructive: true, idempotent: true };

/** The next request and, once the decision is resolved, its outcomes. */
export function progress({ execution, coverage }: StoredExecution): ExecutionProgress {
  return {
    request: nextRequest(execution, { coverage, hydrateContext: false }),
    outcomes: isResolved(execution) ? outcomes(execution) : null,
  };
}

/** Get ready predicates with their contexts and, once resolved, the outcomes. */
export async function getPredicateRequests(store: ExecutionStore, executionId: string): Promise<ExecutionProgress> {
  return progress(await store.load(executionId));
}

/**
 * Submit answers and return the next request and, once resolved, the outcomes.
 *
 * Answers for any predicates in the graph are saved; requested predicates left
 * unanswered come back next call. Resubmitting a predicate replaces its saved
 * answer, which can change the outcome or reopen a resolved decision.
 */
export async function submitAnswers(
  store: ExecutionStore,
  executionId: string,
  answers: Answers,
): Promise<ExecutionProgress> {
  try {
    applyAnswers((await store.load(executionId)).execution, answers);
  } catch (error) {
    if (error instanceof InvalidAnswerError) throw new ToolError(error.message);
    throw error;
  }
  return progress(await store.saveAnswers(executionId, answers));
}

/**
 * Get outcome paths and all explored paths, including dead ends. Requires a resolved decision.
 *
 * This is the graph's logical justification, not a chronological tool-call log.
 */
export async function getReasoningTrace(store: ExecutionStore, executionId: string): Promise<ReasoningTrace> {
  const { execution } = await store.load(executionId);
  try {
    return reasoningTrace(execution);
  } catch (error) {
    if (error instanceof ExecutionNotResolvedError) {
      throw new ToolError('Decision is not resolved. Call get_predicate_requests to see the remaining questions.');
    }
    throw error;
  }
}

/** Get predicate definitions and their saved answers, or null when unanswered, by ID. */
export async function getPredicates(
  store: ExecutionStore,
  executionId: string,
  predicateIds: readonly string[],
): Promise<PredicateLookup> {
  const { srg, answers } = (await store.load(executionId)).execution;
  const unknown = [...new Set(predicateIds)].filter(id => !(id in srg.predicates)).sort();
  if (unknown.length > 0) throw new ToolError(`Predicates not in the SRG: ${unknown.join(', ')}`);
  return {
    predicates: Object.fromEntries(
      predicateIds.flatMap(id => {
        const predicate = srg.predicates[id];
        return predicate === undefined ? [] : [[id, { predicate, answer: answers[id] ?? null }]];
      }),
    ),
  };
}

/** A JSON Schema document, as tool registries take them. */
export type JsonSchema = z.core.JSONSchema.BaseSchema;

/** One tool to register with an agent framework. */
export interface ToolSpec {
  readonly name: string;
  readonly description: string;
  readonly hints: ToolHints;
  readonly inputSchema: JsonSchema;
  readonly outputSchema: JsonSchema;
  /**
   * Run the tool over the host's store with the agent's arguments as decoded
   * JSON. Throws `ToolError` for arguments, or calls, the agent can correct.
   */
  call(store: ExecutionStore, args: unknown): Promise<unknown>;
}

function tool<Input extends z.ZodObject>(
  name: string,
  description: string,
  hints: ToolHints,
  input: Input,
  output: z.ZodType,
  run: (store: ExecutionStore, args: z.infer<Input>) => Promise<unknown>,
): ToolSpec {
  return {
    name,
    description,
    hints,
    inputSchema: z.toJSONSchema(input),
    outputSchema: z.toJSONSchema(output),
    async call(store, args) {
      const result = input.safeParse(args);
      if (!result.success) throw new ToolError(`Invalid arguments: ${validationProblems(result.error.issues)}`);
      return run(store, result.data);
    },
  };
}

const executionId = z.string().describe('ID of the execution');

/** The agent tools, in the order to offer them. */
export const TOOLS: readonly ToolSpec[] = [
  tool(
    'get_predicate_requests',
    'Get ready predicates with their contexts and, once resolved, the outcomes.',
    READ_ONLY,
    z.strictObject({ execution_id: executionId }),
    ExecutionProgressSchema,
    (store, args) => getPredicateRequests(store, args.execution_id),
  ),
  tool(
    'submit_answers',
    'Submit answers and return the next request and, once resolved, the outcomes.\n\n' +
      'Answers for any predicates in the graph are saved; requested predicates left unanswered come back ' +
      'next call. Resubmitting a predicate replaces its saved answer, which can change the outcome or ' +
      'reopen a resolved decision.',
    OVERWRITING,
    z.strictObject({ execution_id: executionId, answers: AnswersSchema.describe('Answers keyed by predicate ID') }),
    ExecutionProgressSchema,
    (store, args) => submitAnswers(store, args.execution_id, args.answers),
  ),
  tool(
    'get_reasoning_trace',
    'Get outcome paths and all explored paths, including dead ends. Requires a resolved decision.\n\n' +
      'This is the graph\'s logical justification, not a chronological tool-call log.',
    READ_ONLY,
    z.strictObject({ execution_id: executionId }),
    ReasoningTraceSchema,
    (store, args) => getReasoningTrace(store, args.execution_id),
  ),
  tool(
    'get_predicates',
    'Get predicate definitions and their saved answers, or null when unanswered, by ID.',
    READ_ONLY,
    z.strictObject({
      execution_id: executionId,
      predicate_ids: z.array(z.string()).describe('IDs of the predicates to look up'),
    }),
    PredicateLookupSchema,
    (store, args) => getPredicates(store, args.execution_id, args.predicate_ids),
  ),
];
