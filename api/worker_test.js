import { env, testStorage } from "./test-runtime.js";
import worker, { LeagueState } from "./worker.js";
import { handleRequest } from "./container.js";

const origin = "https://tehes.github.io";
const team = "1610612738";
const game = "0022600110";
const roster = `/roster/${team}?season=2026-27`;
const players = `/players/${team}?season=2026-27`;
const uniforms = `/uniforms/${game}`;
const hour = 3600000;

function assert(ok, message) {
	if (!ok) {
		throw new Error(message);
	}
}

function request(path, method = "GET", headers = {}) {
	return worker.fetch(new Request("https://worker.test" + path, { method, headers: { Origin: origin, ...headers } }));
}

function jerseys(gameId) {
	return {
		gameId,
		homeTeamUniform: { teamId: 1610612743, edition_Name: " Icon ", bG_Color: "#0A2240", text_Color: "#FFFFFF" },
		awayTeamUniform: { teamId: 1610612740, bG_Color: "#ffffff", text_Color: "#000000" },
	};
}

function profile(url) {
	const name = url.pathname.endsWith("/commonteamroster") ? "CommonTeamRoster" : "PlayersSeasonTotals";
	return Response.json({ resultSets: [{ name, headers: ["PLAYER_ID"], rowSet: [[1]] }], extra: "kept" });
}

function scheduleFixture(gameId, season, away, home, otherGames = []) {
	const fixture = {
		gameId,
		gameStatus: 2,
		gameDateTimeUTC: new Date(Date.now() - 2 * hour).toISOString(),
		awayTeam: { teamId: Number(away) },
		homeTeam: { teamId: Number(home) },
	};
	env.upstream = (url) => {
		if (url.hostname === "stats.nba.com") {
			return profile(url);
		}
		if (url.pathname.includes("scheduleLeague")) {
			const games = [fixture, ...otherGames];
			return Response.json({ leagueSchedule: { seasonYear: season, gameDates: [{ games }] } });
		}
		if (url.pathname.includes("scoreboard")) {
			return Response.json({ scoreboard: { games: [{ ...fixture, gameStatus: 3 }] } });
		}
		if (url.pathname.includes("boxscore")) {
			return Response.json({ game: { ...fixture, gameStatus: 3 } });
		}
		const actions = [{ actionType: "game", subType: "end", period: 4, scoreHome: "100", scoreAway: "98" }];
		const id = url.pathname.match(/playbyplay_(\d+)\.json$/)[1];
		return Response.json({ game: { gameId: id, actions } });
	};
	return fixture;
}

function publicationFixture() {
	const opponent = "1610612748";
	const otherGames = [];
	const fixture = scheduleFixture(game, "2026-27", team, opponent, otherGames);
	const past = new Date(Date.now() - 10 * 24 * hour).toISOString();
	const next = new Date(Date.now() + 18 * hour).toISOString();
	const previous = { ...fixture, gameStatus: 3, gameDateTimeUTC: past };
	otherGames.push(
		{ ...previous, gameId: "0022600001" },
		{ ...previous, gameId: "0062600001" },
		{ ...previous, gameId: "0012600001" },
		{ ...fixture, gameId: "0022600120", gameStatus: 1, gameDateTimeUTC: next },
	);
	const published = { gp: 1, wins: 1, divisionWins: 1 };
	const serve = env.upstream;
	env.upstream = (url) => {
		if (url.pathname.endsWith("/teamplayerdashboard")) {
			return Response.json({
				resultSets: [
					{ name: "TeamOverall", headers: ["TEAM_ID", "GP"], rowSet: [[Number(team), published.gp]] },
					{ name: "PlayersSeasonTotals", headers: ["PLAYER_ID", "GP"], rowSet: [[1, 1]] },
				],
			});
		}
		if (url.pathname.endsWith("/leaguestandingsv3")) {
			const wins = url.searchParams.get("GroupBy") === "div" ? published.divisionWins : published.wins;
			const headers = ["TeamID", "WINS", "LOSSES", "Conference", "Division"];
			const rowSet = [
				[Number(team), wins, 0, "East", "Atlantic"],
				[Number(opponent), 0, 2, "East", "Southeast"],
			];
			return Response.json({ resultSets: [{ name: "Standings", headers, rowSet }] });
		}
		return serve(url);
	};
	return { fixture, published };
}

async function withLeague(run, league = "nba") {
	const file = await Deno.makeTempFile();
	const storage = testStorage(file);
	const tasks = [];
	const calls = [];
	const ctx = { storage, id: { name: league }, waitUntil: (task) => tasks.push(task) };
	storage.kv.put("season", league === "nba" ? "2026-27" : "2026");
	const state = new LeagueState(ctx);
	env.LEAGUES = { getByName: (name) => {
		assert(name === league, "Wrong league object");
		return state;
	} };
	env.FEEDS = { getByName: () => ({
		fetch(url, options) {
			const req = new Request(url, options);
			calls.push(req);
			return handleRequest(req);
		},
	}) };
	env.upstream = profile;
	const finish = () => Promise.all(tasks.splice(0));
	const originalNow = Date.now;
	const advance = (ms) => {
		const now = Date.now() + ms;
		Date.now = () => now;
	};
	try {
		await run({ storage, state, ctx, calls, finish, tasks, advance });
	} finally {
		Date.now = originalNow;
		await finish();
		Deno.removeSync(file);
	}
}

Deno.test("Replay validation, CORS and preflight need no feed access", async () => {
	env.LEAGUES = null;
	for (const path of [
		"/roster/123", `/roster/${team}`, roster + "&league=wnba", roster.replace("-27", "-28"),
		players + "&seasonType=unknown", players + "&league=constructor", uniforms + "/extra",
		uniforms + "?league=wnba", "/uniforms/1022600001", "/uniforms/",
	]) {
		const res = await request(path);
		assert(res.status === 400 && res.headers.get("cache-control") === "no-store", path);
	}
	for (const allowed of [origin, "http://127.0.0.1:5500", "https://nba-spielplan.de"]) {
		const res = await request(players, "OPTIONS", { Origin: allowed });
		assert(res.status === 204 && res.headers.get("access-control-allow-origin") === allowed, allowed);
	}
	const post = await request(uniforms, "POST");
	assert(post.status === 405 && post.headers.get("allow") === "GET, OPTIONS", "Write accepted");
	const forbidden = await request(roster, "GET", { Origin: "https://example.org" });
	assert(forbidden.status === 403 && !forbidden.headers.has("access-control-allow-origin"), "Bad origin");
});

Deno.test("Stats share in-flight data, survive a restart and isolate phases and seasons", () =>
	withLeague(async ({ calls, finish, ctx }) => {
		const [a, b] = await Promise.all([request(players), request(players + "&seasonType=Regular+Season")]);
		await finish();
		assert(a.status === 200 && (await b.json()).extra === "kept" && calls.length === 1, "Duplicate fetch");
		const url = new URL(calls[0].headers.get("X-Feed-Url"));
		assert(url.searchParams.get("LeagueID") === "00" && url.searchParams.get("SeasonType") === "Regular Season" &&
			url.searchParams.get("PerMode") === "PerGame" && url.searchParams.get("TeamID") === team, "Stats filters");
		const tag = a.headers.get("etag");
		assert(tag && a.headers.get("cache-control").startsWith("public, max-age="), "Cache headers");
		const restarted = new LeagueState(ctx);
		env.LEAGUES.getByName = () => restarted;
		const hit = await request(players, "GET", { "If-None-Match": tag });
		assert(hit.status === 304 && hit.body === null, "Revalidation");
		assert(await (await request(players)).text() === await a.text() && calls.length === 1, "Gzip round trip");
		for (const path of [players + "&seasonType=Playoffs", players + "&seasonType=Pre+Season",
			players.replace("2026-27", "2025-26"), roster + "&seasonType=ignored"]) {
			assert((await request(path)).status === 200, path);
		}
		assert(calls.length === 5, "Cache collision");
	}));

Deno.test("WNBA Stats and LockerVision use league headers and normalized colors", () =>
	withLeague(async ({ calls }) => {
		const id = "1022600001";
		env.upstream = (url, headers) => {
			if (url.hostname === "stats.nba.com") {
				assert(url.searchParams.get("LeagueID") === "10" && headers.Origin === "https://www.wnba.com", "WNBA");
				return profile(url);
			}
			const date = new Date().toISOString().slice(0, 10).split("-").reverse().join("/");
			assert(url.href === `https://lockervision.wnba.com/api/GetUniformDetails?game_Id=${id}` &&
				headers.Origin === url.origin && headers.Referer === url.origin + "/" &&
				headers["X-Requested-With"] === "XMLHttpRequest" && headers["Sec-Fetch-Site"] === "same-origin" &&
				atob(headers.refHeader) === "71a3fa62-64c0-4edf-ad80-60e0772a7474_" + date, "Website headers");
			return Response.json(jerseys(id));
		};
		assert((await request("/roster/1611661330?league=wnba&season=2026")).status === 200, "WNBA roster");
		const path = "/uniforms/" + id + "?league=wnba";
		const data = await (await request(path)).json();
		assert(data.league === "wnba" && data.home.edition === "Icon" && data.home.shirt === "#0a2240" &&
			data.source === "lockervision" && data.away.edition === null, "Uniform shape");
		assert((await (await request(path)).json()).gameId === id && calls.length === 2, "Uniform cache");
	}, "wnba"));

Deno.test("Absent uniforms expire after an hour, Stats errors are forwarded and never cached", () =>
	withLeague(async ({ calls, storage }) => {
		env.upstream = () => new Response(null, { status: 204 });
		const empty = await request(uniforms);
		assert(empty.status === 204 && empty.body === null && empty.headers.get("cache-control") === "no-store", "204");
		await request(uniforms);
		const [row] = storage.sql.exec("SELECT expires FROM replayFeeds");
		assert(calls.length === 1 && Math.abs(row.expires - Date.now() - hour) < 5000, "Negative cache");
		storage.sql.exec("UPDATE replayFeeds SET expires = 0");
		env.upstream = () => Response.json(jerseys(game));
		assert((await request(uniforms)).status === 200, "Expired negative");
		env.upstream = () => new Response("Try later", { status: 429 });
		const error = await request(players);
		assert(error.status === 429 && await error.text() === "Try later", "Stats error");
		env.upstream = profile;
		assert((await request(players)).status === 200, "Stats retry");
	}));

Deno.test("The schedule backfills ratings without loading any replay-specific feeds", () =>
	withLeague(async ({ calls, finish, state, storage }) => {
		const games = [{ gameId: game, gameStatus: 3, gameDateTimeUTC: new Date(Date.now() - 4 * hour).toISOString() }];
		env.upstream = (url) => {
			if (url.pathname.includes("scheduleLeague")) {
				return Response.json({ leagueSchedule: { seasonYear: "2026-27", gameDates: [{ games }] } });
			}
			const actions = [{ actionType: "game", subType: "end", period: 4, scoreHome: "100", scoreAway: "98" }];
			return Response.json({ game: { gameId: game, actions } });
		};
		await state.getSchedule();
		await finish();
		assert(calls.length === 2 && calls[1].headers.has("X-Backfill") &&
			calls[1].headers.get("X-Feed-Url").endsWith(`playbyplay_${game}.json`), "Unexpected background fetch");
		assert(storage.sql.exec("SELECT gameId FROM games")[0]?.gameId === game, "Missing rating");
		assert(!storage.sql.exec("SELECT id FROM replayFeeds").length, "Unexpected replay data");
	}));

Deno.test("Replay feeds expire independently and only reload on demand", () =>
	withLeague(async ({ calls, storage, tasks }) => {
		env.upstream = (url) => url.hostname === "stats.nba.com" ? profile(url) : Response.json(jerseys(game));
		const lifetimes = [
			[roster, 1],
			[players, 7],
			[uniforms, 1],
			[players.replace("2026-27", "2025-26"), 90],
			[roster.replace("2026-27", "2025-26"), 90],
		];
		for (const [path, days] of lifetimes) {
			const first = await request(path);
			const tag = first.headers.get("etag");
			const [row] = storage.sql.exec("SELECT expires FROM replayFeeds ORDER BY rowid DESC LIMIT 1");
			assert(tag && Math.abs(row.expires - Date.now() - days * 24 * hour) < 5000, path);
			const hit = await request(path, "GET", { "If-None-Match": tag });
			assert(hit.status === 304 && hit.body === null, "Revalidation failed");
			const expected = path === players ? "public, max-age=900" : "public, max-age=3600";
			assert([first, hit].every((res) => res.headers.get("cache-control") === expected), path);
		}
		assert(calls.length === lifetimes.length && tasks.length === 0, "Replay scheduled background work");
		storage.sql.exec("UPDATE replayFeeds SET expires = 0 WHERE kind = 'roster'");
		await request(players);
		await request(uniforms);
		assert(calls.length === lifetimes.length && tasks.length === 0, "Unrelated reads refreshed an expired roster");
		await Promise.all([request(roster), request(roster)]);
		assert(calls.length === lifetimes.length + 1 && tasks.length === 0, "Expected one shared roster refresh");
	}));

Deno.test("Live finals shorten just the two teams' current phase once, including across restart and regions", () =>
	withLeague(async ({ state, ctx, calls, advance, finish }) => {
		advance(0);
		const opponent = "1610612748";
		const fixture = scheduleFixture(game, "2026-27", team, opponent);
		const other = players.replace(team, opponent);
		const untouched = [
			roster,
			players.replace(team, "1610612741"),
			players + "&seasonType=Playoffs",
			players.replace("2026-27", "2025-26"),
		];
		const statsCalls = () => calls.filter((req) => req.headers.get("X-Feed-Url").includes("stats.nba.com")).length;
		await state.getSchedule();
		await finish();
		const tag = (await request(players)).headers.get("etag");
		const headers = { "If-None-Match": tag };
		for (const path of [other, ...untouched]) {
			await request(path);
		}
		const before = statsCalls();
		await state.getGameFeed("playbyplay", game);
		advance(hour / 3);
		await state.getGameFeed("scoreboard");
		await state.getGameFeed("boxscore", game);
		fixture.gameStatus = 3;
		await state.getSchedule("1");
		await finish();
		const restarted = new LeagueState(ctx);
		env.LEAGUES.getByName = () => restarted;
		for (const path of [players, other]) {
			const hit = await request(path, "GET", headers);
			assert(hit.status === 304 && hit.headers.get("cache-control") === "public, max-age=600", path);
		}
		advance(hour / 6);
		for (const path of untouched) {
			await request(path);
		}
		assert(statsCalls() === before, "Unexpected profile refresh");
		const refreshed = await Promise.all([request(players, "GET", headers), request(players)]);
		assert(
			refreshed[0].status === 304 && refreshed[1].status === 200 && statsCalls() === before + 1,
			"Expected one shared refresh with independent validators",
		);
		await request(other);
		assert(statsCalls() === before + 2, "Opponent was not refreshed");
	}));

Deno.test("WNBA schedule-only finals also limit profiles first loaded during the publication delay", () =>
	withLeague(async ({ state, storage, calls, advance, finish }) => {
		advance(0);
		const path = "/players/1611661330?league=wnba&season=2026";
		const playoffs = path + "&seasonType=Playoffs";
		const fixture = scheduleFixture("1042600101", "2026", "1611661330", "1611661332");
		await state.getSchedule();
		await finish();
		await request(path);
		fixture.gameStatus = 3;
		await state.getSchedule("1");
		await finish();
		advance(25 * 60000);
		const initial = await request(playoffs);
		assert(initial.headers.get("cache-control") === "public, max-age=300", "Cold profile outlives deadline");
		const before = calls.length;
		advance(5 * 60000);
		await request(path);
		assert(calls.length === before, "Wrong season phase expired");
		await request(playoffs);
		assert(calls.length === before + 1, "Missing playoff refresh");
		const [cached] = storage.sql.exec("SELECT expires FROM replayFeeds WHERE seasonType = 'Playoffs'");
		assert(cached.expires === Date.now() + hour / 2, "Missing TeamOverall should get a short retry");
		advance(7 * 24 * hour);
		await request(playoffs);
		assert(calls.length === before + 2, "Seven-day expiry missing");
	}, "wnba"));

Deno.test("A preseason final during a Stats fetch cannot pin the old averages for another week", () =>
	withLeague(async ({ state, advance, finish }) => {
		advance(0);
		const path = players + "&seasonType=Pre+Season";
		const id = "0012600001";
		scheduleFixture(id, "2026-27", team, "1610612748");
		await state.getSchedule();
		await finish();
		const serve = env.upstream;
		let release;
		const waiting = new Promise((resolve) => {
			release = resolve;
		});
		env.upstream = (url) => url.hostname === "stats.nba.com" ? waiting : serve(url);
		const pending = request(path);
		await state.getGameFeed("boxscore", id);
		advance(29 * 60000);
		release(profile(new URL("https://stats.nba.com/stats/teamplayerdashboard")));
		const initial = await pending;
		assert(initial.headers.get("cache-control") === "public, max-age=60", "In-flight profile missed the final");
		advance(60000);
		const updated = { resultSets: [{ name: "PlayersSeasonTotals", headers: ["PLAYER_ID"], rowSet: [[2]] }] };
		env.upstream = () => Response.json(updated);
		const fresh = await request(path, "GET", { "If-None-Match": initial.headers.get("etag") });
		assert(fresh.status === 200 && fresh.headers.get("etag") !== initial.headers.get("etag"), "Old ETag reused");
	}));

Deno.test("Upgrading a stored schedule only expires profiles for newly completed games", () =>
	withLeague(async ({ state, storage, advance, finish }) => {
		advance(0);
		const oldId = "0012600001";
		const id = "0012600002";
		const path = players + "&seasonType=Pre+Season";
		storage.kv.put("timing", { openIds: [id], pending: [], regionCode: "1", expires: 0 });
		await request(path);
		const fixture = scheduleFixture(oldId, "2026-27", team, "1610612748");
		fixture.gameStatus = 3;
		await state.getSchedule();
		await finish();
		const expires = () => storage.sql.exec("SELECT expires FROM replayFeeds")[0].expires;
		assert(expires() === Date.now() + 7 * 24 * hour, "Replayed a known final");
		fixture.gameId = id;
		await state.getSchedule("1");
		await finish();
		assert(expires() === Date.now() + hour / 2, "Missed a new final");
	}));

Deno.test("Late TeamOverall.GP gets a 30-minute retry before returning to seven days", () =>
	withLeague(async ({ state, storage, advance, finish }) => {
		advance(0);
		const { fixture, published } = publicationFixture();
		await state.getSchedule();
		await finish();
		const tag = (await request(players)).headers.get("etag");
		await state.getGameFeed("scoreboard");
		fixture.gameStatus = 3;
		await state.getSchedule();
		await finish();
		advance(31 * 60000);
		const expires = () => storage.sql.exec("SELECT expires FROM replayFeeds WHERE kind = 'players'")[0].expires;
		const old = await request(players, "GET", { "If-None-Match": tag });
		assert(old.status === 304 && expires() === Date.now() + hour / 2, "Pinned yesterday's player stats");
		advance(9 * 60000);
		published.gp = 2;
		advance(20 * 60000);
		const waiting = await request(players);
		assert(waiting.headers.get("cache-control") === "public, max-age=60", "Browser outlived the retry");
		advance(60000);
		const fresh = await request(players, "GET", { "If-None-Match": tag });
		assert(fresh.status === 200 && (await fresh.json()).resultSets[0].rowSet[0][1] === 2, "Missed updated GP");
		assert(expires() === Date.now() + 7 * 24 * hour, "Kept retrying current stats");
	}));

Deno.test("Late conference and division records are rechecked every five minutes on demand", () =>
	withLeague(async ({ state, advance, finish }) => {
		advance(0);
		const { fixture, published } = publicationFixture();
		fixture.gameStatus = 3;
		const schedule = await state.getSchedule();
		await finish();
		const old = await request("/standings");
		assert(old.headers.get("X-Refresh-After") === "300", "Pinned yesterday's standings");
		published.wins = 2;
		advance(4 * 60000);
		const waiting = await request("/standings", "GET", { "If-None-Match": old.headers.get("etag") });
		assert(waiting.status === 304 && waiting.headers.get("X-Refresh-After") === "60", "Early standings retry");
		advance(60000);
		const partial = await request("/standings");
		assert((await partial.json()).east[0].wins === 2, "Conference did not catch up");
		assert(partial.headers.get("X-Refresh-After") === "300", "Ignored the late division");
		published.divisionWins = 2;
		advance(5 * 60000);
		const fresh = await request("/standings");
		assert((await fresh.json()).divisions.Atlantic[0].wins === 2, "Division did not catch up");
		const remaining = (schedule.expires - Date.now()) / 1000;
		assert(Number(fresh.headers.get("X-Refresh-After")) === remaining, "Wrong standings deadline");
	}));

Deno.test("A live final shortens cached standings even while both schedules lag", () =>
	withLeague(async ({ state, advance, finish }) => {
		advance(0);
		const { fixture, published } = publicationFixture();
		await state.getSchedule();
		await finish();
		const old = await request("/standings");
		await state.getGameFeed("scoreboard");
		await state.getSchedule();
		await finish();
		const waiting = await request("/standings", "GET", { "If-None-Match": old.headers.get("etag") });
		assert(waiting.status === 304 && waiting.headers.get("X-Refresh-After") === "300", "Missed live final");
		advance(5 * 60000);
		fixture.gameStatus = 3;
		published.wins = 2;
		published.divisionWins = 2;
		const schedule = await state.getSchedule();
		await finish();
		const fresh = await state.getStandings();
		assert(fresh.payload.east[0].wins === 2 && fresh.expires === schedule.expires, "Double-counted final");
	}));

Deno.test("Repeated finals do not extend the two-hour publication window", () =>
	withLeague(async ({ state, storage, advance, finish }) => {
		advance(0);
		const { fixture } = publicationFixture();
		fixture.gameStatus = 3;
		await state.getSchedule();
		await finish();
		advance(119 * 60000);
		const schedule = await state.getSchedule("1");
		await finish();
		const stats = await request(players);
		assert(stats.headers.get("cache-control") === "public, max-age=60", "Player retry exceeded window");
		const standings = await request("/standings");
		assert(standings.headers.get("X-Refresh-After") === "60", "Standings retry exceeded window");
		advance(60000);
		await request(players);
		const expires = storage.sql.exec("SELECT expires FROM replayFeeds WHERE kind = 'players'")[0].expires;
		assert(expires === Date.now() + 7 * 24 * hour, "Endless player retries");
		assert((await state.getStandings()).expires === schedule.expires, "Endless standings retries");
	}));

Deno.test("A preview cannot pin provisional jerseys for the final replay", () =>
	withLeague(async ({ storage, calls }) => {
		env.upstream = () => Response.json(jerseys(game));
		storage.kv.put("timing", { openIds: [game], pending: [] });
		assert((await request(uniforms)).status === 200, "Direct preview");
		assert(!storage.sql.exec("SELECT id FROM replayFeeds").length, "Premature jersey storage");
		storage.kv.put("timing", { openIds: [game], pending: [game] });
		await request(uniforms);
		await request(uniforms);
		assert(calls.length === 2, "Final uniform was not cached");
	}));

Deno.test("LockerVision distinguishes unknown, incomplete and inconsistent games", () =>
	withLeague(async ({ storage }) => {
		const duplicate = jerseys(game);
		duplicate.awayTeamUniform = duplicate.homeTeamUniform;
		for (const [result, status] of [
			[new Response(null, { status: 404 }), 204], [Response.json({ gameId: null }), 204],
			[Response.json({ gameId: game }), 204], [Response.json(duplicate), 502],
			[Response.json(jerseys("0022600109")), 502], [new Response(null, { status: 503 }), 502],
		]) {
			env.upstream = () => result;
			const res = await request(uniforms);
			assert(res.status === status && res.headers.get("cache-control") === "no-store", "Wrong uniform status");
			if (status === 502) {
				assert(!storage.sql.exec("SELECT id FROM replayFeeds").length, "Technical error stored");
			}
			storage.sql.exec("DELETE FROM replayFeeds");
		}
	}));
