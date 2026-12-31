# NBA/WNBA Schedule (NBA-Spielplan)

[NBA-Spielplan](https://nba-spielplan.de/) is an ad-free Progressive Web App for following NBA and
WNBA games in your time zone. Find a game you can watch live, follow the score or hide the result
and use the excitement rating to pick a replay.

Use the top menu to switch between the NBA (default) and WNBA or change the language and
broadcast region. You can also link directly to the
[WNBA schedule](https://nba-spielplan.de/?league=wnba) or the
[English schedule with US broadcasters](https://nba-spielplan.de/?mode=en-us).

## Feature Tour

### Schedule and filters

- **Today** shows each matchup with team logos, records, broadcasters and the tip-off time, live
  score or final result. Select any game card to open its details. Move between days with the
  arrows next to the date. A day other than today stays in the URL as `date=YYYY-MM-DD`.
- **More games** starts with the next seven days after the selected date. Expand the list a week
  at a time or show the full season. You can hide earlier games or expand them separately.
- **Filters** let you combine a team, prime-time tip-offs (18:00–23:59 local time) and one or more
  broadcasters. Selecting a team shows all matching games. Prime-time and broadcaster filters
  without a team show 20 games at a time.
- **Broadcasters** come from the selected league's schedule. `DE` shows German providers,
  `EN (US)` shows US providers and `EN` hides broadcast labels and the filter. A game matches
  if any selected provider carries it. Reloading or switching leagues or modes resets the selection.

### Standings and tournaments

The progress bar shows how much of the regular season is complete. NBA standings start with
conferences and WNBA standings with the full league. Switch to NBA divisions or WNBA conferences
to compare records, games behind, streaks and home and away results.

The playoff brackets appear once the league publishes the first series. The NBA Cup bracket
starts with the quarterfinals.

### Team pages

Select a logo at the top of the schedule. Scroll through the teams or choose **Show all** to see
them in a grid. You can also open a team from the standings, the team filter or either logo on a
game page. Team pages always show scores. Live games appear above all three tabs.

- **Overview** shows home and away records, the team's leaders in points, rebounds and assists
  per game, its next matchup and five recent results. Eight team stats include official league
  ranks. Longer bars mean a better rank, including for teams with fewer turnovers.
- **Games** groups upcoming games and past results by month. Expand the results to see every
  completed game. A filled W marks a win for the selected team and an outlined L marks a loss.
- **Roster** lets you sort players by stat and switch between Regular Season and Playoffs once
  the team has playoff games on the schedule.

Hover over the standings chart or drag across it to see the team's daily NBA conference rank or WNBA
league rank and record. Past positions use winning percentage, with ties sharing a rank. The latest
point uses the official tiebreaker once the standings and schedule agree. The circles show the last
ten regular-season results, newest on the right. Filled circles mark wins and outlines mark losses.
Hover over one to see the matchup and score.

### Player pages

Select a player in a roster, a box score or the team leaders to open their profile. Stats stay
separate for each team after a trade. Open the team from the header or follow its next game or
live score.

- Compare points, rebounds and assists per game, shooting percentages, double-doubles,
  triple-doubles and the team's record in games the player appeared in.
- The bars show ranks within the team. The highest value ranks first, including for turnovers
  and fouls. Switch to Playoffs once the team has playoff games on the schedule.
- Before the team's first regular-season result, the profile pairs the current roster with
  the previous season's stats for the same team, when available.

### Game details

Game pages always show scores, even when you hide them on the schedule. The header includes
the local tip-off time, venue and broadcasters.

- **Overview** shows previous matchups and compares the teams' per-game averages for the
  current phase of the season. Once play begins, the bars switch to game totals and you can
  follow scoring by quarter and overtime period.
- **Win probabilities** appear in the 48 hours before a confirmed NBA tip-off when FanDuel
  odds are available. The two percentages add up to 100%. They disappear at tip-off or if the
  game is postponed.
- The **Rosters** tab shows both teams' players and per-game stats before tip-off. It becomes
  **Boxscore** when the game starts. See stat lines for starters and bench players, a red dot
  next to players on the court and injury reasons below each bench when reported.
- **Play by Play** shows the period, game clock and a description of each play. Made shots
  also show the updated score for both teams. Filter the feed to see only made shots.
- **Animated Replay** opens finished games in [Hoops Replay](https://github.com/Tehes/hoops-replay)
  when available. You can also open the official recap on NBA.com or WNBA.com.

### Excitement meter (Spannungsmeter)

Want to watch a game without knowing who won? Hide scores on the schedule and leave ratings on.
The rating weighs how close the game stayed, lead changes, comebacks, crunch-time plays, offense
and overtime. The backend calculates a score from 0 to 100 once the last play confirms the final.
The game page shows it on a 0–10 scale with a short verdict.

After the regular season ends, the schedule lists the ten highest-rated games available.
The schedule and game pages share ratings locally until the season or scoring formula changes.

### Sharing and calendar export

Choose **Share** on a game, team or player page. Browsers without native sharing copy the link
to the clipboard. Links keep the league and language mode.

- Game links such as `game.html?id=0022600001&league=nba&mode=de#overview` work for games in the
  current schedule. Both `#roster` and `#boxscore` open the rosters before tip-off and the box
  score once play begins. `#overview` and `#playbyplay` open their respective tabs.
- Team links follow the active season and preserve the tab. **Overview**, **Games** and **Roster**
  use `#overview`, `#schedule` and `#roster` respectively. For example,
  `team.html?id=BOS&league=nba&mode=de#schedule` opens Boston's **Games** tab.
- Player links include the team and, when selected, `phase=playoffs`.

Use **Add to calendar** before a confirmed tip-off to download an ICS file with the matchup,
venue, game link and an estimated three-hour duration. Postponed games have no export button.
Imported events do not update automatically if the game moves.

### Offline use and preferences

Add the app to your home screen. Previously visited pages can open offline with the last saved
schedule, standings, brackets, ratings and pregame odds. The app remembers your league, language
and broadcast mode, prime-time filter and preferences for scores and ratings on this device.

### Privacy

The app has no ads or advertising trackers. It uses Umami analytics from `cloud.umami.is` and
loads fonts from Google Fonts. Team leaders and player profiles load portraits directly from
`cdn.nba.com` or `cdn.wnba.com` without sending a referrer.

## Data Flow & Backend

The frontend uses plain HTML, CSS and JavaScript. A [Cloudflare Worker](api/worker.js) serves
official NBA and WNBA data through a [private container](api/container.js) running Deno and impit.
Concurrent requests for the same feed share one upstream fetch. The container shuts down after
a period of inactivity.

Each league has its own SQLite-backed Durable Object. It tracks the active season, stores ratings
and shares schedules, standings and brackets across visits. The app displays saved data first.
When a snapshot is unchanged, the Worker returns the next check time without resending the data.

All four pages check the scoreboard every 10 seconds during live play while visible and online.
Score updates run independently of box scores and play-by-play. A confirmed final triggers a
schedule refresh. The Worker can calculate missing ratings on demand or fill in up to 15 in
the background while the container is already running.

League-specific routes accept `?league=nba` (default) or `?league=wnba`.

| Endpoint               | Purpose                         | Notes                                                                                          |
| ---------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------- |
| `/schedule`            | League schedule                 | Use `region=de`, `region=us` or `region=none` for the broadcast mode.                          |
| `/standings`           | Normalized standings            | Uses the active season's official feed and includes NBA divisions.                             |
| `/teamstats`           | Team averages and league ranks  | Team pages and pregame comparisons share one regular-season snapshot per league.               |
| `/scoreboard`          | Live in-day scoreboard feed     | All four pages share a 10-second cache per league.                                             |
| `/roster/:teamId`      | Team roster                     | Requires `season` in NBA (`YYYY-YY`) or WNBA (`YYYY`) format.                                  |
| `/players/:teamId`     | Per-game player statistics      | Requires `season`. Optional `seasonType` defaults to `Regular Season`.                         |
| `/uniforms/:gameId`    | Uniforms for Hoops Replay       | LockerVision uniform editions and colors for both teams.                                       |
| `/odds`                | Estimated win probabilities     | NBA only. All games share one normalized FanDuel feed for 15 minutes.                          |
| `/top-excitement`      | Top excitement-rated games      | Returns the current season's cached highlight list.                                            |
| `/fetch-excitement`    | Game ratings                    | POST returns stored scores and computes missing ratings from final play-by-play.               |
| `/playoffbracket`      | Official playoff bracket JSON   | Both leagues return `available: false` until the active season's feed exists.                    |
| `/istbracket`          | NBA Cup (IST) bracket JSON      | NBA only. Returns `available: false` until the active season's feed exists.                    |
| `/boxscore/:id`        | Per-game boxscore               | Live box scores are cached for 10 seconds and final box scores for 24 hours.                   |
| `/playbyplay/:id`      | Per-game play-by-play           | Live plays are cached for 10 seconds. Game details and ratings share final plays for 24 hours. |

See the [API documentation](api/README.md) for feed sources, caching and rating calculations.
The [frontend development notes](docs/development.md) cover app icons and service worker updates.

## License and usage

This project is source-available, not open source. See the [full license](LICENSE.txt).

You may view and modify the code for personal, educational, and non-commercial purposes.

If you publicly redistribute this project or a modified version of it, you must:

- link to the original project repository
- include a visible attribution to the original project and author, where technically and contextually appropriate
- clearly mark your version as modified and unofficial

Commercial use, paid hosting, resale, and misleading rebranding are not allowed without prior written permission.
