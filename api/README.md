# NBA-Spielplan API

The Cloudflare Worker at https://nba-spielplan.tehes.workers.dev runs
[worker.js](worker.js). The API requires an allowed Origin, including for
`GET /health`. CORS controls browser access, not caller authentication.

## Endpoints

League-specific routes accept `?league=nba` (default) or `?league=wnba`.
Use GET unless the table specifies POST.

| Endpoint | Purpose | Notes |
| --- | --- | --- |
| `/schedule` | League schedule | Use `region=de`, `region=us` or `region=none` for the broadcast mode. |
| `/standings` | Normalized standings | Uses the active season's official feed and includes NBA divisions. |
| `/teamstats` | Team averages and league ranks | Team pages and pregame comparisons share one regular-season snapshot per league. |
| `/scoreboard` | Live in-day scoreboard feed | All four pages share a 10-second cache per league. |
| `/roster/:teamId` | Team roster | Requires `season` in NBA (`YYYY-YY`) or WNBA (`YYYY`) format. |
| `/players/:teamId` | Per-game player statistics | Requires `season`. Optional `seasonType` defaults to `Regular Season`. |
| `/uniforms/:gameId` | Uniforms for Hoops Replay | LockerVision uniform editions and colors for both teams. |
| `/odds` | Estimated win probabilities | NBA only. All games share one normalized FanDuel feed for 15 minutes. |
| `/top-excitement` | Top excitement-rated games | Returns the current season's cached highlight list. |
| `/fetch-excitement` | Game ratings | POST returns stored scores and computes missing ratings from final play-by-play. |
| `/playoffbracket` | Official playoff bracket JSON | Both leagues return `available: false` until the active season's feed exists. |
| `/istbracket` | NBA Cup (IST) bracket JSON | NBA only. Returns `available: false` until the active season's feed exists. |
| `/boxscore/:id` | Per-game boxscore | Live box scores are cached for 10 seconds and final box scores for 24 hours. |
| `/playbyplay/:id` | Per-game play-by-play | Live plays are cached for 10 seconds. Game details and ratings share final plays for 24 hours. |

## Feed requests

One `FeedContainer` Durable Object starts the private [Deno service](container.js)
on demand. Its image includes the pinned impit client and its Linux binary.
The service only accepts feed URLs from the Worker for the NBA and WNBA CDNs,
the NBA stats host and both LockerVision hosts. Concurrent reads of the same URL share one request.
The container can stop after 90 seconds of inactivity.

The Worker normalizes standings, team statistics and odds, handles missing brackets and
bundles [team data](../data/teams.json) and the [rating module](../js/excitement.js).

## Shared feed cache

`LeagueState` keeps the following entries in its SQLite-backed key-value store.
Requests for the same entry share a refresh. Only a request for missing or
expired data can start the container. There are no scheduled container starts.

| Data | When to check again on demand |
| --- | --- |
| Schedule | A new final reported by the scoreboard, box score or play-by-play, or 3 h 15 min after the next tip-off |
| No known game in the next three days | After 30 minutes, so newly scheduled playoff games can appear |
| Schedule still missing a reported final or past the game window | After one minute |
| Standings and brackets | At the schedule deadline or when the schedule's final count changes, including unpublished brackets (403, 404 or empty series) |
| Standings missing a regular-season result | After at most five minutes while the publication window is open |
| Team statistics | After seven days or 30 minutes after the first outstanding regular-season final, whichever comes first |

For two hours after first observing a final, the Worker checks that published
records include the completed games for each team. A live regular-season final
shortens the deadline of cached standings even if the schedule still lists the
game as open. The Worker counts that game once. If wins plus losses trail the
regular-season count in either the conference or NBA division data, the next
check is due within five minutes. Earlier schedule deadlines still apply.
The usual schedule deadline resumes when the records catch up or the window ends.

NBA and WNBA have separate stores. The schedule has one entry for Germany
(also used by `region=none`) and one for the US. Ratings backfill reuses the
last refreshed region. A new season excludes every previous-season snapshot.

Schedules and completed game feeds are stored as compact, gzip-compressed
JSON with all fields intact. Compression is internal to the Durable Object.
Existing uncompressed entries remain readable until their normal refresh.
The schedule ETag covers the compact JSON. A matching ETag skips decompression.

The PWA renders its offline copy first. On opening a page, it sends
the stored `ETag` as `If-None-Match`. A matching
version returns HTTP 304 without a body. Both 200 and 304 responses include
`X-Refresh-After` in seconds. On returning to the foreground, the schedule
page resumes live scores immediately for games in progress. It rechecks
the schedule, standings and brackets when due, after going offline, after
an interrupted refresh or when it sees a new final. No timer runs on the server.

If a refresh fails, the Worker can reuse a same-season snapshot for up to
24 hours after expiry. This also covers a temporary drop in the number of
finals for that region. The Worker sets `X-Feed-Stale: 1` and retries on
the next request. The browser keeps its last successful copy.

### Regular-season team statistics

`GET /teamstats` returns the active NBA season by default. Use
`GET /teamstats?league=wnba` for the WNBA. As with standings, clients can
include `season` in the URL for their offline cache. The stored schedule
determines the response season. If the stored schedule predates per-team
game counts, the Worker reconstructs them once from that snapshot and any
pending finals. This route never fetches a schedule from upstream or starts
a ratings batch.

The response contains `league`, `season`, `seasonType` ("Regular Season"),
`teamCount` and `teams`, keyed by team ID. Each team with at least one game
has `gp`, `values` and `ranks`. Both maps share twelve keys.

- `PTS`, `REB`, `AST`, `STL`, `BLK`, `TOV`, `FG_PCT`, `FG3_PCT`
- `FGM`, `FG3M`, `FTM`, `PF` for the pregame comparison

Shooting percentages are fractions. Other values are per-game averages.
Ranks come directly from the corresponding `_RANK` fields, including ties
and the official turnover ranking. Missing individual fields are `null`.
Before the schedule establishes a season, `season` is `null`. Until a
regular-season final is known, the Worker returns an empty `teams` object
and `teamCount: 0` without contacting the container.

One request to `stats.nba.com/stats/leaguedashteamstats` covers the entire
league (`LeagueID=00` or `10`, `TeamID=0`, `MeasureType=Base`, `PerMode=PerGame`,
`Rank=N`). After the first known final, a cache miss can load this snapshot immediately.
New regular-season finals shorten its lifetime only for games still missing
from the published counts. A later final cannot postpone an earlier deadline.
Preseason, Cup finals, play-in and playoff results leave this cache alone.

After each fetch, the Worker compares every expected regular-season game
count with `GP`, including teams still absent from the response. A team
behind schedule gets its first check 30 minutes after the observed final,
then another check every 30 minutes on demand until the two-hour window
ends. A remaining gap limits the next wait to one day. The seven-day
lifetime resumes when all counts catch up. A drop in previously published
games uses the same 24-hour stale fallback as a failed refresh.
The browser's `X-Refresh-After` is capped at 15 minutes on both 200 and
304 responses. Revalidating an unexpired snapshot never starts the container.

### Pregame odds

The NBA `LeagueState` stores one normalized odds feed for all games, including
a valid empty list. Concurrent requests share one fetch. The next request
after 15 minutes refreshes the feed. A failed refresh returns an error
without extending the cache window. The original `updatedAt` stays unchanged
on hits, and HTTP `max-age` covers only the remaining seconds.

### Live feeds

Each `LeagueState` holds the scoreboard and non-final box scores and
play-by-play in memory for 10 seconds. The scoreboard is shared across the
league. Game details are keyed by game ID and feed type. Concurrent requests
share one fetch. Cache hits do not extend the window, and only the next
request after expiry fetches new data. Failed requests are never cached.

Visible pages wait 10 seconds after each live refresh before polling again.
A final reported by the scoreboard or a game feed clears that game's
live detail entries immediately.

The three feeds use `Cache-Control: private, no-cache`. The browser can
keep each response but must revalidate it on every poll. It sends
`If-None-Match` automatically, avoiding a separate CORS preflight. The
weak `ETag` covers the full `scoreboard` or `game` object, so a change
to `meta.time` alone leaves it unchanged. A match returns HTTP 304 with
no body. The browser reuses the saved JSON and the game page still checks
the box score and play-by-play independently. The offline cache is separate.

### Completed games

Each league's SQLite `gameFeeds` table caches box scores and play-by-play
independently by game ID and feed type. The box score must have
`gameStatus === 3`. The final play-by-play action must be `game/end`.
A period ending can still lead to overtime.

New entries use a gzip BLOB in the existing `body` column. SQLite also
accepts these BLOBs in older tables where the column was declared as TEXT.

The 24-hour window starts when the final feed is fetched. Reads, season
changes and other games finishing do not reset it. Expired entries cannot
be served, even on errors. The next final feed write removes expired rows.
Game details, on-demand ratings and backfill share cached and in-flight play-by-play
requests. Incomplete play-by-play leaves the game eligible for a later batch.

## Hoops Replay

The three additional routes accept GET and OPTIONS from `https://tehes.github.io`,
`https://nba-spielplan.de` and `http://127.0.0.1:5500`. Use `league=nba` (default)
or `league=wnba`. IDs contain exactly ten digits, including leading zeros.
Team requests require `season=2026-27` for the NBA (consecutive years) or
`season=2026` for the WNBA (one year). The requested season is independent
of the active schedule. Invalid input returns 400 before any feed request.

| Route | Response |
| --- | --- |
| `/roster/:teamId` | Full NBA Stats `commonteamroster` response, including `CommonTeamRoster` |
| `/players/:teamId` | Full `teamplayerdashboard` response with Base / PerGame stats. Optional `seasonType` accepts `Regular Season` (default), `Pre Season` or `Playoffs` |
| `/uniforms/:gameId` | Game ID must start with `00` for NBA or `10` for WNBA. Returns `gameId`, `league`, `source: "lockervision"` and `home` and `away` objects with `teamId`, `edition`, `shirt` and `ink` |

Stats preserves the upstream HTTP status, content type and body. Transport
errors return 502. The container requests LockerVision with its own league
origin and referer, same-origin fetch metadata, XMLHttpRequest header and a
fresh base64 `refHeader` containing the website ID and UTC date (DD/MM/YYYY).
Missing games (204, 404 or a null result) and incomplete uniforms return
an empty 204. A mismatched game, duplicate teams or failed lookup returns 502.
LockerVision marks the source response `no-store`. The application discards
that response and persists only the normalized fields or a missing-data marker.

### On-demand replay cache

Each league has a separate SQLite `replayFeeds` table. Profiles are keyed by
resource, team and season, plus season type for players. Uniforms use the game
ID. Profiles use gzip and uniforms use JSON. Reads never extend expiry.
The next write removes expired entries. Successful records have a weak ETag.
HTTP freshness is capped at 15 minutes for current player statistics and
one hour for other records, always limited to the remaining cache lifetime.
A matching `If-None-Match` returns 304 without decompression. Missing uniforms
and errors are sent with `no-store`. Technical errors never replace good data.

| Data | Maximum age |
| --- | --- |
| Current roster | 24 hours |
| Current player statistics | 7 days, shortened to 30 minutes after a new final for that team and phase |
| Season older than the stored active season at fetch time | 90 days |
| Normalized uniforms | 24 hours |
| Missing uniforms | 1 hour |

The schedule tracks the teams in upcoming games so a final reported by
the scoreboard, box score or play-by-play can shorten both teams' deadlines.
The schedule also catches results missed by the live feeds. The first
observation starts a 30-minute wait for Stats to publish the new averages.
Repeated reports across feeds and regions do not restart the wait. Profiles
first fetched during that window or still loading at the final share the
same deadline. An earlier expiry still applies.

After that first wait, the Worker compares `TeamOverall.GP` with the team's
completed games in the requested season phase. If the count is missing or
behind, the next request can refresh the data after another 30 minutes or
at the end of the same two-hour publication window, whichever comes first.
The normal seven-day limit resumes once the count catches up or the window ends.
The retries for both standings and player statistics run only on demand.

Preseason and playoff results affect their respective profiles. Regular
season, Cup and play-in games use the regular season profile. Cup finals
and play-in games do not increase the regular-season game count. A final
leaves rosters, other phases, other teams and past seasons untouched.
The Worker retains recent game IDs and team deadlines across restarts.
Marking a final only updates local storage and never starts the container.

Only a direct request for a missing or expired entry fetches that resource.
Concurrent requests for the same entry share the fetch. No replay route
schedules background work or requests a schedule. The ratings backfill
continues to load only play-by-play. Games still marked open in the stored
schedule's short-term tracking window can be previewed, but SQLite only
retains their uniforms once a live feed or the schedule confirms the final.

## Ratings

Each league uses a separate SQLite-backed `LeagueState` Durable Object for
its active season, scores and Top 10. Preserve the Worker name, class and
object names across deployments.

The Worker computes all ratings. Both pages share a local copy for offline
use and send only missing game IDs to `POST /fetch-excitement`. The Worker
checks stored scores first, then unexpired final play-by-play in SQLite.
These reads leave the container asleep and preserve the feed's expiry.

If both are missing, the request can start the container for games in the
stored schedule confirmed final by the schedule or a live feed. Each request
loads up to three games at a time. It never refreshes the schedule.
Before the first season has been stored, it returns `season: null`.
The last play must be `game/end`. Unresolved IDs stay in `missing`.
Both pages can retry those IDs once after ten seconds.

The Worker stores ratings for games in the active schedule for 365 days.
Only eligible games marked final in the schedule receive a Top 10 record.
Preseason games and the NBA Cup final keep their scores outside the ranking.
When the scoreboard confirms a final first, the next eligible background
batch can add the ranking record using the stored score.

After a successful foreground fetch for the schedule, standings, brackets, odds
or game feeds, the league can process up to 15 missing ratings in the background.
Cache hits never trigger a batch. Only one batch per league can run at a time.
Games qualify as soon as the fresh stored schedule marks them as final.
The batch shares cached and pending play-by-play with visitors and only
saves a rating when the last action is `game/end`.
Before each additional fetch, `FeedContainer` checks that the container is
still running. If it has stopped, the batch ends without restarting it.

The league records when the next rating expires (after 365 days).
A change in the final count, season or rating version also
allows a new check. If games remain, the next foreground container fetch
after a minute can resume the work. There is no timer. Older clients can
still POST to `/backfill-excitement` and receive `processingQueued: false`
without triggering any work.

The Worker and both pages import `EXCITEMENT_VERSION` from
[`js/excitement.js`](../js/excitement.js). Increment it when changing the
scoring formula or league profiles. The rating endpoints return
`ratingVersion`. Existing SQLite rows and unversioned responses count as
version 1. The browser ignores scores from a different version.

After a version change the Worker excludes old scores from lookups and the
Top 10. Background batches replace them using any unexpired
play-by-play. The Top 10 can be incomplete until those batches finish.

The Worker checks the active season whenever it fetches a schedule.
The stored season survives restarts. Apart from `/fetch-excitement` and `/teamstats`, requests
that need a season can fetch a schedule if the season is missing. A new
season becomes active once its schedule contains a game with an ID and a
valid start time.

On 2026-12-28 the Worker computed 24 NBA ratings and imported 453 more
from the legacy backend. All 477 scores and the Top 10 matched for 2026-27.
The WNBA 2027 season had no eligible games. There is no ongoing sync.

## Deployment

Workers Builds watches `Tehes/nba-spielplan` on `master`, with automatic builds
enabled, previews disabled, root `/` and no separate build command. The deploy
command is `npx --yes --package=cf@1.2.0 -- sh api/deploy.sh`.

Keep the build watch paths aligned with the [deployment script](deploy.sh)
and the [Worker](worker.config.json) and [container](container.config.json)
configurations.

- `api/worker.js`, `api/worker.config.json`, `api/deploy.sh`
- `api/container.config.json`, `api/container.js`, `api/Dockerfile`, `deno.lock`
- `js/excitement.js`, `data/teams.json`

Deploy the backward-compatible backend first. Check for a successful
`push_event` for that commit, then test the live Worker before publishing
a dependent frontend change separately on GitHub Pages.

```sh
cf builds workers get 0e17359481814e769c69fe0a2171e94d
cf builds list --worker 0e17359481814e769c69fe0a2171e94d --per-page 5
```

For manual recovery only, run `cf auth whoami` and `sh api/deploy.sh --dry-run`.
The dry run checks arguments and the Worker manifest. The actual deployment
via `sh api/deploy.sh` requires a Docker-compatible engine and publishes
local files, including uncommitted changes.

## Verification

Run the offline replay tests with Deno and the system SQLite CLI. The test
import map substitutes the Cloudflare bindings, team data and impit.
The tests exercise the Worker and container handlers with temporary databases.

```sh
deno test --no-lock --node-modules-dir=none --import-map=api/test-imports.json --allow-run=sqlite3 --allow-write api/worker_test.js
```

Run the checks from the repository root. Health checks alone do not start
the container. Schedule and game feed requests can also fill in missing ratings.
The live checks include team statistics for both leagues, known LockerVision
games, profile result sets, CORS and conditional replay requests.

```sh
deno run --no-lock --allow-net=nba-spielplan.tehes.workers.dev api/check-worker.js
```

To verify backfill, compare `/top-excitement` counts and individual scores
before and after an uncached feed request with eligible games missing.
Allow the background batch to finish. With the container stopped, repeat
the legacy POST and confirm that it leaves the container asleep.

For an on-demand rating, cache the final play-by-play of an unrated game.
Once the container stops, POST that ID and an unknown ID to
`/fetch-excitement`. Expect the game's score, only the unknown ID in
`missing` and no container start. For a confirmed final with no cached
plays, expect one shared play-by-play fetch even if the detail page
requests it concurrently. A repeat lookup should use the stored score.

To check container sleep between games, warm `/schedule`, `/standings`,
`/playoffbracket` and (for NBA) `/istbracket` for one league. Wait for the
container to stop, then repeat those requests with the same region and
confirm the instance stays stopped. Avoid the full check script during
this interval because it intentionally requests live feeds.

For a completed game, fetch `/boxscore/:id` and `/playbyplay/:id` twice, with
the second pair after the container stops. Both should work without waking
it. For a newly rated game, the first play-by-play request after backfill
should also work with the container asleep. During a live game, repeat the
same request within 10 seconds and check for a single container fetch.
For each of the three feeds, send the first response's `ETag` as
`If-None-Match`. Expect 304 with an empty body while the data is unchanged
and 200 with a new tag after a correction. In browser network tools, leave
the HTTP cache enabled for this check.
