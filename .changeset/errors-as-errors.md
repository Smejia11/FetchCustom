---
'fetchcustom-vsm': major
---

feat!: return failed requests as `error`, and make `fast-json-stringify` optional

- **Breaking:** `toJson()`, `toText()` and `toBlob()` return the failure as `error` when the request failed (HTTP error status, network error, timeout...). Before, they returned the body of the error response as `data`, so a failure could pass for a success. Read that body with `result.response`. Their return type is now a union, so checking `error` narrows `data`.
- **Breaking:** `fast-json-stringify` is now an optional peer dependency. Install it yourself to use `bodySchema`. The package has no other dependencies.

See "Migrating from 4.x to 5.x" in the readme.
