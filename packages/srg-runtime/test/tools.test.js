import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TOOLS, ToolError, applyAnswers, createExecution } from '../dist/index.js';
import { answer, loanPolicy } from './helpers.js';

/** An in-memory store, as a host might keep executions. */
async function memoryStore() {
  const executions = new Map([['loan-1', { execution: createExecution(await loanPolicy()), coverage: 'minimal' }]]);
  return {
    async load(id) {
      const stored = executions.get(id);
      if (!stored) throw new ToolError(`Unknown execution ${id}`);
      return stored;
    },
    async saveAnswers(id, answers) {
      const stored = await this.load(id);
      const next = { ...stored, execution: applyAnswers(stored.execution, answers) };
      executions.set(id, next);
      return next;
    },
  };
}

const tool = name => TOOLS.find(t => t.name === name);

describe('agent tools', () => {
  it('describe themselves with JSON schemas', () => {
    assert.deepEqual(TOOLS.map(t => t.name), [
      'get_predicate_requests',
      'submit_answers',
      'get_reasoning_trace',
      'get_predicates',
    ]);
    for (const t of TOOLS) {
      assert.equal(t.inputSchema.type, 'object');
      assert.ok(t.description.length > 0);
      assert.ok(JSON.stringify(t.outputSchema).length > 0);
    }
    assert.deepEqual(tool('submit_answers').inputSchema.required, ['execution_id', 'answers']);
  });

  it('drive an execution to its outcome', async () => {
    const store = await memoryStore();
    let progress = await tool('get_predicate_requests').call(store, { execution_id: 'loan-1' });
    while (progress.request) {
      const answers = Object.fromEntries(
        progress.request.predicate_requests.map(({ predicate }) => [predicate.id, answer(true)]),
      );
      progress = await tool('submit_answers').call(store, { execution_id: 'loan-1', answers });
    }
    assert.deepEqual(progress.outcomes.map(o => o.id), ['approved']);
    const trace = await tool('get_reasoning_trace').call(store, { execution_id: 'loan-1' });
    assert.equal(trace.outcome_paths[0].outcome_id, 'approved');
    const lookup = await tool('get_predicates').call(store, {
      execution_id: 'loan-1',
      predicate_ids: ['has_good_credit'],
    });
    assert.deepEqual(lookup.predicates.has_good_credit.answer, answer(true));
  });

  it('report mistakes the agent can correct as ToolError', async () => {
    const store = await memoryStore();
    const rejects = (name, args) => assert.rejects(tool(name).call(store, args), ToolError);
    await rejects('get_predicate_requests', {});
    await rejects('get_predicate_requests', { execution_id: 'loan-1', extra: true });
    await rejects('submit_answers', { execution_id: 'loan-1', answers: { nope: answer(true) } });
    await rejects('submit_answers', { execution_id: 'loan-1', answers: { has_good_credit: { is_met: 'y' } } });
    await rejects('get_reasoning_trace', { execution_id: 'loan-1' });
    await rejects('get_predicates', { execution_id: 'loan-1', predicate_ids: ['nope'] });
  });
});
