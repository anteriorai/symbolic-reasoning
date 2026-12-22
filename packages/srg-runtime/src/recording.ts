import type { SRG } from '@anteriorai/srg-types';
import * as z from 'zod';
import { applyAnswers, createExecution } from './execution.js';
import { AnswersSchema, type Answers, type SrgExecution } from './models.js';
import { loadSrg } from './validation.js';

/**
 * A graph, the answers it started with, and the answer batches recorded since.
 *
 * Plain JSON in the same shape as the Python runtime's history files, so
 * `JSON.stringify` saves it and `loadHistory` restores it.
 */
export interface ExecutionHistory {
  readonly srg: SRG;
  readonly initial_answers: Answers;
  readonly batches: readonly Answers[];
}

const HistorySchema = z.strictObject({
  srg: z.unknown(),
  initial_answers: AnswersSchema.default({}),
  batches: z.array(AnswersSchema).default([]),
});

/** A history of an execution's graph and answers, with no batches yet. */
export function historyFromExecution(execution: SrgExecution): ExecutionHistory {
  requireSaveable(execution.answers);
  return structuredClone({ srg: execution.srg, initial_answers: execution.answers, batches: [] });
}

/** Validate a history, from JSON text or parsed data. */
export function loadHistory(data: unknown): ExecutionHistory {
  const parsed = HistorySchema.parse(typeof data === 'string' ? JSON.parse(data) : data);
  const history = { ...parsed, srg: loadSrg(parsed.srg) };
  for (const answers of [history.initial_answers, ...history.batches]) checkBatch(history.srg, answers);
  return history;
}

/**
 * The execution after `step` batches: 0 is the start and -1 the latest.
 *
 * Negative steps count from the end. Later batches replace earlier answers to
 * the same predicate. The result may be unresolved.
 */
export function snapshot(history: ExecutionHistory, step = -1): SrgExecution {
  const count = history.batches.length + 1;
  const index = step < 0 ? step + count : step;
  if (!Number.isInteger(index) || index < 0 || index >= count) throw new RangeError('History step out of range');
  return createExecution(history.srg, Object.assign({}, history.initial_answers, ...history.batches.slice(0, index)));
}

export interface RecorderOptions {
  /**
   * Save the history after each batch, for example to IndexedDB or a server,
   * so a page closed mid-solve keeps every answer it recorded. A batch that
   * fails to save is not recorded.
   */
  persist?: (history: ExecutionHistory) => void | Promise<void>;
}

/** Appends answer batches to a copy of a history. */
export class ExecutionRecorder {
  #history: ExecutionHistory;
  readonly #persist: RecorderOptions['persist'];

  constructor(history: ExecutionHistory, { persist }: RecorderOptions = {}) {
    this.#history = structuredClone(history);
    this.#persist = persist;
  }

  /** A copy of the graph, initial answers and recorded batches. */
  get history(): ExecutionHistory {
    return structuredClone(this.#history);
  }

  /** Record a copy of a batch; answers must be valid and for predicates in the graph. */
  async record(answers: Answers): Promise<void> {
    checkBatch(this.#history.srg, answers);
    const history = { ...this.#history, batches: [...this.#history.batches, structuredClone(answers)] };
    await this.#persist?.(structuredClone(history));
    this.#history = history;
  }
}

function checkBatch(srg: SRG, answers: Answers): void {
  applyAnswers({ srg, answers: {} }, answers);
  requireSaveable(answers);
}

/** Reject text other runtimes cannot read back, such as a reply cut mid-emoji. */
function requireSaveable(answers: Answers): void {
  for (const [id, answer] of Object.entries(answers)) {
    if (/\p{Cs}/u.test(answer.reasoning)) {
      throw new Error(`Answer for '${id}' cannot be saved as JSON (for example text that is not valid Unicode)`);
    }
  }
}
