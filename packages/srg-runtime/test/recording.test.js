import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ExecutionRecorder, createExecution, historyFromExecution, loadHistory, snapshot } from '../dist/index.js';
import { answer, loanPolicy } from './helpers.js';

const start = async () => historyFromExecution(createExecution(await loanPolicy()));

describe('recording', () => {
  it('replays each batch as a snapshot', async () => {
    const recorder = new ExecutionRecorder(await start());
    await recorder.record({ has_good_credit: answer(true) });
    await recorder.record({ has_good_credit: answer(false), has_stable_income: answer(true) });
    const { history } = recorder;
    assert.deepEqual(snapshot(history, 0).answers, {});
    assert.equal(snapshot(history, 1).answers.has_good_credit.is_met, true);
    assert.deepEqual(snapshot(history).answers, {
      has_good_credit: answer(false),
      has_stable_income: answer(true),
    });
    assert.deepEqual(snapshot(history, -3).answers, {});
    assert.throws(() => snapshot(history, 3), RangeError);
  });

  it('round-trips a history through JSON', async () => {
    const recorder = new ExecutionRecorder(await start());
    await recorder.record({ has_good_credit: answer(true) });
    assert.deepEqual(loadHistory(JSON.stringify(recorder.history)), recorder.history);
  });

  it('persists after each batch and drops a batch that fails to save', async () => {
    const saved = [];
    let failing = false;
    const recorder = new ExecutionRecorder(await start(), {
      persist: async history => {
        if (failing) throw new Error('disk full');
        saved.push(history);
      },
    });
    await recorder.record({ has_good_credit: answer(true) });
    failing = true;
    await assert.rejects(recorder.record({ has_low_dti: answer(true) }), /disk full/);
    assert.equal(saved.length, 1);
    assert.equal(recorder.history.batches.length, 1);
  });

  it('rejects answers it could not save or replay', async () => {
    const recorder = new ExecutionRecorder(await start());
    await assert.rejects(recorder.record({ unknown: answer(true) }));
    await assert.rejects(recorder.record({ has_good_credit: answer(true, 'cut \ud83d') }), /cannot be saved/);
    assert.equal(recorder.history.batches.length, 0);
  });

  it('does not share state with the history it started from', async () => {
    const history = await start();
    const recorder = new ExecutionRecorder(history);
    await recorder.record({ has_good_credit: answer(true) });
    assert.equal(history.batches.length, 0);
  });
});
