import { trace } from '@opentelemetry/api';
import { describe, it } from 'vitest';
import { z } from 'zod';
import { FetchCustom } from '../src/index.js';

interface User {
  name: string;
}

// Only type-checked (`tsc -p tsconfig.test.json`), never run.
describe('fetchCustom body types', () => {
  const { fetchCustom } = new FetchCustom();
  const user: User = { name: 'Ada' };

  it('should accept plain objects, interfaces, arrays and native bodies', () => {
    fetchCustom('/', { body: { key: 'value' } });
    fetchCustom('/', { body: user });
    fetchCustom('/', { body: [user] });
    fetchCustom('/', { body: 'text' });
    fetchCustom('/', { body: new FormData() });
    fetchCustom('/', { body: null });
  });

  it('should reject primitives fetch does not accept', () => {
    // @ts-expect-error a number is not a valid body
    fetchCustom('/', { body: 1 });
  });

  it('should narrow data once error is checked', async () => {
    const result = await fetchCustom('/');
    const { data, error } = await result.toJson<User>();
    if (error) {
      error.message;
      // @ts-expect-error there is no data when there is an error
      data.name;
    } else {
      data.name;
    }
  });

  it('should type get and post', () => {
    const { get, post } = new FetchCustom({ baseURL: 'https://x.example' });
    get('/', { headers: { a: 'b' } });
    post('/', user, { bodySchema: {} });
    post('/');
    // @ts-expect-error get sends no body
    get('/', { body: 'x' });
    // @ts-expect-error the method is fixed
    post('/', user, { method: 'PUT' });
  });

  it('should type put, patch and delete', () => {
    const api = new FetchCustom({ baseURL: 'https://x.example' });
    api.put('/', user, { bodySchema: {} });
    api.patch('/', user);
    api.delete('/');
    api.delete('/', { body: user });
    // @ts-expect-error the method is fixed
    api.put('/', user, { method: 'POST' });
    // @ts-expect-error the method is fixed
    api.delete('/', { method: 'POST' });
  });

  it('should accept an OpenTelemetry tracer and csrf options', () => {
    new FetchCustom({ tracer: trace.getTracer('app') });
    new FetchCustom({ csrf: { token: () => undefined } });
    new FetchCustom({ csrf: { token: async () => 'x', headerName: 'X' } });
    // @ts-expect-error the token is a function, as it can change
    new FetchCustom({ csrf: { token: 'x' } });
  });

  it('should type ok and error', async () => {
    const result = await fetchCustom('/');
    const ok: boolean = result.ok;
    if (result.error) result.error.status.toFixed();
    // @ts-expect-error there may be no error
    result.error.status;
    // @ts-expect-error it is read-only
    result.ok = ok;
  });

  it('should infer data from a schema', async () => {
    const result = await fetchCustom('/');
    const schema = z.object({ at: z.string().transform((at) => new Date(at)) });
    const { data, error } = await result.toJson(schema);
    if (error) return;
    const at: Date = data.at;
    at.getTime();
    // @ts-expect-error it is not in the schema
    data.other;
    // @ts-expect-error the schema does not return a User
    await result.toJson<User>(schema);
    // @ts-expect-error a missing schema would not validate anything
    await result.toJson(undefined);
  });

  it('should type query', () => {
    const { get, post } = new FetchCustom();
    const page: number | undefined = undefined;
    get('/', { query: { page, tags: ['a', 1], on: true } });
    get('/', { query: new URLSearchParams() });
    post('/', user, { query: { a: 'b' } });
    // @ts-expect-error an object has no single text form
    get('/', { query: { filter: { a: 1 } } });
    // @ts-expect-error use toISOString() or the format your API needs
    get('/', { query: { since: new Date() } });
  });
});
