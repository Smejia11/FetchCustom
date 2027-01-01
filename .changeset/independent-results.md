---
'fetchcustom-vsm': major
---

feat!: each `fetchCustom` call returns its own `FetchResult`

- **Breaking:** `fetchCustom` resolves to an immutable `FetchResult` instead of the `FetchCustom` instance, which no longer holds `response`, `fetchTimeMs`, the error flags, `showResponseErrorClass()` or `toJson()`/`toText()`/`toBlob()`. Concurrent requests made with one instance no longer mix up their responses.
- **Breaking:** by default only idempotent methods are retried, so a failed `POST` or `PATCH` is no longer sent again. Use `retryOn` to retry them.
- **Breaking:** nothing is logged unless `isShowLogsFetch: true` is passed.
- **Breaking:** the package defines `exports`, so only its root can be imported.

See "Migrating from 3.x to 4.x" in the readme.
