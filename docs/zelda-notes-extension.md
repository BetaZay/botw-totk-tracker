# Zelda Notes browser transport

This development extension connects a local tracker profile to a Nintendo account.
Use the website to sync BOTW or TOTK progress, or opt into experimental TOTK
position tracking on the desktop map. The extension has no popup or settings
screen of its own. Read the [authentication helper disclosure](#authentication-helper-disclosure)
before signing in.

## Sync Tears of the Kingdom

Use this fork of the website and extension version 0.3.4 together. The original
website requests only BOTW progress. For local use, install the locked dependencies
with `pnpm install --frozen-lockfile`, build the extension as described below, and
run `pnpm dev`. Open the localhost address printed by Vite in desktop Chrome.

1. In Settings, create a TOTK profile or back up your existing profile first.
2. In Zelda Notes, review the third-party helper disclosure before signing in.
3. Link the Nintendo account to the intended TOTK profile and select that profile.
4. Use the header sync control. Review any conflicts before applying changes.
   The default choice keeps your local progress.

Sync reads one progress snapshot and, when available, the profile's total
number of cleared shrines. See [supported progress and limits](zelda-notes.md#tears-of-the-kingdom).
Sync and position tracking are independent. In a linked-account test, progress,
shrine discovery and the shrine total all loaded. Moving and saving changed
the reported position. Version 0.3.1 reached the stream but received HTTP 500
when requesting a map session. Version 0.3.2 also received HTTP 500 after
waiting for the explicit `open` message. Continuous movement remains experimental.

Version 0.3.3 uses the current guide's public [Next.js deployment tag](https://nextjs.org/docs/app/api-reference/config/next-config-js/deploymentId)
for the lifetime of one map connection. It reads this from the same guide
response used for the saved position. Missing, malformed or conflicting
tags cause the bridge to omit the optional version header. No script is
downloaded by this check. Request destinations, actions and browser
permissions remain fixed. The tracker shows the bridge version beside
connection errors so you can check which build actually responded.

## Track position

1. Select a linked TOTK profile in desktop Chrome. Open the map and keep the
   tab visible while playing on the connected console.
2. Select **Track position**. The tracker first looks for a position in the
   most recent guide snapshot, then tries to receive position updates from
   the game. Starting a session leaves your checklist and sync timestamp alone.
3. **Center on player** moves the map once. **Follow player** keeps the marker
   centered and switches between Sky, Surface and Depths as updates arrive.
   Moving or zooming the map releases the camera. The marker appears only on
   its own layer. Opening point details or playing Hero’s Path turns off
   automatic centering. Select **Follow player** to turn it on again.
4. Select **Stop tracking** to remove the marker. Hiding the tab, leaving the
   map or changing the linked account also stops tracking. Start it again
   when you return. Only one tracking session can run at a time.

| Status                                       | What it means                                                                             |
| -------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Live position                                | The extension has received a valid game position event.                                   |
| Last known position                          | The guide supplied a saved position, or the event stream ended. This position may be old. |
| Updates delayed                              | No new live event has arrived for 15 seconds. The last marker can remain visible.         |
| Waiting for game / Live position unavailable | No current update is available. Check the game connection and the linked account.         |

Hover over the coordinates for the time your browser received the position.
That time does not establish when Link was there. If the event stream ends
or cannot start, the extension can refresh the last known position from the
guide every 30 seconds while tracking remains active. To try the live
connection again, stop tracking and restart it. Reload the extension and
the tracker tab if Chrome still has an older bridge loaded.

If the live connection fails, a short code identifies the affected stage.
The stages are listed in the order you may see them.

| Stage     | What the extension is waiting for                                                                       |
| --------- | ------------------------------------------------------------------------------------------------------- |
| `SSE`     | The service returns a readable event stream.                                                            |
| `OPEN`    | A JSON open message confirms that the stream is ready. Until then the extension sends no start request. |
| `START`   | The service accepts the map session request.                                                            |
| `SESSION` | The game sends a start acknowledgement or the first usable position.                                    |
| `EVENT`   | The game sends a new position.                                                                          |
| `ACK`     | The service accepts acknowledgement of an event.                                                        |

A number is the HTTP response status. Other suffixes indicate an unexpected
response (`DATA`), explicit negative result (`REFUSED`), lost connection
(`NETWORK`), timeout or closed stream. A `START-500` since 0.3.2 means the
server sent the open event and the subsequent request failed. It does not
identify the cause of the HTTP error. Only this code reaches the tracker.
No raw service error is shared.

Version 0.3.4 checks for a reason in the existing failed start response.
It inspects up to 64 KiB of supported error formats and sends only a fixed
code to the map. No extra request is made. For a React response it looks
only at the error referenced by the action result.

| Example                             | Interpretation                                                                                                  |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `START-500-ORIGIN`                  | The error explicitly names an origin mismatch or refusal.                                                       |
| `START-500-ACTION`                  | The server reports an invalid Server Actions request. This can occur during origin validation.                  |
| `START-500-HIDDEN`                  | An error identifier was present without a message. Only the service operator can match it to a server log.      |
| `START-500-RSC` or `START-500-HTML` | The HTTP response was a React stream or HTML page. No specific cause was identified.                            |
| `START-404-MISSING`                 | The framework reports that it cannot find the action.                                                           |
| `START-NETWORK`                     | The request failed without a usable response. This alone cannot identify a browser policy or transport failure. |

When the worker reads HTTP 500, the browser exposed the response to it.
The service may still enforce its own [origin checks](https://nextjs.org/docs/app/guides/data-security).
[Production server errors](https://nextjs.org/docs/app/api-reference/file-conventions/error)
may omit the cause. The bridge leaves browser and server controls in place.

The tracker keeps the position in memory for the current session. It does
not record a path, merge collection progress in the background or add
positions to backups. The unofficial integration relies on service behavior
that can change. A working progress sync does not guarantee live positions.

## Build and load

Run `pnpm extension:build`. Load `.local/zelda-notes-extension` using **Load
unpacked** at `chrome://extensions` with Developer mode enabled. A portable ZIP
is also written to `.local/zelda-notes-extension.zip`. Keep the extracted folder
in place. Rebuild and reload the extension after changing it. On installation
or update, the extension uses Chrome's scripting permission to attach its bridge
to already-open tracker tabs. Select **Check again** in Settings without reloading
the website. If detection still fails, check that the extension is enabled and
has site access, then reload the page.

The website's settings page offers this ZIP with a short purpose and installation
description. Netlify and CI run `pnpm extension:build` before the website build,
which copies `public/downloads/zelda-notes-extension.zip` into
`dist/downloads/zelda-notes-extension.zip`. Git ignores the archive. Ordinary
`pnpm dev` and `pnpm build` do not generate it. Downloading it does not sign in or
change progress.

The website origins are restricted to
`https://botw-totk-tracker.netlify.app` and HTTP servers on `localhost`
or `127.0.0.1` on any port. Other local apps on these hosts can also reach
the bridge. Use trusted local sites while the extension is enabled. The
bridge rejects subdomains and iframes.

## One-time project authentication configuration

The Nintendo Switch app authentication flow uses the public nxapi authentication
helper. Builds use this project's registered public client ID with scopes
`ca:gf ca:er ca:dr`. No client secret is embedded or requested. Forks can register
their own public client at <https://nxapi-auth.fancy.org.uk/oauth/clients>.

To override the public project ID, set `NXAPI_AUTH_CLIENT_ID` when building
or put this in the ignored local file
`.local/zelda-notes-extension.config.json`:

```json
{ "nxapiClientId": "YOUR_REGISTERED_PUBLIC_CLIENT_ID" }
```

The build can produce a transport-only artifact without a client ID, but its
status reports `configured: false` and starting a new login fails with
`client-not-configured`. Do not distribute that artifact as a working login.
The maintainer handles this configuration. Individual users do not register clients.

## Website API

`window.zeldaNotes` is installed when the application starts. It exposes four
Promise-based operations:

```ts
await window.zeldaNotes.status()
await window.zeldaNotes.login({ allowAuthenticationHelper: true })
// Login opens Nintendo's official page. Check status after authorization.
await window.zeldaNotes.status()
const { accounts } = await window.zeldaNotes.status()
const snapshot = await window.zeldaNotes.readProgress({ accountId: accounts[0].id, game: 'totk' })
await window.zeldaNotes.logout({ accountId: accounts[0].id })
```

`login` returns once it starts the interactive sign-in flow.
Status reports `configured`, `authenticated`, `authenticating`, an `accounts`
list containing only stable Nintendo account IDs and nicknames, and an optional
sanitized error code. Signing in adds or updates that account without removing
the others. Logout removes only the selected account and clears the shared Notes cookie.
Authorization attempts expire after ten minutes and are
bound to their tab, random state, and PKCE verifier. Closing the tab cancels the
attempt. The extension consumes each callback once, even if it receives
duplicate navigation events. If an account authorization expires, log in again.

The optional `game` selector accepts only `botw` and `totk`. Omitting it keeps the
existing BOTW behavior. The bridge rejects a reply for a different game. Every
sync checks the profile, account, game and mapping again before writing.

The position control uses a separate, user-activated connection in the
visible top-level tab. `readProgress` does not start that connection.

## Authentication helper disclosure

Callers must explain the helper disclosure and obtain consent before passing
`allowAuthenticationHelper: true`. The helper receives the Nintendo Account ID,
short-lived account/service tokens, and encrypted Nintendo protocol messages.
Nintendo passwords and the long-lived account session token are not sent to the
helper. A third party independent of Nintendo and this project runs the helper.

## Progress sync

`readProgress` returns a server-synchronized `ZeldaNotesSnapshot` with mode
`unknown`. A TOTK snapshot may also contain `shrineClears`, an aggregate
from the selected account's profile. The transport never writes local progress.
When you sync, the website updates comparable points in the linked profile
and preserves the local save, Hero’s Path and unrelated manual marks. Completed
quests can check shared tasks. Unfinished quests leave manual marks alone.
Shrine visits update discovery separately from clear status and chest marks.
Discovered shrines use amber icons. Cleared shrines use blue.

If Zelda Notes shows less progress than the local profile, the conflict dialog
defaults to keeping local records. Choosing an undiscovered shrine over a
locally cleared one also removes the local clear mark. Closing the dialog
cancels the sync. On confirmation, the website rechecks local progress inside
the database transaction and refreshes the app only after the write succeeds.

## Credential and transport boundaries

Only the extension background owns account credentials. Storage access is
restricted to trusted extension contexts. The browser's cookie jar owns the
Notes cookie. The content script and website receive validated progress,
account status and error responses. During tracking, the extension also sends
validated player positions and connection status. Requests cannot provide
arbitrary URLs or credentials.
Cookie/HTML/token contents are never logged or included in error messages.
Each cookie fingerprint is bound to its account session. A cookie left by a
different account triggers service authorization using the selected account's
session token. A cookie changed during the read invalidates its result. Signing
in again clears the previous Notes cookie. Reload older development builds and
sign in again to populate the new account-specific credential records.

The decoder reads JSON and length-prefixed byte rows from the authenticated
page's React Flight payload without executing downloaded scripts. If required
progress data is missing, ambiguous, oversized or incompatible, the sync fails
without replacing the profile. Missing optional position or shrine-total data
does not invalidate an otherwise usable guide snapshot.

## Upstream references

- [Desktop client that waits for the service's open message](https://github.com/minimalhandle/Switch-Album-Sync/blob/3354b942ef0814b1781d6889958cb030fbc7ce58/src/zeldanotes.cpp)
- [TOTK player updates and session event types](https://github.com/Bentheminernz/zelda-notes-types/blob/079e33f690a09449e0d3d8b9c8eae2efc7d8ce2c/src/types/ContinuousConnection.ts)
- [nxapi authentication documentation](https://github.com/samuelthomas2774/nxapi#nxapi-auth-authentication)
- [nxapi helper authentication API](https://github.com/samuelthomas2774/nxapi-znca-api/blob/docs/docs/api-auth.md)
- [Chrome cross-origin requests](https://developer.chrome.com/docs/extensions/develop/concepts/network-requests)

The transport is an independently implemented client of those protocols. It does
not bundle nxapi, another application's authentication client identity, or its
source code.
