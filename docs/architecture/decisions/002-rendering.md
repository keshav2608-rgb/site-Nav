# 002 • Isolated rendering

The Compose worker receives ARQ jobs and performs approval checks. Its Playwright client connects to a separate non-root browser service on an internal network. Only these two services join that network. There are no published debugging ports. The browser image excludes project source, user objects and service credentials. No public network is attached to the browser. The worker fulfills requests from fixtures or approved HTTPS responses. It never delegates network policy to a model.

This gives browser execution a narrower filesystem and network boundary. The internal Playwright endpoint is privileged and must remain isolated. Per-session containers, kernel sandbox verification, stronger parser isolation and a controlled outbound gateway are still deployment requirements. A local host worker is a convenience for trusted development and has different boundaries.
