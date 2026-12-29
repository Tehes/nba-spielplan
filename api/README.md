# NBA-Spielplan API

The Cloudflare Worker at https://nba-spielplan.tehes.workers.dev runs
[worker.js](worker.js). The API requires an allowed Origin, including for
`GET /health`. CORS controls browser access, not caller authentication.

## Feed requests

One `FeedContainer` Durable Object starts the private [Deno service](container.js)
on demand. Its image includes the pinned impit client and its Linux binary.
The service only accepts feed URLs from the Worker for the NBA and WNBA CDNs
and the NBA stats host. Concurrent reads of the same URL share one request.
After the read finishes, a new request fetches fresh data. The container
can stop after 90 seconds of inactivity.

The Worker normalizes standings and odds, handles missing brackets and
bundles [team data](../data/teams.json) and the [rating module](../js/excitement.js).
The [legacy Deno Deploy entry point](main.js) remains available for clients
using the old URL. The Worker has no dependency on that deployment.

## Ratings

Each league uses a separate SQLite-backed `LeagueState` Durable Object for
its active season, scores and Top 10. A backfill request queues up to eight
missing games. Ratings expire after 365 days. The next backfill removes expired
rows. Preserve the Worker name, class and object names across deployments.

The Worker checks the active season whenever it fetches a schedule for
`/schedule` or `/backfill-excitement`. Other requests reuse the stored season
across restarts and fetch a schedule only if the season is missing. A new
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

Run the read-only checks from the repository root. Health checks alone do
not start the container. Check actual feeds after a cold start too.

```sh
deno run --no-lock --allow-net=nba-spielplan.tehes.workers.dev api/check-worker.js
```

To test writes, call the Worker for each league, then check the count and
individual scores again. When the cache is complete or no games qualify,
`processingQueued` should be false.

```sh
url=https://nba-spielplan.tehes.workers.dev
for league in nba wnba; do
    curl -fsS -X POST -H 'Origin: http://127.0.0.1:5500' "$url/backfill-excitement?league=$league"
done
```
