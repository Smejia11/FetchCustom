---
'fetchcustom-vsm': minor
---

feat: add `result.ok` and `result.error`

Tell whether the request worked, and why not, without reading the body. Useful for a `204 No Content`, which has no JSON to parse. `showResponseErrorClass()` still works and returns the same as `error`.
