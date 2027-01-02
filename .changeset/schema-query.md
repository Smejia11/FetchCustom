---
'fetchcustom-vsm': minor
---

feat: validate responses with a schema, and query parameters

- `toJson(schema)` checks the body with any Standard Schema (Zod, Valibot, ArkType...), infers the type of `data` and returns a `ValidationError` if it does not match. `toJson<T>()` works as before.
- `query` adds encoded parameters to the URL: `api.get('/users', { query: { page: 2 } })`.
