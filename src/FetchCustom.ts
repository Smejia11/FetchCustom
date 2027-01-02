import { FetchResult, type FetchOutcome } from './FetchResult.js';
import { ResponseError } from './ResponseError.js';
import type {
  CsrfOptions,
  DeleteRequestInit,
  FetchCustomOptions,
  FetchCustomRequestInit,
  GetRequestInit,
  Interceptors,
  PatchRequestInit,
  PostRequestInit,
  PutRequestInit,
  QueryParams,
  RequestInfo,
  RetryOptions,
  Tracer,
  TracerSpan,
} from './types.js';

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

/** Loaded on demand because `fast-json-stringify` is an optional dependency. */
async function loadFastJsonStringify() {
  try {
    return (await import('fast-json-stringify')).default;
  } catch (cause) {
    throw new Error(
      'bodySchema needs the optional package fast-json-stringify: install it with "npm i fast-json-stringify"',
      { cause },
    );
  }
}

async function stringifyBody(body: unknown, schema?: object): Promise<string> {
  if (!schema) return JSON.stringify(body);

  let stringify = compiledStringifiers.get(schema);
  if (!stringify) {
    const build = await loadFastJsonStringify();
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

/**
 * Joins the signals into one. `AbortSignal.any` links to its sources weakly,
 * so a signal reused for many requests (a server-wide shutdown signal, say)
 * does not keep a listener of every request. The manual forwarding used on
 * runtimes without it adds real listeners, which stay until the source aborts.
 */
function combineSignals(
  signals: Array<AbortSignal | null | undefined>,
): AbortSignal | undefined {
  const valid = signals.filter((signal): signal is AbortSignal => !!signal);
  if (valid.length === 0) return undefined;
  if (valid.length === 1) return valid[0];
  if (typeof AbortSignal.any === 'function') return AbortSignal.any(valid);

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

// Repeating these has the same effect as sending them once. A POST or PATCH
// may have been applied before it failed, so repeating it could duplicate it.
const IDEMPOTENT_METHODS = new Set([
  'GET',
  'HEAD',
  'OPTIONS',
  'PUT',
  'DELETE',
  'TRACE',
]);

const KNOWN_METHODS = new Set([
  ...IDEMPOTENT_METHODS,
  'POST',
  'PATCH',
  'CONNECT',
]);

// A DOMException can have any name, and `error.type` needs few distinct values.
const DOM_ERROR_TYPES = new Set([
  'AbortError',
  'TimeoutError',
  'NetworkError',
  'SecurityError',
]);

/** `SpanStatusCode.ERROR` of OpenTelemetry. */
const SPAN_STATUS_ERROR = 2;

const ABSOLUTE_URL = /^(?:[a-z][a-z\d+.-]*:\/\/|data:|blob:)/i;

/**
 * Appends a relative `input` to `baseURL`, keeping the path of the latter:
 * `new URL('/users', 'https://api.example.com/v1')` would drop the `/v1`.
 */
function resolveInput(input: RequestInfo, baseURL?: string): RequestInfo {
  if (!baseURL || typeof input !== 'string' || ABSOLUTE_URL.test(input)) {
    return input;
  }
  if (input === '' || input.startsWith('?') || input.startsWith('#')) {
    return baseURL + input;
  }
  return `${baseURL.replace(/\/+$/, '')}/${input.replace(/^\/+/, '')}`;
}

function toSearchParams(query: QueryParams): URLSearchParams {
  if (query instanceof URLSearchParams) return query;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item === null || item === undefined) continue;
      // It would be sent as "[object Object]".
      if (typeof item === 'object') {
        throw new Error(`query: "${key}" can't be an object`);
      }
      params.append(key, String(item));
    }
  }
  return params;
}

/** Adds `query` to the one `input` may have, before its fragment. */
function withQuery(input: RequestInfo, query?: QueryParams): RequestInfo {
  if (!query) return input;
  if (input instanceof Request) {
    throw new Error("query can't be used with a Request: add it to its URL");
  }
  const params = toSearchParams(query).toString();
  if (!params) return input;
  const url = String(input);
  const hashAt = url.indexOf('#');
  const end = hashAt === -1 ? url.length : hashAt;
  const beforeHash = url.slice(0, end);
  const separator = !beforeHash.includes('?')
    ? '?'
    : /[?&]$/.test(beforeHash)
      ? ''
      : '&';
  const complete = `${beforeHash}${separator}${params}${url.slice(end)}`;
  return input instanceof URL ? new URL(complete) : complete;
}

/** Parses a URL. In a browser, a relative one is resolved against the page. */
function parseUrl(url: string | URL): URL {
  const { document, location } = globalThis;
  return new URL(url, document?.baseURI ?? location?.href);
}

/** Compares parsed URLs: parsing is what resolves `..` and `%2e%2e`. */
function isInsideBaseURL(url: string | URL, baseURL: string): boolean {
  const base = parseUrl(baseURL);
  const target = parseUrl(url);
  const basePath = base.pathname.replace(/\/+$/, '');
  return (
    target.origin === base.origin &&
    (target.pathname === basePath || target.pathname.startsWith(`${basePath}/`))
  );
}

/** Fails unless `input` is relative and stays inside `baseURL`. */
function assertInsideBaseURL(input: RequestInfo, baseURL?: string): void {
  if (!baseURL) {
    throw new Error('allowAbsoluteUrls: false needs a baseURL');
  }
  if (typeof input !== 'string' || ABSOLUTE_URL.test(input)) {
    throw new Error('Absolute URLs are not allowed (allowAbsoluteUrls: false)');
  }
  if (!isInsideBaseURL(resolveInput(input, baseURL) as string, baseURL)) {
    throw new Error('The URL is outside baseURL (allowAbsoluteUrls: false)');
  }
}

function requestMethod(
  input: RequestInfo,
  init?: FetchCustomRequestInit,
): string {
  const method =
    init?.method ?? (input instanceof Request ? input.method : 'GET');
  return method.toUpperCase();
}

/** The URL without user, password, query values or fragment. */
function urlForLog(input: RequestInfo): string {
  try {
    const url = parseUrl(input instanceof Request ? input.url : input);
    // The content of a `data:` URL is the URL itself.
    if (!/^https?:$/.test(url.protocol)) return `${url.protocol}***`;
    const query = url.search ? '?***' : '';
    return `${url.protocol}//${url.host}${url.pathname}${query}`;
  } catch {
    return '(invalid URL)';
  }
}

// The ones that must not change anything on the server, so need no token.
const CSRF_SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS', 'TRACE']);

/**
 * Adds the CSRF token to a request that may change data and goes to `baseURL`.
 * Any other is returned as it is, so that the token never reaches another site.
 */
async function withCsrfToken(
  csrf: CsrfOptions,
  baseURL: string | undefined,
  method: string,
  input: RequestInfo,
  init?: FetchCustomRequestInit,
): Promise<FetchCustomRequestInit | undefined> {
  if (CSRF_SAFE_METHODS.has(method)) return init;
  if (!baseURL) throw new Error('csrf needs a baseURL');
  const url = input instanceof Request ? input.url : input;
  if (!isInsideBaseURL(url, baseURL)) return init;

  const headers = new Headers(
    init?.headers ?? (input instanceof Request ? input.headers : undefined),
  );
  const headerName = csrf.headerName ?? 'X-CSRF-Token';
  if (!headers.has(headerName)) {
    const token = await csrf.token();
    if (!token) throw new Error('csrf.token() did not return a token');
    headers.set(headerName, token);
  }
  // A redirect could take the token to another site.
  return { ...init, headers, redirect: init?.redirect ?? 'manual' };
}

/**
 * Records how a call ended, following the semantic conventions for HTTP:
 * https://opentelemetry.io/docs/specs/semconv/http/http-spans/#status
 */
function recordOutcome(
  span: TracerSpan,
  outcome: FetchOutcome,
  callerSignal?: AbortSignal | null,
): void {
  const { response, responseError } = outcome;
  const isAnswered = hasServerResponse(outcome);
  // A browser hides the status of a redirect it did not follow behind a 0.
  if (isAnswered && response.status !== 0) {
    span.setAttributes({ 'http.response.status_code': response.status });
  }
  if (!responseError) return;
  // Only 4xx and 5xx responses are errors, and cancelling on purpose is not.
  if (isAnswered ? response.status < 400 : isCancelled(outcome, callerSignal)) {
    return;
  }
  span.setAttributes({ 'error.type': responseError.type });
  const message = networkErrorCode(responseError);
  span.setStatus({ code: SPAN_STATUS_ERROR, ...(message && { message }) });
}

/** Whether the caller aborted the request, other than with a timeout. */
function isCancelled(
  { responseError }: FetchOutcome,
  callerSignal?: AbortSignal | null,
): boolean {
  return (
    callerSignal?.aborted === true &&
    responseError?.cause === callerSignal.reason &&
    responseError?.type !== 'TimeoutError'
  );
}

/**
 * The code of a network failure, such as `ECONNREFUSED`. Unlike the message of
 * an error, it can't hold secrets.
 */
function networkErrorCode(error: ResponseError): string | undefined {
  if (error.type !== 'NetworkError') return undefined;
  const code = (error.cause as { cause?: { code?: unknown } } | undefined)
    ?.cause?.code;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]*$/.test(code)
    ? code
    : undefined;
}

function hasServerResponse(outcome: FetchOutcome): boolean {
  return !(
    outcome.domException ||
    outcome.isNetworkError ||
    outcome.isRequestError
  );
}

/** Describes a call in its span, without query values or credentials. */
function spanAttributes(
  method: string,
  input: RequestInfo,
): Record<string, string> {
  const attributes = { 'http.request.method': method };
  try {
    const url = parseUrl(input instanceof Request ? input.url : input);
    if (!/^https?:$/.test(url.protocol)) return attributes;
    return {
      ...attributes,
      'server.address': url.hostname,
      'url.path': url.pathname,
    };
  } catch {
    return attributes;
  }
}

/** A stand-in for the response of a request that never got one. */
function syntheticResponse(
  status: number,
  statusText: string,
  error: string,
): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    statusText,
    headers: { 'Content-Type': 'application/json' },
  });
}

function failedOutcome(
  error: unknown,
  isNetworkFailure = false,
): FetchOutcome & { responseError: ResponseError } {
  if (error instanceof ResponseError) {
    return { response: error.response, responseError: error };
  }

  if (error instanceof DOMException) {
    const isTimeout =
      error.name === 'AbortError' || error.name === 'TimeoutError';
    const response = syntheticResponse(
      isTimeout ? 408 : 520,
      error.name,
      error.name,
    );
    return {
      response,
      responseError: new ResponseError(
        `DOMException: ${error.name}`,
        response,
        {
          type: DOM_ERROR_TYPES.has(error.name) ? error.name : 'DOMException',
          cause: error,
        },
      ),
      domException: error,
    };
  }

  // Network failures (connection refused, DNS errors, etc.) surface from
  // Node's fetch implementation as a plain TypeError, not a DOMException.
  if (
    error instanceof TypeError &&
    (isNetworkFailure || isNativeNetworkError(error))
  ) {
    const response = syntheticResponse(599, 'NetworkError', error.message);
    return {
      response,
      responseError: new ResponseError(
        `NetworkError: ${error.message}`,
        response,
        { type: 'NetworkError', cause: error },
      ),
      isNetworkError: true,
    };
  }

  // Anything else (an invalid URL, an interceptor that throws, the depth
  // limit of stripDangerousKeys...) is a request problem, not a network/HTTP
  // outcome, but still needs to surface through responseError like every
  // other failure path here.
  const message = error instanceof Error ? error.message : String(error);
  const response = syntheticResponse(500, 'RequestError', message);
  return {
    response,
    responseError: new ResponseError(message, response, {
      type: 'RequestError',
      cause: error,
    }),
    isRequestError: true,
  };
}

function isRetryableByDefault(outcome: FetchOutcome, method: string): boolean {
  // Repeating a request that is itself wrong would fail the same way.
  if (outcome.isRequestError || !IDEMPOTENT_METHODS.has(method)) return false;
  return (
    outcome.isNetworkError === true ||
    outcome.domException?.name === 'NetworkError' ||
    outcome.domException?.name === 'TimeoutError' ||
    outcome.response.status === 429 ||
    outcome.response.status >= 500
  );
}

const DEFAULT_MAX_RETRY_AFTER_MS = 60_000;
// Longer timers overflow and fire at once.
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * How long a 429 or 503 response asks to wait, in milliseconds. `Retry-After`
 * holds either a number of seconds or an HTTP date.
 */
function retryAfterMs(response: Response): number | undefined {
  if (response.status !== 429 && response.status !== 503) return undefined;
  const value = response.headers.get('Retry-After')?.trim();
  if (!value) return undefined;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

/** The configured wait before the next attempt, without `Retry-After`. */
function backoffMs(retry: RetryOptions, attemptIndex: number): number {
  const base = retry.delayMs ?? 300;
  const delay =
    retry.backoff === 'exponential' ? base * 2 ** attemptIndex : base;
  return retry.jitter ? delay * (0.5 + Math.random() / 2) : delay;
}

/**
 * The wait before the next attempt, or `undefined` when the server asks to
 * wait longer than allowed: retrying earlier would only be rejected again.
 */
function retryDelayMs(
  retry: RetryOptions,
  attemptIndex: number,
  response: Response,
): number | undefined {
  const requested = retryAfterMs(response) ?? 0;
  const max = retry.maxRetryAfterMs ?? DEFAULT_MAX_RETRY_AFTER_MS;
  if (requested > Math.min(max, MAX_TIMER_MS)) return undefined;
  return Math.max(requested, backoffMs(retry, attemptIndex));
}

/**
 * Holds the configuration shared by its requests. It keeps no state of them:
 * every `fetchCustom` call returns its own `FetchResult`, so one instance can
 * be reused, also for concurrent requests.
 */
export class FetchCustom {
  private isShowLogsFetch: boolean;
  private timeoutMs?: number;
  private retryOptions?: RetryOptions;
  private interceptorsOptions?: Interceptors;
  private stripDangerousKeysOption: boolean;
  private defaultDispatcher?: unknown;
  private baseURL?: string;
  private allowAbsoluteUrls: boolean;
  private maxResponseBytes?: number;
  private csrf?: CsrfOptions;
  private tracer?: Tracer;

  constructor(options?: FetchCustomOptions) {
    this.fetchCustom = this.fetchCustom.bind(this);
    this.get = this.get.bind(this);
    this.post = this.post.bind(this);
    this.put = this.put.bind(this);
    this.patch = this.patch.bind(this);
    this.delete = this.delete.bind(this);
    this.isShowLogsFetch = options?.isShowLogsFetch ?? false;
    this.timeoutMs = options?.timeout;
    this.retryOptions = options?.retry;
    this.interceptorsOptions = options?.interceptors;
    this.stripDangerousKeysOption = options?.stripDangerousKeys ?? false;
    this.defaultDispatcher = options?.dispatcher;
    this.baseURL = options?.baseURL?.toString();
    this.csrf = options?.csrf;
    this.tracer = options?.tracer;
    this.maxResponseBytes = options?.maxResponseBytes;
    this.allowAbsoluteUrls = options?.allowAbsoluteUrls ?? true;
  }

  public get _isShowLogsFetch(): boolean {
    return this.isShowLogsFetch;
  }

  isPlainObject = (value: unknown) => isPlainObjectValue(value);

  /**
   * Logs which request failed and how, without anything that may be secret:
   * no headers, no bodies, and no error message, as those of `fetch` can quote
   * the URL or a header value.
   */
  private logFailure(
    outcome: FetchOutcome,
    input: RequestInfo,
    method: string,
  ) {
    if (!this.isShowLogsFetch) return;
    const { status, statusText } = outcome.response;
    console.error(
      `RESPONSE_FETCH_ERR ${/^[A-Z]+$/.test(method) ? method : '(invalid method)'} ${urlForLog(input)} -> ${status} ${statusText}`.trimEnd(),
    );
  }

  async fetchCustom(
    input: RequestInfo,
    options?: FetchCustomRequestInit,
  ): Promise<FetchResult> {
    const start = Date.now();
    try {
      const url = resolveInput(input, this.baseURL);
      // Interceptors get the query in the URL, as it will be sent.
      const { query, ...rest } = options ?? {};
      const init = options && rest;
      const send = async (span?: TracerSpan) => {
        const rejected = this.rejectedInput(input, init);
        if (rejected) return rejected;
        let urlWithQuery: RequestInfo;
        try {
          urlWithQuery = withQuery(url, query);
        } catch (error) {
          return this.rejected(error, input, init);
        }
        return this.request(urlWithQuery, init, span);
      };
      const outcome = this.tracer
        ? await this.traced(this.tracer, url, init, send)
        : await send();
      return new FetchResult(
        outcome,
        Date.now() - start,
        this.maxResponseBytes,
      );
    } finally {
      if (this.isShowLogsFetch)
        console.log(`Fetch took ${Date.now() - start} ms`);
    }
  }

  /**
   * Runs `send` inside a span that groups all its attempts. It is not an HTTP
   * client span: those belong to each attempt and come from the
   * instrumentation of `fetch`, which nests them under this one.
   */
  private traced(
    tracer: Tracer,
    input: RequestInfo,
    init: FetchCustomRequestInit | undefined,
    send: (span: TracerSpan) => Promise<FetchOutcome>,
  ): Promise<FetchOutcome> {
    const requested = requestMethod(input, init);
    const method = KNOWN_METHODS.has(requested) ? requested : '_OTHER';
    return tracer.startActiveSpan(
      `FetchCustom ${method === '_OTHER' ? 'HTTP' : method}`,
      { attributes: spanAttributes(method, input) },
      async (span) => {
        try {
          const outcome = await send(span);
          recordOutcome(span, outcome, effectiveSignal(input, init));
          return outcome;
        } finally {
          span.end();
        }
      },
    );
  }

  /** The failure of an input that `allowAbsoluteUrls: false` forbids. */
  private rejectedInput(
    input: RequestInfo,
    init?: FetchCustomRequestInit,
  ): FetchOutcome | undefined {
    if (this.allowAbsoluteUrls) return undefined;
    try {
      assertInsideBaseURL(input, this.baseURL);
      return undefined;
    } catch (error) {
      return this.rejected(error, input, init);
    }
  }

  /** The outcome of a request that is wrong and was not sent. */
  private rejected(
    error: unknown,
    input: RequestInfo,
    init?: FetchCustomRequestInit,
  ): FetchOutcome {
    const outcome = failedOutcome(error);
    this.logFailure(outcome, input, requestMethod(input, init));
    return outcome;
  }

  /** Sends a `GET` request. */
  get(input: RequestInfo, init?: GetRequestInit): Promise<FetchResult> {
    return this.fetchCustom(input, { ...init, method: 'GET' });
  }

  /** Sends a `POST` request. A plain object or array `body` is sent as JSON. */
  post(
    input: RequestInfo,
    body?: FetchCustomRequestInit['body'],
    init?: PostRequestInit,
  ): Promise<FetchResult> {
    return this.fetchCustom(input, { ...init, method: 'POST', body });
  }

  /** Sends a `PUT` request. A plain object or array `body` is sent as JSON. */
  put(
    input: RequestInfo,
    body?: FetchCustomRequestInit['body'],
    init?: PutRequestInit,
  ): Promise<FetchResult> {
    return this.fetchCustom(input, { ...init, method: 'PUT', body });
  }

  /** Sends a `PATCH` request. A plain object or array `body` is sent as JSON. */
  patch(
    input: RequestInfo,
    body?: FetchCustomRequestInit['body'],
    init?: PatchRequestInit,
  ): Promise<FetchResult> {
    return this.fetchCustom(input, { ...init, method: 'PATCH', body });
  }

  /** Sends a `DELETE` request. The rare API that needs a body takes it in `init`. */
  delete(input: RequestInfo, init?: DeleteRequestInit): Promise<FetchResult> {
    return this.fetchCustom(input, { ...init, method: 'DELETE' });
  }

  /** Sends the request, retrying as configured, until it has an outcome. */
  private async request(
    input: RequestInfo,
    init?: FetchCustomRequestInit,
    span?: TracerSpan,
  ): Promise<FetchOutcome> {
    const totalAttempts = Math.max(1, this.retryOptions?.attempts ?? 1);
    const callerSignal = effectiveSignal(input, init);

    for (let attempt = 0; ; attempt++) {
      // Written so that a NaN or fractional `attempts` still ends the loop.
      const isLastAttempt = !(attempt + 1 < totalAttempts);
      let isNetworkFailure = false;
      span?.setAttributes({ 'fetchcustom.attempts': attempt + 1 });
      let method = requestMethod(input, init);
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
          method = requestMethod(requestInput, initOptions);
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
              body: await stringifyBody(bodyToSerialize, bodySchema),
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

        if (this.csrf) {
          initOptions = await withCsrfToken(
            this.csrf,
            this.baseURL,
            method,
            requestInput,
            initOptions,
          );
        }

        // Following a redirect could leave baseURL with the body and custom
        // headers of the request, so hand the 3xx back as an error instead.
        if (!this.allowAbsoluteUrls && initOptions?.redirect === undefined) {
          initOptions = { ...initOptions, redirect: 'manual' };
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

        if (!res.ok) {
          throw new ResponseError(
            `Bad response statusText: ${res.statusText}, statusCode:${res.status}`,
            res,
          );
        }
        return { response: res };
      } catch (error) {
        const outcome = failedOutcome(error, isNetworkFailure);
        this.logFailure(outcome, input, method);
        // Once the caller's signal has aborted no further attempt can succeed.
        if (isLastAttempt || callerSignal?.aborted) return outcome;
        // A stream can't be sent twice: keep the real error instead of
        // hiding it behind a "body already used" one.
        if (init?.body instanceof ReadableStream) return outcome;

        const shouldRetry = this.retryOptions?.retryOn
          ? this.retryOptions.retryOn(outcome.responseError, outcome.response)
          : isRetryableByDefault(outcome, method);
        if (!shouldRetry) return outcome;

        const delay = retryDelayMs(
          this.retryOptions!,
          attempt,
          outcome.response,
        );
        if (delay === undefined) return outcome;

        span?.addEvent('fetchcustom.retry', {
          'fetchcustom.retry.count': attempt + 1,
          'fetchcustom.retry.delay_ms': Math.round(delay),
          // Not `error.type`: an error that is retried is not one of the call.
          'fetchcustom.retry.reason': outcome.responseError.type,
        });
        await sleep(delay, callerSignal);
        if (callerSignal?.aborted) {
          const aborted = failedOutcome(callerSignal.reason);
          this.logFailure(aborted, input, method);
          return aborted;
        }
      }
    }
  }
}
