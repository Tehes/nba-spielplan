// Regular feed requests can also trigger a background ratings batch.
import { EXCITEMENT_VERSION } from "../js/excitement.js";

const base = "https://nba-spielplan.tehes.workers.dev";
const origin = "https://nba-spielplan.de";

async function check(path, options = {}, expected = 200) {
	const response = await fetch(base + path, { headers: { Origin: origin }, ...options });
	if (response.status !== expected) {
		throw new Error(`${path} returned HTTP ${response.status} instead of ${expected}`);
	}
	const allowed = response.headers.get("Access-Control-Allow-Origin");
	if (allowed !== (expected === 403 ? null : options.headers?.Origin ?? origin)) {
		throw new Error(`Unexpected CORS origin on ${path}`);
	}
	if (expected === 200) {
		return await response.json();
	}
	await response.body?.cancel();
}

async function checkReplay(league, team, season, game) {
	const headers = { Origin: "https://tehes.github.io" };
	const query = `?league=${league}&season=${season}`;
	for (const [path, name] of [
		[`/roster/${team}${query}`, "CommonTeamRoster"],
		[`/players/${team}${query}&seasonType=Regular+Season`, "PlayersSeasonTotals"],
		[`/uniforms/${game}?league=${league}`, null],
	]) {
		const response = await fetch(base + path, { headers });
		const tag = response.headers.get("etag");
		if (response.status !== 200 || !tag || response.headers.get("access-control-allow-origin") !== headers.Origin) {
			throw new Error(`Invalid replay response for ${path} (HTTP ${response.status})`);
		}
		const data = await response.json();
		if (name) {
			const rows = data.resultSets.find((set) => set.name === name);
			if (!rows?.headers.includes("PLAYER_ID") || !rows.rowSet.length) {
				throw new Error(`Missing ${name} data`);
			}
		} else if (
			data.gameId !== game || data.league !== league || data.source !== "lockervision" ||
			data.home.teamId === data.away.teamId || !data.home.shirt || !data.away.shirt
		) {
			throw new Error(`Invalid uniforms for ${game}`);
		}
		await check(path, { headers: { ...headers, "If-None-Match": tag } }, 304);
	}
}

async function checkLeague(league) {
	const query = `?league=${league}`;
	const schedule = await check("/schedule" + query);
	const usSchedule = await check("/schedule" + query + "&region=us");
	const scoreboard = await check("/scoreboard" + query);
	const standings = await check("/standings" + query);
	const stats = await check("/teamstats" + query);
	// A team's first result may still be awaiting publication.
	for (const team of [...standings.east, ...standings.west]) {
		if (team.wins + team.losses > 1 && !stats.teams[team.teamId]) {
			throw new Error(`Missing ${league} team stats for ${team.teamTricode}`);
		}
	}
	const playoff = await check("/playoffbracket" + query);
	const top = await check("/top-excitement" + query + "&limit=10");
	if (
		!Array.isArray(schedule.leagueSchedule.gameDates) || !Array.isArray(usSchedule.leagueSchedule.gameDates) ||
		!Array.isArray(scoreboard.scoreboard.games) ||
		!standings.east.length || !standings.west.length ||
		stats.league !== league || stats.season !== standings.season || stats.seasonType !== "Regular Season" ||
		stats.teamCount !== Object.keys(stats.teams).length ||
		Object.values(stats.teams).some((team) => !(team.gp > 0) || !("PTS" in team.values) || !("TOV" in team.ranks)) ||
		(league === "nba" && Object.keys(standings.divisions).length !== 6) ||
		!top.season || top.league !== league || top.season !== standings.season || top.season !== playoff.season ||
		top.ratingVersion !== EXCITEMENT_VERSION || top.items.length !== Math.min(top.cachedCount, 10)
	) {
		throw new Error(`Unexpected ${league} feed or season`);
	}

	const gameIds = top.items.map((item) => item.gameId);
	const ratings = await check("/fetch-excitement" + query, {
		method: "POST",
		headers: { Origin: origin, "Content-Type": "application/json" },
		body: JSON.stringify({ gameIds: [...gameIds, "0000000000"] }),
	});
	if (
		ratings.ratingVersion !== EXCITEMENT_VERSION || ratings.season !== top.season ||
		ratings.missing.length !== 1 || ratings.missing[0] !== "0000000000" ||
		top.items.some((item) => ratings.scores[item.gameId] !== item.excitement)
	) {
		throw new Error(`Inconsistent ${league} ratings`);
	}
	if (gameIds.length) {
		const gameId = gameIds[0];
		const box = await check(`/boxscore/${gameId}${query}`);
		const plays = await check(`/playbyplay/${gameId}${query}`);
		if (box.game.gameId !== gameId || plays.game.gameId !== gameId || !plays.game.actions.length) {
			throw new Error(`Invalid game details for ${gameId}`);
		}
	}
	console.log(league, top.season, top.cachedCount, "cached ratings");
}

async function main() {
	const health = await check("/health");
	if (!health.ok) {
		throw new Error("Health check failed");
	}
	await check("/health", { headers: {} }, 403);
	await check("/health", { headers: { Origin: "https://example.org" } }, 403);
	await check("/fetch-excitement", { method: "OPTIONS" }, 204);
	await check("/fetch-excitement", { method: "POST", body: "{" }, 400);
	await check("/backfill-excitement", {}, 405);
	const legacy = await check("/backfill-excitement", { method: "POST" });
	if (legacy.processingQueued !== false) {
		throw new Error("Legacy clients must not queue a ratings batch");
	}
	await check("/schedule?league=unknown", {}, 400);
	await check("/boxscore/invalid", {}, 400);
	await check("/playbyplay/invalid", {}, 400);
	await check("/istbracket?league=wnba", {}, 400);
	await check("/odds?league=wnba", {}, 400);
	await check("/missing", {}, 404);
	await check("/roster/1610612738?season=2026-28", {}, 400);
	await check("/players/1611661330?league=wnba&season=2026&seasonType=invalid", {}, 400);
	await check("/uniforms/1022600001", {}, 400);
	await check("/uniforms/1022600001?league=wnba", { method: "POST" }, 405);
	await check("/uniforms/1022600001", { method: "OPTIONS", headers: { Origin: "http://127.0.0.1:5500" } }, 204);
	await checkReplay("nba", "1610612738", "2026-27", "0022600110");
	await checkReplay("wnba", "1611661330", "2026", "1022600001");
	await checkLeague("nba");
	await checkLeague("wnba");
	const cup = await check("/istbracket");
	const odds = await check("/odds");
	if (typeof cup.available !== "boolean" || !Array.isArray(odds.games)) {
		throw new Error("Invalid NBA Cup or odds response");
	}
	console.log("Worker checks passed");
}

await main();
