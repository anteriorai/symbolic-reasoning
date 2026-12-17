"""Differential tests for the Python and TypeScript runtimes.

Solve the same graphs with the same verdicts in both, round by round, and
compare every request, the answers, the outcomes and the reasoning trace.
"""

from __future__ import annotations

import json
import os
import random
import subprocess
from pathlib import Path
from typing import Any

import pytest

from symbolic_reasoning import (
    SRG,
    Answer,
    Coverage,
    SRGBuilder,
    SRGExecution,
    apply_answers,
    compile_srg_file,
    is_resolved,
    load_history_file,
    next_request,
    outcomes,
    reasoning_trace,
    snapshot,
)
from symbolic_reasoning.models import (
    AllStrategy,
    AtLeastStrategy,
    AtMostStrategy,
    ExactlyStrategy,
)

from .scenarios import make_complex_srg

ROOT = Path(__file__).parents[1]
TS_RUNNER = ROOT / "tests" / "runtime_parity" / "solve_ts.mjs"
POLICIES = sorted(
    [
        *(ROOT / "examples" / "data").glob("*/policy.srg"),
        *(ROOT / "tests" / "fixtures").glob("*.srg"),
    ]
)
HISTORIES = sorted((ROOT / "examples" / "data").glob("*/replay.json"))
FIXTURE_GRAPHS = [
    "simple_srg",
    "branching_srg",
    "medical_approval_srg",
    "all_strategy_srg",
    "atleast_2_of_3_srg",
    "atleast_3_of_3_srg",
    "none_of_srg",
    "negated_atleast_2_srg",
    "underwriting_policy",
]


@pytest.fixture(autouse=True)
def _require_parity_environment() -> None:
    if os.environ.get("SRG_PARITY") != "1":
        pytest.skip("set SRG_PARITY=1 after building the TypeScript packages")
    if not (ROOT / "packages" / "srg-runtime" / "dist" / "index.js").exists():
        pytest.fail("TypeScript runtime has not been built")


def _random_srg(rng: random.Random) -> SRG:
    """A graph mixing every strategy, negation, shared arguments and converging branches."""
    builder = SRGBuilder()
    builder.policy_context = "Random policy"
    symbols = [
        builder.add_predicate(f"Question {i}?") for i in range(rng.randint(2, 7))
    ]
    for _ in range(rng.randint(1, 5)):
        arguments = rng.sample(symbols, rng.randint(1, min(4, len(symbols))))
        count = rng.randint(1, len(arguments))
        strategy = rng.choice(
            [
                AllStrategy(),
                AtLeastStrategy(count=count),
                AtMostStrategy(count=count - 1),
                ExactlyStrategy(count=count - 1),
            ]
        )
        symbols.append(builder.add_aggregator(strategy, rng.random() < 0.7, arguments))
    nodes = ["Root"]
    for _ in range(rng.randint(1, 6)):
        node = builder.add_node(rng.choice(symbols))
        for parent in rng.sample(nodes, rng.randint(1, min(2, len(nodes)))):
            builder.add_edge(parent, node, condition=rng.random() < 0.7)
        nodes.append(node)
    for index in range(rng.randint(1, 3)):
        outcome = builder.add_node(builder.add_outcome(f"Outcome {index}"))
        builder.add_edge(rng.choice(nodes), outcome, condition=rng.random() < 0.7)
    return builder.build()


def _graphs(request: pytest.FixtureRequest) -> list[SRG]:
    rng = random.Random(20261204)
    return [
        *(compile_srg_file(path) for path in POLICIES),
        *(request.getfixturevalue(name) for name in FIXTURE_GRAPHS),
        make_complex_srg(),
        *(_random_srg(rng) for _ in range(150)),
    ]


def _cases(graphs: list[SRG]) -> list[dict[str, Any]]:
    rng = random.Random(4)
    return [
        {
            "srg": srg,
            "coverage": coverage,
            "verdicts": {p_id: rng.random() < 0.5 for p_id in srg.predicates},
            "first_only": first_only,
        }
        for srg in graphs
        for coverage in Coverage
        for first_only in (False, True)
        for _ in range(3)
    ]


def _python(case: dict[str, Any]) -> dict[str, Any]:
    srg, coverage, verdicts = case["srg"], case["coverage"], case["verdicts"]
    execution = SRGExecution(srg=srg)
    requests = []
    while (request := next_request(execution, coverage)) is not None:
        requests.append(request)
        asked = [r.predicate.id for r in request.predicate_requests]
        execution = apply_answers(
            execution,
            {
                p_id: Answer(is_met=verdicts[p_id], reasoning=f"answer {p_id}")
                for p_id in (asked[:1] if case["first_only"] else asked)
            },
        )
    return {
        "requests": requests,
        "unhydrated": next_request(
            execution, Coverage.REACHABLE, hydrate_context=False
        ),
        "answers": execution.answers,
        "resolved": is_resolved(execution),
        "outcomes": outcomes(execution),
        "trace": reasoning_trace(execution),
    }


def _replay(path: Path) -> list[dict[str, Any]]:
    history = load_history_file(path)
    replayed = []
    for step in range(len(history.batches)):
        execution = snapshot(history, step)
        replayed.append(
            {"resolved": is_resolved(execution), "request": next_request(execution)}
        )
    return replayed


def _plain(value: Any) -> Any:
    """JSON data with nulls in objects dropped, since Python dumps unset optional fields."""
    if hasattr(value, "model_dump"):
        value = value.model_dump(mode="json")
    if isinstance(value, dict):
        return {k: _plain(v) for k, v in value.items() if v is not None}
    if isinstance(value, list | tuple):
        return [_plain(v) for v in value]
    return value


def test_runtimes_agree(request: pytest.FixtureRequest) -> None:
    cases = _cases(_graphs(request))
    payload = {
        "cases": [
            {**case, "srg": case["srg"].model_dump(mode="json", exclude_none=True)}
            for case in cases
        ],
        "histories": [
            json.loads(path.read_text(encoding="utf-8")) for path in HISTORIES
        ],
    }
    completed = subprocess.run(
        ["node", str(TS_RUNNER)],
        input=json.dumps(payload),
        capture_output=True,
        check=False,
        cwd=ROOT,
        text=True,
        timeout=120,
    )
    assert completed.returncode == 0, completed.stderr
    typescript = json.loads(completed.stdout)

    for case, actual in zip(cases, typescript["cases"], strict=True):
        assert _plain(actual) == _plain(_python(case)), case["verdicts"]
    assert typescript["histories"] == _plain([_replay(path) for path in HISTORIES])
