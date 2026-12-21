import sys
from itertools import product
from pathlib import Path

import pytest

from symbolic_reasoning import (
    SRG,
    Answer,
    Coverage,
    SRGBuilder,
    SRGExecution,
    apply_answers,
    compile_srg_file,
    compile_srg_string,
    next_request,
    outcomes,
    reasoning_trace,
)
from symbolic_reasoning.models import (
    AllStrategy,
    IfStrategy,
    Strategy,
    evaluate_strategy,
    get_aggregator_label,
)

pytestmark = pytest.mark.unit


def graph(expr: str) -> SRG:
    return compile_srg_string(f"""
predicate c: "Condition?"
predicate t: "First check?"
predicate e: "Second check?"
predicate q: "Final check?"
outcome yes: "Yes"
outcome no: "No"
path pass: {expr} => yes
path fail: {expr} !=> no
""")


def answer(value: bool) -> Answer:
    return Answer(is_met=value, reasoning="Given")


def solve(srg: SRG, facts: dict[str, bool], coverage: Coverage) -> SRGExecution:
    execution = SRGExecution(srg=srg)
    while request := next_request(execution, coverage):
        (question,) = request.predicate_requests
        key = question.predicate.id
        execution = apply_answers(execution, {key: answer(facts[key])})
    return execution


@pytest.mark.parametrize("condition", [True, False])
def test_skips_deep_branch_without_evaluating_it(condition: bool) -> None:
    builder = SRGBuilder()
    collect = builder.add_predicate("Will the customer collect the order?")
    ready = builder.add_predicate("Is the order ready?")
    skipped = builder.add_predicate("Is another check needed?")
    for _ in range(sys.getrecursionlimit()):
        skipped = builder.add_aggregator(AllStrategy(), True, [skipped])

    branches = [ready, skipped] if condition else [skipped, ready]
    choice = builder.add_aggregator(IfStrategy(), True, [collect, *branches])
    node = builder.add_node(choice)
    release = builder.add_outcome("Release the order")
    builder.add_edge("Root", node)
    builder.add_edge(node, builder.add_node(release))
    execution = SRGExecution(
        srg=builder.build(), answers={collect: answer(condition), ready: answer(True)}
    )
    assert [result.id for result in outcomes(execution)] == [release]


@pytest.mark.parametrize("coverage", list(Coverage))
@pytest.mark.parametrize(("condition", "selected"), [(True, "t"), (False, "e")])
def test_if_waits_for_condition_even_when_branches_agree(
    coverage: Coverage, condition: bool, selected: str
) -> None:
    execution = SRGExecution(
        srg=graph("if(c, t, e)"), answers={"t": answer(True), "e": answer(True)}
    )
    request = next_request(execution, coverage)
    assert request is not None
    assert ([p.predicate.id for p in request.predicate_requests], request.answers) == (
        ["c"],
        {},
    )

    solved = apply_answers(execution, {"c": answer(condition)})
    (path,) = reasoning_trace(solved).outcome_paths
    assert [step.predicate_id for step in path.steps] == ["c", selected]


@pytest.mark.parametrize("coverage", list(Coverage))
@pytest.mark.parametrize(
    ("expr", "evidence"),
    [
        ("all(if(c, t, true), q)", ["c"]),
        ("all(if(c, t, true), t, q)", ["c", "t"]),
        ("all(if(c, t, e), q)", ["c", "e"]),
    ],
)
def test_skip_only_the_unselected_occurrence(
    coverage: Coverage, expr: str, evidence: list[str]
) -> None:
    execution = SRGExecution(
        srg=graph(expr),
        answers={"c": answer(False), "t": answer(True), "e": answer(True)},
    )
    request = next_request(execution, coverage)
    assert request is not None
    (question,) = request.predicate_requests
    assert (
        question.predicate.id,
        [p.predicate_id for p in question.contextual_predicates],
    ) == ("q", evidence)
    trace = reasoning_trace(apply_answers(execution, {"q": answer(True)}))
    (outcome,) = trace.outcome_paths
    (explored,) = trace.all_paths
    assert [step.predicate_id for step in outcome.steps] == [*evidence, "q"]
    assert explored.steps == outcome.steps


@pytest.mark.parametrize("coverage", list(Coverage))
def test_inactive_predicate_still_asked_when_required_elsewhere(
    coverage: Coverage,
) -> None:
    execution = SRGExecution(
        srg=graph("all(if(c, t, true), t)"), answers={"c": answer(False)}
    )
    request = next_request(execution, coverage)
    assert request is not None
    assert [p.predicate.id for p in request.predicate_requests] == ["t"]


@pytest.mark.parametrize("coverage", list(Coverage))
def test_nested_condition_and_branches(coverage: Coverage) -> None:
    srg = graph("if(if(c, t, false), e, true)")
    for c, t, e in product((False, True), repeat=3):
        facts = {"c": c, "t": t, "e": e}
        execution = solve(srg, facts, coverage)
        (path,) = reasoning_trace(execution).outcome_paths
        order = ["c"]
        if c:
            order.append("t")
            if t:
                order.append("e")
        assert (list(execution.answers), path.outcome_id) == (
            order,
            "no" if c and t and not e else "yes",
        )


@pytest.mark.parametrize("coverage", list(Coverage))
def test_every_assignment_of_independent_and_conditional_checks(
    coverage: Coverage,
) -> None:
    fixture = Path(__file__).parent / "fixtures" / "conditional-requirements.srg"
    srg = compile_srg_file(fixture)
    for bits in product((False, True), repeat=len(srg.predicates)):
        facts = dict(zip(srg.predicates, bits, strict=True))
        execution = solve(srg, facts, coverage)
        triggered = facts["fragile"] or facts["oversized"]
        selected = "pickup_ready" if facts["collect"] else "courier_ready"
        expected = (
            facts["paid"]
            and facts["stocked"]
            and (not triggered or facts["packed"])
            and facts[selected]
        )
        (path,) = reasoning_trace(execution).outcome_paths
        assert path.outcome_id == ("release" if expected else "hold")
        active = {"paid", "stocked", "fragile", "oversized", "collect", selected}
        if triggered:
            active.add("packed")
        if coverage == Coverage.REACHABLE:
            assert set(execution.answers) == active
        else:
            assert set(execution.answers) <= active


@pytest.mark.parametrize(
    ("left", "right"),
    [("if(c, t, e)", "if(c, e, t)"), ("all(t, e)", "all(e, t)")],
)
def test_argument_order_is_part_of_graph_identity(left: str, right: str) -> None:
    first, second = graph(left), graph(right)
    assert (first == second, len({first, second})) == (False, 2)


def test_builder_labels_a_conditional_without_a_verdict() -> None:
    builder = SRGBuilder()
    condition = builder.add_predicate("Is collection required?")
    ready = builder.add_predicate("Is collection ready?")
    choice = builder.add_aggregator(IfStrategy(), True, [condition, ready, "@true"])
    assert get_aggregator_label(builder.build().aggregators[choice]) == "If"


def test_public_strategy_needs_full_argument_list() -> None:
    with pytest.raises(ValueError, match="expects 3"):
        evaluate_strategy(Strategy(root=IfStrategy()), [False, True])


@pytest.mark.parametrize(
    ("values", "expected"),
    [
        ([None, True, True], None),
        ([False, True, False], False),
        ([False, None, True], True),
        ([True, None, True], None),
    ],
)
def test_public_strategy(values: list[bool | None], expected: bool | None) -> None:
    assert evaluate_strategy(Strategy(root=IfStrategy()), values) is expected


@pytest.mark.parametrize("condition, selected", [("true", "t"), ("false", "e")])
@pytest.mark.parametrize("coverage", list(Coverage))
def test_constant_condition_selects_without_a_question(
    condition: str, selected: str, coverage: Coverage
) -> None:
    execution = solve(graph(f"if({condition}, t, e)"), {selected: True}, coverage)
    assert list(execution.answers) == [selected]


def test_every_operand_respects_declared_names() -> None:
    srg = compile_srg_string("""
predicate true: "Ready?"
outcome yes: "Ready"
path pass: if(true, true, false) => yes
""")
    (choice,) = srg.aggregators.values()
    assert list(choice.argument_ids) == ["true", "true", "@false"]
