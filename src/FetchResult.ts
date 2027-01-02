import type { ResponseError } from './ResponseError.js';
import { result } from './Result/result.js';
import type { StandardSchema } from './StandardSchema.js';
import { ValidationError } from './ValidationError.js';

/** Either the data or the error, so checking `error` narrows `data`. */
export type ReadResult<T> =
  { data: T; error: undefined } | { data: undefined; error: Error };

async function validate(schema: StandardSchema, value: unknown) {
  const checked = await schema['~standard'].validate(value);
  if (checked.issues) throw new ValidationError(checked.issues);
  return checked.value;
}

/** How a request ended, before it is exposed as a `FetchResult`. */
export interface FetchOutcome {
  response: Response;
  responseError?: ResponseError;
  domException?: DOMException;
  isNetworkError?: boolean;
  /** The request itself was wrong (malformed URL, interceptor that threw...). */
  isRequestError?: boolean;
}

export const DEFAULT_MAX_RESPONSE_BYTES = 100_000_000;

/**
 * A response whose body fails, and stops downloading, once it goes over
 * `maxBytes`. It counts what arrives, already decompressed, instead of trusting
 * `Content-Length`.
 */
function withBodyLimit(response: Response, maxBytes: number): Response {
  const { body } = response;
  // Reading a body twice fails by itself, with a clearer native error.
  if (!body || body.locked || response.bodyUsed || maxBytes === Infinity) {
    return response;
  }
  let received = 0;
  const limited = body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        received += chunk.byteLength;
        // Written so that a NaN limit rejects the body instead of allowing it.
        if (!(received <= maxBytes)) {
          throw new Error(
            `The response body exceeds maxResponseBytes (${maxBytes})`,
          );
        }
        controller.enqueue(chunk);
      },
    }),
  );
  return new Response(limited, { headers: response.headers });
}

/**
 * Fails if merging `value` into another object could change its prototype.
 * `constructor` alone is a valid name for a field: it is only dangerous as the
 * way to `prototype`. It has no recursion, as the nesting is up to the server.
 */
function assertNoDangerousKeys(value: unknown): void {
  const pending = [value];
  while (pending.length > 0) {
    const current = pending.pop();
    if (typeof current !== 'object' || current === null) continue;
    if (Object.hasOwn(current, '__proto__')) {
      throw new Error('The response contains a dangerous key: __proto__');
    }
    if (Object.hasOwn(current, 'constructor')) {
      const { constructor } = current as { constructor: unknown };
      if (
        typeof constructor === 'object' &&
        constructor !== null &&
        Object.hasOwn(constructor, 'prototype')
      ) {
        throw new Error(
          'The response contains a dangerous key: constructor.prototype',
        );
      }
    }
    for (const child of Object.values(current)) {
      if (typeof child === 'object' && child !== null) pending.push(child);
    }
  }
}

/**
 * The result of a single `fetchCustom` call. Each call gets its own, so
 * concurrent requests made with the same `FetchCustom` never share state.
 */
export class FetchResult {
  /** The server's response, or a synthetic one when there was none. */
  readonly response: Response;
  /** Total time of the call in milliseconds, retries included. */
  readonly fetchTimeMs: number;
  readonly domException?: DOMException;
  readonly isTimeoutError: boolean;
  readonly isAbortError: boolean;
  readonly isNetworkError: boolean;
  readonly isSecurityError: boolean;
  readonly isUnknownDomError: boolean;
  /**
   * Whether the server answered with a 2xx status. It says nothing about the
   * body, which `toJson` can still fail to parse.
   */
  readonly ok: boolean;
  /** Why the request failed, or `undefined` when `ok` is `true`. */
  readonly error?: ResponseError;

  private readonly maxResponseBytes: number;
  private readonly rejectDangerousKeys: boolean;

  constructor(
    outcome: FetchOutcome,
    fetchTimeMs: number,
    maxResponseBytes: number = DEFAULT_MAX_RESPONSE_BYTES,
    rejectDangerousKeys: boolean = false,
  ) {
    this.rejectDangerousKeys = rejectDangerousKeys;
    this.maxResponseBytes = maxResponseBytes;
    const domErrorName = outcome.domException?.name;
    this.response = outcome.response;
    this.fetchTimeMs = fetchTimeMs;
    this.error = outcome.responseError;
    this.ok = this.error === undefined;
    this.domException = outcome.domException;
    this.isTimeoutError = domErrorName === 'TimeoutError';
    this.isAbortError = domErrorName === 'AbortError';
    this.isSecurityError = domErrorName === 'SecurityError';
    this.isNetworkError =
      outcome.isNetworkError === true || domErrorName === 'NetworkError';
    this.isUnknownDomError =
      domErrorName !== undefined &&
      !this.isTimeoutError &&
      !this.isAbortError &&
      !this.isSecurityError &&
      !this.isNetworkError;
  }

  /** The same as `error`. */
  showResponseErrorClass(): ResponseError | undefined {
    return this.error;
  }

  showResponseErrorClassToString(): string | undefined {
    return this.error?.toStringResponseError();
  }

  /**
   * Parses the response as JSON. Like `toText` and `toBlob`, it returns the
   * failure as `error` when the request failed, without reading the body: use
   * `response` directly to read what the server sent with the error.
   *
   * With a `schema` of Zod, Valibot, ArkType or any other library that follows
   * Standard Schema, it also checks the body: `data` is what the schema returns
   * and `error` is a `ValidationError` if the body does not match. Without it,
   * `T` is not checked.
   */
  toJson<T>(): Promise<ReadResult<T>>;
  toJson<T>(schema: StandardSchema<T>): Promise<ReadResult<T>>;
  async toJson<T>(...args: [] | [StandardSchema<T>]): Promise<ReadResult<T>> {
    return this.read<T>(async (response) => {
      const body: unknown = await response.json();
      if (this.rejectDangerousKeys) assertNoDangerousKeys(body);
      // Counts the arguments so that a schema that is `undefined` by mistake
      // fails instead of skipping the validation.
      return args.length === 0 ? body : validate(args[0], body);
    });
  }

  async toText<T = string>() {
    return this.read<T>((response) => response.text());
  }

  async toBlob<T = Blob>() {
    return this.read<T>((response) => response.blob());
  }

  private async read<T>(
    readBody: (response: Response) => Promise<unknown>,
  ): Promise<ReadResult<T>> {
    if (this.error) return { data: undefined, error: this.error };
    const [error, data] = await result<T>(
      readBody(
        withBodyLimit(this.response, this.maxResponseBytes),
      ) as Promise<T>,
    );
    if (error !== null) return { data: undefined, error };
    return { data: data as T, error: undefined };
  }
}
