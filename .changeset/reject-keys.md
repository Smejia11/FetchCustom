---
'fetchcustom-vsm': minor
---

feat: add `rejectDangerousKeys`, which makes `toJson()` return an `error` when a response has a `__proto__` key, or a `constructor` with a `prototype`, that could change the prototype of the objects it is merged into. Off by default.
