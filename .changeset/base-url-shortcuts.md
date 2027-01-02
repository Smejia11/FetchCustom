---
'fetchcustom-vsm': minor
---

feat: add `baseURL`, `get()` and `post()`

- `baseURL` option, prepended to relative URLs while keeping its own path.
- `allowAbsoluteUrls: false` option, to reject absolute URLs and paths that leave `baseURL` (`../admin`) without sending anything. Redirects are not followed either.
- `get(input, init?)` and `post(input, body?, init?)` shortcuts for `fetchCustom`.
