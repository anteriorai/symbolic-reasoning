import type { Aggregator, Strategy } from '@anteriorai/srg-types';

/** A verdict, or `null` while it still depends on unanswered predicates. */
export type Verdict = boolean | null;

/**
 * Combine argument verdicts under a strategy, short-circuiting where it can.
 *
 * Returns a boolean as soon as the unknown verdicts cannot change the result,
 * otherwise `null`.
 */
export function evaluateStrategy(strategy: Strategy, verdicts: readonly Verdict[]): Verdict {
  const met = verdicts.filter(v => v === true).length;
  const unknown = verdicts.filter(v => v === null).length;
  switch (strategy.type) {
    case 'AllStrategy':
      if (verdicts.includes(false)) return false;
      return unknown > 0 ? null : true;
    case 'AtLeastStrategy':
      if (met >= strategy.count) return true;
      if (met + unknown < strategy.count) return false;
      return null;
    case 'AtMostStrategy':
      if (met > strategy.count) return false;
      if (met + unknown <= strategy.count) return true;
      return null;
    case 'ExactlyStrategy':
      if (met > strategy.count || met + unknown < strategy.count) return false;
      return unknown > 0 ? null : met === strategy.count;
  }
}

/** A short label for an aggregator, such as `AllTrue` or `AtLeast2False`. */
export function aggregatorLabel(aggregator: Aggregator): string {
  const { strategy, truth_value } = aggregator;
  const name = strategy.type.replace(/Strategy$/, '');
  const count = strategy.type === 'AllStrategy' ? '' : strategy.count;
  return `${name}${count}${truth_value ? 'True' : 'False'}`;
}
