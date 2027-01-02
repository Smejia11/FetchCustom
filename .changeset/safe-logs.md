---
'fetchcustom-vsm': minor
---

fix: keep secrets out of the logs

With `isShowLogsFetch: true`, a failure is now logged as one line with the method, URL, status and status text. Before, the whole error was logged, including response headers such as `Set-Cookie` and the query string of the URL. The full error is still available with `showResponseErrorClass()`.
