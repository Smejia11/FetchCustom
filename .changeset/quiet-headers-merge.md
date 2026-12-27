---
'fetchcustom-vsm': patch
---

fix: several request/response bugs

- Keep headers passed as a `Headers` instance, as entries, or on a `Request` when the body is serialized to JSON, and stop duplicating a lowercase `content-type`.
- `stripDangerousKeys` now removes `constructor` keys, and bodies containing one are serialized as JSON instead of being sent as `[object Object]`.
- Clear the error state of a failed attempt when a later retry succeeds.
- Stop waiting and retrying as soon as the caller's `signal` aborts.
- `toJson`/`toText`/`toBlob` return falsy bodies (`false`, `0`, `null`, `''`) as `data` instead of throwing.
- Honor the `signal` of a `Request` input when a `timeout` is configured.
- Send the body of a `Request` input again on each retry, and don't retry `ReadableStream` bodies, instead of hiding the real error behind "already been used".
- Report invalid requests (malformed URL, invalid header...) and errors thrown by interceptors as request errors with status 500, not as network errors with status 599, and don't retry them by default.
- Leave the unread body out of `toStringResponseError()` instead of printing `Body: {}`.
- Accept plain objects and arrays as `body` in the types.
