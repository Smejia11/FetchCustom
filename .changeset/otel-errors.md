---
'fetchcustom-vsm': minor
---

feat: follow the OpenTelemetry conventions for errors

- `ResponseError` has a `type`, with the values of `error.type` (`'404'`, `'NetworkError'`, `'TimeoutError'`...), and keeps the original error as `cause`.
- With `tracer`, a request you cancel and a 3xx that is not followed no longer mark the span as an error, and network errors are described by their code, such as `ECONNREFUSED`.
- The `fetchcustom.retry` event has `fetchcustom.retry.reason` instead of `error.type`, so that a call that a retry fixed is not taken for a failed one.
