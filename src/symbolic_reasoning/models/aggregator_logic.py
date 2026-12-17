from collections.abc import Callable, Iterator

from symbolic_reasoning.gen.py.srg import (
    Aggregator,
    AllStrategy,
    AtLeastStrategy,
    AtMostStrategy,
    ExactlyStrategy,
    IfStrategy,
    Strategy,
)

type Evaluate = Callable[[str], bool | None]


def _branch_index(condition: bool | None) -> int | None:
    if condition is None:
        return None
    return 1 if condition else 2


def live_arguments(
    aggregator: Aggregator, evaluate: Evaluate
) -> Iterator[tuple[int, str]]:
    """Yield each active argument with its original position in the strategy."""
    arguments = aggregator.argument_ids
    if not isinstance(aggregator.strategy.root, IfStrategy):
        yield from enumerate(arguments)
        return

    yield 0, arguments[0]
    branch = _branch_index(evaluate(arguments[0]))
    if branch is not None:
        yield branch, arguments[branch]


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
        branch = _branch_index(evaluations[0])
        return evaluations[branch] if branch is not None else None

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
