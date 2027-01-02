import * as fc from 'fast-check';
import { format } from 'node:util';
import { createContext, runInContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FetchCustom,
  FetchResult,
  ValidationError,
  type FetchCustomRequestInit,
  type StandardSchemaIssue,
  type Tracer,
} from '../src/index';

// `pnpm test` always tries the same inputs, so that it can't fail by chance.
// `pnpm run fuzz` tries many more, different each time. When a property fails,
// fast-check prints the seed: run `FUZZ_SEED=<seed> pnpm run fuzz` to repeat it.
const numRuns = Number(process.env.FUZZ_RUNS ?? 300);
const seed = process.env.FUZZ_SEED ?? (process.env.FUZZ_RUNS ? undefined : 1);
const options = { numRuns, ...(seed && { seed: Number(seed) }) };
const TIMEOUT_MS = 120_000;

const check = <T>(
  arbitrary: fc.Arbitrary<T>,
  property: (value: T) => Promise<void> | void,
) =>
  fc.assert(
    fc.asyncProperty(arbitrary, async (value) => property(value)),
    options,
  );

const anyString = fc.string({ unit: 'binary', maxLength: 30 });

/** URLs made of the pieces that usually fool the checks on them. */
const urlPieces = fc
  .array(
    fc.oneof(
      {
        weight: 4,
        arbitrary: fc.constantFrom(
          ...['/', '//', '\\', '..', '.', '%2e', '%2E%2e', '%2f', '%5c', '%00'],
          ...[
            '@',
            ':',
            '?',
            '#',
            '&',
            ';',
            ' ',
            '\t',
            '\n',
            '\r',
            '\0',
            '\u3002',
          ],
          ...['http:', 'https:', 'HTTPS://', 'https:/', 'data:', 'javascript:'],
          ...['evil.example', 'api.example.com', 'v1', 'v1x', 'admin', '127.1'],
        ),
      },
      { weight: 1, arbitrary: anyString },
    ),
    { maxLength: 8 },
  )
  .map((parts) => parts.join(''));

/** Also after a start that is almost right: same path, another origin... */
const trickyUrl = fc
  .tuple(
    fc.constantFrom(
      ...['', '', '', '../v1x', '../v1/', 'https://api.example.com/v1'],
      ...['https://evil.example/v1/', 'http://api.example.com/v1/'],
      ...['https://api.example.com:444/v1/', '//evil.example/v1/'],
      ...['https://api.example.com@evil.example/v1/'],
      ...['https://api.example.com.evil.example/v1/'],
    ),
    urlPieces,
  )
  .map((parts) => parts.join(''));

const query: fc.Arbitrary<
  Record<
    string,
    string | number | boolean | null | undefined | (string | null)[]
  >
> = fc.dictionary(
  anyString,
  fc.oneof(
    anyString,
    fc.double(),
    fc.boolean(),
    fc.constantFrom(null, undefined),
    fc.array(fc.option(anyString), { maxLength: 4 }),
  ),
  { maxKeys: 5 },
);

const method = fc.constantFrom('GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE');

describe('fuzzing', { timeout: TIMEOUT_MS }, () => {
  let sent: Request[] = [];
  let reply: () => Response = () => new Response('{}');

  beforeEach(() => {
    sent = [];
    reply = () => new Response('{}');
    // Builds the request as the real one does, so invalid ones are rejected.
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      sent.push(new Request(input, init));
      return reply();
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const BASES = ['https://api.example.com/v1', 'https://api.example.com/v1/'];
  const isInside = (url: string) => {
    const { origin, pathname } = new URL(url);
    return (
      origin === 'https://api.example.com' &&
      (pathname === '/v1' || pathname.startsWith('/v1/'))
    );
  };

  it('should never leave baseURL with allowAbsoluteUrls: false', () =>
    check(
      fc.tuple(trickyUrl, fc.constantFrom(...BASES), fc.option(query)),
      async ([url, baseURL, params]) => {
        sent = [];
        const api = new FetchCustom({ baseURL, allowAbsoluteUrls: false });
        const result = await api.get(url, { query: params ?? undefined });
        expect(sent).toHaveLength(result.ok ? 1 : 0);
        for (const request of sent) {
          expect(isInside(request.url)).toBe(true);
          expect(request.redirect).toEqual('manual');
        }
      },
    ));

  it('should only send the CSRF token inside baseURL', () =>
    check(
      fc.tuple(
        fc.oneof(
          trickyUrl,
          trickyUrl.map((url) => `${BASES[0]}${url}`),
        ),
        method,
      ),
      async ([url, verb]) => {
        sent = [];
        const csrf = { token: () => 'token' };
        const api = new FetchCustom({ baseURL: BASES[0], csrf });
        await api.fetchCustom(url, { method: verb });
        for (const request of sent) {
          const isSafe = verb === 'GET' || verb === 'HEAD';
          expect(request.headers.has('X-CSRF-Token')).toBe(
            !isSafe && isInside(request.url),
          );
        }
      },
    ));

  it('should send the query it receives and change nothing else', () =>
    check(
      fc.tuple(
        query,
        fc.constantFrom('', '?', '?a=1', '?a=1&'),
        fc.constantFrom('', '#x?y&z'),
      ),
      async ([params, search, hash]) => {
        sent = [];
        const url = `https://x.example/p${search}${hash}`;
        const result = await new FetchCustom().get(url, { query: params });
        expect(result.error).toBeUndefined();
        const expected = [...new URL(url).searchParams];
        for (const [key, value] of Object.entries(params)) {
          for (const item of Array.isArray(value) ? value : [value]) {
            if (item == null) continue;
            expected.push([key.toWellFormed(), String(item).toWellFormed()]);
          }
        }
        const final = new URL(sent[0]!.url);
        expect([...final.searchParams]).toEqual(expected);
        expect(final.origin + final.pathname).toEqual('https://x.example/p');
        expect(final.hash).toEqual(hash);
      },
    ));

  it('should never throw, whatever the request is', () =>
    check(
      fc.record({
        url: fc.oneof(trickyUrl, anyString, fc.webUrl()),
        method: fc.oneof(method, anyString),
        headers: fc.dictionary(anyString, anyString, { maxKeys: 3 }),
        body: fc.oneof(
          anyString,
          fc.object({ withBigInt: true, withNullPrototype: true }),
          fc.constantFrom(null, undefined),
        ),
        query: fc.dictionary(anyString, fc.anything(), { maxKeys: 3 }),
      }),
      async ({ url, ...init }) => {
        const request = init as FetchCustomRequestInit;
        const api = new FetchCustom({ stripDangerousKeys: true });
        const result = await api.fetchCustom(url, request);
        expect(result).toBeInstanceOf(FetchResult);
        expect(result.ok).toBe(result.error === undefined);
      },
    ));

  it('should never log or trace a secret', () => {
    const SECRET = 'S3CR3T';
    const lines: string[] = [];
    for (const name of ['log', 'error', 'warn', 'info', 'debug'] as const) {
      vi.spyOn(console, name).mockImplementation((...args) => {
        lines.push(format(...args));
      });
    }
    const record = (...args: unknown[]) => lines.push(JSON.stringify(args));
    const span = {
      setAttributes: record,
      addEvent: record,
      setStatus: record,
      end: () => {},
    };
    const tracer = {
      startActiveSpan: (name: string, opts: object, fn: Function) => {
        record(name, opts);
        return fn(span);
      },
    } as unknown as Tracer;
    const noise = anyString.map((text) =>
      encodeURIComponent(text.toWellFormed()),
    );
    return check(
      fc.record({
        scheme: fc.constantFrom('https', 'http', 'HTTPS', 'ftp', 'x y'),
        host: fc.constantFrom('x.example', '[::1]', 'bad host', '', 'x:99999'),
        noise,
        header: anyString,
        verb: fc.oneof(method, anyString),
        status: fc.constantFrom(200, 302, 404, 503),
        failure: fc.constantFrom('none', 'network', 'abort'),
      }),
      async ({ scheme, host, noise, header, verb, status, failure }) => {
        lines.length = 0;
        const url = `${scheme}://${noise}:${SECRET}@${host}/p?${noise}=${SECRET}#${SECRET}`;
        reply = () => {
          if (failure === 'network') {
            throw new TypeError('fetch failed', { cause: new Error(SECRET) });
          }
          if (failure === 'abort') throw new DOMException(SECRET, 'AbortError');
          return new Response(null, {
            status,
            headers: { 'Set-Cookie': SECRET, Location: `/${SECRET}` },
          });
        };
        const api = new FetchCustom({ isShowLogsFetch: true, tracer });
        await api.fetchCustom(url, {
          method: verb,
          headers: { Authorization: SECRET + header },
          body: { password: SECRET },
          query: { token: SECRET },
        });
        // A URL without credentials gets past the check of `fetch` on them.
        await api.get(`https://x.example/p?${noise}=${SECRET}#${SECRET}`, {
          headers: { Authorization: SECRET + header },
        });
        expect(lines.length).toBeGreaterThan(0);
        expect(lines.join('\n')).not.toContain(SECRET);
      },
    );
  });

  it('should send a JSON body as it is, without the dangerous keys', () => {
    const DANGEROUS = ['__proto__', 'constructor', 'prototype'];
    const key = fc.oneof(anyString, fc.constantFrom(...DANGEROUS));
    const { value } = fc.letrec((tie) => ({
      value: fc.oneof(
        { maxDepth: 5 },
        fc.oneof(anyString, fc.integer(), fc.boolean(), fc.constant(null)),
        fc.array(tie('value'), { maxLength: 3 }),
        // JSON.parse, unlike `{}`, creates an own `__proto__` key.
        fc
          .array(fc.tuple(key, tie('value')), { maxLength: 3 })
          .map((entries) =>
            JSON.parse(
              `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)}`).join()}}`,
            ),
          ),
      ),
    }));
    const body = value.filter((v) => typeof v === 'object' && v !== null);
    return check(fc.tuple(body, fc.boolean()), async ([data, strip]) => {
      sent = [];
      const before = JSON.stringify(data);
      const api = new FetchCustom({ stripDangerousKeys: strip });
      const result = await api.post('https://x.example', data as object);
      expect(result.error).toBeUndefined();
      const text = await sent[0]!.text();
      // The reviver sees every key, and returning undefined removes it.
      const expected = strip
        ? JSON.stringify(
            JSON.parse(before, (k, v) =>
              DANGEROUS.includes(k) ? undefined : v,
            ),
          )
        : before;
      expect(text).toEqual(expected);
      expect(JSON.stringify(data)).toEqual(before);
      expect(sent[0]!.headers.get('Content-Type')).toEqual('application/json');
    });
  });

  it('should never wait longer than it should, whatever Retry-After is', () => {
    const delays: unknown[] = [];
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      done: () => void,
      ms: number,
    ) => {
      delays.push(ms);
      queueMicrotask(done);
      return 0;
    }) as unknown as typeof setTimeout);
    const printable = fc.string({ unit: 'grapheme-ascii' });
    return check(
      fc.record({
        header: fc.oneof(
          printable,
          fc.nat({ max: 200 }).map(String),
          fc.double().map(String),
          fc.bigInt().map(String),
          fc.date({ noInvalidDate: true }).map((date) => date.toUTCString()),
          fc
            .nat({ max: 200_000 })
            .map((ms) => new Date(Date.now() + ms).toUTCString()),
        ),
        maxRetryAfterMs: fc.constantFrom(undefined, 0, 1000, 100_000, Infinity),
        status: fc.constantFrom(429, 503),
      }),
      async ({ header, maxRetryAfterMs, status }) => {
        sent = [];
        delays.length = 0;
        reply = () =>
          new Response(null, { status, headers: { 'Retry-After': header } });
        const retry = { attempts: 2, delayMs: 10, maxRetryAfterMs };
        await new FetchCustom({ retry }).get('https://x.example');
        expect(sent).toHaveLength(delays.length + 1);
        const max = Math.min(maxRetryAfterMs ?? 60_000, 2 ** 31 - 1);
        for (const delay of delays) {
          expect(delay).toBeGreaterThanOrEqual(10);
          expect(delay).toBeLessThanOrEqual(Math.max(10, max));
        }
      },
    );
  });

  it('should read any bytes like JSON.parse, without throwing', () =>
    check(
      fc.oneof(
        fc.uint8Array({ maxLength: 50 }),
        fc.json().map((text) => new TextEncoder().encode(text)),
        // Almost valid: a JSON that was cut.
        fc
          .tuple(fc.json(), fc.nat({ max: 20 }))
          .map(([text, n]) => new TextEncoder().encode(text).slice(0, -n)),
      ),
      async (bytes) => {
        reply = () => new Response(bytes as Uint8Array<ArrayBuffer>);
        const result = await new FetchCustom().get('https://x.example');
        const { data, error } = await result.toJson();
        let expected: unknown;
        let isValid = true;
        try {
          expected = JSON.parse(new TextDecoder().decode(bytes));
        } catch {
          isValid = false;
        }
        expect(error === undefined).toBe(isValid);
        expect(data).toEqual(expected);
      },
    ));

  it('should apply maxResponseBytes however the body is split', () =>
    check(
      fc.tuple(
        fc.array(fc.uint8Array({ maxLength: 20 }), { maxLength: 8 }),
        fc.nat({ max: 100 }),
      ),
      async ([chunks, maxResponseBytes]) => {
        reply = () =>
          new Response(
            new ReadableStream({
              start(controller) {
                for (const chunk of chunks) controller.enqueue(chunk);
                controller.close();
              },
            }),
          );
        const api = new FetchCustom({ maxResponseBytes });
        const { data, error } = await (
          await api.get('https://x.example')
        ).toBlob();
        const all = Buffer.concat(chunks);
        if (all.length > maxResponseBytes) {
          expect(data).toBeUndefined();
          expect(error?.message).toContain('maxResponseBytes');
        } else {
          expect(Buffer.from(await data!.arrayBuffer()).equals(all)).toBe(true);
        }
      },
    ));

  it('should describe any issue of a schema', () =>
    check(
      fc.array(
        fc.record(
          {
            message: anyString,
            path: fc.array(
              fc.oneof(
                anyString,
                fc.integer(),
                fc.constant(Symbol('s')),
                fc.record({ key: anyString }),
              ),
            ),
          },
          { requiredKeys: ['message'] },
        ),
        { minLength: 1 },
      ),
      async (issues: StandardSchemaIssue[]) => {
        const result = await new FetchCustom().get('https://x.example');
        const { error } = await result.toJson({
          '~standard': {
            version: 1,
            vendor: 'x',
            validate: () => ({ issues }),
          },
        });
        expect(error).toBeInstanceOf(ValidationError);
        expect((error as ValidationError).issues).toBe(issues);
      },
    ));

  it('should not let a response pollute a prototype', () => {
    const key = fc.oneof(
      anyString,
      fc.constantFrom('__proto__', 'constructor', 'prototype', 'a'),
    );
    const { json } = fc.letrec<{ json: string }>((tie) => ({
      json: fc.oneof(
        { maxDepth: 5 },
        fc
          .oneof(anyString, fc.integer(), fc.constant(null))
          .map((value) => JSON.stringify(value)),
        fc.array(tie('json'), { maxLength: 3 }).map((items) => `[${items}]`),
        fc
          .array(fc.tuple(key, tie('json')), { maxLength: 3 })
          .map(
            (entries) =>
              `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${v}`)}}`,
          ),
      ),
    }));
    const attack = fc
      .tuple(
        fc.constantFrom(
          '{"__proto__":{"x":1}}',
          '{"constructor":{"prototype":{"x":1}}}',
        ),
        fc.array(fc.constantFrom('a', 'b'), { maxLength: 4 }),
      )
      .map(([body, path]) =>
        path.reduce((inner, name) => `{"${name}":${inner}}`, body),
      );
    // A careless merge, as many applications have. In its own context, so that
    // it can't pollute the one of the tests.
    const context = createContext({});
    const isPolluted = runInContext(
      `(json) => {
        const merge = (target, source) => {
          for (const key of Object.keys(source)) {
            const value = source[key];
            const isObject = Object(value) === value;
            if (!isObject || Object(target[key]) !== target[key]) {
              // Some built-in properties can't be written.
              try { target[key] = isObject ? {} : value } catch { continue }
            }
            if (isObject && target[key]) merge(target[key], value);
          }
        };
        const before = Object.getOwnPropertyNames(Object.prototype);
        const source = JSON.parse(json);
        if (Object(source) === source) merge({}, source);
        const added = Object.getOwnPropertyNames(Object.prototype)
          .filter((name) => !before.includes(name));
        for (const name of added) delete Object.prototype[name];
        return added.length > 0;
      }`,
      context,
    ) as (json: string) => boolean;
    const api = new FetchCustom({ rejectDangerousKeys: true });
    const body = fc.oneof({ weight: 4, arbitrary: json }, attack);
    return check(body, async (body) => {
      reply = () => new Response(body);
      const { data, error } = await (
        await api.get('https://x.example')
      ).toJson();
      if (isPolluted(body)) expect(error).toBeDefined();
      if (!error) expect(data).toEqual(JSON.parse(body));
      // Nothing is rejected without a reason.
      else expect(body).toMatch(/"__proto__":|"constructor":.*"prototype":/);
    });
  });
});
