from collections.abc import Sequence

from symbolic_reasoning.gen.py.srg import (
    Aggregator,
    AllStrategy,
    AtLeastStrategy,
    AtMostStrategy,
    ExactlyStrategy,
    IfStrategy,
    Strategy,
)


def expected_if_arg_count(strategy: IfStrategy) -> int:
    """Return how many symbol arguments an IfStrategy expects."""
    return 1 + (strategy.then_value is None) + (strategy.else_value is None)


def if_branches(
    strategy: IfStrategy, argument_ids: Sequence[str]
) -> tuple[str, str | bool, str | bool]:
    """Unpack ``(condition_id, then_branch, else_branch)`` for a validated IfStrategy."""
    index = 1
    if strategy.then_value is not None:
        then_branch: str | bool = strategy.then_value
    else:
        then_branch = argument_ids[index]
        index += 1
    if strategy.else_value is not None:
        else_branch: str | bool = strategy.else_value
    else:
        else_branch = argument_ids[index]
    return argument_ids[0], then_branch, else_branch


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
        TypeError: If strategy type is unknown
    """
    root = strategy.root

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

    elif isinstance(root, IfStrategy):
        expected = expected_if_arg_count(root)
        if len(evaluations) != expected:
            raise ValueError(
                f"IfStrategy expects {expected} evaluation(s), got {len(evaluations)}"
            )
        condition = evaluations[0]
        if condition is None:
            return None
        if condition:
            return root.then_value if root.then_value is not None else evaluations[1]
        if root.else_value is not None:
            return root.else_value
        return evaluations[1 if root.then_value is not None else 2]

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
    if isinstance(strategy, AllStrategy):
        return f"All{truth_suffix}"
    elif isinstance(strategy, AtLeastStrategy):
        return f"AtLeast{strategy.count}{truth_suffix}"
    elif isinstance(strategy, AtMostStrategy):
        return f"AtMost{strategy.count}{truth_suffix}"
    elif isinstance(strategy, ExactlyStrategy):
        return f"Exactly{strategy.count}{truth_suffix}"
    elif isinstance(strategy, IfStrategy):
        return "If"
    else:
        raise TypeError(f"Unknown strategy type: {type(strategy)}")
