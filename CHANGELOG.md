# fetchcustom

## 5.6.0

### Minor Changes

- 4d9e635: feat: add `rejectDangerousKeys`, which makes `toJson()` return an `error` when a response has a `__proto__` key, or a `constructor` with a `prototype`, that could change the prototype of the objects it is merged into. Off by default.

## 5.5.0

### Minor Changes

- 4900d72: feat: validate responses with a schema, and query parameters

  - `toJson(schema)` checks the body with any Standard Schema (Zod, Valibot, ArkType...), infers the type of `data` and returns a `ValidationError` if it does not match. `toJson<T>()` works as before.
  - `query` adds encoded parameters to the URL: `api.get('/users', { query: { page: 2 } })`.

## 5.4.0

### Minor Changes

- 80a49bf: feat: add `result.ok` and `result.error`

  Tell whether the request worked, and why not, without reading the body. Useful for a `204 No Content`, which has no JSON to parse. `showResponseErrorClass()` still works and returns the same as `error`.

- 80a49bf: feat: follow the OpenTelemetry conventions for errors

  - `ResponseError` has a `type`, with the values of `error.type` (`'404'`, `'NetworkError'`, `'TimeoutError'`...), and keeps the original error as `cause`.
  - With `tracer`, a request you cancel and a 3xx that is not followed no longer mark the span as an error, and network errors are described by their code, such as `ECONNREFUSED`.
  - The `fetchcustom.retry` event has `fetchcustom.retry.reason` instead of `error.type`, so that a call that a retry fixed is not taken for a failed one.

## 5.3.0

### Minor Changes

- c3fb307: feat: add the `csrf` option

  Sends a CSRF token in the requests that may change data, and only to URLs inside `baseURL`. Your server has to check it. In a browser, `baseURL` can also be relative to the page, like `/api`.

- c3fb307: feat: add the `tracer` option for OpenTelemetry

  Groups all the attempts of a call in one span and records each retry. It takes a tracer of `@opentelemetry/api` and adds no dependencies.

## 5.2.0

### Minor Changes

- 32ead18: feat: add `put()`, `patch()` and `delete()`

  - `put(input, body?, init?)`, `patch(input, body?, init?)` and `delete(input, init?)` shortcuts for `fetchCustom`, like `get()` and `post()`.

- 32ead18: fix: keep secrets out of the logs

  With `isShowLogsFetch: true`, a failure is now logged as one line with the method, URL, status and status text. Before, the whole error was logged, including response headers such as `Set-Cookie` and the query string of the URL. The full error is still available with `showResponseErrorClass()`.

## 5.1.0

### Minor Changes

- 1679714: feat: add `baseURL`, `get()`, `post()` and a response size limit

  - `baseURL` option, prepended to relative URLs while keeping its own path.
  - `allowAbsoluteUrls: false` option, to reject absolute URLs and paths that leave `baseURL` (`../admin`) without sending anything. Redirects are not followed either.
  - `get(input, init?)` and `post(input, body?, init?)` shortcuts for `fetchCustom`.
  - `maxResponseBytes` option. **`toJson()`, `toText()` and `toBlob()` now return an `error` for bodies over 100 MB**, to protect the memory of your application. Pass `maxResponseBytes: Infinity` to keep reading larger ones.

## 5.0.0

### Major Changes

- be266d9: feat!: return failed requests as `error`, and make `fast-json-stringify` optional

  - **Breaking:** `toJson()`, `toText()` and `toBlob()` return the failure as `error` when the request failed (HTTP error status, network error, timeout...). Before, they returned the body of the error response as `data`, so a failure could pass for a success. Read that body with `result.response`. Their return type is now a union, so checking `error` narrows `data`.
  - **Breaking:** `fast-json-stringify` is now an optional peer dependency. Install it yourself to use `bodySchema`. The package has no other dependencies.

  See "Migrating from 4.x to 5.x" in the readme.

- b28bc8b: feat!: require Node.js 22 or later

  **Breaking:** Node.js 18 and 20, which no longer receive security updates, are not supported anymore. On older versions of Node.js, keep using `fetchcustom-vsm@4`.

## 4.1.0

### Minor Changes

- fe84896: feat: retry `429` responses and honor `Retry-After`

  - `429 Too Many Requests` is now retried by default, for the same idempotent methods as the other failures.
  - Retries of a `429` or `503` wait at least what its `Retry-After` header asks for. If that is more than the new `maxRetryAfterMs` option (60 seconds by default), the response is returned at once instead.
  - New `jitter` option to randomize the wait between retries. Off by default.

## 4.0.0

### Major Changes

- ec5dbca: feat!: each `fetchCustom` call returns its own `FetchResult`

  - **Breaking:** `fetchCustom` resolves to an immutable `FetchResult` instead of the `FetchCustom` instance, which no longer holds `response`, `fetchTimeMs`, the error flags, `showResponseErrorClass()` or `toJson()`/`toText()`/`toBlob()`. Concurrent requests made with one instance no longer mix up their responses.
  - **Breaking:** by default only idempotent methods are retried, so a failed `POST` or `PATCH` is no longer sent again. Use `retryOn` to retry them.
  - **Breaking:** nothing is logged unless `isShowLogsFetch: true` is passed.
  - **Breaking:** the package defines `exports`, so only its root can be imported.

  See "Migrating from 3.x to 4.x" in the readme.

## 3.2.1

### Patch Changes

- eb01d43: fix: several request/response bugs

  - Keep headers passed as a `Headers` instance, as entries, or on a `Request` when the body is serialized to JSON, and stop duplicating a lowercase `content-type`.
  - `stripDangerousKeys` now removes `constructor` keys, and bodies containing one are serialized as JSON instead of being sent as `[object Object]`.
  - Clear the error state of a failed attempt when a later retry succeeds.
  - Stop waiting and retrying as soon as the caller's `signal` aborts.
  - `toJson`/`toText`/`toBlob` return falsy bodies (`false`, `0`, `null`, `''`) as `data` instead of throwing.
  - Honor the `signal` of a `Request` input when a `timeout` is configured.
  - Send the body of a `Request` input again on each retry, and don't retry `ReadableStream` bodies, instead of hiding the real error behind "already been used".
  - Report invalid requests (malformed URL, invalid header...) and errors thrown by interceptors as request errors with status 500, not as network errors with status 599, and don't retry them by default.
  - Leave the unread body out of `toStringResponseError()` instead of printing `Body: {}`.
  - Accept plain objects and arrays as `body` in the types.

## 3.2.0

### Minor Changes

- 1f439d9: feat: add `dispatcher` option (constructor-level default and per-call override) to plug in a Node/undici `Agent` for tuning keep-alive/connection pooling. Native `fetch` already keeps connections alive by default; this only matters if you want to customize that behavior (pool size, keep-alive timeout, or route through an `undici.ProxyAgent`).

## 3.1.0

### Minor Changes

- 8f1c760: feat: support optional `bodySchema` to serialize request bodies with a compiled `fast-json-stringify` function; split CI into separate build and test jobs so a failing test surfaces as its own check
- a25a6e0: feat: add opt-in `stripDangerousKeys` option to recursively remove `__proto__`/`constructor`/`prototype` keys from object/array bodies before serializing them, as defense-in-depth when calling a downstream API that unsafely merges its request body. Guarded with a max recursion depth so a deeply nested or circular body fails fast with a `ResponseError` instead of recursing indefinitely.
- ee7701f: feat: add timeout, retry, and request/response interceptor options to FetchCustom; fix real network errors (TypeError) not being handled and per-instance error state leaking across calls

## 3.0.1

### Patch Changes

- 39e8743: added config in package and format correct in edit config

## 3.0.0

### Major Changes

- 07359c8: feat: Improvements to ResponseError and DOMException handling tests

## 2.0.0

### Major Changes

- 270d1aa: delete tsup

## 1.0.0

### Major Changes

- 9a145ba: Prepare for initial release
