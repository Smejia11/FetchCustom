import build from 'fast-json-stringify';
import { result } from './Result/result.js';
import type {
  FetchCustomOptions,
  FetchCustomRequestInit,
  Interceptors,
  RequestInfo,
  RetryOptions,
} from './types.js';

export class ResponseError extends Error {
  response: Response;
  status: number;
  statusText: string;
  url: string;
  headers: Record<string, string>;
  body?: any;
  timestamp: string;
  constructor(message: string, res: Response) {
    super(message);
    this.name = 'ResponseError';
    this.response = res;
    this.status = res.status ?? 500;
    this.statusText = res.statusText ?? 'Unknown_ERROR';
    this.url = res.url ?? 'Unknown_URL';
    this.headers = ResponseError.serializeHeaders(res.headers);
    this.body = res.body;
    this.timestamp = new Date().toISOString();
  }
  static serializeHeaders(headers: Headers): Record<string, string> {
    const obj: Record<string, string> = {};
    headers.forEach((value, key) => {
      obj[key] = value;
    });
    return obj;
  }

  toStringResponseError(): string {
    // The body of a response is an unread stream, which has no useful text form.
    const hasPrintableBody =
      this.body != null && !(this.body instanceof ReadableStream);
    const bodyLine = hasPrintableBody
      ? `
            Body: ${JSON.stringify(this.body)}`
      : '';
    return `${this.name}: ${this.message}
            Status: ${this.status} ${this.statusText}
            URL: ${this.url}
            Headers: ${JSON.stringify(this.headers)}${bodyLine}
            Timestamp: ${this.timestamp}`;
  }
}

/** Waits `ms`, resolving early if `signal` aborts in the meantime. */
function sleep(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

const compiledStringifiers = new WeakMap<object, (data: unknown) => string>();

function stringifyBody(body: unknown, schema?: object): string {
  if (!schema) return JSON.stringify(body);

  let stringify = compiledStringifiers.get(schema);
  if (!stringify) {
    stringify = build(schema as Parameters<typeof build>[0]);
    compiledStringifiers.set(schema, stringify);
  }
  return stringify(body);
}

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainObjectValue(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false;
  // Look at the prototype rather than `value.constructor`: the latter is
  // shadowed when the data itself has a key named "constructor".
  const proto = Object.getPrototypeOf(value);
  return proto === null || Object.getPrototypeOf(proto) === null;
}

function withJsonContentType(
  input: RequestInfo,
  init: FetchCustomRequestInit,
): Headers {
  // Headers passed in `init` replace the ones of a Request input, so start from
  // the latter when the caller gave none in order not to drop them.
  const headers = new Headers(
    init.headers ?? (input instanceof Request ? input.headers : undefined),
  );
  if (!headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return headers;
}

const MAX_STRIP_DEPTH = 20;

function stripDangerousKeys(value: unknown, depth: number = 0): unknown {
  if (depth > MAX_STRIP_DEPTH) {
    // Also catches circular references: a cycle keeps increasing depth on
    // every pass through the same object instead of terminating.
    throw new Error(
      `stripDangerousKeys: body nesting exceeds max depth of ${MAX_STRIP_DEPTH}`,
    );
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripDangerousKeys(item, depth + 1));
  }
  if (!isPlainObjectValue(value)) return value;

  const clean: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    if (DANGEROUS_KEYS.has(key)) continue;
    clean[key] = stripDangerousKeys(value[key], depth + 1);
  }
  return clean;
}

/** The signal `fetch` would honor: `init.signal`, else the Request's own. */
function effectiveSignal(
  input: RequestInfo,
  init?: FetchCustomRequestInit,
): AbortSignal | null | undefined {
  if (init?.signal !== undefined) return init.signal;
  return input instanceof Request ? input.signal : undefined;
}

/**
 * `fetch` rejects with a TypeError both for network failures and for requests
 * it can't even build (malformed URL, invalid header, GET with a body...).
 * Building the request again tells them apart.
 */
function isValidRequest(
  input: RequestInfo,
  init?: FetchCustomRequestInit,
): boolean {
  try {
    new Request(input instanceof Request ? input.url : input, {
      method: init?.method ?? (input instanceof Request ? input.method : 'GET'),
      headers: init?.headers,
      // The real body may be a stream that was already consumed.
      body: init?.body == null ? undefined : 'body',
    });
    return true;
  } catch {
    return false;
  }
}

/** Network failure of a request made by user code, such as an interceptor. */
function isNativeNetworkError(error: unknown): boolean {
  return (
    error instanceof TypeError &&
    (error.message === 'fetch failed' || error.message === 'terminated')
  );
}

function combineSignals(
  signals: Array<AbortSignal | null | undefined>,
): AbortSignal | undefined {
  const valid = signals.filter((signal): signal is AbortSignal => !!signal);
  if (valid.length === 0) return undefined;
  if (valid.length === 1) return valid[0];

  const controller = new AbortController();
  for (const signal of valid) {
    if (signal.aborted) {
      controller.abort(signal.reason);
      break;
    }
    signal.addEventListener('abort', () => controller.abort(signal.reason), {
      once: true,
    });
  }
  return controller.signal;
}

export class FetchCustom {
  response: Response | null = null;
  private responseError: ResponseError | null = null;
  public fetchTimeMs: number | null = null;
  domException?: DOMException;
  isTimeoutError: boolean = false;
  isAbortError: boolean = false;
  isNetworkError: boolean = false;
  isUnknownDomError: boolean = false;
  isSecurityError: boolean = false;
  private isRequestError: boolean = false;
  private isShowLogsFetch: boolean = true;
  private timeoutMs?: number;
  private retryOptions?: RetryOptions;
  private interceptorsOptions?: Interceptors;
  private stripDangerousKeysOption: boolean;
  private defaultDispatcher?: unknown;

  constructor(options?: FetchCustomOptions) {
    this.fetchCustom = this.fetchCustom.bind(this);
    this.isShowLogsFetch = options?.isShowLogsFetch ?? true;
    this.timeoutMs = options?.timeout;
    this.retryOptions = options?.retry;
    this.interceptorsOptions = options?.interceptors;
    this.stripDangerousKeysOption = options?.stripDangerousKeys ?? false;
    this.defaultDispatcher = options?.dispatcher;
  }

  public get _isShowLogsFetch(): boolean {
    return this.isShowLogsFetch ?? false;
  }

  isPlainObject = (value: unknown) => isPlainObjectValue(value);

  public showResponseErrorClass() {
    if (this.responseError) return this.responseError;
  }

  public showResponseErrorClassToString() {
    if (this.responseError) return this.responseError.toStringResponseError();
  }

  private resetState() {
    this.response = null;
    this.responseError = null;
    this.fetchTimeMs = null;
    this.domException = undefined;
    this.isTimeoutError = false;
    this.isAbortError = false;
    this.isNetworkError = false;
    this.isUnknownDomError = false;
    this.isSecurityError = false;
    this.isRequestError = false;
  }

  private handleFetchError(error: unknown, isNetworkFailure = false): Error {
    if (error instanceof ResponseError) {
      this.responseError = error;
      if (this.isShowLogsFetch)
        console.error('RESPONSE_FETCH_ERR', this.responseError);
      return error;
    }

    if (error instanceof DOMException) {
      this.domException = error;
      if (this.isShowLogsFetch)
        console.error(`DOMException: [${error.name}] ${error.message}`);

      if (error.name === 'AbortError') this.isAbortError = true;
      else if (error.name === 'NetworkError') this.isNetworkError = true;
      else if (error.name === 'SecurityError') this.isSecurityError = true;
      else if (error.name === 'TimeoutError') this.isTimeoutError = true;
      else this.isUnknownDomError = true;

      this.response = new Response(JSON.stringify({ error: error.name }), {
        status:
          error.name === 'AbortError' || error.name === 'TimeoutError'
            ? 408
            : 520,
        statusText: error.name,
        headers: { 'Content-Type': 'application/json' },
      });
      this.responseError = new ResponseError(
        `DOMException: ${error.name}`,
        this.response,
      );
      if (this.isShowLogsFetch)
        console.error('RESPONSE_FETCH_ERR', this.responseError);
      return this.responseError;
    }

    // Network failures (connection refused, DNS errors, etc.) surface from
    // Node's fetch implementation as a plain TypeError, not a DOMException.
    if (
      error instanceof TypeError &&
      (isNetworkFailure || isNativeNetworkError(error))
    ) {
      this.isNetworkError = true;
      this.response = new Response(JSON.stringify({ error: error.message }), {
        status: 599,
        statusText: 'NetworkError',
        headers: { 'Content-Type': 'application/json' },
      });
      this.responseError = new ResponseError(
        `NetworkError: ${error.message}`,
        this.response,
      );
      if (this.isShowLogsFetch)
        console.error('RESPONSE_FETCH_ERR', this.responseError);
      return this.responseError;
    }

    // Anything else (an invalid URL, an interceptor that throws, the depth
    // limit of stripDangerousKeys...) is a request problem, not a network/HTTP
    // outcome, but still needs to surface through responseError like every
    // other failure path here.
    this.isRequestError = true;
    const unknownError =
      error instanceof Error ? error : new Error(String(error));
    this.response = new Response(
      JSON.stringify({ error: unknownError.message }),
      {
        status: 500,
        statusText: 'RequestError',
        headers: { 'Content-Type': 'application/json' },
      },
    );
    this.responseError = new ResponseError(unknownError.message, this.response);
    if (this.isShowLogsFetch)
      console.error('RESPONSE_FETCH_ERR', this.responseError);
    return this.responseError;
  }

  private defaultRetryOn(): boolean {
    // Repeating a request that is itself wrong would fail the same way.
    if (this.isRequestError) return false;
    if (this.isNetworkError || this.isTimeoutError) return true;
    if (this.response && this.response.status >= 500) return true;
    return false;
  }

  private getRetryDelay(retry: RetryOptions, attemptIndex: number): number {
    const base = retry.delayMs ?? 300;
    if (retry.backoff === 'exponential') return base * 2 ** attemptIndex;
    return base;
  }

  async fetchCustom(
    input: RequestInfo,
    init?: FetchCustomRequestInit,
  ): Promise<FetchCustom> {
    const start = new Date();
    const totalAttempts = Math.max(1, this.retryOptions?.attempts ?? 1);
    const callerSignal = effectiveSignal(input, init);

    try {
      for (let attempt = 0; attempt < totalAttempts; attempt++) {
        // Don't let a failed attempt leak its error state into the next one.
        this.resetState();
        const isLastAttempt = attempt === totalAttempts - 1;
        let isNetworkFailure = false;
        try {
          // The body of a Request can only be sent once, so keep the original
          // for later attempts.
          let requestInput: RequestInfo =
            input instanceof Request && !isLastAttempt ? input.clone() : input;
          let initOptions = init;

          if (this.interceptorsOptions?.request) {
            const intercepted = await this.interceptorsOptions.request(
              requestInput,
              initOptions,
            );
            requestInput = intercepted.input;
            initOptions = intercepted.init;
          }

          // If we specified a RequestInit for fetch
          if (initOptions?.body) {
            // If we have passed a body property and it is a plain object or array
            if (
              Array.isArray(initOptions.body) ||
              this.isPlainObject(initOptions.body)
            ) {
              // Create a new options object serializing the body and ensuring we
              // have a content-type header
              const { bodySchema, ...rest } = initOptions;
              const bodyToSerialize = this.stripDangerousKeysOption
                ? stripDangerousKeys(initOptions.body)
                : initOptions.body;
              initOptions = {
                ...rest,
                body: stringifyBody(bodyToSerialize, bodySchema),
                headers: withJsonContentType(requestInput, initOptions),
              };
            }
          }

          if (this.timeoutMs) {
            initOptions = {
              ...initOptions,
              signal: combineSignals([
                effectiveSignal(requestInput, initOptions),
                AbortSignal.timeout(this.timeoutMs),
              ]),
            };
          }

          if (this.defaultDispatcher && initOptions?.dispatcher === undefined) {
            initOptions = {
              ...initOptions,
              dispatcher: this.defaultDispatcher,
            };
          }

          let res: Response;
          try {
            res = await fetch(requestInput, initOptions as RequestInit);
          } catch (error) {
            isNetworkFailure = isValidRequest(requestInput, initOptions);
            throw error;
          }

          if (this.interceptorsOptions?.response) {
            res = await this.interceptorsOptions.response(res);
          }

          this.response = res;
          if (!res.ok) {
            throw new ResponseError(
              `Bad response statusText: ${res.statusText}, statusCode:${res.status}`,
              res,
            );
          }
          return this;
        } catch (error) {
          const handledError = this.handleFetchError(error, isNetworkFailure);
          // Once the caller's signal has aborted no further attempt can succeed.
          if (isLastAttempt || callerSignal?.aborted) return this;
          // A stream can't be sent twice: keep the real error instead of
          // hiding it behind a "body already used" one.
          if (init?.body instanceof ReadableStream) return this;

          const shouldRetry = this.retryOptions?.retryOn
            ? this.retryOptions.retryOn(handledError, this.response)
            : this.defaultRetryOn();
          if (!shouldRetry) return this;

          await sleep(
            this.getRetryDelay(this.retryOptions!, attempt),
            callerSignal,
          );
          if (callerSignal?.aborted) {
            this.resetState();
            this.handleFetchError(callerSignal.reason);
            return this;
          }
        }
      }
      return this;
    } finally {
      const end = new Date();
      this.fetchTimeMs = end.getTime() - start.getTime();
      if (this.isShowLogsFetch)
        console.log(`Fetch took ${this.fetchTimeMs} ms`);
    }
  }
  async toJson<T>() {
    if (!this.response) {
      throw new Error('Response is not available');
    }
    const [err, res] = await result<T>(this.response.json() as Promise<T>);
    if (err !== null) return { error: err, data: undefined };
    return { data: res as T, error: undefined };
  }

  async toText<T>() {
    if (!this.response) {
      throw new Error('Response is not available');
    }
    const [err, res] = await result<T>(this.response.text() as Promise<T>);
    if (err !== null) return { error: err, data: undefined };
    return { data: res as T, error: undefined };
  }

  async toBlob<T>() {
    if (!this.response) {
      throw new Error('Response is not available');
    }
    const [err, res] = await result<T>(this.response.blob() as Promise<T>);
    if (err !== null) return { error: err, data: undefined };
    return { data: res as T, error: undefined };
  }
}
