"""Behavioural tests for conditional if(condition, then, else) expressions."""

from __future__ import annotations

from collections.abc import Mapping
from itertools import product
from pathlib import Path

import pytest

from symbolic_reasoning import (
    SRG,
    Answer,
    Coverage,
    ExecutionHistory,
    ExecutionRecorder,
    OracleRequest,
    SRGExecution,
    apply_answers,
    asolve,
    compile_srg_file,
    compile_srg_string,
    is_resolved,
    next_request,
    outcomes,
    reasoning_trace,
)
from symbolic_reasoning.models import get_aggregator_label
from symbolic_reasoning.viewer import _history_data, save_history_html

pytestmark = pytest.mark.unit


def _solve_sync(
    srg: SRG, truth: Mapping[str, bool], coverage: Coverage
) -> tuple[SRGExecution, list[list[str]]]:
    """Drive the stateless solver round-by-round using a fixed truth assignment."""
    execution = SRGExecution(srg=srg)
    rounds: list[list[str]] = []
    while (request := next_request(execution, coverage)) is not None:
        batch = [item.predicate.id for item in request.predicate_requests]
        rounds.append(batch)
        execution = apply_answers(
            execution,
            {
                pid: Answer(is_met=truth[pid], reasoning=f"{pid}={truth[pid]}")
                for pid in batch
            },
        )
    return execution, rounds


@pytest.mark.parametrize("coverage", list(Coverage))
@pytest.mark.parametrize(("c", "t", "e"), list(product([False, True], repeat=3)))
def test_if_asks_condition_then_only_selected_branch(
    c: bool, t: bool, e: bool, coverage: Coverage
) -> None:
    srg = compile_srg_string("""
predicate c: "Condition?"
predicate t: "Then?"
predicate e: "Else?"
outcome yes: "Yes"
outcome no: "No"
define check: if(c, t, e)
path approve: check => yes
path deny: not(check) => no
""")
    execution, rounds = _solve_sync(srg, {"c": c, "t": t, "e": e}, coverage)

    assert rounds == [["c"], ["t" if c else "e"]]
    assert ("t" if not c else "e") not in execution.answers
    expected_outcome = "yes" if (t if c else e) else "no"
    assert [o.id for o in outcomes(execution)] == [expected_outcome]


@pytest.mark.parametrize("coverage", list(Coverage))
@pytest.mark.parametrize(
    ("expr", "c", "p", "expected_asked", "expected_result"),
    [
        ("if(c, p, true)", False, False, ["c"], True),
        ("if(c, p, true)", True, False, ["c", "p"], False),
        ("if(c, p, true)", True, True, ["c", "p"], True),
        ("if(c, p, false)", False, True, ["c"], False),
        ("if(c, p, false)", True, True, ["c", "p"], True),
        ("if(c, true, p)", True, False, ["c"], True),
        ("if(c, true, p)", False, False, ["c", "p"], False),
        ("if(c, false, p)", True, True, ["c"], False),
        ("if(c, false, p)", False, True, ["c", "p"], True),
    ],
)
def test_if_with_boolean_constant_branches_skips_untaken_symbol(
    coverage: Coverage,
    expr: str,
    c: bool,
    p: bool,
    expected_asked: list[str],
    expected_result: bool,
) -> None:
    srg = compile_srg_string(f"""
predicate c: "Condition?"
predicate p: "Dependent question?"
outcome yes: "Yes"
outcome no: "No"
define check: {expr}
path approve: check => yes
path deny: not(check) => no
""")
    execution, rounds = _solve_sync(srg, {"c": c, "p": p}, coverage)

    assert [pid for batch in rounds for pid in batch] == expected_asked
    assert [o.id for o in outcomes(execution)] == ["yes" if expected_result else "no"]


def test_conditional_requirements_fixture_exhaustive_equivalence_and_skipping() -> None:
    fixture = Path(__file__).parent / "fixtures" / "conditional-requirements.srg"
    new_srg = compile_srg_file(fixture)
    old_srg = compile_srg_string("""
predicate first_check: "Does the first check hold?"
predicate second_check: "Does the second check hold?"
predicate first_trigger: "Does the first trigger hold?"
predicate second_trigger: "Does the second trigger hold?"
predicate follow_up: "Does the follow-up hold?"
predicate selector: "Does the selector hold?"
predicate when_selected: "Does the check for the selected case hold?"
predicate when_not_selected: "Does the check for the other case hold?"

define independent_checks: all(first_check, second_check)
define condition: any(first_trigger, second_trigger)
define guarded_follow_up: any(not(condition), all(condition, follow_up))
define selected_check: any(
  all(selector, when_selected),
  all(not(selector), when_not_selected)
)
define all_checks: all(independent_checks, guarded_follow_up, selected_check)

outcome approved: "Approved"
outcome denied: "Denied"

path approve: all_checks => approved
path deny: not(all_checks) => denied
""")

    predicate_ids = list(new_srg.predicates)
    skipped_follow_up_count = 0

    for values in product([False, True], repeat=len(predicate_ids)):
        truth = dict(zip(predicate_ids, values, strict=True))
        minimal, _ = _solve_sync(new_srg, truth, Coverage.MINIMAL)
        reachable, _ = _solve_sync(new_srg, truth, Coverage.REACHABLE)
        old_reachable, _ = _solve_sync(old_srg, truth, Coverage.REACHABLE)

        expected = [o.id for o in outcomes(old_reachable)]
        assert [o.id for o in outcomes(minimal)] == expected
        assert [o.id for o in outcomes(reachable)] == expected
        assert set(minimal.answers) <= set(reachable.answers)

        # Independent criteria stay answered under REACHABLE even when one fails.
        assert {
            "first_check",
            "second_check",
            "first_trigger",
            "second_trigger",
            "selector",
        } <= set(reachable.answers)

        condition = truth["first_trigger"] or truth["second_trigger"]
        assert ("follow_up" in reachable.answers) is condition
        if not condition:
            skipped_follow_up_count += 1
            assert "follow_up" in old_reachable.answers

        assert ("when_selected" in reachable.answers) is truth["selector"]
        assert ("when_not_selected" in reachable.answers) is (not truth["selector"])

    # condition is False in 1/4 of the 256 combinations.
    assert skipped_follow_up_count == 64


@pytest.mark.asyncio
async def test_minimal_short_circuits_condition_while_reachable_drains_condition() -> (
    None
):
    srg = compile_srg_string("""
predicate first_trigger: "First trigger?"
predicate second_trigger: "Second trigger?"
predicate follow_up: "Follow-up?"
outcome approved: "Approved"
define condition: any(first_trigger, second_trigger)
path approve: if(condition, follow_up, true) => approved
""")
    truth = {"first_trigger": True, "second_trigger": False, "follow_up": True}

    async def oracle(request: OracleRequest) -> dict[str, Answer]:
        return {
            r.predicate.id: Answer(is_met=truth[r.predicate.id], reasoning="fact")
            for r in request.predicate_requests
        }

    minimal = await asolve(srg, oracle, coverage=Coverage.MINIMAL)
    reachable = await asolve(srg, oracle, coverage=Coverage.REACHABLE)

    assert set(minimal.answers) == {"first_trigger", "follow_up"}
    assert set(reachable.answers) == {"first_trigger", "second_trigger", "follow_up"}


def test_context_includes_condition_and_excludes_untaken_branch() -> None:
    srg = compile_srg_string("""
predicate condition: "Condition?"
predicate follow_up: "Follow-up?"
predicate independent_tail: "Independent check?"
outcome approved: "Approved"
outcome other: "Other"
path main: all(if(condition, follow_up, true), independent_tail) => approved
path separate: follow_up => other
""")
    # Case 1: condition is True -> follow_up receives condition in its context.
    execution = apply_answers(
        SRGExecution(srg=srg),
        {"condition": Answer(is_met=True, reasoning="Holds")},
    )
    request = next_request(execution, Coverage.REACHABLE)
    assert request is not None
    by_id = {r.predicate.id: r for r in request.predicate_requests}
    assert "follow_up" in by_id
    assert [s.predicate_id for s in by_id["follow_up"].contextual_predicates] == [
        "condition"
    ]

    # Case 2: condition is False while follow_up is answered for the separate path.
    # The main path's context and trace must exclude the untaken then-branch.
    execution_false = apply_answers(
        SRGExecution(srg=srg),
        {
            "condition": Answer(is_met=False, reasoning="Does not hold"),
            "follow_up": Answer(
                is_met=False, reasoning="Answered for the separate path"
            ),
        },
    )
    request_tail = next_request(execution_false, Coverage.REACHABLE)
    assert request_tail is not None
    tail_req = next(
        r
        for r in request_tail.predicate_requests
        if r.predicate.id == "independent_tail"
    )
    assert [s.predicate_id for s in tail_req.contextual_predicates] == ["condition"]

    resolved = apply_answers(
        execution_false,
        {"independent_tail": Answer(is_met=True, reasoning="Met")},
    )
    assert is_resolved(resolved)
    [approved_path] = [
        p for p in reasoning_trace(resolved).outcome_paths if p.outcome_id == "approved"
    ]
    assert [s.predicate_id for s in approved_path.steps] == [
        "condition",
        "independent_tail",
    ]


def test_backfilling_untaken_branch_preserves_resolution_and_outcomes() -> None:
    srg = compile_srg_string("""
predicate c: "Condition?"
predicate t: "Then?"
predicate e: "Else?"
outcome yes: "Yes"
path p: if(c, t, e) => yes
""")
    resolved = apply_answers(
        SRGExecution(srg=srg),
        {
            "c": Answer(is_met=False, reasoning="False"),
            "e": Answer(is_met=True, reasoning="True"),
        },
    )
    assert is_resolved(resolved)
    assert [o.id for o in outcomes(resolved)] == ["yes"]

    for value in (False, True):
        backfilled = apply_answers(
            resolved, {"t": Answer(is_met=value, reasoning="Backfill")}
        )
        assert is_resolved(backfilled)
        assert [o.id for o in outcomes(backfilled)] == ["yes"]
        [path] = reasoning_trace(backfilled).outcome_paths
        assert [s.predicate_id for s in path.steps] == ["c", "e"]


@pytest.mark.parametrize("coverage", list(Coverage))
@pytest.mark.parametrize(("a", "b", "c"), list(product([False, True], repeat=3)))
def test_nested_if_in_condition_and_branches(
    a: bool, b: bool, c: bool, coverage: Coverage
) -> None:
    srg = compile_srg_string("""
predicate a: "A?"
predicate b: "B?"
predicate c: "C?"
outcome yes: "Yes"
outcome no: "No"
define cond_nested: if(if(a, b, false), c, true)
path p_yes: cond_nested => yes
path p_no: not(cond_nested) => no
""")
    execution, rounds = _solve_sync(srg, {"a": a, "b": b, "c": c}, coverage)

    expected_order = ["a"] + (["b"] if a else []) + (["c"] if (a and b) else [])
    assert [pid for batch in rounds for pid in batch] == expected_order
    expected_result = c if (a and b) else True
    assert [o.id for o in outcomes(execution)] == ["yes" if expected_result else "no"]


def test_if_equality_hash_and_label_respect_argument_order() -> None:
    first = compile_srg_string("""
predicate a: "A?"
predicate b: "B?"
predicate c: "C?"
outcome y: "Y"
path p: if(a, b, c) => y
""")
    reordered = compile_srg_string("""
predicate a: "A?"
predicate b: "B?"
predicate c: "C?"
outcome y: "Y"
path p: if(b, a, c) => y
""")
    same = compile_srg_string("""
predicate a: "A?"
predicate b: "B?"
predicate c: "C?"
outcome y: "Y"
path p: if(a, b, c) => y
""")

    assert first == same
    assert hash(first) == hash(same)
    assert first != reordered
    assert get_aggregator_label(next(iter(first.aggregators.values()))) == "If"


def test_viewer_projects_and_exports_if_expression_history(tmp_path: Path) -> None:
    srg = compile_srg_string("""
predicate condition: "Condition?"
predicate follow_up: "Follow-up?"
outcome approved: "Approved"
define guarded_follow_up: if(condition, follow_up, true)
path approve: guarded_follow_up => approved
""")
    recorder = ExecutionRecorder(ExecutionHistory.from_execution(SRGExecution(srg=srg)))
    recorder.record({"condition": Answer(is_met=False, reasoning="Does not hold")})
    history = recorder.export_history()

    data = _history_data(history)
    agg_id = next(iter(srg.aggregators))
    assert data["frames"][0]["verdicts"][agg_id] is None
    assert data["frames"][1]["verdicts"][agg_id] is True
    assert data["frames"][1]["resolved"] is True

    output = tmp_path / "if-replay.html"
    save_history_html(history, output)
    html = output.read_text(encoding="utf-8")
    assert '"IfStrategy"' in html
    assert '"else_value": true' in html
