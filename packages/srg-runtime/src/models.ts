import type { Outcome, Predicate, SRG } from '@anteriorai/srg-types';
import * as z from 'zod';
import { SRG_DEFINITIONS } from './generated/srg-schema.js';

/** How much of the graph a solve answers. */
export const CoverageSchema = z
  .enum(['minimal', 'reachable'])
  .describe(
    'minimal asks only what deciding the outcome needs, stopping at the first failed requirement; ' +
      'reachable also finishes every requirement on the branches the case reaches, so the record ' +
      'shows each unmet one.',
  );
/**
 * How much of the graph a solve answers.
 *
 * - `minimal`: only what deciding the outcome requires, stopping at each short-circuit.
 * - `reachable`: every predicate the answers lead to, verdict-changing or not, but never
 *   one behind a branch the answers do not take.
 */
export type Coverage = z.infer<typeof CoverageSchema>;

/** A verdict on one predicate and the reasoning behind it. */
export const AnswerSchema = z.strictObject({
  is_met: z.boolean().describe("Whether the predicate's question holds"),
  reasoning: z.string().describe('Why it holds or not, from the evidence'),
});
/** A verdict on one predicate and the reasoning behind it. */
export type Answer = z.infer<typeof AnswerSchema>;

/** Answers keyed by predicate ID. */
export const AnswersSchema = z.record(z.string(), AnswerSchema);
/** Answers keyed by predicate ID. */
export type Answers = Readonly<Record<string, Answer>>;

/** An answered predicate, by ID, and its verdict. */
export const TraceStepSchema = z.strictObject({ predicate_id: z.string(), is_met: z.boolean() });
/** An answered predicate, by ID, and its verdict. */
export type TraceStep = z.infer<typeof TraceStepSchema>;

/** A path through the graph, as the predicate verdicts along it. */
export const TracePathSchema = z.strictObject({ steps: z.array(TraceStepSchema) });
/** A path through the graph, as the predicate verdicts along it. */
export type TracePath = z.infer<typeof TracePathSchema>;

/** A path that reached an outcome. */
export const OutcomePathSchema = TracePathSchema.extend({ outcome_id: z.string() });
/** A path that reached an outcome. */
export type OutcomePath = z.infer<typeof OutcomePathSchema>;

/**
 * Why a resolved execution reached its outcomes.
 *
 * Paths reference predicates and outcomes by ID; look them up in the
 * execution's `srg` and `answers`.
 */
export const ReasoningTraceSchema = z.strictObject({
  outcome_paths: z.array(OutcomePathSchema),
  all_paths: z.array(TracePathSchema),
});
/** Why a resolved execution reached its outcomes. */
export type ReasoningTrace = z.infer<typeof ReasoningTraceSchema>;

/**
 * A graph and the answers known so far.
 *
 * Treat it as immutable: `applyAnswers` returns a new execution. It is plain
 * JSON, so `JSON.stringify` saves it and `loadExecution` restores it.
 */
export interface SrgExecution {
  readonly srg: SRG;
  readonly answers: Answers;
}

/** One predicate to answer, with the answers already given on the way to it. */
export interface PredicateRequest {
  predicate: Predicate;
  contextual_predicates: TraceStep[];
}

/**
 * One round of questions for an oracle; answer them keyed by predicate ID.
 *
 * When hydrated, each contextual predicate's definition and answer are listed
 * once in `predicates` and `answers`; otherwise both are empty.
 */
export interface OracleRequest {
  predicate_requests: PredicateRequest[];
  policy_context: string;
  predicates: Record<string, Predicate>;
  answers: Record<string, Answer>;
}

// JSON schemas for the graph's own symbols, for describing results that hold them.
const PredicateSchema = z.fromJSONSchema(SRG_DEFINITIONS.Predicate);
const OutcomeSchema = z.fromJSONSchema(SRG_DEFINITIONS.Outcome);

export const OracleRequestSchema = z.strictObject({
  predicate_requests: z.array(
    z.strictObject({ predicate: PredicateSchema, contextual_predicates: z.array(TraceStepSchema) }),
  ),
  policy_context: z.string(),
  predicates: z.record(z.string(), PredicateSchema),
  answers: AnswersSchema,
});

/** The next request and, once the decision is resolved, its outcomes. */
export interface ExecutionProgress {
  /** Ready predicates, or `null` when no questions remain. */
  request: OracleRequest | null;
  /** `null` until the decision is resolved; then the reached outcomes, which may be none. */
  outcomes: Outcome[] | null;
}

export const ExecutionProgressSchema = z.strictObject({
  request: OracleRequestSchema.nullable().describe('Ready predicates, or null when no questions remain'),
  outcomes: z
    .array(OutcomeSchema)
    .nullable()
    .describe(
      'Null until the decision is resolved; then the reached outcomes, which may be none. ' +
        'Outcomes can arrive before the last request.',
    ),
});

/** An execution handle and its first request. */
export interface StartedExecution extends ExecutionProgress {
  execution_id: string;
}

/** A predicate's definition and its saved answer, if any. */
export interface PredicateWithAnswer {
  predicate: Predicate;
  answer: Answer | null;
}

/** Predicates and their saved answers, keyed by ID. */
export interface PredicateLookup {
  predicates: Record<string, PredicateWithAnswer>;
}

export const PredicateLookupSchema = z.strictObject({
  predicates: z.record(
    z.string(),
    z.strictObject({ predicate: PredicateSchema, answer: AnswerSchema.nullable() }),
  ),
});

export type { Outcome, Predicate, SRG };
