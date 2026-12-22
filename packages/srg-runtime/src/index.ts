/**
 * @anteriorai/srg-runtime
 *
 * Validate, solve and explain Symbolic Reasoning Graphs, in the browser or Node.js.
 *
 * @packageDocumentation
 */

export type * from '@anteriorai/srg-types';
export { SrgBuilder, type AggregatorOptions, type OutcomeOptions, type PredicateOptions } from './builder.js';
export { ExecutionNotResolvedError, InvalidAnswerError, SrgValidationError } from './errors.js';
export {
  applyAnswers,
  createExecution,
  evaluateSymbol,
  isResolved,
  loadExecution,
  outcomes,
  reasoningTrace,
} from './execution.js';
export {
  AnswerSchema,
  type Answer,
  type Answers,
  type Coverage,
  type ExecutionProgress,
  type OracleRequest,
  type OutcomePath,
  type PredicateLookup,
  type PredicateRequest,
  type PredicateWithAnswer,
  type ReasoningTrace,
  type SrgExecution,
  type StartedExecution,
  type TracePath,
  type TraceStep,
} from './models.js';
export {
  ExecutionRecorder,
  historyFromExecution,
  loadHistory,
  snapshot,
  type ExecutionHistory,
  type RecorderOptions,
} from './recording.js';
export { nextRequest, solve, type Oracle, type RequestOptions } from './solver.js';
export { aggregatorLabel, evaluateStrategy, type Verdict } from './strategy.js';
export {
  INSTRUCTIONS,
  TOOLS,
  ToolError,
  getPredicateRequests,
  getPredicates,
  getReasoningTrace,
  progress,
  submitAnswers,
  type ExecutionStore,
  type JsonSchema,
  type StoredExecution,
  type ToolHints,
  type ToolSpec,
} from './tools.js';
export { ROOT_ID, isGraphId, loadSrg, validateSrg } from './validation.js';
