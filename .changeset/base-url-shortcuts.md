---
'fetchcustom-vsm': minor
---

feat: add `baseURL`, `get()`, `post()` and a response size limit

- `baseURL` option, prepended to relative URLs while keeping its own path.
- `allowAbsoluteUrls: false` option, to reject absolute URLs and paths that leave `baseURL` (`../admin`) without sending anything. Redirects are not followed either.
- `get(input, init?)` and `post(input, body?, init?)` shortcuts for `fetchCustom`.
- `maxResponseBytes` option. **`toJson()`, `toText()` and `toBlob()` now return an `error` for bodies over 100 MB**, to protect the memory of your application. Pass `maxResponseBytes: Infinity` to keep reading larger ones.
