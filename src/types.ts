export type RequestInfo = string | URL | Request;

export type QueryValue = string | number | bigint | boolean | null | undefined;

export type QueryParams =
  URLSearchParams | Record<string, QueryValue | readonly QueryValue[]>;

export interface FetchCustomRequestInit extends Omit<RequestInit, 'body'> {
  /**
   * Anything the native `fetch` accepts, or a plain object/array, which is
   * serialized to JSON. Typed as `object` so values typed with an `interface`
   * are accepted too; class instances are not serialized.
   */
  body?: RequestInit['body'] | object;
  /**
   * Parameters added, already encoded, to the query string of the URL. An array
   * repeats its key, and `null` and `undefined` are left out. It can't be used
   * with a `Request`, which has its URL fixed.
   */
  query?: QueryParams;
  /**
   * A fast-json-stringify JSON Schema describing the shape of `body`.
   * When provided, the body is serialized with a compiled fast-json-stringify
   * function instead of the native `JSON.stringify`. Pass the same schema
   * object reference across calls so the compiled serializer gets cached.
   * Requires installing the optional package `fast-json-stringify`.
   */
  bodySchema?: object;
  /**
   * A Node/undici dispatcher (e.g. an `undici.Agent`) forwarded as-is to the
   * native `fetch`. Overrides the constructor's `dispatcher` for this call.
   * Typed as `unknown` so this package doesn't need `undici`'s types as a
   * dependency; pass whatever your `fetch` implementation expects.
   */
  dispatcher?: unknown;
}

/** Options of `get()`, which sets the method and sends no body. */
export type GetRequestInit = Omit<
  FetchCustomRequestInit,
  'method' | 'body' | 'bodySchema'
>;

/** Options of `post()`, which takes the body as its own argument. */
export type PostRequestInit = Omit<FetchCustomRequestInit, 'method' | 'body'>;

/** Options of `put()`, which takes the body as its own argument. */
export type PutRequestInit = PostRequestInit;

/** Options of `patch()`, which takes the body as its own argument. */
export type PatchRequestInit = PostRequestInit;

/** Options of `delete()`, which sets the method. */
export type DeleteRequestInit = Omit<FetchCustomRequestInit, 'method'>;

export interface RetryOptions {
  attempts: number;
  delayMs?: number;
  backoff?: 'fixed' | 'exponential';
  /**
   * Randomly shorten each wait to between 50% and 100% of its value, so that
   * many clients failing at once don't all retry at the same moment. Never
   * goes below what `Retry-After` asks for. Off by default.
   */
  jitter?: boolean;
  /**
   * The longest `Retry-After` to wait for, 60000 by default. When a 429 or 503
   * response asks for more, it is returned at once instead of being retried.
   */
  maxRetryAfterMs?: number;
  /**
   * Decides whether to retry a failure. By default network errors, timeouts,
   * 429 and 5xx responses are retried, but only for idempotent methods: not for
   * POST or PATCH.
   */
  retryOn?: (error: Error, response: Response) => boolean;
}

export type RequestInterceptor = (
  input: RequestInfo,
  init?: FetchCustomRequestInit,
) =>
  | { input: RequestInfo; init?: FetchCustomRequestInit }
  | Promise<{ input: RequestInfo; init?: FetchCustomRequestInit }>;

export type ResponseInterceptor = (
  response: Response,
) => Response | Promise<Response>;

export interface Interceptors {
  request?: RequestInterceptor;
  response?: ResponseInterceptor;
}

export interface CsrfOptions {
  /**
   * Returns the current token, for example from a `<meta>` tag or a cookie. It
   * is called for every attempt. Without a token the request is not sent.
   */
  token: () => string | null | undefined | Promise<string | null | undefined>;
  /** The header your server reads the token from. `X-CSRF-Token` by default. */
  headerName?: string;
}

/** The part of a span of `@opentelemetry/api` that is used. */
export interface TracerSpan {
  setAttributes(attributes: Record<string, string | number>): unknown;
  addEvent(name: string, attributes: Record<string, string | number>): unknown;
  setStatus(status: { code: number; message?: string }): unknown;
  end(): void;
}

/** The part of a tracer of `@opentelemetry/api` that is used. */
export interface Tracer {
  startActiveSpan<F extends (span: TracerSpan) => unknown>(
    name: string,
    options: { attributes: Record<string, string | number> },
    fn: F,
  ): ReturnType<F>;
}

export interface FetchCustomOptions {
  /**
   * Prepended to every relative string passed as `input`, keeping its own
   * path: with `https://api.example.com/v1`, both `users` and `/users` go to
   * `https://api.example.com/v1/users`. Absolute URLs, `URL` and `Request`
   * inputs are used as they are. It must not include a query string.
   */
  baseURL?: string | URL;
  /**
   * Set it to `false` to only accept relative strings that stay inside
   * `baseURL`. Absolute URLs, `URL` and `Request` inputs, and paths that leave
   * it (`../admin`) then fail without sending anything. `true` by default.
   * Redirects are not followed either: they come back as an error with the 3xx
   * response, unless the request sets its own `redirect`. The URL returned by a
   * request interceptor is not checked.
   */
  allowAbsoluteUrls?: boolean;
  /**
   * Log every request's duration and failures to the console. Query strings,
   * headers, bodies and error messages are left out, as they may hold secrets.
   * Off by default.
   */
  isShowLogsFetch?: boolean;
  timeout?: number;
  retry?: RetryOptions;
  /**
   * Sends a CSRF token in the requests that may change data (`POST`, `PUT`,
   * `PATCH`, `DELETE`...) and go to `baseURL`, which is required. Those do not
   * follow redirects unless they set their own `redirect`. It protects nothing
   * by itself: the server has to check the token.
   */
  csrf?: CsrfOptions;
  /**
   * A tracer of `@opentelemetry/api`. Each call gets a span that groups its
   * attempts and records the retries. It includes the path of the URL, but no
   * query string, headers, bodies or error messages.
   */
  tracer?: Tracer;
  interceptors?: Interceptors;
  /**
   * When true, recursively strips `__proto__`, `constructor`, and
   * `prototype` keys from plain object/array bodies before serializing
   * them. Off by default: it only matters as defense-in-depth against a
   * downstream API that unsafely merges the JSON body it receives, and it
   * would otherwise reject a legitimate field that happens to be named
   * "constructor".
   */
  stripDangerousKeys?: boolean;
  /**
   * Make `toJson` return an `error` when the response has a `__proto__` key, or
   * a `constructor` with a `prototype`, at any depth: merging them into another
   * object could change its prototype. `stripDangerousKeys` is for the bodies
   * you send. Default: false.
   */
  rejectDangerousKeys?: boolean;
  /**
   * The largest body, in bytes and once decompressed, that `toJson`, `toText`
   * and `toBlob` read. A larger one stops downloading and comes back as an
   * `error`. 100 MB (100_000_000) by default; `Infinity` removes the limit.
   * It does not apply to reading `response` directly.
   */
  maxResponseBytes?: number;
  /**
   * A default Node/undici dispatcher (e.g. an `undici.Agent` tuned for
   * keep-alive) applied to every call made with this instance, unless a
   * call passes its own `dispatcher`. Create it once and reuse the same
   * instance across calls — a fresh Agent per call defeats connection
   * reuse instead of enabling it.
   */
  dispatcher?: unknown;
}
