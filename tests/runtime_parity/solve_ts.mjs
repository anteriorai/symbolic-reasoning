// Solve each case with the TypeScript runtime and print what it asked and decided.
import {
  applyAnswers,
  createExecution,
  isResolved,
  loadHistory,
  nextRequest,
  outcomes,
  reasoningTrace,
  snapshot,
} from '../../packages/srg-runtime/dist/index.js';

let input = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) input += chunk;
const { cases, histories } = JSON.parse(input);

function solveCase({ srg, coverage, verdicts, first_only }) {
  let execution = createExecution(srg);
  const requests = [];
  for (let request = nextRequest(execution, { coverage }); request; request = nextRequest(execution, { coverage })) {
    requests.push(request);
    const asked = request.predicate_requests.map(({ predicate }) => predicate.id);
    execution = applyAnswers(
      execution,
      Object.fromEntries(
        (first_only ? asked.slice(0, 1) : asked).map(id => [id, { is_met: verdicts[id], reasoning: `answer ${id}` }]),
      ),
    );
  }
  return {
    requests,
    unhydrated: nextRequest(createExecution(srg, execution.answers), { coverage: 'reachable', hydrateContext: false }),
    answers: execution.answers,
    resolved: isResolved(execution),
    outcomes: outcomes(execution),
    trace: reasoningTrace(execution),
  };
}

function replay(history) {
  const loaded = loadHistory(history);
  return loaded.batches.map((_, step) => {
    const execution = snapshot(loaded, step);
    return { resolved: isResolved(execution), request: nextRequest(execution) };
  });
}

process.stdout.write(JSON.stringify({ cases: cases.map(solveCase), histories: histories.map(replay) }));
