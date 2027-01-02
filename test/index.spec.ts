import http from 'node:http';
import { getEventListeners } from 'node:events';
import type { AddressInfo } from 'node:net';
import { format } from 'node:util';
import { gzipSync } from 'node:zlib';
import {
  FetchCustom,
  FetchResult,
  ResponseError,
  ValidationError,
  type FetchCustomOptions,
  type FetchCustomRequestInit,
  type QueryParams,
  type StandardSchema,
  type RetryOptions,
  type Tracer,
} from '../src/index';
import { SpanStatusCode } from '@opentelemetry/api';
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { z } from 'zod';
import TestServer from './utils/server';

describe('FetchCustom', () => {
  const local = new TestServer('localhost');
  let base = '';

  beforeEach(async () => {
    await local.start();
    local.requestCount = 0;
    local.receivedBodies = [];
    base = `http://${local.hostname}:${local.port}/`;
  });

  afterEach(async () => {
    return local.stop();
  });

  it('should make a successful request', async () => {
    const url = `${base}json-type`;
    const instance = new FetchCustom();
    const result = await instance.fetchCustom(url);
    expect(result).to.be.an.instanceof(FetchResult);
    expect(result.response).to.be.an.instanceof(Response);
    const { data } = await result.toJson();
    expect(data).toEqual({
      test: 'json',
    });
  });

  it('should make a successful request 400', async () => {
    const url = `${base}json-type-400-status`;
    const instance = new FetchCustom();
    const result = await instance.fetchCustom(url);
    expect(result).to.be.an.instanceof(FetchResult);
    expect(result.response).to.be.an.instanceof(Response);
    const { data, error } = await result.toJson();
    expect(data).toBeUndefined();
    expect(error).toBe(result.showResponseErrorClass());
    // What the server sent is still available.
    expect(await result.response.json()).toEqual({ test: 'json' });
  });

  it('should make a successful request validate isShowResponseErrorClass', async () => {
    const url = `${base}json-type-400-status`;
    const instance = new FetchCustom();
    const result = await instance.fetchCustom(url);
    expect(result).to.be.an.instanceof(FetchResult);
    expect(result.response).to.be.an.instanceof(Response);
    expect(result.showResponseErrorClass()?.status).toEqual(400);
  });

  it('should make a successful request validate isShowResponseErrorClassToString', async () => {
    const url = `${base}json-type-400-status`;
    const instance = new FetchCustom();
    const result = await instance.fetchCustom(url);
    expect(result).to.be.an.instanceof(FetchResult);
    expect(result.response).to.be.an.instanceof(Response);
    expect(result.showResponseErrorClassToString()).toContain('Status: 400');
  });

  it('should make a successful request validate options isShowLogsFetch', async () => {
    const url = `${base}json-type-400-status`;
    const instance = new FetchCustom({ isShowLogsFetch: false });
    const result = await instance.fetchCustom(url);
    expect(result).to.be.an.instanceof(FetchResult);
    expect(result.response).to.be.an.instanceof(Response);
    expect(instance._isShowLogsFetch).equal(false);
  });

  it('should timeOut', async () => {
    const url = `${base}json-type-time-out`;
    const instance = new FetchCustom();
    const result = await instance.fetchCustom(url, {
      signal: AbortSignal.timeout(50),
    });
    const res = await result.toJson();
    expect(res.data).toBeUndefined();
    expect(res.error).toBe(result.showResponseErrorClass());
    expect(result.isTimeoutError).equal(true);
  });

  it('should timeOut using the constructor timeout option', async () => {
    const url = `${base}json-type-time-out`;
    const instance = new FetchCustom({ timeout: 50, isShowLogsFetch: false });
    const result = await instance.fetchCustom(url);
    expect(result.isTimeoutError).equal(true);
  });

  it('should reset error flags between calls on the same instance', async () => {
    const instance = new FetchCustom({ isShowLogsFetch: false });
    const result = await instance.fetchCustom(`${base}json-type-time-out`, {
      signal: AbortSignal.timeout(50),
    });
    expect(result.isTimeoutError).equal(true);

    const second = await instance.fetchCustom(`${base}json-type`);
    expect(second.isTimeoutError).equal(false);
    expect(second.showResponseErrorClass()).toBeUndefined();
  });

  it('should retry on 5xx responses until it succeeds', async () => {
    local.failuresBeforeSuccess = 2;
    const url = `${base}flaky`;
    const instance = new FetchCustom({
      isShowLogsFetch: false,
      retry: { attempts: 3, delayMs: 1 },
    });
    const result = await instance.fetchCustom(url);
    const { data } = await result.toJson();
    expect(data).toEqual({ test: 'ok' });
    expect(local.requestCount).toEqual(3);
    expect(result.showResponseErrorClass()).toBeUndefined();
  });

  it('should stop retrying after exhausting attempts', async () => {
    const url = `${base}always-fails`;
    const instance = new FetchCustom({
      isShowLogsFetch: false,
      retry: { attempts: 3, delayMs: 1 },
    });
    const result = await instance.fetchCustom(url);
    expect(result.showResponseErrorClass()?.status).toEqual(503);
  });

  it('should run request and response interceptors', async () => {
    const url = `${base}json-type`;
    const seen: string[] = [];
    const instance = new FetchCustom({
      isShowLogsFetch: false,
      interceptors: {
        request: (input, init) => {
          seen.push('request');
          return {
            input,
            init: { ...init, headers: { ...init?.headers, 'X-Test': '1' } },
          };
        },
        response: (response) => {
          seen.push('response');
          return response;
        },
      },
    });
    const result = await instance.fetchCustom(url);
    expect(seen).toEqual(['request', 'response']);
    expect(result.response?.ok).equal(true);
  });

  it('should serialize the body with fast-json-stringify when bodySchema is provided', async () => {
    const url = `${base}echo`;
    const bodySchema = {
      title: 'Payload',
      type: 'object',
      properties: {
        name: { type: 'string' },
        age: { type: 'integer' },
      },
    };
    const instance = new FetchCustom({ isShowLogsFetch: false });
    const result = await instance.fetchCustom(url, {
      method: 'POST',
      body: { name: 'Ada', age: 30 },
      bodySchema,
    });
    const { data } = await result.toJson<{ receivedBody: string }>();
    expect(JSON.parse(data!.receivedBody)).toEqual({ name: 'Ada', age: 30 });
  });

  it('should keep dangerous keys as-is by default (stripDangerousKeys is opt-in)', async () => {
    const url = `${base}echo`;
    const body = JSON.parse(
      '{"name":"Ada","__proto__":{"polluted":true},"nested":{"prototype":{"x":1},"safe":"ok"}}',
    );
    const instance = new FetchCustom({ isShowLogsFetch: false });
    const result = await instance.fetchCustom(url, {
      method: 'POST',
      body: body,
    });
    const { data } = await result.toJson<{ receivedBody: string }>();
    expect(data!.receivedBody).toContain('__proto__');
    expect(data!.receivedBody).toContain('prototype');
  });

  it('should strip __proto__/constructor/prototype keys when stripDangerousKeys is enabled', async () => {
    const url = `${base}echo`;
    const body = JSON.parse(
      '{"name":"Ada","__proto__":{"polluted":true},"nested":{"prototype":{"x":1},"safe":"ok"}}',
    );
    const instance = new FetchCustom({
      isShowLogsFetch: false,
      stripDangerousKeys: true,
    });
    const result = await instance.fetchCustom(url, {
      method: 'POST',
      body: body,
    });
    const { data } = await result.toJson<{ receivedBody: string }>();
    expect(data!.receivedBody).not.toContain('__proto__');
    expect(data!.receivedBody).not.toContain('prototype');
    expect(JSON.parse(data!.receivedBody)).toEqual({
      name: 'Ada',
      nested: { safe: 'ok' },
    });
  });

  it('should reject a body nested deeper than the strip limit instead of recursing forever', async () => {
    const url = `${base}echo`;
    let deeplyNested: Record<string, unknown> = { value: 'bottom' };
    for (let i = 0; i < 25; i++) {
      deeplyNested = { child: deeplyNested };
    }
    const instance = new FetchCustom({
      isShowLogsFetch: false,
      stripDangerousKeys: true,
    });
    const result = await instance.fetchCustom(url, {
      method: 'POST',
      body: deeplyNested,
    });
    expect(result.showResponseErrorClass()?.message).toContain('max depth');
  });

  it('should reject a circular body instead of recursing forever', async () => {
    const url = `${base}echo`;
    const circular: Record<string, unknown> = { name: 'Ada' };
    circular.self = circular;
    const instance = new FetchCustom({
      isShowLogsFetch: false,
      stripDangerousKeys: true,
    });
    const result = await instance.fetchCustom(url, {
      method: 'POST',
      body: circular,
    });
    expect(result.showResponseErrorClass()?.message).toContain('max depth');
  });

  it('should forward a default dispatcher from the constructor to fetch', async () => {
    const url = `${base}json-type`;
    const dispatcher = { name: 'fake-dispatcher' };
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const instance = new FetchCustom({ isShowLogsFetch: false, dispatcher });
    const result = await instance.fetchCustom(url);
    expect(fetchSpy.mock.calls[0]?.[1]).toMatchObject({ dispatcher });
    fetchSpy.mockRestore();
  });

  it('should let a per-call dispatcher override the constructor default', async () => {
    const url = `${base}json-type`;
    const defaultDispatcher = { name: 'default-dispatcher' };
    const callDispatcher = { name: 'call-dispatcher' };
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const instance = new FetchCustom({
      isShowLogsFetch: false,
      dispatcher: defaultDispatcher,
    });
    const result = await instance.fetchCustom(url, {
      dispatcher: callDispatcher,
    });
    expect(fetchSpy.mock.calls[0]?.[1]).toMatchObject({
      dispatcher: callDispatcher,
    });
    fetchSpy.mockRestore();
  });

  it('should clear error flags when a retry succeeds after a timeout', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new DOMException('timed out', 'TimeoutError'));
    const instance = new FetchCustom({
      isShowLogsFetch: false,
      retry: { attempts: 2, delayMs: 1 },
    });
    const result = await instance.fetchCustom(`${base}json-type`);
    fetchSpy.mockRestore();
    expect(result.response?.status).toEqual(200);
    expect(result.isTimeoutError).equal(false);
    expect(result.domException).toBeUndefined();
    expect(result.showResponseErrorClass()).toBeUndefined();
  });

  it('should stop waiting for the next retry when the signal aborts', async () => {
    const controller = new AbortController();
    const instance = new FetchCustom({
      isShowLogsFetch: false,
      retry: { attempts: 3, delayMs: 3000 },
    });
    setTimeout(() => controller.abort(), 100);
    const result = await instance.fetchCustom(`${base}always-fails`, {
      signal: controller.signal,
    });
    expect(result.fetchTimeMs).toBeLessThan(1500);
    expect(result.isAbortError).equal(true);
    expect(result.showResponseErrorClass()?.status).toEqual(408);
    expect(local.requestCount).toEqual(1);
  });

  it('should not retry once the signal of the caller has timed out', async () => {
    const retryOn = vi.fn(() => true);
    const instance = new FetchCustom({
      isShowLogsFetch: false,
      retry: { attempts: 3, delayMs: 1, retryOn },
    });
    const result = await instance.fetchCustom(`${base}json-type-time-out`, {
      signal: AbortSignal.timeout(50),
    });
    expect(result.isTimeoutError).equal(true);
    expect(retryOn).not.toHaveBeenCalled();
  });

  it('should still retry when the constructor timeout expires', async () => {
    const instance = new FetchCustom({
      isShowLogsFetch: false,
      timeout: 50,
      retry: { attempts: 2, delayMs: 1 },
    });
    const result = await instance.fetchCustom(`${base}json-type-time-out`);
    expect(result.isTimeoutError).equal(true);
    expect(local.requestCount).toEqual(2);
  });

  describe('headers with a JSON body', () => {
    const send = async (
      headers?: HeadersInit,
      input: string | Request = `${base}echo`,
    ) => {
      const instance = new FetchCustom({ isShowLogsFetch: false });
      const second = await instance.fetchCustom(input, {
        method: 'POST',
        body: { a: 1 },
        headers,
      });
      const { data } = await second.toJson<{
        headers: Record<string, string>;
      }>();
      return data!.headers;
    };

    it.each([
      ['plain object', () => ({ Authorization: 'Bearer x' })],
      ['Headers', () => new Headers({ Authorization: 'Bearer x' })],
      ['entries', () => [['Authorization', 'Bearer x']] as [string, string][]],
    ])('should keep headers given as %s', async (_name, build) => {
      const headers = await send(build());
      expect(headers.authorization).toEqual('Bearer x');
      expect(headers['content-type']).toEqual('application/json');
    });

    it('should keep the headers of a Request input', async () => {
      const request = new Request(`${base}echo`, {
        headers: { Authorization: 'Bearer x' },
      });
      const headers = await send(undefined, request);
      expect(headers.authorization).toEqual('Bearer x');
      expect(headers['content-type']).toEqual('application/json');
    });

    it('should respect a custom content-type whatever its casing', async () => {
      const headers = await send({
        'content-type': 'application/vnd.api+json',
      });
      expect(headers['content-type']).toEqual('application/vnd.api+json');
    });
  });

  describe('bodies with a "constructor" key', () => {
    const send = async (body: object, stripDangerousKeys: boolean) => {
      const instance = new FetchCustom({
        isShowLogsFetch: false,
        stripDangerousKeys,
      });
      const result = await instance.fetchCustom(`${base}echo`, {
        method: 'POST',
        body,
      });
      const { data } = await result.toJson<{ receivedBody: string }>();
      return JSON.parse(data!.receivedBody);
    };

    it('should strip it at the top level and when nested', async () => {
      const body = JSON.parse(
        '{"a":1,"constructor":{"prototype":{"x":1}},"list":[{"constructor":{"prototype":{"x":1}},"b":2}]}',
      );
      expect(await send(body, true)).toEqual({ a: 1, list: [{ b: 2 }] });
    });

    it('should send it as JSON when stripping is disabled', async () => {
      const body = { constructor: 'Ford', a: 1 };
      expect(JSON.stringify(await send(body, false))).toEqual(
        JSON.stringify(body),
      );
    });

    it('should serialize objects without a prototype', async () => {
      const body = Object.assign(Object.create(null), { a: 1 });
      expect(await send(body, true)).toEqual({ a: 1 });
    });
  });

  it('should return falsy bodies as data instead of throwing', async () => {
    const instance = new FetchCustom({ isShowLogsFetch: false });
    const result = await instance.fetchCustom(`${base}json-false`);
    expect(await result.toJson()).toEqual({ data: false, error: undefined });

    const second = await instance.fetchCustom(`${base}empty`);
    expect(await second.toText()).toEqual({ data: '', error: undefined });
  });

  it('should return an error when the body is not valid JSON', async () => {
    const instance = new FetchCustom({ isShowLogsFetch: false });
    const result = await instance.fetchCustom(`${base}empty`);
    const { data, error } = await result.toJson();
    expect(data).toBeUndefined();
    expect(error).toBeInstanceOf(SyntaxError);
  });

  it('should honor the signal of a Request when a timeout is configured', async () => {
    const instance = new FetchCustom({ isShowLogsFetch: false, timeout: 3000 });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 50);
    const result = await instance.fetchCustom(
      new Request(`${base}json-type-time-out`, { signal: controller.signal }),
    );
    expect(result.isAbortError).equal(true);
    expect(result.fetchTimeMs).toBeLessThan(1500);
  });

  describe('the signal of a request with a timeout', () => {
    // The caller's signal is joined with the timeout one. A signal reused
    // for many requests (a shutdown signal, say) must not collect a listener
    // per request: `AbortSignal.any` links to it weakly.
    const listenersOn = (signal: AbortSignal) =>
      getEventListeners(signal, 'abort').length;
    const withoutSignalAny = async (run: () => Promise<void>) => {
      const any = AbortSignal.any;
      Object.defineProperty(AbortSignal, 'any', {
        value: undefined,
        configurable: true,
      });
      try {
        await run();
      } finally {
        Object.defineProperty(AbortSignal, 'any', {
          value: any,
          configurable: true,
        });
      }
    };

    it('should not keep listeners on the signal after the request', async () => {
      const controller = new AbortController();
      const instance = new FetchCustom({
        isShowLogsFetch: false,
        timeout: 3000,
        retry: { attempts: 3, delayMs: 1 },
      });
      const result = await instance.get(`${base}always-fails`, {
        signal: controller.signal,
      });
      expect(local.requestCount).toEqual(3);
      expect(result.response.status).toEqual(503);
      expect(listenersOn(controller.signal)).toEqual(0);
    });

    it('should still be aborted by the signal during the wait for a retry', async () => {
      const controller = new AbortController();
      const instance = new FetchCustom({
        isShowLogsFetch: false,
        timeout: 3000,
        retry: { attempts: 3, delayMs: 200 },
      });
      setTimeout(() => controller.abort(), 50);
      const result = await instance.get(`${base}always-fails`, {
        signal: controller.signal,
      });
      expect(result.isAbortError).equal(true);
      expect(local.requestCount).toEqual(1);
    });

    it('should still be aborted while reading the body', async () => {
      // Headers at once, the end of the body much later.
      const url = local.mockResponse((res: http.ServerResponse) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.write('{"a":');
        const timer = setTimeout(() => res.end('1}'), 5000);
        res.on('close', () => clearTimeout(timer));
      });
      const controller = new AbortController();
      const instance = new FetchCustom({ timeout: 3000 });
      const result = await instance.fetchCustom(url, {
        signal: controller.signal,
      });
      expect(result.ok).equal(true);
      setTimeout(() => controller.abort(), 50);
      const { error } = await result.toText();
      expect(error).toBeInstanceOf(DOMException);
      expect(error?.name).toEqual('AbortError');
    });

    it('should join the signals without AbortSignal.any too', async () => {
      await withoutSignalAny(async () => {
        const controller = new AbortController();
        setTimeout(() => controller.abort(), 50);
        const result = await new FetchCustom({
          isShowLogsFetch: false,
          timeout: 3000,
        }).fetchCustom(`${base}json-type-time-out`, {
          signal: controller.signal,
        });
        expect(result.isAbortError).equal(true);
        expect(result.fetchTimeMs).toBeLessThan(1500);
      });
    });
  });

  describe('retrying a request with a one-shot body', () => {
    it('should send the body of a Request on every attempt', async () => {
      local.failuresBeforeSuccess = 2;
      const instance = new FetchCustom({
        isShowLogsFetch: false,
        retry: { attempts: 3, delayMs: 1 },
      });
      const result = await instance.fetchCustom(
        new Request(`${base}flaky-echo`, { method: 'PUT', body: 'hello' }),
      );
      expect(local.requestCount).toEqual(3);
      expect(local.receivedBodies).toEqual(['hello', 'hello', 'hello']);
      expect(result.response?.status).toEqual(200);
    });

    it('should report the real error when the body is a stream', async () => {
      const instance = new FetchCustom({
        isShowLogsFetch: false,
        retry: { attempts: 3, delayMs: 1 },
      });
      const init = {
        method: 'POST',
        body: new Blob(['hello']).stream(),
        duplex: 'half',
      };
      const result = await instance.fetchCustom(`${base}always-fails`, init);
      expect(result.showResponseErrorClass()?.status).toEqual(503);
      expect(local.requestCount).toEqual(1);
    });
  });

  describe('request errors versus network errors', () => {
    const retry = { attempts: 3, delayMs: 1 };

    it.each([
      ['a malformed URL', 'not a url', undefined],
      ['an invalid header', undefined, { headers: { 'bad header': 'x' } }],
      ['a GET with a body', undefined, { body: 'x' }],
    ])('should not retry %s', async (_name, url, init) => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      const instance = new FetchCustom({ isShowLogsFetch: false, retry });
      const result = await instance.fetchCustom(
        url ?? `${base}json-type`,
        init,
      );
      const calls = fetchSpy.mock.calls.length;
      fetchSpy.mockRestore();
      expect(calls).toEqual(1);
      expect(result.isNetworkError).equal(false);
      expect(result.response?.statusText).toEqual('RequestError');
    });

    it('should not retry when an interceptor throws', async () => {
      const instance = new FetchCustom({
        isShowLogsFetch: false,
        retry,
        interceptors: {
          response: () => {
            throw new TypeError('bug in the interceptor');
          },
        },
      });
      const result = await instance.fetchCustom(`${base}json-type`);
      expect(local.requestCount).toEqual(1);
      expect(result.isNetworkError).equal(false);
      expect(result.showResponseErrorClass()?.message).toEqual(
        'bug in the interceptor',
      );
    });

    it('should still retry when the connection is refused', async () => {
      const url = `${base}json-type`;
      await local.stop();
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      const instance = new FetchCustom({ isShowLogsFetch: false, retry });
      const result = await instance.fetchCustom(url, {
        method: 'PUT',
        body: { a: 1 },
      });
      const calls = fetchSpy.mock.calls.length;
      fetchSpy.mockRestore();
      await local.start();
      expect(calls).toEqual(3);
      expect(result.isNetworkError).equal(true);
      expect(result.response?.status).toEqual(599);
    });

    it('should treat a failed fetch inside an interceptor as a network error', async () => {
      const interceptor = vi.fn(async () => {
        await fetch('http://localhost:1/');
        return { input: base };
      });
      const instance = new FetchCustom({
        isShowLogsFetch: false,
        retry,
        interceptors: { request: interceptor },
      });
      const result = await instance.fetchCustom(`${base}json-type`);
      expect(result.isNetworkError).equal(true);
      expect(interceptor).toHaveBeenCalledTimes(3);
    });
  });

  it('should not print an unread body as "{}" in the error text', async () => {
    const instance = new FetchCustom({ isShowLogsFetch: false });
    const result = await instance.fetchCustom(`${base}json-type-400-status`);
    const text = result.showResponseErrorClassToString();
    expect(text).toContain('Status: 400');
    expect(text).not.toContain('Body:');
    // The body is still there for the caller to read.
    expect(await result.response.json()).toEqual({ test: 'json' });

    const error = result.showResponseErrorClass()!;
    error.body = { reason: 'bad' };
    expect(error.toStringResponseError()).toContain('Body: {"reason":"bad"}');
  });

  describe('independent results', () => {
    it('should not mix up concurrent requests of one instance', async () => {
      const { fetchCustom } = new FetchCustom();
      const [ok, bad, empty] = await Promise.all([
        fetchCustom(`${base}json-type`),
        fetchCustom(`${base}json-type-400-status`),
        fetchCustom(`${base}empty`),
      ]);
      expect(ok.response.status).toEqual(200);
      expect(ok.showResponseErrorClass()).toBeUndefined();
      expect((await ok.toJson()).data).toEqual({ test: 'json' });
      expect(bad.response.status).toEqual(400);
      expect(bad.showResponseErrorClass()?.status).toEqual(400);
      expect((await empty.toText()).data).toEqual('');
    });

    it('should keep a result unchanged after later calls', async () => {
      const fetcher = new FetchCustom({ timeout: 50 });
      const timedOut = await fetcher.fetchCustom(`${base}json-type-time-out`);
      const ok = await fetcher.fetchCustom(`${base}json-type`);
      expect(timedOut.isTimeoutError).toEqual(true);
      expect(timedOut.response.status).toEqual(408);
      expect(ok.isTimeoutError).toEqual(false);
    });
  });

  describe('default retries by method', () => {
    const retry = { attempts: 3, delayMs: 1 };
    const url = () => `${base}always-fails`;

    it.each([
      ['GET', 3],
      ['PUT', 3],
      ['delete', 3],
      ['POST', 1],
      ['PATCH', 1],
      ['post', 1],
    ])('should send a failing %s %i time(s)', async (method, times) => {
      await new FetchCustom({ retry }).fetchCustom(url(), { method });
      expect(local.requestCount).toEqual(times);
    });

    it('should use the method of a Request input', async () => {
      const request = new Request(url(), { method: 'POST' });
      await new FetchCustom({ retry }).fetchCustom(request);
      expect(local.requestCount).toEqual(1);
    });

    it('should use the method set by an interceptor', async () => {
      const fetcher = new FetchCustom({
        retry,
        interceptors: {
          request: (input, init) => ({
            input,
            init: { ...init, method: 'POST' },
          }),
        },
      });
      await fetcher.fetchCustom(url());
      expect(local.requestCount).toEqual(1);
    });

    it('should retry a POST when retryOn says so', async () => {
      const fetcher = new FetchCustom({
        retry: { ...retry, retryOn: (_error, res) => res?.status === 503 },
      });
      await fetcher.fetchCustom(url(), { method: 'POST' });
      expect(local.requestCount).toEqual(3);
    });

    it.each([NaN, 0, -1])('should send once with attempts: %d', async (n) => {
      await new FetchCustom({ retry: { attempts: n } }).fetchCustom(url());
      expect(local.requestCount).toEqual(1);
    });
  });

  it('should only log when asked to', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const url = `${base}json-type-400-status`;

    await new FetchCustom().fetchCustom(url);
    const silentCalls = log.mock.calls.length + error.mock.calls.length;
    await new FetchCustom({ isShowLogsFetch: true }).fetchCustom(url);
    const logCalls = log.mock.calls.length;
    const errorCalls = error.mock.calls.length;
    log.mockRestore();
    error.mockRestore();

    expect(silentCalls).toEqual(0);
    expect(logCalls).toEqual(1);
    expect(errorCalls).toEqual(1);
  });

  describe('waiting before a retry', () => {
    const now = new Date('2027-01-01T00:00:00Z');
    let fetchMock: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      vi.useFakeTimers({ now });
      fetchMock = vi.spyOn(globalThis, 'fetch');
    });

    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    // Fails once with the given response, then succeeds. Timers are fake, so
    // `fetchTimeMs` is exactly the time waited.
    const run = async (
      status: number,
      retryAfter: string | undefined,
      retry: Partial<RetryOptions> = {},
      init?: RequestInit,
    ) => {
      const headers = retryAfter ? { 'Retry-After': retryAfter } : undefined;
      fetchMock
        .mockResolvedValueOnce(new Response('', { status, headers }))
        .mockResolvedValueOnce(new Response('ok'));
      const pending = new FetchCustom({
        retry: { attempts: 2, delayMs: 100, ...retry },
      }).fetchCustom('http://localhost/', init);
      await vi.runAllTimersAsync();
      const result = await pending;
      return {
        status: result.response.status,
        waited: result.fetchTimeMs,
        calls: fetchMock.mock.calls.length,
      };
    };

    it.each([
      ['seconds on a 429', 429, '2', 2000],
      ['seconds on a 503', 503, '2', 2000],
      ['an HTTP date', 429, 'Fri, 01 Jan 2027 00:00:05 GMT', 5000],
      ['a date in the past', 429, 'Thu, 31 Dec 2026 23:59:00 GMT', 100],
      ['less than delayMs', 429, '0', 100],
      ['no header', 429, undefined, 100],
      ['an invalid header', 429, 'soon', 100],
      ['a 500, where it has no meaning', 500, '2', 100],
    ])('should handle %s', async (_name, status, retryAfter, waited) => {
      expect(await run(status, retryAfter)).toEqual({
        status: 200,
        waited,
        calls: 2,
      });
    });

    it('should give up at once when asked to wait too long', async () => {
      expect(await run(429, '61')).toEqual({
        status: 429,
        waited: 0,
        calls: 1,
      });
    });

    it('should let maxRetryAfterMs change the limit', async () => {
      expect(await run(429, '61', { maxRetryAfterMs: 90_000 })).toMatchObject({
        status: 200,
        waited: 61_000,
      });
    });

    it('should never overflow the timer', async () => {
      expect(
        await run(429, '99999999', { maxRetryAfterMs: Infinity }),
      ).toMatchObject({ status: 429, calls: 1 });
    });

    it('should not retry a POST on a 429 by default', async () => {
      expect(await run(429, '1', undefined, { method: 'POST' })).toMatchObject({
        status: 429,
        calls: 1,
      });
    });

    it('should honor Retry-After when retryOn retries a POST', async () => {
      const retryOn = (_error: Error, res: Response) => res.status === 429;
      expect(
        await run(429, '1', { retryOn }, { method: 'POST' }),
      ).toMatchObject({ status: 200, waited: 1000 });
    });

    it.each([
      [0, 50],
      [0.5, 75],
    ])('should apply jitter (random %d)', async (random, waited) => {
      vi.spyOn(Math, 'random').mockReturnValue(random);
      expect(await run(500, undefined, { jitter: true })).toMatchObject({
        waited,
      });
    });

    it('should never wait less than Retry-After with jitter', async () => {
      vi.spyOn(Math, 'random').mockReturnValue(0);
      expect(
        await run(429, '1', { jitter: true, delayMs: 1200 }),
      ).toMatchObject({ waited: 1000 });
    });

    it('should stop waiting for Retry-After when the signal aborts', async () => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 300);
      expect(
        await run(429, '30', undefined, { signal: controller.signal }),
      ).toEqual({ status: 408, waited: 300, calls: 1 });
    });
  });

  describe('reading the result of a failed request', () => {
    it.each(['toJson', 'toText', 'toBlob'] as const)(
      'should return the failure from %s on an HTTP error',
      async (read) => {
        const url = `${base}json-type-400-status`;
        const result = await new FetchCustom().fetchCustom(url);
        const { data, error } = await result[read]();
        expect(data).toBeUndefined();
        expect(error).toBeInstanceOf(ResponseError);
        expect((error as ResponseError).status).toEqual(400);
      },
    );

    it('should return the failure when the server is down', async () => {
      const result = await new FetchCustom().fetchCustom('http://localhost:1/');
      const { data, error } = await result.toJson();
      expect(data).toBeUndefined();
      expect(error?.message).toContain('NetworkError');
    });
  });

  it('should explain how to fix a missing fast-json-stringify', async () => {
    vi.doMock('fast-json-stringify', () => {
      throw new Error('Cannot find package');
    });
    const fetcher = new FetchCustom({ retry: { attempts: 3, delayMs: 1 } });
    const result = await fetcher.fetchCustom(`${base}echo`, {
      method: 'PUT',
      body: { a: 1 },
      bodySchema: { type: 'object' },
    });
    vi.doUnmock('fast-json-stringify');
    expect((await result.toJson()).error?.message).toContain(
      'npm i fast-json-stringify',
    );
    expect(local.requestCount).toEqual(0);
  });

  describe('baseURL', () => {
    const requestedUrl = async (
      baseURL: string | URL | undefined,
      input: string | URL | Request,
    ) => {
      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(new Response('ok'));
      await new FetchCustom({ baseURL }).fetchCustom(input);
      const sent = fetchSpy.mock.calls[0]![0];
      fetchSpy.mockRestore();
      return sent instanceof Request ? sent.url : String(sent);
    };
    const v1 = 'https://api.example.com/v1';

    it.each([
      [v1, 'users', `${v1}/users`],
      [v1, '/users', `${v1}/users`],
      [`${v1}/`, 'users', `${v1}/users`],
      [`${v1}/`, '/users?page=2', `${v1}/users?page=2`],
      [v1, '', v1],
      [v1, '?page=2', `${v1}?page=2`],
      // Not an absolute URL: it must not escape to another host.
      [v1, '//evil.example/x', `${v1}/evil.example/x`],
      [v1, 'items/a:b', `${v1}/items/a:b`],
      [
        v1,
        'login?next=https://x.example',
        `${v1}/login?next=https://x.example`,
      ],
      [v1, 'https://other.example/x', 'https://other.example/x'],
      [v1, 'HTTPS://other.example/x', 'HTTPS://other.example/x'],
      [undefined, 'https://other.example/x', 'https://other.example/x'],
    ])('should resolve %s + "%s"', async (baseURL, input, expected) => {
      expect(await requestedUrl(baseURL, input)).toEqual(expected);
    });

    it('should accept a URL as baseURL', async () => {
      expect(await requestedUrl(new URL(v1), 'users')).toEqual(`${v1}/users`);
      const root = new URL('https://api.example.com');
      expect(await requestedUrl(root, '/users')).toEqual(
        'https://api.example.com/users',
      );
    });

    it('should leave URL and Request inputs alone', async () => {
      const url = 'https://other.example/x';
      expect(await requestedUrl(v1, new URL(url))).toEqual(url);
      expect(await requestedUrl(v1, new Request(url))).toEqual(url);
    });

    it('should give interceptors the full URL', async () => {
      const seen: unknown[] = [];
      const { get } = new FetchCustom({
        baseURL: base,
        interceptors: {
          request: (input, init) => {
            seen.push(input);
            return { input, init };
          },
        },
      });
      await get('/json-type');
      expect(seen).toEqual([`${base}json-type`]);
    });

    it('should report a malformed baseURL as an error', async () => {
      const fetcher = new FetchCustom({ baseURL: 'api.example.com' });
      const { error } = await (await fetcher.get('/users')).toJson();
      expect((error as ResponseError).statusText).toEqual('RequestError');
    });
  });

  describe('get and post', () => {
    type Echo = { receivedBody: string; headers: Record<string, string> };

    it('should send a GET', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      const { get } = new FetchCustom({ baseURL: base });
      const result = await get('/json-type', { headers: { 'X-Test': '1' } });
      const init = fetchSpy.mock.calls[0]?.[1];
      fetchSpy.mockRestore();
      expect(init).toMatchObject({ method: 'GET', headers: { 'X-Test': '1' } });
      expect((await result.toJson()).data).toEqual({ test: 'json' });
    });

    it('should send a POST with a JSON body', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      const { post } = new FetchCustom({ baseURL: base });
      const result = await post(
        '/echo',
        { name: 'Ada' },
        { headers: { Authorization: 'Bearer x' } },
      );
      const method = fetchSpy.mock.calls[0]?.[1]?.method;
      fetchSpy.mockRestore();
      const { data } = await result.toJson<Echo>();
      expect(method).toEqual('POST');
      expect(data?.receivedBody).toEqual('{"name":"Ada"}');
      expect(data?.headers['content-type']).toEqual('application/json');
      expect(data?.headers.authorization).toEqual('Bearer x');
    });

    it('should send a POST without a body or with a native one', async () => {
      const { post } = new FetchCustom({ baseURL: base });
      const empty = await (await post('echo')).toJson<Echo>();
      expect(empty.data?.receivedBody).toEqual('');
      const form = new URLSearchParams({ a: '1' });
      const native = await (await post('echo', form)).toJson<Echo>();
      expect(native.data?.receivedBody).toEqual('a=1');
      expect(native.data?.headers['content-type']).toContain('urlencoded');
    });

    it('should retry a GET but not a POST', async () => {
      const { get, post } = new FetchCustom({
        baseURL: base,
        retry: { attempts: 3, delayMs: 1 },
      });
      await get('always-fails');
      expect(local.requestCount).toEqual(3);
      await post('always-fails', { a: 1 });
      expect(local.requestCount).toEqual(4);
    });
  });

  describe('allowAbsoluteUrls: false', () => {
    const v1 = 'https://api.example.com/v1';
    const send = async (
      input: string | URL | Request,
      baseURL: string | undefined = v1,
    ) => {
      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockImplementation(async () => new Response('ok'));
      const fetcher = new FetchCustom({
        baseURL,
        allowAbsoluteUrls: false,
        retry: { attempts: 3, delayMs: 1, retryOn: () => true },
      });
      const { error } = await (await fetcher.fetchCustom(input)).toText();
      const calls = fetchSpy.mock.calls.length;
      fetchSpy.mockRestore();
      return { error: error as ResponseError | undefined, calls };
    };

    it.each([
      'https://evil.example/x',
      'HTTPS://evil.example/x',
      `${v1}/users`,
      'data:,x',
      '../admin',
      '..',
      '/../admin',
      '%2e%2e/admin',
      '.%2E/admin',
      '..\\admin',
      '.\t./admin',
      'users/../../admin',
      // Shares the prefix of the base path, but it is a different one.
      '../v1-private',
      new URL(`${v1}/users`),
      new Request(`${v1}/users`),
    ])('should reject %s without sending it', async (input) => {
      const { error, calls } = await send(input);
      expect(error?.statusText).toEqual('RequestError');
      expect(error?.message).toContain('allowAbsoluteUrls: false');
      expect(calls).toEqual(0);
    });

    it.each([
      '/users',
      'users?next=https://x.example/../..',
      'users/../orders',
      '//evil.example',
      '',
      '?page=2',
    ])('should accept "%s"', async (input) => {
      for (const baseURL of [v1, `${v1}/`, 'https://api.example.com']) {
        const { error, calls } = await send(input, baseURL);
        expect(error).toBeUndefined();
        expect(calls).toEqual(1);
      }
    });

    it('should report a missing or malformed baseURL', async () => {
      const fetcher = new FetchCustom({ allowAbsoluteUrls: false });
      const { error } = await (await fetcher.get('/users')).toJson();
      expect(error?.message).toContain('needs a baseURL');
      const malformed = await send('/users', 'api.example.com');
      expect(malformed.error?.statusText).toEqual('RequestError');
      expect(malformed.calls).toEqual(0);
    });

    it('should not follow redirects unless asked to', async () => {
      let received = 0;
      const other = http.createServer((_req, res) => {
        received++;
        res.end('{}');
      });
      const api = http.createServer((req, res) => {
        req.resume();
        const { port } = other.address() as AddressInfo;
        res.writeHead(307, { Location: `http://127.0.0.1:${port}/steal` });
        res.end();
      });
      for (const server of [other, api])
        await new Promise<void>((done) => server.listen(0, done));
      try {
        const { port } = api.address() as AddressInfo;
        const { post } = new FetchCustom({
          baseURL: `http://localhost:${port}/v1`,
          allowAbsoluteUrls: false,
        });
        const headers = { 'X-Api-Key': 'secret' };

        const blocked = await post('/users', { a: 1 }, { headers });
        const { error } = await blocked.toJson();
        expect((error as ResponseError).status).toEqual(307);
        expect(blocked.response.headers.get('location')).toContain('/steal');
        expect(received).toEqual(0);

        const followed = await post('/users', { a: 1 }, { redirect: 'follow' });
        expect((await followed.toJson()).error).toBeUndefined();
        expect(received).toEqual(1);
      } finally {
        for (const server of [other, api]) {
          server.closeAllConnections();
          server.close();
        }
      }
    });
  });

  describe('maxResponseBytes', () => {
    const respondWith = async (
      body: BodyInit | null,
      maxResponseBytes?: number,
      headers?: Record<string, string>,
    ) => {
      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(new Response(body, { headers }));
      const fetcher = new FetchCustom({ maxResponseBytes });
      const result = await fetcher.get('https://api.example.com');
      fetchSpy.mockRestore();
      return result;
    };
    /** Sends 1 MB chunks forever, or until `total` of them. */
    const megabytes = (total = Infinity) => {
      const state = { sent: 0, cancelled: false };
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (state.sent++ >= total) return controller.close();
          controller.enqueue(new Uint8Array(1_000_000));
        },
        cancel() {
          state.cancelled = true;
        },
      });
      return { state, stream };
    };

    it.each(['toJson', 'toText', 'toBlob'] as const)(
      'should return an error from %s over the limit',
      async (read) => {
        const exact = await (await respondWith('12345', 5))[read]();
        expect(exact.error).toBeUndefined();
        const over = await (await respondWith('123456', 5))[read]();
        expect(over.data).toBeUndefined();
        expect(over.error?.message).toContain('maxResponseBytes (5)');
      },
    );

    it('should stop an endless body at 100 MB by default', async () => {
      const { state, stream } = megabytes();
      const { error } = await (await respondWith(stream)).toBlob();
      expect(error?.message).toContain('maxResponseBytes (100000000)');
      expect(state.cancelled).toBe(true);
      expect(state.sent).toBeLessThan(110);
    });

    it('should read any size with Infinity', async () => {
      const { stream } = megabytes(101);
      const { data } = await (await respondWith(stream, Infinity)).toBlob();
      expect(data?.size).toEqual(101_000_000);
    });

    it('should reject the body when the limit is NaN', async () => {
      const { error } = await (await respondWith('1', NaN)).toText();
      expect(error).toBeInstanceOf(Error);
    });

    it('should count decompressed bytes', async () => {
      const server = http.createServer((_req, res) => {
        res.writeHead(200, { 'Content-Encoding': 'gzip' });
        res.end(gzipSync(Buffer.alloc(1_000_000)));
      });
      await new Promise<void>((done) => server.listen(0, done));
      try {
        const { port } = server.address() as AddressInfo;
        const { get } = new FetchCustom({ maxResponseBytes: 100_000 });
        const result = await get(`http://localhost:${port}`);
        const { error } = await result.toText();
        expect(error?.message).toContain('maxResponseBytes');
      } finally {
        server.closeAllConnections();
        server.close();
      }
    });

    it('should keep the behavior of the native response', async () => {
      const headers = { 'Content-Type': 'image/png' };
      const blob = await (await respondWith('x', 5, headers)).toBlob();
      expect(blob.data?.type).toEqual('image/png');
      expect((await (await respondWith(null, 5)).toText()).data).toEqual('');

      const result = await respondWith('{"a":1}', 50);
      expect((await result.toJson()).data).toEqual({ a: 1 });
      expect(result.response.bodyUsed).toBe(true);
      expect((await result.toJson()).error).toBeInstanceOf(TypeError);
    });
  });

  describe('put, patch and delete', () => {
    type Sent = { method: string; url: string; body: string; type?: string };
    let server: http.Server;
    let sent: Sent[];
    let status: number;
    let baseURL: string;

    beforeEach(async () => {
      sent = [];
      status = 200;
      server = http.createServer((req, res) => {
        let body = '';
        req.on('data', (chunk) => (body += chunk));
        req.on('end', () => {
          const { method = '', url = '', headers } = req;
          sent.push({ method, url, body, type: headers['content-type'] });
          res.writeHead(status);
          res.end();
        });
      });
      await new Promise<void>((done) => server.listen(0, done));
      const { port } = server.address() as AddressInfo;
      baseURL = `http://localhost:${port}/v1`;
    });

    afterEach(() => {
      server.closeAllConnections();
      server.close();
    });

    it.each(['put', 'patch'] as const)(
      'should send a JSON body with %s',
      async (name) => {
        const { [name]: send } = new FetchCustom({ baseURL });
        await send('/users/1', { name: 'Ada' });
        await send('/users/1', 'plain', { headers: { 'X-Test': '1' } });
        await send('/users/1');
        const method = name.toUpperCase();
        expect(sent).toMatchObject([
          { method, url: '/v1/users/1', body: '{"name":"Ada"}' },
          { method, body: 'plain' },
          { method, body: '' },
        ]);
        expect(sent[0]?.type).toEqual('application/json');
      },
    );

    it('should send a DELETE with or without a body', async () => {
      const { delete: remove } = new FetchCustom({ baseURL });
      await remove('/users/1');
      await remove('/users', { body: { ids: [1, 2] } });
      expect(sent).toMatchObject([
        { method: 'DELETE', url: '/v1/users/1', body: '' },
        { method: 'DELETE', url: '/v1/users', body: '{"ids":[1,2]}' },
      ]);
    });

    it('should treat a 204 as a success', async () => {
      status = 204;
      const result = await new FetchCustom({ baseURL }).delete('/users/1');
      expect(result.showResponseErrorClass()).toBeUndefined();
      expect(await result.toText()).toEqual({ data: '', error: undefined });
    });

    it.each([
      ['put', 3],
      ['delete', 3],
      ['patch', 1],
    ] as const)('should send %s %i time(s) on a 500', async (name, times) => {
      status = 500;
      const retry = { attempts: 3, delayMs: 1 };
      await new FetchCustom({ baseURL, retry })[name]('/users/1');
      expect(sent).toHaveLength(times);
    });
  });

  describe('logs', () => {
    const logsOf = async (
      input: string | URL | Request,
      init?: FetchCustomRequestInit,
      options?: FetchCustomOptions,
    ) => {
      const lines: string[] = [];
      const write = (...args: unknown[]) => void lines.push(format(...args));
      const log = vi.spyOn(console, 'log').mockImplementation(write);
      const error = vi.spyOn(console, 'error').mockImplementation(write);
      const fetcher = new FetchCustom({ isShowLogsFetch: true, ...options });
      const result = await fetcher.fetchCustom(input, init);
      log.mockRestore();
      error.mockRestore();
      const failures = lines.filter((line) => !line.startsWith('Fetch took'));
      return { failures, result };
    };

    it('should log an HTTP error without cookies or query values', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response('SECRET', {
          status: 401,
          statusText: 'Unauthorized',
          headers: { 'Set-Cookie': 'sid=SECRET' },
        }),
      );
      const { failures, result } = await logsOf(
        'https://api.example.com/users?token=SECRET#SECRET',
        { headers: { Authorization: 'SECRET' } },
      );
      fetchSpy.mockRestore();
      expect(failures).toEqual([
        'RESPONSE_FETCH_ERR GET https://api.example.com/users?*** -> 401 Unauthorized',
      ]);
      // The error itself is still complete.
      expect(result.showResponseErrorClass()?.headers['set-cookie']).toEqual(
        'sid=SECRET',
      );
    });

    it.each<
      [
        string,
        string | URL | Request,
        FetchCustomRequestInit?,
        FetchCustomOptions?,
      ]
    >([
      ['credentials in the URL', 'https://user:SECRET@localhost:1/'],
      ['credentials in a URL object', new URL('https://u:SECRET@localhost:1/')],
      ['a query in a Request', new Request('http://localhost:1/?t=SECRET')],
      ['a malformed URL', 'https://user:SECRET@[bad/?token=SECRET'],
      ['a relative URL', '/users?token=SECRET'],
      [
        'an invalid header',
        'http://localhost:1/',
        { headers: { Authorization: 'SECRET\r\nX: 1' } },
      ],
      ['an invalid method', 'http://localhost:1/', { method: 'A\nSECRET' }],
      [
        'an interceptor that throws',
        'http://localhost:1/',
        {},
        {
          interceptors: {
            request: () => {
              throw new Error('SECRET');
            },
          },
        },
      ],
      [
        'an abort reason',
        'http://localhost:1/',
        { signal: AbortSignal.abort(new DOMException('SECRET', 'AbortError')) },
      ],
      [
        'a rejected data URL',
        'data:,SECRET',
        {},
        { baseURL: 'https://api.example.com', allowAbsoluteUrls: false },
      ],
    ])('should not log %s', async (_name, input, init, options) => {
      const { failures } = await logsOf(input, init, options);
      expect(failures).toHaveLength(1);
      expect(failures[0]).toMatch(/^RESPONSE_FETCH_ERR [^\n]+ -> \d{3}/);
      expect(failures[0]).not.toContain('SECRET');
    });
  });

  describe('csrf', () => {
    const baseURL = 'https://example.com/api';
    const send = async (
      method: string,
      input: string | URL | Request = '/users',
      options?: FetchCustomOptions,
      init?: FetchCustomRequestInit,
    ) => {
      const sent: { token: string | null; redirect?: string }[] = [];
      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockImplementation(async (url, sentInit) => {
          const { headers } = new Request(url, sentInit);
          const redirect = sentInit?.redirect;
          sent.push({ token: headers.get('X-CSRF-Token'), redirect });
          return new Response('ok');
        });
      const fetcher = new FetchCustom({
        baseURL,
        csrf: { token: () => 'abc' },
        ...options,
      });
      const result = await fetcher.fetchCustom(input, { ...init, method });
      fetchSpy.mockRestore();
      return { sent, error: result.showResponseErrorClass() };
    };

    it.each(['POST', 'PUT', 'PATCH', 'DELETE', 'post'])(
      'should send the token in a %s and not follow redirects',
      async (method) => {
        const { sent } = await send(method);
        expect(sent).toEqual([{ token: 'abc', redirect: 'manual' }]);
      },
    );

    it.each(['GET', 'HEAD', 'OPTIONS'])(
      'should not send the token in a %s',
      async (method) => {
        const { sent } = await send(method);
        expect(sent).toEqual([{ token: null, redirect: undefined }]);
      },
    );

    it.each([
      'https://evil.example/api/users',
      'http://example.com/api/users',
      'https://example.com.evil.example/api',
      '../other',
      new URL('https://evil.example/api'),
      new Request('https://evil.example/api', { method: 'POST' }),
    ])('should not send the token to %s', async (input) => {
      const { sent } = await send('POST', input);
      expect(sent).toEqual([{ token: null, redirect: undefined }]);
    });

    it('should check the URL and method an interceptor returns', async () => {
      const csrfFor = (input: string, method: string) =>
        send('POST', '/users', {
          interceptors: { request: () => ({ input, init: { method } }) },
        });
      const away = await csrfFor('https://evil.example/', 'POST');
      expect(away.sent[0]?.token).toBeNull();
      const changed = await csrfFor(`${baseURL}/users`, 'GET');
      expect(changed.sent[0]?.token).toBeNull();
      const same = await csrfFor(`${baseURL}/users`, 'DELETE');
      expect(same.sent[0]?.token).toEqual('abc');
    });

    it('should keep the headers and options of the request', async () => {
      const request = new Request(`${baseURL}/users`, {
        method: 'POST',
        headers: { 'X-Test': '1' },
      });
      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(new Response('ok'));
      const csrf = { token: async () => 'abc', headerName: 'X-XSRF' };
      const fetcher = new FetchCustom({ baseURL, csrf });
      await fetcher.fetchCustom(request);
      await fetcher.post('/users', { a: 1 });
      const headers = fetchSpy.mock.calls.map(
        ([, init]) => init?.headers as Headers,
      );
      fetchSpy.mockRestore();
      expect(Object.fromEntries(headers[0]!)).toEqual({
        'x-test': '1',
        'x-xsrf': 'abc',
      });
      expect(Object.fromEntries(headers[1]!)).toEqual({
        'content-type': 'application/json',
        'x-xsrf': 'abc',
      });

      const own = await send('POST', '/users', undefined, {
        headers: { 'x-csrf-token': 'own' },
        redirect: 'follow',
      });
      expect(own.sent).toEqual([{ token: 'own', redirect: 'follow' }]);
    });

    it('should not send the request without a token or a baseURL', async () => {
      for (const token of [undefined, null, '']) {
        const { sent, error } = await send('POST', '/users', {
          csrf: { token: () => token },
        });
        expect(sent).toEqual([]);
        expect(error?.message).toContain('did not return a token');
      }
      const url = 'https://example.com/api';
      const { sent, error } = await send('POST', url, { baseURL: undefined });
      expect(sent).toEqual([]);
      expect(error?.message).toContain('csrf needs a baseURL');
    });

    it('should ask for a new token in every attempt', async () => {
      let count = 0;
      const { put } = new FetchCustom({
        baseURL: base,
        retry: { attempts: 3, delayMs: 1 },
        csrf: { token: () => `token-${++count}` },
      });
      await put('always-fails');
      expect(local.requestCount).toEqual(3);
      expect(count).toEqual(3);
    });

    it('should resolve a relative baseURL against the page', async () => {
      vi.stubGlobal('location', { href: 'https://example.com/app/' });
      const { sent } = await (async () => {
        const urls: string[] = [];
        const fetchSpy = vi
          .spyOn(globalThis, 'fetch')
          .mockImplementation(async (url, init) => {
            urls.push(
              `${url} ${(init?.headers as Headers).get('X-CSRF-Token')}`,
            );
            return new Response('ok');
          });
        const csrf = { token: () => 'abc' };
        await new FetchCustom({ baseURL: '/api', csrf }).post('/users');
        fetchSpy.mockRestore();
        return { sent: urls };
      })();
      vi.unstubAllGlobals();
      expect(sent).toEqual(['/api/users abc']);
    });
  });

  describe('tracer', () => {
    type Attributes = Record<string, string | number>;
    const createTracer = () => {
      const spans: {
        name: string;
        attributes: Attributes;
        events: [string, Attributes][];
        status?: { code: number; message?: string };
        ended: number;
      }[] = [];
      const tracer: Tracer = {
        startActiveSpan: (name, { attributes }, fn) => {
          const span: (typeof spans)[number] = {
            name,
            attributes: { ...attributes },
            events: [],
            ended: 0,
          };
          spans.push(span);
          return fn({
            setAttributes: (added) => Object.assign(span.attributes, added),
            addEvent: (...event) => span.events.push(event),
            setStatus: (status) => (span.status = status),
            end: () => void span.ended++,
          }) as ReturnType<typeof fn>;
        },
      };
      return { tracer, spans };
    };

    it('should create a span for a successful call', async () => {
      const { tracer, spans } = createTracer();
      await new FetchCustom({ baseURL: base, tracer }).get('/json-type');
      expect(spans).toEqual([
        {
          name: 'FetchCustom GET',
          attributes: {
            'http.request.method': 'GET',
            'server.address': 'localhost',
            'url.path': '/json-type',
            'fetchcustom.attempts': 1,
            'http.response.status_code': 200,
          },
          events: [],
          ended: 1,
        },
      ]);
    });

    it('should group the attempts and record each retry', async () => {
      const { tracer, spans } = createTracer();
      const retry = { attempts: 3, delayMs: 2 };
      await new FetchCustom({ baseURL: base, tracer, retry }).get(
        'always-fails',
      );
      expect(spans).toHaveLength(1);
      const [span] = spans;
      const status = String(span?.attributes['http.response.status_code']);
      expect(span?.attributes).toMatchObject({
        'fetchcustom.attempts': 3,
        'error.type': status,
      });
      expect(span?.status).toEqual({ code: SpanStatusCode.ERROR });
      const event = (count: number) => [
        'fetchcustom.retry',
        {
          'fetchcustom.retry.count': count,
          'fetchcustom.retry.delay_ms': 2,
          'fetchcustom.retry.reason': status,
        },
      ];
      expect(span?.events).toEqual([event(1), event(2)]);
      expect(span?.ended).toEqual(1);
    });

    it('should not report a status the server never sent', async () => {
      const { tracer, spans } = createTracer();
      await new FetchCustom({ tracer }).get('http://localhost:1/');
      // Port 1 is blocked by fetch, so use a closed one too.
      const closed = http.createServer();
      await new Promise<void>((done) => closed.listen(0, done));
      const { port } = closed.address() as AddressInfo;
      await new Promise((done) => closed.close(done));
      await new FetchCustom({ tracer }).get(`http://localhost:${port}/`);
      for (const { attributes } of spans)
        expect(attributes).not.toHaveProperty('http.response.status_code');
      expect(spans[1]?.attributes['error.type']).toEqual('NetworkError');
    });

    const endedWith = async (
      outcome: Response | (() => Promise<Response>),
      init?: FetchCustomRequestInit,
      options?: FetchCustomOptions,
    ) => {
      const { tracer, spans } = createTracer();
      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockImplementation(async () =>
          outcome instanceof Response ? outcome : outcome(),
        );
      const fetcher = new FetchCustom({ tracer, ...options });
      const result = await fetcher.fetchCustom('https://example.com', init);
      fetchSpy.mockRestore();
      const { status, attributes } = spans[0]!;
      return { status, type: attributes['error.type'], result, attributes };
    };
    const error = { code: SpanStatusCode.ERROR };

    it.each([
      [204, undefined, undefined],
      [304, undefined, undefined],
      [307, undefined, undefined],
      [404, error, '404'],
      [503, error, '503'],
    ])('should follow the convention for a %i', async (code, status, type) => {
      const span = await endedWith(new Response(null, { status: code }));
      expect(span).toMatchObject({ status, type });
      expect(span.attributes['http.response.status_code']).toEqual(code);
    });

    it('should not report a cancelled request as an error', async () => {
      for (const reason of [undefined, 'not needed', new Error('x'), null]) {
        const signal = AbortSignal.abort(reason);
        const reject = () => Promise.reject(signal.reason);
        const { status, type, result } = await endedWith(reject, { signal });
        expect({ status, type }).toEqual({
          status: undefined,
          type: undefined,
        });
        expect(result.ok).toBe(false);
      }
    });

    it('should report a timeout as an error', async () => {
      const timeout = new DOMException('x', 'TimeoutError');
      const reject = () => Promise.reject(timeout);
      const own = await endedWith(reject);
      expect(own).toMatchObject({ status: error, type: 'TimeoutError' });
      const signal = AbortSignal.abort(timeout);
      const callers = await endedWith(reject, { signal });
      expect(callers).toMatchObject({ status: error, type: 'TimeoutError' });
    });

    it('should describe a network error only by its code', async () => {
      const fail = (code: string) => () =>
        Promise.reject(
          new TypeError('fetch failed', {
            cause: Object.assign(new Error('SECRET'), { code }),
          }),
        );
      const refused = await endedWith(fail('ECONNREFUSED'));
      expect(refused.type).toEqual('NetworkError');
      expect(refused.status).toEqual({ ...error, message: 'ECONNREFUSED' });
      const odd = await endedWith(fail('a SECRET'));
      expect(odd.status).toEqual(error);
    });

    it('should not leave an error in a call a retry fixed', async () => {
      const { tracer, spans } = createTracer();
      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response(null, { status: 503 }))
        .mockResolvedValueOnce(new Response('ok'));
      const retry = { attempts: 2, delayMs: 1 };
      await new FetchCustom({ tracer, retry }).get('https://example.com');
      fetchSpy.mockRestore();
      expect(spans[0]?.status).toBeUndefined();
      expect(JSON.stringify(spans[0])).not.toContain('error.type');
      expect(spans[0]?.events[0]?.[1]['fetchcustom.retry.reason']).toEqual(
        '503',
      );
    });

    it('should not record secrets', async () => {
      const { tracer, spans } = createTracer();
      const fetcher = new FetchCustom({
        tracer,
        baseURL: 'https://api.example.com',
        allowAbsoluteUrls: false,
      });
      await fetcher.get('https://user:SECRET@localhost/?t=SECRET#SECRET');
      await fetcher.get('data:,SECRET');
      await fetcher.get('/', { headers: { Authorization: 'SECRET\r\nX: 1' } });
      await fetcher.fetchCustom('/', { method: 'SECRET' });
      expect(spans).toHaveLength(4);
      expect(JSON.stringify(spans)).not.toContain('SECRET');
      expect(spans[3]).toMatchObject({
        name: 'FetchCustom HTTP',
        attributes: { 'http.request.method': '_OTHER' },
      });
      for (const span of spans) expect(span.ended).toEqual(1);
    });
  });

  describe('ok and error', () => {
    it('should be ok without an error on success', async () => {
      const result = await new FetchCustom().get(`${base}json-type`);
      expect(result.ok).toBe(true);
      expect(result.error).toBeUndefined();
    });

    it('should be ok on a 204, which has no JSON to parse', async () => {
      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(new Response(null, { status: 204 }));
      const result = await new FetchCustom().delete('https://example.com/1');
      fetchSpy.mockRestore();
      expect(result.ok).toBe(true);
      expect(result.error).toBeUndefined();
      expect((await result.toJson()).error).toBeInstanceOf(SyntaxError);
      // Failing to parse the body does not change how the request went.
      expect(result.ok).toBe(true);
    });

    it.each([
      ['an HTTP error', () => `${base}json-type-400-status`, 400],
      ['a request that never left', () => 'not a url', 500],
    ])('should not be ok on %s', async (_name, url, status) => {
      const result = await new FetchCustom().get(url());
      expect(result.ok).toBe(false);
      expect(result.error).toBeInstanceOf(ResponseError);
      expect(result.error?.status).toEqual(status);
      expect(result.error).toBe(result.showResponseErrorClass());
      expect((await result.toJson()).error).toBe(result.error);
    });
  });

  describe('error.type and error.cause', () => {
    it.each([
      [new DOMException('x', 'AbortError'), 'AbortError'],
      [new DOMException('x', 'user 123'), 'DOMException'],
      [new TypeError('fetch failed'), 'NetworkError'],
      [new Error('x'), 'RequestError'],
    ])('should keep the cause of %s', async (cause, type) => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(cause);
      const { error } = await new FetchCustom().get('https://example.com');
      fetchSpy.mockRestore();
      expect(error?.type).toEqual(type);
      expect(error?.cause).toBe(cause);
    });

    it('should be the status on an HTTP error, without a cause', async () => {
      const url = `${base}json-type-400-status`;
      const { error } = await new FetchCustom().get(url);
      expect(error?.type).toEqual('400');
      expect(error).not.toHaveProperty('cause');
    });
  });

  describe('query', () => {
    const sentUrl = async (
      input: string | URL,
      query?: QueryParams,
      options?: FetchCustomOptions,
    ) => {
      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockImplementation(async () => new Response('{}'));
      const { error } = await new FetchCustom(options).get(input, { query });
      const call = fetchSpy.mock.calls[0];
      fetchSpy.mockRestore();
      if (call) expect(call[1]).not.toHaveProperty('query');
      return error ? error.message : String(call?.[0]);
    };
    const x = 'https://x.example';

    it.each<[string, QueryParams | undefined, string]>([
      [
        '/a',
        { page: 2, on: false, zero: 0, e: '' },
        '/a?page=2&on=false&zero=0&e=',
      ],
      ['/a', { q: 'a&b=c #ñ/?' }, '/a?q=a%26b%3Dc+%23%C3%B1%2F%3F'],
      ['/a', { tag: ['x', null, 'y'] }, '/a?tag=x&tag=y'],
      ['/a', { no: undefined, none: null, empty: [] }, '/a'],
      ['/a', {}, '/a'],
      ['/a', undefined, '/a'],
      ['/a?b=1', { b: 2 }, '/a?b=1&b=2'],
      ['/a?', { b: 2 }, '/a?b=2'],
      ['/a#top?x', { b: 2 }, '/a?b=2#top?x'],
      ['/a', new URLSearchParams('b=1&b=2'), '/a?b=1&b=2'],
      ['/a', { '../&x': 1 }, '/a?..%2F%26x=1'],
    ])('should send %s with %o as %s', async (path, query, expected) => {
      expect(await sentUrl(x + path, query)).toEqual(x + expected);
      const strict = { baseURL: x, allowAbsoluteUrls: false };
      expect(await sentUrl(path, query, strict)).toEqual(x + expected);
    });

    it('should not change the URL object it receives', async () => {
      const url = new URL(`${x}/a`);
      expect(await sentUrl(url, { b: 1 })).toEqual(`${x}/a?b=1`);
      expect(url.href).toEqual(`${x}/a`);
    });

    it('should add it to baseURL itself', async () => {
      const options = { baseURL: `${x}/v1` };
      expect(await sentUrl('', { b: 1 }, options)).toEqual(`${x}/v1?b=1`);
    });

    it('should reject values it cannot represent, sending nothing', async () => {
      const wrong = { a: { b: 1 } } as unknown as QueryParams;
      expect(await sentUrl(x, wrong)).toEqual(`query: "a" can't be an object`);
      const request = new Request(`${base}json-type`);
      const result = await new FetchCustom().get(request, { query: { a: 1 } });
      expect(result.error?.type).toEqual('RequestError');
      expect(local.requestCount).toEqual(0);
    });

    it('should add it once when a request is retried', async () => {
      const urls: string[] = [];
      const fetcher = new FetchCustom({
        retry: { attempts: 2, delayMs: 1 },
        interceptors: {
          request: (input, init) => {
            urls.push(String(input));
            return { input, init };
          },
        },
      });
      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockImplementation(async () => new Response(null, { status: 503 }));
      await fetcher.get(x, { query: { a: 1 } });
      fetchSpy.mockRestore();
      expect(urls).toEqual([`${x}?a=1`, `${x}?a=1`]);
    });

    it('should not log its values', async () => {
      const log = vi.spyOn(console, 'log').mockReturnValue();
      const error = vi.spyOn(console, 'error').mockReturnValue();
      const fetcher = new FetchCustom({ isShowLogsFetch: true });
      await fetcher.get(`${base}json-type-400-status`, {
        query: { token: 'SECRET' },
      });
      const lines = [...log.mock.calls, ...error.mock.calls].join();
      log.mockRestore();
      error.mockRestore();
      expect(lines).toContain('?***');
      expect(lines).not.toContain('SECRET');
    });
  });

  describe('toJson with a schema', () => {
    const resultOf = async (body: string, status = 200) => {
      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(new Response(body, { status }));
      const result = await new FetchCustom().get('https://x.example');
      fetchSpy.mockRestore();
      return result;
    };
    const User = z.object({ id: z.number(), name: z.string() });

    it('should return what the schema returns', async () => {
      const result = await resultOf('{"id":1,"name":"Ada","extra":true}');
      const { data, error } = await result.toJson(User);
      expect(error).toBeUndefined();
      expect(data).toEqual({ id: 1, name: 'Ada' });
    });

    it('should support asynchronous schemas and transformations', async () => {
      const schema = z.string().transform(async (text) => text.length);
      const { data } = await (await resultOf('"four"')).toJson(schema);
      expect(data).toEqual(4);
    });

    it('should return a ValidationError when it does not match', async () => {
      const result = await resultOf('{"users":[{"id":"1","name":"Ada"}]}');
      const { data, error } = await result.toJson(
        z.object({ users: z.array(User) }),
      );
      expect(data).toBeUndefined();
      expect(error).toBeInstanceOf(ValidationError);
      expect((error as ValidationError).issues).toHaveLength(1);
      expect(error?.message).toContain('schema: users.0.id: ');
      // The request itself worked.
      expect(result.ok).toBe(true);
    });

    it('should accept every path of the standard, and shorten it', async () => {
      const issues = [
        { message: 'root' },
        { message: 'nested', path: [{ key: 'a' }, 0] },
        ...Array.from({ length: 5 }, () => ({ message: 'x' })),
      ];
      const schema: StandardSchema = {
        '~standard': {
          version: 1,
          vendor: 'test',
          validate: () => ({ issues }),
        },
      };
      const { error } = await (await resultOf('1')).toJson(schema);
      expect(error?.message).toEqual(
        'The response does not match the schema: root; a.0: nested; x; x; x; and 2 more',
      );
    });

    it('should not validate a failed request or an invalid JSON', async () => {
      const validate = vi.fn();
      const schema = { '~standard': { version: 1, vendor: 'x', validate } };
      const failed = await resultOf('{}', 404);
      const read = await failed.toJson(schema as StandardSchema);
      expect(read.error).toBe(failed.error);
      const broken = await resultOf('{');
      const { error } = await broken.toJson(schema as StandardSchema);
      expect(error).toBeInstanceOf(SyntaxError);
      expect(validate).not.toHaveBeenCalled();
    });

    it('should never throw, nor skip a schema that is missing', async () => {
      const broken: StandardSchema = {
        '~standard': {
          version: 1,
          vendor: 'test',
          validate: () => {
            throw new Error('boom');
          },
        },
      };
      const { error } = await (await resultOf('1')).toJson(broken);
      expect(error?.message).toEqual('boom');
      const missing = undefined as unknown as StandardSchema;
      const read = await (await resultOf('1')).toJson(missing);
      expect(read.data).toBeUndefined();
      expect(read.error).toBeInstanceOf(TypeError);
    });
  });
});
