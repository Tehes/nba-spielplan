# NBA/WNBA Schedule (german: nba-spielplan)

NBA/WNBA Schedule is a lightweight Progressive Web App (PWA) that shows NBA and WNBA games in your
local timezone, keeps live scores in sync, and lets you filter the schedule for exactly what you
care about—without ads or trackers. The UI is written in plain HTML/CSS/JS, backed by a Cloudflare
Worker that serves the official NBA and WNBA feeds, normalizes standings and keeps track of
each league’s active season and game ratings.

---

## Check It Out

Visit the live build at [nba-spielplan.de](https://nba-spielplan.de/) and explore the schedule directly in
your browser.

For English-speaking users in the US, link directly to
[nba-spielplan.de/?mode=en-us](https://nba-spielplan.de/?mode=en-us) to open the English UI with
US broadcast labels immediately.

The app defaults to the NBA, but users can switch to the WNBA in the top menu. Direct links can use
`?league=nba` or `?league=wnba`; the selected league is stored locally between visits.

---

## Feature Tour

- **Today view**
  - Shows every game scheduled for the current day in your timezone.
  - Lets you move backward or forward by day from the headline controls, switching the headline to
    yesterday, tomorrow, or a specific date.
  - Displays team logos, colors, records, and automatically switches between scheduled, live, and
    final states.
  - Shows broadcast labels based on the selected mode: German broadcasts in `DE`, US broadcasts in
    `EN (US)`, and no broadcast labels in `EN`.
  - Checks the scoreboard every 10 seconds while a game is live and the page is visible.
  - Entire game cards link to the game detail page, including scheduled, live, and finished games.
  - A selected day other than today is stored in the URL as `date=YYYY-MM-DD`, so browser Back
    and reloading restore it. Today uses no date parameter; without a valid date, the schedule starts with today.

- **More games view**
  - Starts with the next seven days, grouped by date. Expand the schedule a week at a time
    or show the full season with your filters applied.
  - Team selection shows all matching games. Prime-time and broadcaster filters without a team
    show 20 matches at a time. When past games are visible, you can expand them separately.
  - Adjusts around the selected Today view date so the currently focused day is not duplicated.
  - Filters by franchise (team picker), hides already played games, or restricts the list to “prime
    time” tip-offs (18:00–23:59 local time).
  - Uses team color accents so you can scan cards quickly.
  - Shows broadcast labels based on the selected mode.

- **Broadcaster filter**
  - Find games in the More games view that are listed for the broadcasters you use.
  - Select one or more providers; games match if any selected provider carries them. Combine the
    selection with the team, prime-time, and past-games filters.
  - Provider options come from the loaded schedule for the selected league and region. The filter
    is hidden when no providers are available, including in the global `EN` mode.
  - Defaults to all providers, including games without broadcast information. Selection resets on
    reload or league/mode changes.

- **League menu**
  - Top menu switches between NBA and WNBA schedules.
  - Team filters, logos, colors, standings, boxscores, play-by-play data, and recap links follow the
    active league.
  - NBA remains the default for existing links and cached users.

- **Season context**
  - Progress bar keeps track of the percentage of finished regular-season games for the active
    league, using the active standings team count and configured games per team.
  - NBA conference standings and WNBA overall standings (W-L, games behind, streak, home/away
    splits), with NBA divisions and WNBA conferences available as secondary views.
  - Official NBA and WNBA playoff brackets that render round-by-round once the active season's feed
    becomes available.
  - NBA Cup bracket (In-Season Tournament) that renders quarterfinals onward once the official
    bracket feed lists all matchups.

- **Offline-ready PWA**
  - Uses `manifest.json` for German and `manifest-en.json` for English, with shared [app icons](#favicons-and-app-icons).
  - Service worker keeps the app shell and fonts available through a stale-while-revalidate strategy.
  - Client-side Cache Storage keeps the most recent season-specific schedule, standings, and bracket
    payloads and reuses them between visits until fresh data arrives.

- **Quality-of-life touches**
  - German and English UI localization, with a language and broadcast mode picker in the top menu.
  - English users in the US can be sent straight to `https://nba-spielplan.de/?mode=en-us`.
  - Preferences for league, mode, “show scores”, “show game rating”, and “prime time only”
    persist in `localStorage`.
  - Live scores resume immediately when you return to the schedule. The app reuses up-to-date
    schedules, standings and brackets.

- **Team pages**
  - Select a logo at the top of the schedule to open a team page. If the teams don't all fit
    in one row, scroll through them or choose **Show all** to see them in a grid.
  - You can also open a team from the standings, the team filter or either logo on a game page.
    A link like `team.html?id=BOS&league=nba&mode=de` always follows the active season.
  - Overview shows home and away records and the regular-season leaders in points, rebounds
    and assists per game. The next game and five recent results appear below the stats.
    During a game, the live score moves to the top, just below the team header.
  - Team stats pair eight regular-season averages and shooting percentages with their official
    league ranks. Longer bars mean a better rank, including for teams with fewer turnovers.
  - The standings chart tracks daily NBA conference rank or WNBA league rank. Hover or drag
    to see the date, rank and record. Past positions use winning percentage from regular-season
    results, with equal percentages sharing a rank. The latest point uses the official tiebreaker
    once the standings and schedule agree.
  - The circles show the last ten regular-season results, with the most recent on the right.
    Filled circles mark wins and outlined circles mark losses. Hover over a circle to see the matchup and score.
  - Schedule groups games by month. Expand past results for the full list.
    The visitor is on the left and the home team on the right. In both Overview and Schedule,
    a filled W circle marks a win for the selected team and an outlined L marks a loss.
    Like the game page, team pages always show scores.
  - Sort the roster by any stat. Once the team's schedule includes playoff games, switch
    between Regular Season and Playoffs.
  - Share a specific tab with `#overview`, `#schedule` or `#roster`.

- **Player pages**
  - Select a player in a roster, a box score or the team leaders to open their profile.
    The link keeps the team context, so stats after a trade stay separate for each team.
  - View points, rebounds and assists per game, shooting percentages, double-doubles,
    triple-doubles and the team's record in games the player appeared in.
  - The bars show ranks within the team. The highest value ranks first, including for
    turnovers and fouls. Switch to Playoffs once the team has playoff games on the schedule.
  - Before the team's first regular-season result, the profile pairs the current roster
    with the previous season's stats for the same team, when available.
  - Open the team from the header or follow its next game or live score.

- **Game details**
  - Open when clicking a game card.
  - Before tip-off, the team comparison shows per-game averages for the current phase of the season.
    The same bars switch to game totals once play begins.
  - Before tip-off, the Rosters tab shows both teams and their per-game stats for the current
    phase of the season. It becomes the Boxscore tab when the game starts.
  - Shows previous head-to-head matchups between the two teams before the selected game.
  - Shows full period scoring (Q1–Q4, OT1+).
  - Lists starters and bench with complete statlines (MIN, PTS, REB, AST, STL, BLK, TOV, PF, FG, 3P,
    FT).
  - Lists players who missed the game due to injury below each team's bench, with the reason
    reported in the boxscore.
  - Marks players currently on the court with a red dot during live games.
  - “Animated Replay” opens finished NBA and WNBA games in
    [Hoops Replay](https://github.com/Tehes/hoops-replay), another project by the same author, in a new
    tab. Replay availability depends on Hoops Replay.
  - Adds a direct NBA.com or WNBA.com recap link for finished games, opening the official game recap
    externally.
  - Uses static HTML templates for fast client‑side rendering.

- **Excitement meter (german: Spannungsmeter)**
  - Calculates an excitement score (0–100) for finished games from play-by-play closeness, lead
    changes, comebacks, crunch-time moments, offense, and OT bonuses.
  - Shows a labeled 0–10 rating between the hero card and game details once a game is final.
  - The home page and game pages share final ratings in `localStorage` so they appear immediately, even offline.
    Each league keeps its ratings until the schedule confirms a new season or the rating version changes.
  - The backend calculates all ratings once the last play confirms the end of the game.
    The schedule can show ratings without downloading the play-by-play feed.
  - Shows a Top 10 list of the most exciting games once regular-season progress reaches 100%,
    using cached backend ratings.

- **Shareable game detail page**
  - `game.html?id=0022600001&league=nba&mode=de` opens a standalone game page. `league` accepts
    `nba` or `wnba`; `mode` uses the same `de`, `en-us`, and `en` values as the schedule.
  - The team-colored header shows the matchup, local tip-off, venue, broadcasts, and live or final
    score. Scores are always visible here, independently of the schedule's spoiler preference.
  - Share links open the selected tab. The player tab switches from `#roster` to `#boxscore` at
    tip-off. Either link opens the view available for the game, while `#overview` and `#playbyplay`
    always open their respective tabs.
  - All four pages check the scoreboard every 10 seconds from tip-off while visible and online.
    Slow box score or play-by-play requests leave the score and clock free to update.
    A confirmed result stops live polling and triggers a refresh of the shared offline schedule.
  - In the 48 hours before a confirmed NBA tip-off, Overview shows estimated win probabilities
    when FanDuel odds are available. Team-colored bars and rounded percentages add up to 100%.
    The page requests fresh odds only while visible and online, once the shared 15-minute cache expires.
  - The detail page saves its schedule and odds in the existing data cache for offline visits.
    Cached odds appear immediately. Successful refreshes replace them, including an empty feed.
    Odds are hidden from scheduled tip-off onward and for live, finished, or postponed games.
  - Share on the detail page uses the direct `game.html` URL on the site's current origin, including its game ID,
    league, and language mode. Browsers without native sharing copy the link instead. Social previews
    use game-detail metadata and the shared site image.
  - Only games in the current schedule are supported. Unavailable games show a link back to the
    schedule; no season archive is maintained.

- **Calendar export**
  - Download an ICS calendar file from the detail page for upcoming NBA and WNBA games with a
    confirmed tip-off time. The button disappears at tip-off and is hidden for postponed games.
  - Includes the matchup, start time, venue, detail-page link, and an estimated three-hour duration.
  - Generates the file entirely in the browser. Import behavior depends on the device and calendar
    app; imported events do not automatically update if a game is rescheduled.

- **Play-by-Play Tab**
  - Live-by-play feed with time, description, and score delta.
  - Toggle to show only made shots for a quick scoring view.

- **Lightweight & fast**
  - Minimal bundle, no frameworks, fast loading even on slow networks.
  - Focuses on the essentials only, avoiding the bloat of typical sports apps.

- **Clear, uncluttered UI**
  - Schedule-first design with clean typography and color‑coded teams.
  - Optimized for quick scanning on both mobile and desktop.

- **App-like experience**
  - Can be added to the Homescreen and behaves like a native app.
  - Updates the schedule view when a new day starts.

- **Privacy-first**
  - No ads or advertising trackers.
  - Uses lightweight Umami analytics loaded from `cloud.umami.is`.
  - Team leaders and player profiles load portraits directly from `cdn.nba.com` or `cdn.wnba.com`
    without sending a referrer.

---

## Data Flow & Backend

A [Cloudflare Worker](api/worker.js) handles the API. A [private container](api/container.js)
runs Deno and impit to fetch the official NBA and WNBA feeds. When several visitors request
the same feed at the same time, they share one upstream request. The container shuts down
after a period of inactivity.

NBA is the default. League-aware endpoints also accept `?league=nba` or `?league=wnba`.
The schedule endpoint accepts `?region=de`, `?region=us`, or `?region=none` for broadcast labels.

| Endpoint               | Purpose                         | Notes                                                                                    |
| ---------------------- | ------------------------------- | ---------------------------------------------------------------------------------------- |
| `/schedule`            | Raw league schedule             | Shared per league and broadcast region, with a separate offline copy on the device.       |
| `/standings`           | Normalized standings            | Uses the active season's official feed and includes NBA divisions.                       |
| `/teamstats`           | Team averages and league ranks  | Team pages and pregame comparisons share one regular-season snapshot per league.          |
| `/scoreboard`          | Live in-day scoreboard feed     | All four pages share a 10-second cache per league.                                       |
| `/roster/:teamId`      | Team roster                     | Player profiles, team pages and pregame rosters use the active season.                  |
| `/players/:teamId`     | Per-game player statistics      | Team, game and player pages match player IDs for the selected season phase.              |
| `/odds`                | Estimated win probabilities     | NBA only. All games share one normalized FanDuel feed for 15 minutes.                     |
| `/top-excitement`      | Top excitement-rated games      | Returns the current season's cached highlight list.                                      |
| `/fetch-excitement`    | Game ratings                    | POST returns stored scores and computes missing ratings from final play-by-play.         |
| `/playoffbracket`      | Official playoff bracket JSON   | NBA/WNBA; returns `available: false` until the active season's feed exists.              |
| `/istbracket`          | NBA Cup (IST) bracket JSON      | NBA-only; returns `available: false` until the active season's feed exists.              |
| `/boxscore/:id`        | Per-game boxscore               | Live box scores are cached for 10 seconds and final box scores for 24 hours.              |
| `/playbyplay/:id`      | Per-game play-by-play           | Live plays are cached for 10 seconds. Game details and ratings share final plays for 24 hours. |

Each league has its own SQLite-backed Durable Object. It stores the season and ratings and
shares schedules, standings and tournament brackets across visits. The season advances only
when a new schedule contains a valid game. The frontend keeps standings and brackets separate
by season. It displays the offline copy first and sends its version to the Worker. If nothing
changed, the Worker returns only the next check time and other response headers.

During live games, visitors share each live feed for 10 seconds. A new final prompts
a schedule check. If nobody is watching, the next visit checks for results once the game window
has elapsed. When no game is scheduled within three days, a visit can trigger a check after
30 minutes to catch newly announced playoff dates.

When a visitor's request uses the feed container, the Worker can fill in up to 15 missing
ratings in the background. It reuses cached play-by-play and never starts the container for
this work. The home page and game pages send only finished game IDs without a local rating to
`/fetch-excitement`. The Worker checks stored ratings and cached plays first. For a confirmed
final with neither available, it can fetch the plays on demand. The Worker saves the new
rating for everyone. Once regular-season progress reaches 100%, the client reads
`/top-excitement` and renders the cached Top 10 list when items are available. The client keeps NBA
and WNBA cache keys separate for schedule, standings, brackets, and excitement
ratings. NBA and WNBA playoff brackets remain hidden until the official feed contains series for
the active season. The service worker uses stale-while-revalidate for the app shell and allowed static assets,
while core API payloads use the client's separate data cache.

The `/odds` endpoint returns `{ updatedAt, games }`. Each game includes `gameId`, `homeTeamId`,
`awayTeamId`, `homeWinProbability`, and `awayWinProbability`; probabilities are percentages that
sum to 100. Only FanDuel's US `2way` market is used. Games without valid FanDuel win odds are
omitted, and an empty feed returns `games: []`. The NBA Durable Object stores the entire feed,
including an empty result, for 15 minutes. Concurrent requests share one upstream fetch.
HTTP responses carry only the remaining cache lifetime. Each game page uses the original
`updatedAt` to calculate the same expiry across visits and keeps a separate copy for offline use.

---

## Development

### Favicons and app icons

The browser favicon and app icon use separate SVGs in `icons/`. Export both PNGs from `app-icon.svg`.

| File           | Size     | Used for                                 | Manifest purpose |
| -------------- | -------- | ---------------------------------------- | ---------------- |
| `favicon.svg`  | Scalable | Browser tabs and bookmarks               | —                |
| `app-icon.svg` | Scalable | Home screens and app launchers           | `any maskable`   |
| `192x192.png`  | 192×192  | Apple touch icon on iPhone and iPad, PWA | `any` (default)  |
| `512x512.png`  | 512×512  | Home screens and app launchers           | `any maskable`   |

Use the same icon links in `index.html`, `game.html`, `team.html` and `player.html`.

```html
<link rel="apple-touch-icon" href="icons/192x192.png" />
<link rel="icon" href="icons/favicon.svg" type="image/svg+xml">
```

### Service Worker

- All four pages call `initServiceWorker()` with the shared settings from
  `js/service-worker-config.js`. Keep `USE_SERVICE_WORKER` and `AUTO_RELOAD_ON_SW_UPDATE` set to `true`.
- Keep `js/service-worker-manager.js` byte-identical to the
  [Starting Template](https://github.com/Tehes/startingTemplate). It registers `service-worker.js`
  at a stable URL with `updateViaCache: "none"` and handles update checks and automatic reloads.
  It also provides the `appupdate` event on `document` and the `isUpdateAvailable()` export.
- Set `VERSION` only in `service-worker.js`. Use one unique `YYYY-MM-DD-vN` per commit that changes
  deployed behavior, browser files, runtime data or the worker itself. Start at `v1` each day and
  increment `N` for subsequent changes that day. Skip documentation-only commits.
- The worker precaches `data/teams.json`, the team logos and their variants, and `img/no-logo.svg`.
  Other assets are cached during use. Static HTML navigations share a cache entry per path across
  query strings, so a previously cached page can open offline with different game or date parameters.
  Available game data depends on the application's separate `nba-data-cache`, which survives worker updates.

## License and usage

This project is source-available, not open source.

You may view and modify the code for personal, educational, and non-commercial purposes.

If you publicly redistribute this project or a modified version of it, you must:

- link to the original project repository
- include a visible attribution to the original project and author, where technically and contextually appropriate
- clearly mark your version as modified and unofficial

Commercial use, paid hosting, resale, and misleading rebranding are not allowed without prior written permission.
