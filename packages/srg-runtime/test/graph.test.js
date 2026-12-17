import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SrgBuilder, SrgValidationError, aggregatorLabel, evaluateStrategy, loadSrg } from '../dist/index.js';
import { LOAN_POLICY, loanPolicy } from './helpers.js';

describe('loadSrg', () => {
  it('accepts compiled graphs as objects or JSON text', async () => {
    const srg = await loanPolicy();
    assert.deepEqual(loadSrg(srg), srg);
    assert.deepEqual(loadSrg(JSON.stringify(srg)), srg);
  });

  it('returns a copy', async () => {
    const srg = await loanPolicy();
    const loaded = loadSrg(srg);
    srg.predicates.has_good_credit.question = 'changed';
    assert.notEqual(loaded.predicates.has_good_credit.question, 'changed');
  });

  it('reads the nulls Python writes for unset fields as absent', async () => {
    const srg = await loanPolicy();
    srg.predicates.has_good_credit.label = null;
    srg.outcomes.approved.doc = null;
    assert.equal('label' in loadSrg(srg).predicates.has_good_credit, false);
  });

  const invalid = {
    'an unknown field': srg => (srg.predicates.has_good_credit.colour = 'blue'),
    'a missing Root node': srg => delete srg.nodes.Root,
    'a key that differs from its ID': srg => (srg.predicates.has_good_credit.id = 'other'),
    'a reserved predicate ID': srg => {
      srg.predicates.A99 = { ...srg.predicates.has_good_credit, id: 'A99' };
    },
    'an edge to an unknown node': srg => {
      srg.edges.bad = { source: 'Root', target: 'SN_999', condition: true };
    },
    'an edge cycle': srg => {
      const [first] = Object.values(srg.edges);
      srg.edges.back = { source: first.target, target: 'Root', condition: true };
    },
    'an aggregator taking an outcome': srg => {
      Object.values(srg.aggregators)[0].argument_ids.push('approved');
    },
    'an unknown citation': srg => (srg.predicates.has_good_credit.citation_ids = ['nowhere']),
  };
  for (const [name, corrupt] of Object.entries(invalid)) {
    it(`rejects ${name}`, async () => {
      const srg = await loanPolicy();
      corrupt(srg);
      assert.throws(() => loadSrg(srg), SrgValidationError);
    });
  }

  it('rejects text that is not JSON', () => {
    assert.throws(() => loadSrg(LOAN_POLICY), SrgValidationError);
  });
});

describe('SrgBuilder', () => {
  const build = () => {
    const builder = new SrgBuilder();
    const adult = builder.addPredicate('Is the applicant an adult?');
    const income = builder.addPredicate('Does the applicant have income?', { id: 'has_income' });
    const both = builder.addAggregator({ type: 'AllStrategy' }, true, [adult, income]);
    const approved = builder.addOutcome('Approved');
    const node = builder.addNode(both);
    builder.addEdge('Root', node).addEdge(node, builder.addNode(approved));
    return { builder, adult, income, both, approved };
  };

  it('generates IDs and builds a valid graph', () => {
    const { builder, adult, income, both, approved } = build();
    assert.deepEqual([adult, income, both, approved], ['P1', 'has_income', 'A1', 'O1']);
    const srg = builder.build();
    assert.deepEqual(Object.keys(srg.nodes), ['Root', 'SN_1', 'SN_2']);
    assert.deepEqual(Object.keys(srg.edges), ['E_Root->SN_1', 'E_SN_1->SN_2']);
  });

  it('reuses an equal aggregator', () => {
    const { builder, adult, income, both } = build();
    assert.equal(builder.addAggregator({ type: 'AllStrategy' }, true, [adult, income]), both);
    assert.notEqual(builder.addAggregator({ type: 'AllStrategy' }, true, [income, adult]), both);
  });

  it('rejects clashing and reserved IDs', () => {
    const { builder, adult } = build();
    assert.throws(() => builder.addOutcome('Clash', { id: adult }), /already used by a predicate/);
    assert.throws(() => builder.addPredicate('Reserved', { id: 'SN_7' }), /reserved for graph IDs/);
    assert.throws(() => builder.addPredicate('Again', { id: adult }), /already exists/);
  });

  it('rejects edges it cannot place', () => {
    const { builder } = build();
    assert.throws(() => builder.addEdge('Root', 'SN_1'), /duplicate edge/);
    assert.throws(() => builder.addEdge('Root', 'SN_404'), /unknown target/);
    assert.throws(() => builder.addNode('nothing'), /unknown item ID/);
  });

  it('edits a copy of an existing graph', async () => {
    const srg = await loanPolicy();
    const builder = SrgBuilder.from(srg);
    builder.addPredicate('Is the property insured?');
    assert.equal(Object.keys(builder.build().predicates).length, 5);
    assert.equal(Object.keys(srg.predicates).length, 4);
  });
});

describe('evaluateStrategy', () => {
  it('decides as soon as unknown verdicts cannot change the result', () => {
    assert.equal(evaluateStrategy({ type: 'AllStrategy' }, [false, null]), false);
    assert.equal(evaluateStrategy({ type: 'AllStrategy' }, [true, null]), null);
    assert.equal(evaluateStrategy({ type: 'AtLeastStrategy', count: 1 }, [true, null]), true);
    assert.equal(evaluateStrategy({ type: 'AtMostStrategy', count: 1 }, [true, true, null]), false);
    assert.equal(evaluateStrategy({ type: 'AtMostStrategy', count: 1 }, [false, null]), true);
    assert.equal(evaluateStrategy({ type: 'ExactlyStrategy', count: 1 }, [true, false]), true);
    assert.equal(evaluateStrategy({ type: 'ExactlyStrategy', count: 2 }, [true, false, null]), null);
  });

  it('labels aggregators', () => {
    const label = (strategy, truth_value) => aggregatorLabel({ strategy, truth_value });
    assert.equal(label({ type: 'AllStrategy' }, true), 'AllTrue');
    assert.equal(label({ type: 'AtLeastStrategy', count: 2 }, false), 'AtLeast2False');
  });
});
