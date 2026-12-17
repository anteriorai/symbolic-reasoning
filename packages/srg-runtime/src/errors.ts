import type { core } from 'zod';

/** The graph has invalid fields or an invalid structure. */
export class SrgValidationError extends Error {
  override name = 'SrgValidationError';
}

/** An answer batch was rejected; the execution is unchanged. */
export class InvalidAnswerError extends Error {
  override name = 'InvalidAnswerError';
}

/** An execution was interpreted before it finished solving. */
export class ExecutionNotResolvedError extends Error {
  override name = 'ExecutionNotResolvedError';
}

/** Where and how validation failed, without the rejected values. */
export function validationProblems(issues: readonly core.$ZodIssue[]): string {
  return issues.map(issue => `${issue.path.join('.')}: ${issue.code}`).join('; ');
}
