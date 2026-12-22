import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ExecutionNotResolvedError,
  InvalidAnswerError,
  applyAnswers,
  createExecution,
  isResolved,
  loadExecution,
  nextRequest,
  outcomes,
  reasoningTrace,
  solve,
} from '../dist/index.js';
import { answer, loanPolicy, oracleFrom } from './helpers.js';

const ELIGIBLE = { has_good_credit: true, has_stable_income: true, has_low_dti: true, has_down_payment: false };

describe('solve', () => {
  it('reaches an outcome with a synchronous oracle', async () => {
    const execution = await solve(await loanPolicy(), oracleFrom(ELIGIBLE));
    assert.deepEqual(outcomes(execution).map(o => o.id), ['manual_review']);
  });

  it('accepts an async oracle', async () => {
    const sync = oracleFrom(ELIGIBLE);
    const execution = await solve(await loanPolicy(), async request => sync(request));
    assert.deepEqual(outcomes(execution).map(o => o.id), ['manual_review']);
  });

  it('short-circuits under minimal coverage and keeps going under reachable', async () => {
    const verdicts = { ...ELIGIBLE, has_good_credit: false };
    const minimal = await solve(await loanPolicy(), oracleFrom(verdicts));
    const reachable = await solve(await loanPolicy(), oracleFrom(verdicts), { coverage: 'reachable' });
    assert.deepEqual(Object.keys(minimal.answers), ['has_good_credit']);
    assert.deepEqual(Object.keys(reachable.answers).sort(), Object.keys(verdicts).sort());
    assert.deepEqual(outcomes(minimal), outcomes(reachable));
  });

  it('continues an execution that already has answers', async () => {
    const started = createExecution(await loanPolicy(), { has_good_credit: answer(true) });
    const asked = [];
    await solve(started, request => {
      asked.push(...request.predicate_requests.map(r => r.predicate.id));
      return oracleFrom(ELIGIBLE)(request);
    });
    assert.ok(!asked.includes('has_good_credit'));
  });

  it('fails when the oracle answers none of the requested predicates', async () => {
    await assert.rejects(solve(await loanPolicy(), () => ({})), /answered none of the requested predicates/);
  });

  it('rejects a malformed answer from the oracle', async () => {
    await assert.rejects(
      solve(await loanPolicy(), () => ({ has_good_credit: { is_met: 'yes', reasoning: 'r' } })),
      InvalidAnswerError,
    );
  });
});

describe('nextRequest', () => {
  it('lists the answers given on the way to each predicate', async () => {
    const execution = createExecution(await loanPolicy(), { has_good_credit: answer(true, 'score 720') });
    const request = nextRequest(execution);
    assert.deepEqual(request.predicate_requests.map(r => r.predicate.id), ['has_stable_income']);
    assert.deepEqual(request.predicate_requests[0].contextual_predicates, [
      { predicate_id: 'has_good_credit', is_met: true },
    ]);
    assert.deepEqual(request.answers, { has_good_credit: answer(true, 'score 720') });
    assert.equal(request.predicates.has_good_credit.question, 'Does the applicant have a credit score of 700 or above?');
  });

  it('leaves out definitions and answers unless hydrated', async () => {
    const execution = createExecution(await loanPolicy(), { has_good_credit: answer(true) });
    const request = nextRequest(execution, { hydrateContext: false });
    assert.deepEqual([request.predicates, request.answers], [{}, {}]);
    assert.equal(request.predicate_requests[0].contextual_predicates.length, 1);
  });

  it('returns null once the decision is resolved', async () => {
    const execution = await solve(await loanPolicy(), oracleFrom(ELIGIBLE));
    assert.equal(nextRequest(execution), null);
    assert.ok(isResolved(execution));
  });
});

describe('applyAnswers', () => {
  it('returns a new execution and leaves the old one unchanged', async () => {
    const start = createExecution(await loanPolicy());
    const next = applyAnswers(start, { has_good_credit: answer(true) });
    assert.deepEqual(start.answers, {});
    assert.deepEqual(Object.keys(next.answers), ['has_good_credit']);
  });

  it('replaces an earlier answer to the same predicate', async () => {
    const start = createExecution(await loanPolicy(), { has_good_credit: answer(true) });
    assert.equal(applyAnswers(start, { has_good_credit: answer(false) }).answers.has_good_credit.is_met, false);
  });

  it('rejects predicates not in the graph without naming them', async () => {
    const start = createExecution(await loanPolicy());
    assert.throws(
      () => applyAnswers(start, { secret_id: answer(true) }),
      error => error instanceof InvalidAnswerError && !error.message.includes('secret_id'),
    );
  });

  it('rejects malformed answers without quoting them', async () => {
    const start = createExecution(await loanPolicy());
    assert.throws(
      () => applyAnswers(start, { has_good_credit: { is_met: 1, reasoning: 'private detail', extra: true } }),
      error =>
        error instanceof InvalidAnswerError &&
        error.message.includes('has_good_credit.is_met') &&
        !error.message.includes('private detail'),
    );
  });
});

describe('interpreting an execution', () => {
  it('refuses an unresolved execution', async () => {
    const execution = createExecution(await loanPolicy());
    assert.equal(isResolved(execution), false);
    assert.throws(() => outcomes(execution), ExecutionNotResolvedError);
    assert.throws(() => reasoningTrace(execution), ExecutionNotResolvedError);
  });

  it('traces the verdicts that led to each outcome', async () => {
    const trace = reasoningTrace(await solve(await loanPolicy(), oracleFrom(ELIGIBLE)));
    assert.deepEqual(trace.outcome_paths, [
      {
        outcome_id: 'manual_review',
        steps: [
          { predicate_id: 'has_good_credit', is_met: true },
          { predicate_id: 'has_stable_income', is_met: true },
          { predicate_id: 'has_low_dti', is_met: true },
          { predicate_id: 'has_down_payment', is_met: false },
        ],
      },
    ]);
  });

  it('round-trips through JSON', async () => {
    const execution = await solve(await loanPolicy(), oracleFrom(ELIGIBLE));
    assert.deepEqual(loadExecution(JSON.stringify(execution)), execution);
  });
});
