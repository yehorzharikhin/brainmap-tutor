# 0037. Brain answers only its own page on this computer

- Date: 2026-12-08
- Status: Accepted

## Context
Brain's server listens on this computer only (`127.0.0.1`) and has no sign-in:
whoever can reach it is the learner. That is not the same as "only Brain's own
page can reach it". A browser lets any open web page send requests to
`localhost`. The page cannot read the answers, and a request with a JSON body
is stopped by the browser's preflight, but a `POST` that needs no body goes
through: undo an edit by its number, end the session, start a model call on the
learner's plan, make or restore a backup. A page could also open the live
socket. And a page whose own name is pointed at `127.0.0.1` after it loaded
(DNS rebinding) becomes the same origin as Brain and can read and write
everything.

## Decision
One check before every request (`server/src/guard.ts`, registered first in
`buildServer`), with no setting to turn it off:

- **The request must name this computer.** While Brain is bound to this
  computer, a `Host` header that is not `localhost`, `127.0.0.1` or `[::1]`
  (any port) is refused. This is what stops a rebound name.
- **Another site's page may not call the API or open the socket.** For
  `/api/*` and `/ws`: a request the browser marks `Sec-Fetch-Site: cross-site`
  is refused, except a plain link to a `GET` (a navigation). A request that
  changes something, and the socket, must come with no `Origin` or with one
  that is this computer or equal to `Host`.
- **A request with neither header is not a browser's** and passes: the MCP
  server, the launcher, `curl` and the tests talk to Brain this way. They run
  as the learner on this computer already.
- Refused requests get `403` and one plain sentence.

When the learner binds Brain to another address on purpose (`HOST`, to use it
from a phone on their own network), the name check does not apply (the name
is then the computer's address, which Brain cannot know); the origin check
still does.

## Consequences
- The app, the terminal tutor and the scripts work as before; nothing to set.
- Brain is still not for a shared or public network: there is no sign-in, and
  `SECURITY.md` says so.
- A new client that sends an `Origin` of its own (a browser extension, a page
  served from elsewhere) is refused until it is served by Brain itself.
- Links the tutor proposes are checked the same way in spirit: none may point
  into the learner's own network (`materials.ts` `plausibleUrl`).
