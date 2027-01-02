# FetchCustom README

[![CI](https://github.com/Smejia11/FetchCustom/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/Smejia11/FetchCustom/actions/workflows/ci.yml)
[![CodeQL](https://github.com/Smejia11/FetchCustom/actions/workflows/github-code-scanning/codeql/badge.svg?branch=master)](https://github.com/Smejia11/FetchCustom/actions/workflows/github-code-scanning/codeql)
[![Fuzz tested](https://img.shields.io/badge/fuzz_tested-fast--check-1d6b4a)](#how-it-is-tested)

## Introduction

`FetchCustom` is a lightweight wrapper for the native `fetch` API in Node.js, providing additional functionality for handling HTTP requests and responses. It is designed to simplify the request process, especially when dealing with JSON, text, or blob data. This utility leverages the resolve pattern and requires **Node.js 22** or later.

## Features

- **JSON Serialization**: Automatically serializes request bodies if they are plain objects or arrays.
- **Custom Error Handling**: Provides a `ResponseError` class for detailed error messages, including HTTP status codes and status text.
- **Data Parsing**: Supports methods for parsing responses as JSON, text, or blobs.
- **Validation**: Check the response with your Zod, Valibot or ArkType schema, and get its type for free.
- **Query parameters**: Pass them as an object, and they are encoded for you.
- **Resolve Pattern**: Uses the resolve pattern to handle success and error states more gracefully.
- **Base URL and shortcuts**: Set a `baseURL` once and call `get()`, `post()`, `put()`, `patch()` and `delete()`.
- **Timeout**: Cancel a request automatically after a configurable number of milliseconds.
- **Retry**: Automatically retry failed requests with fixed or exponential backoff.
- **Response size limit**: Stop reading a body that is too large, 100 MB by default.
- **CSRF token**: Send it in the requests that change data, and only to your own API.
- **OpenTelemetry**: Group the attempts of a call in one span, without extra dependencies.
- **Interceptors**: Hook into a request before it is sent and a response before it is returned.
- **Optional Fast Serialization**: Serialize the body with a compiled [`fast-json-stringify`](https://github.com/fastify/fast-json-stringify) function when you provide a JSON Schema.
- **Optional Key Stripping**: Recursively remove `__proto__`/`constructor`/`prototype` keys from object/array bodies before serializing them.
- **Optional Key Rejection**: Fail when a response brings a `__proto__` key that could change a prototype.
- **Custom Dispatcher**: Plug in a Node/undici `Agent` to tune keep-alive/connection pooling, either as a per-instance default or per call.
- **Fuzz tested**: The security checks, logs, retries and parsing are tested with thousands of unusual inputs. See [how it is tested](#how-it-is-tested).

## Requirements

- **Node.js 22+**: Older versions no longer receive security updates. On Node.js 18 or 20, use `fetchcustom-vsm@4`.

## Usage

```bash
npm i fetchcustom-vsm
```

### Import and Setup

```typescript
import { FetchCustom } from 'fetchcustom-vsm';
```

A `FetchCustom` only holds configuration. Each `fetchCustom` call returns its own `FetchResult` with everything about that request (`ok`, `error`, `response`, `fetchTimeMs`, `isTimeoutError`, `toJson()`...), so you can create one instance and reuse it, also for concurrent requests:

```typescript
const [users, posts] = await Promise.all([
  fetcher.fetchCustom('https://api.example.com/users'),
  fetcher.fetchCustom('https://api.example.com/posts'),
]);
```

### Example Request

```typescript
const fetcher = new FetchCustom();

async function makeRequest() {
  const response = await fetcher.fetchCustom('https://api.example.com/data', {
    method: 'POST',
    body: { key: 'value' },
  });

  const result = await response.toJson();
  if (result.error) {
    console.error('Error:', result.error);
  } else {
    console.log('Data:', result.data);
  }
}

makeRequest();
```

`error` covers every way the call can fail: an HTTP error status, a network error, a timeout, an invalid request or a body that can't be parsed. If `error` is not set, `data` is the body of a successful response.

#### `ok` and `error`

If you only need to know whether the request worked, you don't have to read the body:

```typescript
const result = await fetcher.fetchCustom('https://api.example.com/users/1', {
  method: 'DELETE',
});
if (!result.ok) {
  console.error(result.error?.status, result.error?.message);
}
```

`ok` is `true` when the server answered with a 2xx status. Otherwise, `error` is a `ResponseError`, the same one `showResponseErrorClass()` and `toJson()` return. Its `type` says what went wrong in a few fixed values (`'404'`, `'NetworkError'`, `'TimeoutError'`...), and its `cause` is the original error, if there was one. They don't look at the body: with `ok` being `true`, `toJson()` can still return an `error` if the body is not valid JSON.

#### `toJson<T>(): Promise<{ data: T | undefined; error: Error | undefined }>`

This method parses the response as JSON and returns the data or error.

**Example:**

```typescript
const result = await response.toJson();
if (result.error) {
  console.error('Error:', result.error);
} else {
  console.log('Data:', result.data);
}
```

The type in `toJson<User>()` is a promise you make: nothing checks it. To check what the server really sent, pass a schema instead:

```typescript
import { z } from 'zod';

const User = z.object({ id: z.number(), name: z.string() });

const { data, error } = await response.toJson(User);
if (error) {
  console.error(error.message);
  // The response does not match the schema: name: Invalid input: expected string, received undefined
} else {
  console.log(data.name); // data is a User, checked
}
```

- It accepts any schema that follows [Standard Schema](https://standardschema.dev), such as those of Zod (3.24 or later), Valibot and ArkType. You install the one you want.
- `data` is what the schema returns, with its defaults and transformations.
- If the body does not match, `error` is a `ValidationError`, with every problem in `error.issues`. `result.ok` is still `true`, because the request worked, and it is not retried.
- Some libraries quote the received value in their messages, so be careful when logging them.

#### `toText<T>(): Promise<{ data: T | undefined; error: Error | undefined }>`

This method parses the response as plain text.

**Example:**

```typescript
const result = await response.toText();
if (result.error) {
  console.error('Error:', result.error);
} else {
  console.log('Text:', result.data);
}
```

#### `toBlob<T>(): Promise<{ data: T | undefined; error: Error | undefined }>`

This method parses the response as a blob.

**Example:**

```typescript
const result = await response.toBlob();
if (result.error) {
  console.error('Error:', result.error);
} else {
  console.log('Blob:', result.data);
}
```

### Base URL and shortcuts

```typescript
const api = new FetchCustom({ baseURL: 'https://api.example.com/v1' });

const users = await api.get('/users', { query: { page: 2 } });
const created = await api.post('/users', { name: 'Ada' });
const replaced = await api.put('/users/1', { name: 'Ada', role: 'admin' });
const updated = await api.patch('/users/1', { role: 'admin' });
const deleted = await api.delete('/users/1');
```

| Shortcut                                                                | Retried by default |
| ----------------------------------------------------------------------- | ------------------ |
| `get(input, init?)`, `delete(input, init?)`, `put(input, body?, init?)` | Yes                |
| `post(input, body?, init?)`, `patch(input, body?, init?)`               | No                 |

They return the same `FetchResult` as `fetchCustom` and accept the same options. The last column only matters if you configure [`retry`](#retry). If an API needs a body in a `DELETE`, pass it in the options: `api.delete('/users', { body: { ids: [1, 2] } })`. Use `fetchCustom` for any other method.

A successful `DELETE`, `PUT` or `PATCH` often has an empty body (`204 No Content`), which is not valid JSON, so `toJson()` returns an `error`. To know whether the request worked, check `result.ok`, or read the body with `toText()`.

`baseURL` keeps its own path, with or without slashes at the joint: `/users` and `users` both go to `https://api.example.com/v1/users`. It must not include a query string. Absolute URLs, `URL` objects and `Request` objects are used as they are.

#### Query parameters

`query` works in every method, and encodes the keys and values:

```typescript
await api.get('/search', {
  query: { q: 'fish & chips', tag: ['new', 'hot'], page: undefined },
});
// https://api.example.com/v1/search?q=fish+%26+chips&tag=new&tag=hot
```

- An array repeats its key. For another format, join it yourself: `{ tag: tags.join(',') }`.
- `null` and `undefined` are left out.
- Objects and dates are rejected, because each API expects its own format: `{ since: date.toISOString() }`.
- It also takes a `URLSearchParams`, and is added to the query the URL already has. It can't be used with a `Request`.
- Request interceptors receive it in the URL, not in `init`.

#### Untrusted input in the URL

Be careful when part of the URL comes from a user:

- An absolute URL ignores `baseURL`, so it could send your request, and the headers your interceptors add, to another server.
- `..` can leave the path of `baseURL`: with the example above, `../admin` goes to `https://api.example.com/admin`.

Pass the parameters in [`query`](#query-parameters), encode every value you put in the path, and set `allowAbsoluteUrls: false` to reject both cases:

```typescript
const api = new FetchCustom({
  baseURL: 'https://api.example.com/v1',
  allowAbsoluteUrls: false,
});

await api.get(`/users/${encodeURIComponent(id)}`);

const { error } = await (await api.get('../admin')).toJson();
// error: The URL is outside baseURL. Nothing was sent.
```

With `allowAbsoluteUrls: false`, only strings relative to `baseURL` are accepted, not `URL` or `Request` objects. It checks that the request stays inside `baseURL`, not which path it reaches there: `/users/../orders` is still accepted, and `encodeURIComponent` does not change an `id` that is exactly `..`, so validate the format of your values too. The URL returned by a request interceptor is not checked.

Redirects are not followed either, because they could lead to another server: a 3xx response comes back as an `error`, with its target in `result.response.headers.get('location')`. Pass `redirect: 'follow'` in a request to follow them anyway.

#### CSRF token

If your users log in with **cookies** in a browser, another site could make their browser send requests to your API. To prevent it, your server gives each session a secret token and rejects the changes that come without it. `csrf` sends that token:

```typescript
const api = new FetchCustom({
  baseURL: 'https://example.com/api', // or just '/api' in a browser
  csrf: {
    token: () =>
      document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')
        ?.content,
    headerName: 'X-CSRF-Token', // optional, this is the default
  },
});

await api.post('/users', { name: 'Ada' }); // with the token
await api.get('/users'); // without it
```

**It protects nothing by itself: your server has to check the token.** Many frameworks already do. You don't need this option if you log in with an `Authorization` header, or for requests between servers.

- The token is sent in every method except `GET`, `HEAD`, `OPTIONS` and `TRACE`, so never change data with those.
- It is only sent to URLs inside `baseURL`, checked after your interceptors. Other requests are sent without it.
- Requests with the token don't follow redirects: a 3xx comes back as an `error`, which in a browser has status `0` and no `location`. Pass `redirect: 'follow'` in a request to follow them anyway.
- `token` is called in every attempt and can return a promise. If it returns nothing, the request is not sent and you get an `error`.

#### Security notes

- Use `https://` in `baseURL`, so that nobody on the network can read or change your requests.
- When `fetch` follows a redirect to another server it drops `Authorization` and `Cookie`, but not custom headers such as `X-Api-Key`, nor the body of a 307 or 308. `allowAbsoluteUrls: false` or `redirect: 'manual'` prevents it.
- `result.error` and `showResponseErrorClassToString()` can include the URL and the response headers, `Set-Cookie` among them. Don't put secrets in URLs, and don't log these errors as they are or show them to your users.
- Validate `data` before trusting it: pass a schema to `toJson`, because the type in `toJson<T>()` is not checked at runtime. If you don't use one, turn on [`rejectDangerousKeys`](#rejecting-dangerous-keys-in-a-response).

### Timeout

Pass a `timeout` (in milliseconds) to the constructor to abort the request automatically. It is combined with any `signal` you pass to `fetchCustom`, so both can cancel the request.

```typescript
const fetcher = new FetchCustom({ timeout: 5000 });
const response = await fetcher.fetchCustom('https://api.example.com/data');
if (response.isTimeoutError) {
  console.error('Request timed out');
}
```

### Retry

Pass a `retry` option to retry failed requests. By default, a request is retried when it fails with a network error, a timeout, a `429`, or a `5xx` response, but only if its method is idempotent (`GET`, `HEAD`, `OPTIONS`, `PUT`, `DELETE`, `TRACE`): a `POST` or `PATCH` may have been applied before it failed, so repeating it could duplicate it. Use `retryOn` to choose yourself; it applies to every method. Invalid requests (such as a malformed URL) and errors thrown by an interceptor are not retried by default. Retrying stops when the `signal` you passed aborts, and a `ReadableStream` body is never retried because it can only be read once.

```typescript
const fetcher = new FetchCustom({
  retry: {
    attempts: 3, // total attempts, including the first one
    delayMs: 300, // base delay between attempts
    backoff: 'exponential', // 'fixed' (default) or 'exponential'
    jitter: true, // optional: randomize each wait between 50% and 100%
    maxRetryAfterMs: 60_000, // longest `Retry-After` to wait for (default)
    // Optional: override which failures are retried
    retryOn: (error, response) => response.status === 503,
  },
});
await fetcher.fetchCustom('https://api.example.com/data');
```

When a `429` or `503` response carries a `Retry-After` header, in seconds or as a date, the next attempt waits at least that long, also when `retryOn` decides the retries. If it asks for more than `maxRetryAfterMs`, the response is returned at once: retrying earlier would only be rejected again. The `signal` you pass cancels the wait; `timeout` applies to each attempt and doesn't count it.

Use `jitter` when many clients may fail at the same time, so that they don't all retry at once.

### Response size limit

`toJson()`, `toText()` and `toBlob()` read up to 100 MB, so that a broken or malicious server can't exhaust the memory of your application. A larger body stops downloading and comes back as an `error`. The limit counts the decompressed size. Lower it if you know how large your responses are:

```typescript
const fetcher = new FetchCustom({ maxResponseBytes: 1_000_000 }); // 1 MB
```

Use `Infinity` to remove the limit. For large downloads, it is better to read `result.response.body` as a stream, which has no limit and does not keep everything in memory.

### Logging

Nothing is logged by default. Pass `isShowLogsFetch: true` to log the duration and failures of every request to the console:

```text
RESPONSE_FETCH_ERR GET https://api.example.com/users?*** -> 401 Unauthorized
Fetch took 35 ms
```

Logs leave out what may be secret: the user, password, query string and fragment of the URL, headers, bodies and error messages. The path is logged, so don't put secrets in it. For the full details of a failure, use `result.error`.

### OpenTelemetry

The `fetch` of Node.js already has an official instrumentation, [`@opentelemetry/instrumentation-undici`](https://www.npmjs.com/package/@opentelemetry/instrumentation-undici), which creates a span for each request and sends the `traceparent` header. It works with this library as it is.

What it can't know is that several requests are attempts of the same call. Pass a `tracer` to group them:

```typescript
import { trace } from '@opentelemetry/api';

const api = new FetchCustom({
  baseURL: 'https://api.example.com/v1',
  retry: { attempts: 3 },
  tracer: trace.getTracer('my-app'),
});
```

```text
FetchCustom GET          fetchcustom.attempts=2
├─ GET                   503
├─ (event) fetchcustom.retry
└─ GET                   200
```

Each call creates one span, which ends when the response headers arrive:

| Attribute                                           | Value                                                                                                                                        |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `http.request.method`, `server.address`, `url.path` | What was requested, before interceptors                                                                                                      |
| `http.response.status_code`                         | Only if the server answered                                                                                                                  |
| `error.type`                                        | Only if the call failed: the status (`503`), `NetworkError`, `TimeoutError`, `AbortError`, `SecurityError`, `DOMException` or `RequestError` |
| `fetchcustom.attempts`                              | How many times it was sent                                                                                                                   |

Each retry adds a `fetchcustom.retry` event with `fetchcustom.retry.count`, `fetchcustom.retry.delay_ms` and `fetchcustom.retry.reason`, the type of the error that caused it.

Errors follow the [semantic conventions of OpenTelemetry](https://opentelemetry.io/docs/specs/semconv/http/http-spans/#status):

| The call ended with                        | Span status                                              |
| ------------------------------------------ | -------------------------------------------------------- |
| 2xx, or a 3xx that was not followed        | Unset                                                    |
| 4xx or 5xx                                 | `Error`                                                  |
| A network error                            | `Error`, described by its code, such as `ECONNREFUSED`   |
| A timeout or an invalid request            | `Error`                                                  |
| A request you cancelled with your `signal` | Unset, as it was on purpose                              |
| Success after a retry                      | Unset, as the failed attempts are not errors of the call |

The message of an error is left out, as it may hold secrets. To record the failure yourself, `result.error.type` has the same value as `error.type`, and `result.error.cause` the original error:

```typescript
if (!result.ok) {
  failures.add(1, { 'error.type': result.error?.type }); // a counter of yours
}
```

This span has no query string, headers, bodies or error messages. The path is included, so don't put secrets in it. **The official instrumentation does record the query string**: if yours may hold secrets, hide it there with its `requestHook`:

```typescript
new UndiciInstrumentation({
  requestHook: (span, request) => {
    const url = new URL(request.path, request.origin);
    if (!url.search) return;
    for (const key of [...url.searchParams.keys()])
      url.searchParams.set(key, 'REDACTED');
    span.setAttributes({ 'url.full': url.href, 'url.query': url.search });
  },
});
```

### Interceptors

Use `interceptors.request` to modify the request before it is sent, and `interceptors.response` to inspect or transform the response before it is used.

```typescript
const fetcher = new FetchCustom({
  interceptors: {
    request: (input, init) => ({
      input,
      init: {
        ...init,
        headers: { ...init?.headers, Authorization: 'Bearer <token>' },
      },
    }),
    response: (response) => {
      console.log('status', response.status);
      return response;
    },
  },
});
await fetcher.fetchCustom('https://api.example.com/data');
```

### Fast body serialization with `fast-json-stringify`

This feature needs the optional package `fast-json-stringify`, which is not installed with `fetchcustom-vsm`:

```bash
npm i fast-json-stringify
```

By default, object/array bodies are serialized with the native `JSON.stringify`, which is fast enough for typical request payloads. If you serialize the same shape of body very frequently and want to shave off native serialization time, pass a `bodySchema` (a [`fast-json-stringify`](https://github.com/fastify/fast-json-stringify) JSON Schema) to compile and cache a dedicated serializer for it:

```typescript
const userSchema = {
  title: 'User',
  type: 'object',
  properties: {
    name: { type: 'string' },
    age: { type: 'integer' },
  },
};

const fetcher = new FetchCustom();
await fetcher.fetchCustom('https://api.example.com/users', {
  method: 'POST',
  body: { name: 'Ada', age: 30 },
  bodySchema: userSchema,
});
```

Reuse the same `bodySchema` object reference across calls so the compiled serializer is cached instead of recompiled on every request.

### Rejecting dangerous keys in a response

Copying or merging an object that comes from another API can change its prototype, if that API is malicious or was compromised:

```typescript
// The API answers {"name":"Ada","__proto__":{"isAdmin":true}}
const user = Object.assign({}, data);
user.isAdmin; // true
```

With `rejectDangerousKeys`, `toJson()` returns an `error` instead:

```typescript
const api = new FetchCustom({ rejectDangerousKeys: true });

const { error } = await (await api.get('/users/1')).toJson();
// error: The response contains a dangerous key: __proto__
```

- It rejects `__proto__`, and `constructor` if it contains `prototype`, at any depth. A field that is just called `constructor` is accepted.
- It is checked before the schema you pass to `toJson`. `result.ok` is still `true`, and the request is not retried.
- It is off by default, and only applies to `toJson()`: not to `toText()`, `toBlob()` or `result.response`.

**It does not look for SQL or HTML**, which can be valid data. Use parameterized queries and escape what you show, and pass a schema to `toJson` to accept only the fields you expect.

### Stripping dangerous keys from the body

`FetchCustom` does not merge the body into any shared object, so `__proto__`/`constructor`/`prototype` keys in it cannot pollute this library's own state. If you're calling a downstream API that you know merges the JSON body it receives in an unsafe way, you can opt into stripping those keys as defense-in-depth before the body leaves your app:

```typescript
const fetcher = new FetchCustom({ stripDangerousKeys: true });
await fetcher.fetchCustom('https://api.example.com/data', {
  method: 'POST',
  body: untrustedBody,
});
```

This is off by default, since it would otherwise reject a legitimate field that happens to be named `constructor` (e.g. a car's `constructor: 'Ford'`). It only protects the receiving server against its own unsafe merge of the body — it is not a substitute for sanitizing that server's input, and it has nothing to do with XSS: this library sends bytes over HTTP, it does not render anything into a DOM, so escaping HTML/script content here would only corrupt legitimate payloads (code snippets, HTML content, etc.) without preventing XSS, which must be handled at the point where data is rendered.

When enabled, it also caps how deep it will recurse into the body (20 levels). A body nested past that limit — or a circular reference, which keeps increasing the depth on every pass instead of terminating — makes `fetchCustom` fail with a `ResponseError` you can inspect in `result.error`, instead of recursing indefinitely and blocking the event loop or overflowing the stack.

### Tuning keep-alive with a custom dispatcher

Node's native `fetch` already reuses (keeps alive) and pools connections to the same host by default — you don't need to do anything for that. If you want to tune it (pool size, keep-alive timeout, TLS options, etc.), install [`undici`](https://undici.nodejs.org) and pass your own `Agent` as `dispatcher`:

```typescript
import { Agent } from 'undici';

const keepAliveAgent = new Agent({
  keepAliveTimeout: 10_000,
  connections: 50,
});

// Create the Agent once and share it between FetchCustom instances — a fresh
// Agent per call would create a new connection pool every time, defeating
// keep-alive instead of tuning it.
const fetcher = new FetchCustom({ dispatcher: keepAliveAgent });
await fetcher.fetchCustom('https://api.example.com/data');
```

You can also override it for a single call by passing `dispatcher` directly to `fetchCustom`. This isn't a proxy — `dispatcher` only controls how _this_ client manages its own connections. To actually route requests through an HTTP proxy, pass an `undici.ProxyAgent` instead; that's a different (and separately installed) concern from keep-alive tuning.

## Error Handling

If the fetch request returns a non-OK status (HTTP status code outside the 2xx range), `fetchCustom` does not throw: the result it returns holds a `ResponseError`, with details such as `status`, `statusText`, `url` and `headers`. Network errors, timeouts and invalid requests are reported the same way.

```typescript
const result = await fetcher.fetchCustom('https://api.example.com/data');
if (result.error) {
  console.error(result.error.status, result.error.statusText);
  // `toJson()` returns this same error. To read what the server sent with it,
  // use the native response:
  const details = await result.response.json();
}
```

## How it is tested

Every pull request runs the build, the format check, the type tests and the whole test suite on Node.js 22, 24 and 26. [CodeQL](https://codeql.github.com), the code analysis of GitHub, looks for known kinds of security problems in the code and in the workflows.

The suite includes **fuzz tests**, which use [`fast-check`](https://fast-check.dev) to generate unusual inputs and check what must always be true. Among others:

- With `allowAbsoluteUrls: false`, no URL leaves `baseURL`.
- The CSRF token never reaches another server.
- Secrets in the URL, headers, body and errors don't appear in logs or traces.
- No request or response body makes the library throw.
- With `rejectDangerousKeys`, no accepted response changes a prototype when merged.

```bash
pnpm test     # everything, with the same fuzz inputs every time
pnpm run fuzz # 20,000 random inputs for each property
```

When a fuzz test fails, it prints the smallest input that breaks it and a seed. Run `FUZZ_SEED=<seed> pnpm run fuzz` to repeat it. On Windows, use Git Bash or WSL.

## Migrating from 4.x to 5.x

- **Node.js 22 or later is required.**
- **`toJson()`, `toText()` and `toBlob()` return the failure as `error` when the request failed.** Before, they returned the body of the error response as `data`, with no `error`. To read that body, use the native response:

  ```typescript
  const result = await fetcher.fetchCustom(url);
  const { data, error } = await result.toJson();
  if (error) {
    const details = await result.response.json(); // what the server sent
  }
  ```

- **`fast-json-stringify` is no longer installed for you.** If you use `bodySchema`, run `npm i fast-json-stringify`.

## Migrating from 3.x to 4.x

- **Read results from the returned value, not from the instance.** `response`, `fetchTimeMs`, `domException`, the `is...Error` flags, `showResponseErrorClass()`, `showResponseErrorClassToString()`, `toJson()`, `toText()` and `toBlob()` moved from `FetchCustom` to the `FetchResult` returned by `fetchCustom`. In plain JavaScript, `fetcher.isTimeoutError` is now `undefined`, so a leftover check fails silently.

  ```typescript
  // 3.x
  await fetcher.fetchCustom(url);
  if (fetcher.isTimeoutError) {
    /* ... */
  }

  // 4.x
  const result = await fetcher.fetchCustom(url);
  if (result.isTimeoutError) {
    /* ... */
  }
  ```

- **`POST` and `PATCH` are no longer retried by default.** To retry them too: `retryOn: (error, response) => response.status === 408 || response.status >= 500`.
- **Logs are off by default.** Pass `isShowLogsFetch: true` to get them back.
- **Only the package root can be imported.** Deep imports such as `fetchcustom-vsm/dist/FetchCustom.js` no longer resolve; everything public is exported from `fetchcustom-vsm`.

### 🌐 Important Links

-Homepage: https://github.com/Smejia11/FetchCustom

-Repository: git+https://github.com/Smejia11/FetchCustom.git

-Issues: https://github.com/Smejia11/FetchCustom/issues

### 🤝 Contributing

Contributions are welcome.

Fork the project

Create your feature branch (git checkout -b feature/AmazingFeature)

Execute

```bash
npm run format
```

or

```
pnpm run format
```

Commit your changes (git commit -m 'Add some AmazingFeature')

Push to the branch (git push origin feature/AmazingFeature)

If your change affects the published package, describe it with `pnpm changeset`

Open a Pull Request

### 🚀 Releasing

Releases are published to npm by the `Release` workflow. When a PR with changesets is merged into `master`, it opens a "Version Packages" PR with the new version and changelog. Merging that PR publishes the package.

## License

MIT
