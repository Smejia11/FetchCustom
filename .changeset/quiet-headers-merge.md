---
'fetchcustom-vsm': patch
---

fix: several request/response bugs

- Keep headers passed as a `Headers` instance, as entries, or on a `Request` when the body is serialized to JSON, and stop duplicating a lowercase `content-type`.
- `stripDangerousKeys` now removes `constructor` keys, and bodies containing one are serialized as JSON instead of being sent as `[object Object]`.
- Clear the error state of a failed attempt when a later retry succeeds.
- Stop waiting and retrying as soon as the caller's `signal` aborts.
- `toJson`/`toText`/`toBlob` return falsy bodies (`false`, `0`, `null`, `''`) as `data` instead of throwing.
- Accept plain objects and arrays as `body` in the types.
