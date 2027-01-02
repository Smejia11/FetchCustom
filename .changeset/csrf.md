---
'fetchcustom-vsm': minor
---

feat: add the `csrf` option

Sends a CSRF token in the requests that may change data, and only to URLs inside `baseURL`. Your server has to check it. In a browser, `baseURL` can also be relative to the page, like `/api`.
