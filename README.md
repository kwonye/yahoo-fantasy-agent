# Yahoo Fantasy Football Agent

A portable agent plugin for autonomous Yahoo fantasy football management, with the
Yahoo Fantasy Sports MCP source maintained here and published separately as
`@kwonye/yahoo-fantasy-mcp`. The installed agent always launches the published npm
package through `npx`; it never builds or executes this repository’s MCP source.

The host supplies reasoning, web research, scheduling, and notifications.
[Install and use the plugin](PLUGIN.md), read the [runtime contract](docs/agent-runtime.md),
or use the standalone MCP below. Existing football, baseball, basketball, and
hockey tools remain available through stdio and MCP v2 Streamable HTTP.

The previous standalone agent repository is preserved at
[`kwonye/yahoo-fantasy-agent-legacy`](https://github.com/kwonye/yahoo-fantasy-agent-legacy).

[![CI](https://github.com/kwonye/yahoo-fantasy-agent/actions/workflows/ci.yml/badge.svg)](https://github.com/kwonye/yahoo-fantasy-agent/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@kwonye/yahoo-fantasy-mcp)](https://www.npmjs.com/package/@kwonye/yahoo-fantasy-mcp)

## Install and run

Node.js 20.19 or newer is required. Install the published package globally:

```sh
npm install -g @kwonye/yahoo-fantasy-mcp
```

The `yahoo-fantasy-mcp` executable speaks MCP over stdio by default. Run the
authentication flow once, then add the executable to your MCP client:

```sh
yahoo-fantasy-mcp auth
yahoo-fantasy-mcp status
yahoo-fantasy-mcp
```

For an HTTP deployment, start the MCP v2 Streamable HTTP endpoint explicitly:

```sh
yahoo-fantasy-mcp serve --transport http
```

The default listener is `http://127.0.0.1:3000/mcp`. Override the host, port,
path, or response shape with flags or the corresponding `MCP_HTTP_*` variables:

```sh
yahoo-fantasy-mcp serve --transport http \
  --host 127.0.0.1 --port 3000 --path /mcp --response-mode auto
```

`auto` returns normal JSON for request/response calls and upgrades to an SSE
stream when the protocol needs server-to-client streaming. Use `sse` to always
stream or `json` to disable streaming for ordinary exchanges. This is the
current Streamable HTTP transport; the deprecated `/sse` plus `/messages`
server transport is not exposed.

For a checkout or a release candidate, use `npm install` followed by
`npm run build`, or run the TypeScript CLI with `npm run dev`.

## Yahoo application setup

The Yahoo Fantasy Sports API requires an approved Yahoo Developer Network
application. Create an **Installed Application** using Yahoo's [New API Key
flow](https://developer.yahoo.com/apps/), request private Fantasy Sports data,
and choose **Read/Write** access if you intend to use the mutation tools. A
read-only application can use every read tool but Yahoo will reject writes.

For this local CLI, use Yahoo's documented out-of-band callback (`oob`). The
callback value must be the same in the authorization and token requests.

1. Copy `.env.example` to `.env`.
2. Set `YAHOO_CLIENT_ID`, `YAHOO_CLIENT_SECRET`, and, unless you need another
   registered callback, `YAHOO_REDIRECT_URI=oob`.
3. Protect the file (`chmod 600 .env`) and start the flow:

   ```sh
   cp .env.example .env
   $EDITOR .env
   yahoo-fantasy-mcp auth
   ```

4. Open the URL printed by `auth` in a browser, grant access, and paste the
   authorization code back into the CLI when prompted.

Yahoo's [Fantasy Sports API guide](https://developer.yahoo.com/fantasysports/guide/)
and [OAuth authorization-code guide](https://developer.yahoo.com/oauth2/guide/flows_authcode/)
are the source of truth for application approval, callback values, scopes, and
token lifetime. Yahoo issues short-lived access tokens and refresh tokens; the
server refreshes access tokens as needed and rotates the stored refresh token
when Yahoo returns a replacement.

Useful local commands:

```sh
yahoo-fantasy-mcp status   # show configuration and token state, never secrets
yahoo-fantasy-mcp doctor   # check prerequisites and API reachability
yahoo-fantasy-mcp smoke    # authenticated, read-only Yahoo request checks
yahoo-fantasy-mcp logout   # remove the local authorization cache
```

The MCP service completes its handshake even when Yahoo application
credentials are missing. Call `yahoo_diagnose` first when setup is uncertain.
Yahoo tool failures are returned as `isError: true` results with structured
`error.code`, `error.message`, `error.action`, and `error.retryable` fields.
HTTP status, Yahoo request IDs, and rate-limit retry timing are included when
available. The `action` field is intended to tell an agent exactly what to do,
for example setting `YAHOO_CLIENT_ID` and `YAHOO_CLIENT_SECRET`, restarting the
server, and running `yahoo-fantasy-mcp auth`.

## MCP client configuration

Add a server entry to the client that supports MCP stdio servers. Keep the
credentials in the client environment or in a local, untracked `.env`; do not
commit them to a client configuration file.

```json
{
  "mcpServers": {
    "yahoo-fantasy": {
      "command": "yahoo-fantasy-mcp",
      "env": {
        "YAHOO_CLIENT_ID": "your-client-id",
        "YAHOO_CLIENT_SECRET": "your-client-secret",
        "YAHOO_REDIRECT_URI": "oob"
      }
    }
  }
}
```

If the executable is not on the client's `PATH`, use its absolute path. An
alternative for clients that support `npx` is:

```json
{
  "mcpServers": {
    "yahoo-fantasy": {
      "command": "npx",
      "args": ["--yes", "@kwonye/yahoo-fantasy-mcp"],
      "env": {
        "YAHOO_CLIENT_ID": "your-client-id",
        "YAHOO_CLIENT_SECRET": "your-client-secret",
        "YAHOO_REDIRECT_URI": "oob"
      }
    }
  }
}
```

The server writes protocol messages only to stdout. Diagnostics go to stderr,
so MCP clients can launch it without a logging or JSON framing conflict.

For an HTTP-capable MCP client, configure the endpoint URL instead of a local
command. For example:

```json
{
  "mcpServers": {
    "yahoo-fantasy": {
      "url": "http://127.0.0.1:3000/mcp"
    }
  }
}
```

## Available tools

Tool names are stable and grouped by the Yahoo resource they operate on. Every
read tool accepts the key or context it needs and returns structured data while
preserving Yahoo's resource keys, collection metadata, and sport-specific
periods.

### Read tools

| Group       | Capabilities                                                                                                                                                              |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Diagnostics | Report safe Yahoo configuration, authentication, token-store, and API reachability state                                                                                  |
| User        | List the authenticated user's games, leagues, and owned teams                                                                                                             |
| Game        | Game metadata, supported dates, weeks, stat categories, position types, roster positions, leagues, and players                                                            |
| League      | League metadata and settings, standings, scoreboard, teams, player search, draft results, and transactions                                                                |
| Team        | Team metadata, stats, standings, roster, draft results, and matchups                                                                                                      |
| Player      | Player metadata, stats, ownership, percentage owned, and draft analysis                                                                                                   |
| Transaction | Transaction metadata and its players                                                                                                                                      |
| Advanced    | A GET-only `/fantasy/v2` request for documented resources that do not have a dedicated helper; host, authorization headers, and non-GET methods are not caller-controlled |

The registered read tool names are:

- Diagnostics: `yahoo_diagnose`.
- User: `yahoo_user_games`, `yahoo_user_leagues`, `yahoo_user_teams`.
- Game: `yahoo_game`, `yahoo_game_dates`, `yahoo_game_weeks`,
  `yahoo_game_stat_categories`, `yahoo_game_position_types`,
  `yahoo_game_roster_positions`, `yahoo_game_leagues`, `yahoo_game_players`.
- League: `yahoo_league`, `yahoo_league_settings`, `yahoo_league_standings`,
  `yahoo_league_scoreboard`, `yahoo_league_teams`, `yahoo_league_players`,
  `yahoo_league_draft_results`, `yahoo_league_transactions`.
- Team: `yahoo_team`, `yahoo_team_stats`, `yahoo_team_standings`,
  `yahoo_team_roster`, `yahoo_team_draft_results`, `yahoo_team_matchups`.
- Player: `yahoo_player`, `yahoo_player_stats`, `yahoo_player_ownership`,
  `yahoo_player_percent_owned`, `yahoo_player_draft_analysis`.
- Transaction: `yahoo_transaction`, `yahoo_transaction_players`.
- Digest: `yahoo_team_lineup_digest`.
- Advanced: `yahoo_advanced_get`.

`yahoo_team_lineup_digest` takes a `teamKey` and an optional `week` (the
league's current week by default). It uses GET requests only and never changes
a lineup. It reports starters, bench, and reserve players, slot capacity, and
flags for empty starting slots, starters on bye, starters with a Yahoo injury
status, ineligible or over-capacity placements, and locked starters. Flags can
list unlocked, eligible bench players as considerations, not recommendations.
`missingData` explains each field Yahoo did not return, such as projections,
bye weeks, eligibility, settings, or matchup data, and what the digest could
not check as a result. The digest does not invent projections. If league,
settings, or matchup reads fail, the digest still returns and explains the
gap. If the roster cannot be read, the tool returns an error. If Yahoo
responds but supplies no players for the requested team, the digest reports
missing lineup data rather than empty-slot warnings. Opponent totals are
included only when the requested team has one identifiable matchup.

### Write tools

The write tools map to Yahoo's documented PUT, POST, and DELETE operations:

- Set a weekly or date-based lineup.
- Add a player, drop a player, or submit an add/drop transaction, including
  waiver and FAAB parameters.
- Propose a trade and accept, reject, allow, disallow, or vote against a trade.
- Edit waiver priority or a FAAB bid.
- Cancel a pending waiver claim or trade.

The registered write tool names are `yahoo_set_lineup`, `yahoo_add_player`,
`yahoo_drop_player`, `yahoo_add_drop_player`, `yahoo_propose_trade`,
`yahoo_edit_waiver`, `yahoo_trade_action`, and `yahoo_cancel_transaction`.

Writes are sent only once and are never automatically retried. Review the
league, team, player, and transaction keys before invoking a mutation. Yahoo
does not provide a general-purpose Fantasy Sports sandbox, so use a test league
if you need to exercise a write.

### Error recovery

Agents should use the stable error code and `action` field to choose the next
step. Authentication errors direct the agent to `yahoo-fantasy-mcp auth`;
permission errors identify Yahoo application approval or Read/Write access;
invalid arguments and missing resources direct the agent to correct the
request; rate limits include `retryAfterMs`; and network, upstream, or parse
errors direct the agent to retry and use `yahoo-fantasy-mcp doctor` if the
problem continues. Token-store errors direct the user to verify
`YAHOO_TOKEN_PATH`, run `logout`, and authenticate again.

## Security and privacy

- Never commit `.env`, Yahoo client secrets, authorization codes, access tokens,
  or refresh tokens. The server stores tokens in the per-user configuration
  directory with owner-only permissions; `YAHOO_TOKEN_PATH` can override that
  location when needed.
- The original demo contained an exposed Yahoo client secret. If that version
  has ever been pushed, revoke and replace the secret in Yahoo Developer
  Network; deleting it from a working tree does not remove it from Git history.
- `logout` removes the local token cache. Also revoke this application's access
  from Yahoo account settings when a machine is lost or no longer trusted.
- Error messages redact authorization headers, client secrets, tokens, and
  OAuth response bodies that could contain credentials.
- HTTP binds to loopback by default and validates Host and Origin headers to
  prevent DNS rebinding. A non-loopback bind requires `MCP_HTTP_TOKEN` and an
  explicit `MCP_HTTP_ALLOWED_HOSTS` list; put TLS and any broader access policy
  in front of the process with a trusted reverse proxy.
- The MCP bearer token is a deployment credential only. Yahoo OAuth tokens
  remain local to the server and are never accepted from MCP callers.
- Treat lineup, roster, waiver, FAAB, trade, and commissioner tools as
  consequential actions. The MCP annotations identify read-only versus
  destructive operations so compatible clients can apply their own approval
  policy.

See [Yahoo's OAuth troubleshooting guide](https://developer.yahoo.com/oauth2/guide/troubleshooting/)
for invalid-grant, callback, and application-type errors.

## Development and releases

Automatic CI keeps the complete verification, package/HTTP smoke tests, and
production-dependency audit on the minimum supported Node.js version (20.19.x).
Use **Actions → CI → Run workflow** to also check Node.js 22.x and 24.x.
There is no checked-in Git hook replacing this gate, so automatic tests remain.
The publishing workflow is unchanged.

```sh
npm ci
npm run verify
npm pack --dry-run
```

`npm run verify` runs typechecking, linting, formatting checks, tests, and the
production build. GitHub Actions runs this verification and the package dry run
on Node.js 20, 22, and 24 for pushes and pull requests.

### Plugin and npm releases

The repository maintains MCP source under `src/`, football skills under `skills/`,
and portable/Codex plugin manifests at the root. The plugin archive contains only
manifests, skills, its installation guide, and the license. MCP source, `.env`,
tokens, `node_modules`, and runtime state are excluded. Developer builds are for
testing and publishing the npm package, not for running an installed agent.

```sh
npm run plugin:validate
npm run plugin:pack
npm run release:version -- 1.1.0
```

`release:version` synchronizes npm manifests, plugin metadata, connection pins,
and skill/installation examples. Commit the synchronized result, then push a
matching stable `v<version>` tag. `.github/workflows/publish.yml` also supports a
manual run with that committed version. It verifies the code and artifacts,
publishes npm through GitHub OIDC, verifies the exact package from the registry,
smoke-tests its `npx` and global executable from isolated directories, and only
then creates the GitHub release with the plugin archive. Failed registry or
launcher verification prevents the plugin release. An existing npm version can
be resumed only when its recorded Git commit matches the release commit.

Configure npm Trusted Publishing for `@kwonye/yahoo-fantasy-mcp` with owner
`kwonye`, repository `yahoo-fantasy-agent`, and workflow `publish.yml`. The
repository rename requires updating this existing setting in npm package access;
changing YAML alone cannot update npm's trust record. Do not add an `NPM_TOKEN`.
Publishing uses Node.js 24 and a current npm CLI supporting trusted publishing.
See [npm's trusted publisher documentation](https://docs.npmjs.com/trusted-publishers/).

A plugin release requires its referenced npm version to exist. A checkout may
contain an unreleased next-version pin during development; do not distribute
that plugin until the release workflow has verified npm availability. The
production plugin never substitutes a local source build when npm is unavailable.

For behavioral checks beyond transport/runtime tests, use the
[skill evaluation scenarios](docs/skill-evaluation.md). Credentialed Yahoo tests
require separate local setup; CI never submits live roster transactions.

## Attribution and license

Yahoo Fantasy Sports and Yahoo are trademarks of Yahoo Inc. This project is an
independent community integration and is not endorsed by or affiliated with
Yahoo Inc. API access remains subject to Yahoo's [developer terms](https://developer.yahoo.com/terms/)
and Fantasy Sports API approval. When displaying API-derived data, preserve
Yahoo's required attribution: [Fantasy data provided by Yahoo Fantasy](https://sports.yahoo.com/fantasy/).
This server is a data transport and does not render a UI; MCP clients should
keep that attribution with any Yahoo Fantasy data they display.

This project is distributed under the ISC license; see [LICENSE](LICENSE).
