---
'fetchcustom-vsm': patch
---

fix: a `timeout` no longer leaves an `abort` listener on the caller's `signal` for every request

The signal was joined with the timeout one through a listener that stayed until the signal aborted, so a signal reused across requests (a server-wide shutdown signal, say) kept one listener, and the controller it closes over, per request. `AbortSignal.any`, which links to its sources weakly, is used when available; runtimes without it keep the previous forwarding. Aborting the signal still cancels the request, the wait for a retry and the reading of the body.
