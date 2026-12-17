from collections.abc import Callable, Iterator, Sequence
from dataclasses import dataclass

from symbolic_reasoning.gen.py.srg import (
    Aggregator,
    AllStrategy,
    AtLeastStrategy,
    AtMostStrategy,
    ExactlyStrategy,
    IfStrategy,
    Strategy,
)


def if_branch[T](condition: bool | None, arguments: Sequence[T]) -> T | None:
    """Return only the selected branch, leaving an unknown condition undecided."""
    if condition is None:
        return None
    return arguments[1] if condition else arguments[2]


type Evaluate = Callable[[str], bool | None]


@dataclass(frozen=True, slots=True)
class AggregatorFunction:
    """A counting aggregator: every argument, combined by its strategy."""

    aggregator: Aggregator

    def arguments(self, evaluate: Evaluate) -> Iterator[str]:
        yield from self.aggregator.argument_ids

    def verdict(self, evaluate: Evaluate) -> bool | None:
        values = [evaluate(argument) for argument in self.aggregator.argument_ids]
        if not self.aggregator.truth_value:
            values = [None if value is None else not value for value in values]
        return evaluate_strategy(self.aggregator.strategy, values)


@dataclass(frozen=True, slots=True)
class IfFunction:
    """An if: its condition, then only the branch the condition selects."""

    aggregator: Aggregator

    def arguments(self, evaluate: Evaluate) -> Iterator[str]:
        yield self.aggregator.argument_ids[0]
        if branch := self.branch(evaluate):
            yield branch

    def verdict(self, evaluate: Evaluate) -> bool | None:
        branch = self.branch(evaluate)
        return evaluate(branch) if branch else None

    def branch(self, evaluate: Evaluate) -> str | None:
        arguments = self.aggregator.argument_ids
        return if_branch(evaluate(arguments[0]), arguments)


Function = AggregatorFunction | IfFunction
"""An aggregator as the solver sees it: which arguments to follow, and its verdict.

``arguments`` is lazy, so a later argument is chosen only once the solver has
finished with the earlier ones.
"""


def as_function(aggregator: Aggregator) -> Function:
    if isinstance(aggregator.strategy.root, IfStrategy):
        return IfFunction(aggregator)
    return AggregatorFunction(aggregator)


def evaluate_strategy(
    strategy: Strategy, evaluations: list[bool | None]
) -> bool | None:
    """
    Evaluate a strategy against a list of boolean evaluations that may include None.

    When all values are known this returns a definitive bool. When some values
    are None it returns a bool if the result can be determined by short-circuit
    logic (e.g. any False in an AllStrategy means the result is False),
    otherwise None.

    Args:
        strategy: The aggregation strategy to execute
        evaluations: List of boolean or None values to aggregate

    Returns:
        True/False if the result is determined, None if more data is needed

    Raises:
        ValueError: If a conditional has the wrong number of evaluations
        TypeError: If strategy type is unknown
    """
    root = strategy.root
    if isinstance(root, IfStrategy):
        if len(evaluations) != 3:
            raise ValueError(
                f"IfStrategy expects 3 evaluations, got {len(evaluations)}"
            )
        return if_branch(evaluations[0], evaluations)

    true_count = evaluations.count(True)
    none_count = evaluations.count(None)

    if isinstance(root, AllStrategy):
        if any(e is False for e in evaluations):
            return False
        return None if none_count > 0 else True

    elif isinstance(root, AtLeastStrategy):
        if true_count >= root.count:
            return True
        if true_count + none_count < root.count:
            return False
        return None if none_count > 0 else true_count >= root.count

    elif isinstance(root, AtMostStrategy):
        if true_count > root.count:
            return False
        if true_count + none_count <= root.count:
            return True
        return None if none_count > 0 else true_count <= root.count

    elif isinstance(root, ExactlyStrategy):
        if true_count > root.count:
            return False
        if true_count + none_count < root.count:
            return False
        return None if none_count > 0 else true_count == root.count

    else:
        raise TypeError(f"Unknown strategy type: {type(root)}")


def get_aggregator_label(aggregator: Aggregator) -> str:
    """
    Get a human-readable label for an aggregator based on its strategy and truth value.

    Args:
        aggregator: The aggregator to generate a label for

    Returns:
        String label like "AllTrue", "AtLeast2False", etc.

    Raises:
        TypeError: If strategy type is unknown
    """
    truth_suffix = "True" if aggregator.truth_value else "False"
    strategy = aggregator.strategy.root
    if isinstance(strategy, IfStrategy):
        return "If"
    if isinstance(strategy, AllStrategy):
        return f"All{truth_suffix}"
    elif isinstance(strategy, AtLeastStrategy):
        return f"AtLeast{strategy.count}{truth_suffix}"
    elif isinstance(strategy, AtMostStrategy):
        return f"AtMost{strategy.count}{truth_suffix}"
    elif isinstance(strategy, ExactlyStrategy):
        return f"Exactly{strategy.count}{truth_suffix}"
    else:
        raise TypeError(f"Unknown strategy type: {type(strategy)}")
