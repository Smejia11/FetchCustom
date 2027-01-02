import type { StandardSchemaIssue } from './StandardSchema.js';

const MAX_ISSUES_IN_MESSAGE = 5;

function describeIssue({ path, message }: StandardSchemaIssue): string {
  const keys = (path ?? []).map((part) =>
    String(typeof part === 'object' ? part.key : part),
  );
  return keys.length > 0 ? `${keys.join('.')}: ${message}` : message;
}

/** The body of a response does not match the schema given to `toJson`. */
export class ValidationError extends Error {
  /** Everything that does not match, as reported by the schema. */
  readonly issues: ReadonlyArray<StandardSchemaIssue>;

  constructor(issues: ReadonlyArray<StandardSchemaIssue>) {
    const shown = issues.slice(0, MAX_ISSUES_IN_MESSAGE).map(describeIssue);
    const hidden = issues.length - shown.length;
    if (hidden > 0) shown.push(`and ${hidden} more`);
    super(`The response does not match the schema: ${shown.join('; ')}`);
    this.name = 'ValidationError';
    this.issues = issues;
  }
}
