---
'fetchcustom-vsm': minor
---

feat: retry `429` responses and honor `Retry-After`

- `429 Too Many Requests` is now retried by default, for the same idempotent methods as the other failures.
- Retries of a `429` or `503` wait at least what its `Retry-After` header asks for. If that is more than the new `maxRetryAfterMs` option (60 seconds by default), the response is returned at once instead.
- New `jitter` option to randomize the wait between retries. Off by default.
