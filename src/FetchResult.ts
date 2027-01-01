import type { ResponseError } from './ResponseError.js';
import { result } from './Result/result.js';

/** How a request ended, before it is exposed as a `FetchResult`. */
export interface FetchOutcome {
  response: Response;
  responseError?: ResponseError;
  domException?: DOMException;
  isNetworkError?: boolean;
  /** The request itself was wrong (malformed URL, interceptor that threw...). */
  isRequestError?: boolean;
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
  private readonly responseError?: ResponseError;

  constructor(outcome: FetchOutcome, fetchTimeMs: number) {
    const domErrorName = outcome.domException?.name;
    this.response = outcome.response;
    this.fetchTimeMs = fetchTimeMs;
    this.responseError = outcome.responseError;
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

  showResponseErrorClass(): ResponseError | undefined {
    return this.responseError;
  }

  showResponseErrorClassToString(): string | undefined {
    return this.responseError?.toStringResponseError();
  }

  async toJson<T>() {
    return this.read<T>(this.response.json());
  }

  async toText<T = string>() {
    return this.read<T>(this.response.text());
  }

  async toBlob<T = Blob>() {
    return this.read<T>(this.response.blob());
  }

  private async read<T>(body: Promise<unknown>) {
    const [error, data] = await result<T>(body as Promise<T>);
    if (error !== null) return { error, data: undefined };
    return { data: data as T, error: undefined };
  }
}
