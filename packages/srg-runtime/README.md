# @anteriorai/srg-runtime

Solves Symbolic Reasoning Graphs in the browser or Node.js: it decides which questions to ask, combines the answers, and explains the outcome with a reasoning trace. It is the TypeScript counterpart of the Python `symbolic_reasoning` runtime, and reads and writes the same JSON.

## Installation

```bash
npm install @anteriorai/srg-runtime @anteriorai/srg-compiler
```

## Quick start

Compile a policy with `@anteriorai/srg-compiler`, then solve it with an oracle: a function, sync or async, that answers each round of questions.

```typescript
import { compile } from '@anteriorai/srg-compiler';
import { outcomes, reasoningTrace, solve, type Oracle } from '@anteriorai/srg-runtime';

const srg = await compile(`
predicate has_good_credit:  "Does the applicant have a credit score of 700 or above?"
predicate has_down_payment: "Has the applicant provided at least 20% down payment?"
outcome approved: "Loan Approved"
outcome review:   "Sent to Manual Review"
path approve: all(has_good_credit, has_down_payment) => approved
path refer:   all(has_good_credit, not(has_down_payment)) => review
`);

const oracle: Oracle = async request =>
  Object.fromEntries(
    request.predicate_requests.map(({ predicate }) => [
      predicate.id,
      { is_met: window.confirm(predicate.question), reasoning: 'Answered by the user' },
    ]),
  );

const execution = await solve(srg, oracle);
for (const path of reasoningTrace(execution).outcome_paths) {
  console.log(srg.outcomes[path.outcome_id]?.description);
  for (const step of path.steps) {
    console.log(step.is_met ? 'YES' : 'NO ', srg.predicates[step.predicate_id]?.question);
  }
}
console.log(outcomes(execution));
```

`solve(srg, oracle, { coverage: 'reachable' })` also answers every requirement on the branches the case reaches, so the record shows each unmet one; the default, `minimal`, stops at each short-circuit.

## Step by step

When your code, not an oracle callback, should drive the solve (a form, a queue, a human reviewer), ask for one round at a time. Executions are plain, immutable JSON.

```typescript
import { applyAnswers, createExecution, isResolved, loadExecution, nextRequest } from '@anteriorai/srg-runtime';

let execution = createExecution(srg);
const request = nextRequest(execution); // null once nothing is left to ask
execution = applyAnswers(execution, { has_good_credit: { is_met: true, reasoning: 'Score is 720' } });

localStorage.setItem('execution', JSON.stringify(execution));
const saved = localStorage.getItem('execution');
if (saved !== null) execution = loadExecution(saved);
isResolved(execution);
```

Each `PredicateRequest` lists `contextual_predicates`, the answers already given on the way to it.

## Graphs

- `loadSrg(data)` validates graph data, an object or JSON text, against the SRG schema and checks its structure. It accepts graphs saved by the Python runtime.
- `validateSrg(srg)` checks only the structure.
- `SrgBuilder` builds a graph in code; `SrgBuilder.from(srg)` edits a copy of one.

Invalid graphs throw `SrgValidationError`; invalid answers throw `InvalidAnswerError`, which never quotes the submitted values; interpreting an unfinished execution throws `ExecutionNotResolvedError`.

## Recording and replay

```typescript
import { ExecutionRecorder, historyFromExecution, loadHistory, snapshot } from '@anteriorai/srg-runtime';

const recorder = new ExecutionRecorder(historyFromExecution(execution), {
  persist: history => saveSomewhere(JSON.stringify(history)), // after every batch
});
await recorder.record({ has_down_payment: { is_met: false, reasoning: 'Put down 10%' } });

const history = loadHistory(savedJson); // also reads Python history files
const firstStep = snapshot(history, 1);
```

## Agent tools

`TOOLS` exposes the same four tools as the Python runtime (`get_predicate_requests`, `submit_answers`, `get_reasoning_trace`, `get_predicates`), each with a name, description, hints and JSON input and output schemas, for any agent framework. Your host keeps executions in an `ExecutionStore` and passes it with the agent's arguments:

```typescript
import { INSTRUCTIONS, TOOLS, ToolError } from '@anteriorai/srg-runtime';

const tool = TOOLS.find(t => t.name === toolCall.name);
try {
  const result = await tool?.call(store, toolCall.arguments);
} catch (error) {
  if (error instanceof ToolError) {
    // Return error.message to the agent so it can correct the call.
  }
}
```

## Runtime support

The package uses no Node.js APIs. It runs in current browsers, workers, Deno, Bun and Node.js 22 or later.
