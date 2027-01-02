---
'fetchcustom-vsm': minor
---

feat: add the `tracer` option for OpenTelemetry

Groups all the attempts of a call in one span and records each retry. It takes a tracer of `@opentelemetry/api` and adds no dependencies.
