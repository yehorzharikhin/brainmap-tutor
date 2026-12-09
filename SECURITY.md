# Security

Brain runs on your computer and listens on `127.0.0.1` only. It answers its
own page there and nothing else: a request that does not name this computer,
or that another site's page sent, is refused. It has no servers, accounts or
telemetry of its own. What it holds is yours: your map,
notes and chats in `private/`, and any API key you pasted, in
`private/.env`. The AI you connect receives the parts of that a lesson needs.

## Reporting a vulnerability

Please do not open a public issue. Use GitHub's
[private vulnerability reporting](../../security/advisories/new) on this
repository, with steps to reproduce and the version
(Settings → Help → **Copy diagnostics**, or `git rev-parse --short HEAD`).

You will get an answer within a week. A fix goes out as a normal update
(`node brain.mjs update`), with a note in [CHANGELOG.md](CHANGELOG.md) once
it is out.

## In scope

- Anything that lets a web page, a file you open in Brain (a PDF, a link, a
  visual the tutor drew) or another program read or change your data, or
  reach your AI provider with your credentials.
- The local server answering anything but this computer.
- Pages the tutor writes escaping their sandbox.

Out of scope: what your AI provider does with the requests you send it, and
attacks that already need your user account on your computer.
