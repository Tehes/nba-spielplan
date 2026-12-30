import { DurableObject, env } from "cloudflare:workers";
import { computeGameExcitement, EXCITEMENT_VERSION, isFinalPlayByPlay } from "../js/excitement.js";
import teamsJson from "../data/teams.json";

// === Constants ===
const LEAGUE_STANDINGS_URL = "https://stats.nba.com/stats/leaguestandingsv3";
const NBA_ODDS_URL = "https://cdn.nba.com/static/json/liveData/odds/odds_todaysGames.json";
const FANDUEL_BOOK_ID = "sr:book:18186";

/* Broadcast Region Codes:
1 = USA
14 = Germany
*/
const DEFAULT_BROADCAST_REGION_CODE = "14";
const BROADCAST_REGION_CODES = new Map([
	["de", "14"],
	["us", "1"],
]);

const LEAGUES = {
	nba: {
		id: "nba",
		leagueId: "00",
		scheduleBaseUrl: "https://cdn.nba.com/static/json/staticData",
		scoreboardUrl: "https://cdn.nba.com/static/json/liveData/scoreboard/todaysScoreboard_00.json",
		boxscoreBaseUrl: "https://cdn.nba.com/static/json/liveData/boxscore/boxscore_",
		playByPlayBaseUrl: "https://cdn.nba.com/static/json/liveData/playbyplay/playbyplay_",
		topExcitementPrefixes: new Set(["002", "004", "005"]),
		recapHost: "NBA.com",
	},
	wnba: {
		id: "wnba",
		leagueId: "10",
		scheduleBaseUrl: "https://cdn.wnba.com/static/json/staticData",
		scoreboardUrl: "https://cdn.wnba.com/static/json/liveData/scoreboard/todaysScoreboard_10.json",
		boxscoreBaseUrl: "https://cdn.wnba.com/static/json/liveData/boxscore/boxscore_",
		playByPlayBaseUrl: "https://cdn.wnba.com/static/json/liveData/playbyplay/playbyplay_",
		topExcitementPrefixes: new Set(["102", "104"]),
		recapHost: "WNBA.com",
	},
};

const APP_ORIGIN = "https://tehes.github.io";
const PROD_ORIGIN = "https://nba-spielplan.de";
const DEV_ORIGIN = "http://127.0.0.1:5500";
const ALLOWED_ORIGINS = new Set([
	APP_ORIGIN,
	PROD_ORIGIN,
	DEV_ORIGIN,
]);

const BASE_CORS_HEADERS = {
	"Access-Control-Allow-Methods": "GET, POST, OPTIONS",
	"Access-Control-Allow-Headers": "Content-Type, If-None-Match",
	"Access-Control-Expose-Headers": "ETag, X-Refresh-After, X-Feed-Stale",
	"Access-Control-Max-Age": "86400",
	"Vary": "Origin",
};

const TOP_EXCITEMENT_TTL_MS = 365 * 24 * 60 * 60 * 1000;
const TOP_EXCITEMENT_BATCH_SIZE = 15;
const RATING_CONCURRENCY = 3;
const TOP_EXCITEMENT_MAX_ITEMS = 10;
const TOP_EXCITEMENT_RECENT_WINDOW_MS = 48 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const GAME_MAX_DURATION_MS = 195 * 60 * 1000;
const SCHEDULE_LOOKAHEAD_MS = 3 * 24 * HOUR_MS;
const GAP_REFRESH_MS = 30 * 60 * 1000;
const FINAL_RETRY_MS = 60 * 1000;
const FEED_FALLBACK_MS = 24 * HOUR_MS;
const ODDS_TTL_MS = 15 * 60 * 1000;
const LIVE_FEED_TTL_MS = 10_000;
const FINAL_GAME_TTL_MS = 24 * HOUR_MS;
const DAY_MS = 24 * HOUR_MS;
const PLAYER_TTL_MS = 7 * DAY_MS;
const PLAYER_REFRESH_DELAY_MS = 30 * 60 * 1000;
const PLAYER_HTTP_TTL_SECONDS = 15 * 60;
const STANDINGS_RETRY_MS = 5 * 60 * 1000;
const PUBLICATION_WINDOW_MS = 2 * HOUR_MS;
const GAME_PHASES = { 1: "Pre Season", 2: "Regular Season", 4: "Playoffs" };
const TEAM_STATS = ["PTS", "REB", "AST", "STL", "BLK", "TOV", "FG_PCT", "FG3_PCT", "FGM", "FG3M", "FTM", "PF"];

const teams = JSON.parse(teamsJson);

function getSeasonStartYear(season) {
	const match = /^(\d{4})/.exec(season || "");
	return match ? Number(match[1]) : null;
}

function getPreviousSeason(season) {
	const startYear = getSeasonStartYear(season);
	if (!Number.isInteger(startYear)) {
		return null;
	}

	if (season.includes("-")) {
		return `${startYear - 1}-${String(startYear).slice(-2)}`;
	}

	return String(startYear - 1);
}

function countTeamGame(gamesPlayed, gameId, teamIds) {
	// Cup finals and play-in games can trigger a refresh but do not count toward regular-season GP.
	const phase = GAME_PHASES[gameId[2]];
	if (!phase || !gamesPlayed) {
		return;
	}
	for (const id of teamIds) {
		const key = `${id}:${phase}`;
		gamesPlayed[key] = (gamesPlayed[key] ?? 0) + 1;
	}
}

function getPublicationRetry(timing, key, played, now, interval) {
	const expected = timing.gamesPlayed?.[key];
	if (!expected || played >= expected || !timing.playerRefresh[key]) {
		return Infinity;
	}
	// Both feeds share the first observation of the final, even across restarts and schedule regions.
	const observed = timing.playerRefresh[key] - PLAYER_REFRESH_DELAY_MS;
	const deadline = observed + PUBLICATION_WINDOW_MS;
	return now < deadline ? Math.min(now + interval, deadline) : Infinity;
}

function getSeasonContext(scheduleJson) {
	const dates = scheduleJson?.leagueSchedule?.gameDates ?? [];
	const now = Date.now();
	let nextStart = Infinity;
	const openIds = [];
	const openGames = {};
	const recentFinals = [];
	const gamesPlayed = {};
	let hasGames = false;
	let finals = 0;
	for (const date of dates) {
		for (const game of date.games ?? []) {
			const start = Date.parse(game?.gameDateTimeUTC);
			if (typeof game?.gameId !== "string" || !game.gameId || !Number.isFinite(start)) {
				continue;
			}
			hasGames = true;
			if (game.gameStatus === 3) {
				finals++;
				countTeamGame(gamesPlayed, game.gameId, [game.awayTeam?.teamId, game.homeTeam?.teamId]);
				if (start > now - PLAYER_TTL_MS) {
					recentFinals.push(game);
				}
			} else if (game.postponedStatus !== "Y" && game.gameStatusText !== "PPD") {
				// Ignore abandoned fixtures, but keep checking games still marked live.
				if (game.gameStatus === 2 || start > now - 24 * HOUR_MS) {
					nextStart = Math.min(nextStart, start);
					if (start <= now + SCHEDULE_LOOKAHEAD_MS) {
						openIds.push(game.gameId);
						// A final play-by-play includes the game ID but may lack both team IDs.
						openGames[game.gameId] = [game.awayTeam?.teamId, game.homeTeam?.teamId];
					}
				}
			}
		}
	}
	// A gap can mean that the next playoff dates have not yet been announced.
	const end = nextStart + GAME_MAX_DURATION_MS;
	const expires = nextStart > now + SCHEDULE_LOOKAHEAD_MS
		? now + GAP_REFRESH_MS
		: end > now
		? end
		: now + FINAL_RETRY_MS;
	const candidateSeason = getScheduleSeason(scheduleJson);
	return { candidateSeason, hasGames, expires, finals, openIds, openGames, recentFinals, gamesPlayed };
}

// The feed service is private. All callers use the same instance, including background batches.
export class FeedContainer extends DurableObject {
	async #start() {
		const container = this.ctx.container;
		const image = container.images.feeds;
		if (container.running && (await container.inspect())?.image !== image) {
			await container.destroy();
		}
		if (!container.running) {
			container.start({ image, instance: "basic", enableInternet: true });
		}
		await container.setInactivityTimeout(90_000);
		const port = container.getTcpPort(8080);
		// The VM can be running before Deno starts listening.
		for (let attempt = 0; attempt < 30; attempt++) {
			try {
				const response = await port.fetch("http://container/ready");
				if (response.ok) {
					return;
				}
			} catch (error) {
				if (!container.running || attempt === 29) {
					throw error;
				}
			}
			await scheduler.wait(400);
		}
		throw new Error("Feed container did not become ready");
	}

	async fetch(request) {
		if (!this.ready || !this.ctx.container.running) {
			// A background batch may outlive the foreground request that started the container.
			if (request.headers.has("X-Backfill")) {
				return new Response(null, { status: 204 });
			}
			this.ready = this.#start().catch((error) => {
				this.ready = null;
				throw error;
			});
		}
		await this.ready;
		return this.ctx.container.getTcpPort(8080).fetch(request);
	}
}

function fetchUpstreamResponse(url, backfill = false) {
	const headers = { "X-Feed-Url": url };
	if (backfill) {
		headers["X-Backfill"] = "1";
	}
	return env.FEEDS.getByName("feeds").fetch("http://container/feed", { headers });
}

async function fetchUpstream(url) {
	const res = await fetchUpstreamResponse(url);
	if (!res.ok) {
		await res.body?.cancel();
		throw new Error(`Upstream error (${res.status}): ${url}`);
	}
	return res.json();
}

function withCors(origin, headers = {}) {
	const corsHeaders = { ...BASE_CORS_HEADERS };
	if (origin && ALLOWED_ORIGINS.has(origin)) {
		corsHeaders["Access-Control-Allow-Origin"] = origin;
	}
	return { ...corsHeaders, ...headers };
}

function respondWithCors(data, origin) {
	const headers = withCors(origin, {
		"content-type": "application/json; charset=utf-8",
	});
	return new Response(JSON.stringify(data), { status: 200, headers });
}

async function getFeedHeaders(res, payload) {
	// The provider can change meta.time without changing the scoreboard or game.
	const headers = {
		"content-type": "application/json; charset=utf-8",
		etag: await getFeedTag(JSON.stringify(payload)),
	};
	if (res.headers.has("last-modified")) {
		headers["last-modified"] = res.headers.get("last-modified");
	}
	return headers;
}

// Compression can turn a strong upstream ETag from an older cache entry into a weak one.
function asWeakETag(etag) {
	return etag?.startsWith('"') ? `W/${etag}` : etag;
}

async function respondWithGameFeed(req, origin, state, kind, gameId = "") {
	const validator = req.method === "GET" ? req.headers.get("If-None-Match") : null;
	const { body, status, headers } = await state.getGameFeed(kind, gameId, validator);
	// Browsers can reuse the body only after checking with the Worker on every poll.
	return new Response(body, {
		status,
		headers: withCors(origin, { ...headers, "cache-control": "private, no-cache" }),
	});
}

function compressFeed(body) {
	const stream = new Response(body).body.pipeThrough(new CompressionStream("gzip"));
	return new Response(stream).arrayBuffer();
}

function decompressFeed(body) {
	const stream = new Response(body).body.pipeThrough(new DecompressionStream("gzip"));
	return new Response(stream);
}

async function getFeedTag(body) {
	const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body;
	const digest = await crypto.subtle.digest("SHA-256", bytes);
	return `W/"${btoa(String.fromCharCode(...new Uint8Array(digest)))}"`;
}

async function respondWithSnapshot(req, origin, entry) {
	const body = entry.body ?? JSON.stringify(entry.payload);
	const etag = entry.etag ?? await getFeedTag(body);
	const headers = withCors(origin, {
		"Content-Type": "application/json; charset=utf-8",
		"Cache-Control": "no-cache",
		"ETag": etag,
		"X-Refresh-After": String(Math.max(0, Math.ceil((entry.expires - Date.now()) / 1000))),
	});
	if (entry.stale) {
		headers["X-Feed-Stale"] = "1";
	}
	if (req.headers.get("If-None-Match") === etag) {
		return new Response(null, { status: 304, headers });
	}
	return new Response(body, { headers });
}

function buildOddsPayload(data) {
	if (!Array.isArray(data?.games)) {
		throw new Error("Invalid odds response");
	}

	const games = [];
	for (const game of data.games) {
		const market = game.markets?.find((item) => item.name === "2way" && item.group_name === "regular");
		const book = market?.books?.find((item) => item.id === FANDUEL_BOOK_ID && item.countryCode === "US");
		if (!book) {
			continue;
		}

		const homeOdds = Number(book.outcomes?.find((outcome) => outcome.type === "home")?.odds);
		const awayOdds = Number(book.outcomes?.find((outcome) => outcome.type === "away")?.odds);
		if (
			!/^\d{10}$/.test(game.gameId) || !/^\d+$/.test(game.homeTeamId) || !/^\d+$/.test(game.awayTeamId) ||
			!Number.isFinite(homeOdds) || !Number.isFinite(awayOdds) || homeOdds <= 1 || awayOdds <= 1
		) {
			console.warn("Invalid FanDuel odds for game:", game.gameId);
			continue;
		}

		const homeWinProbability = (1 / homeOdds) / (1 / homeOdds + 1 / awayOdds) * 100;
		games.push({
			gameId: game.gameId,
			homeTeamId: game.homeTeamId,
			awayTeamId: game.awayTeamId,
			homeWinProbability,
			awayWinProbability: 100 - homeWinProbability,
		});
	}

	return { updatedAt: new Date().toISOString(), games };
}

function getLeague(url) {
	const leagueId = url.searchParams.get("league") || "nba";
	return Object.hasOwn(LEAGUES, leagueId) ? LEAGUES[leagueId] : null;
}

function getBroadcastRegionCode(url) {
	const region = url.searchParams.get("region");

	if (region === "none") {
		return DEFAULT_BROADCAST_REGION_CODE;
	}

	if (region) {
		return BROADCAST_REGION_CODES.get(region) || DEFAULT_BROADCAST_REGION_CODE;
	}

	return DEFAULT_BROADCAST_REGION_CODE;
}

function getScheduleUrl(league, regionCode = DEFAULT_BROADCAST_REGION_CODE) {
	return `${league.scheduleBaseUrl}/scheduleLeagueV2_${regionCode}.json`;
}

function getOfficialStandingsUrl(season, league, groupBy = "conf") {
	const params = new URLSearchParams({
		GroupBy: groupBy,
		LeagueID: league.leagueId,
		Season: season,
		SeasonType: "Regular Season",
		Section: "overall",
	});
	return `${LEAGUE_STANDINGS_URL}?${params.toString()}`;
}

function getScheduleSeason(scheduleJson) {
	return scheduleJson?.leagueSchedule?.seasonYear ||
		scheduleJson?.meta?.seasonYear ||
		null;
}

function getTopExcitementLimit(url) {
	const rawLimit = Number(url.searchParams.get("limit"));

	if (!Number.isFinite(rawLimit) || rawLimit <= 0) {
		return 5;
	}

	return Math.min(TOP_EXCITEMENT_MAX_ITEMS, Math.floor(rawLimit));
}

function readStoredSchedule(entry) {
	return entry.encoding === "gzip"
		? decompressFeed(entry.body).json()
		: JSON.parse(new TextDecoder().decode(entry.body));
}

function isTopExcitementGame(game, league) {
	return game?.gameStatus === 3 && typeof game.gameId === "string" &&
		league.topExcitementPrefixes.has(game.gameId.slice(0, 3)) &&
		Number.isFinite(Date.parse(game.gameDateTimeUTC));
}

function getTopExcitementEligibleGames(schedule, league) {
	const eligible = [];
	for (const date of schedule.leagueSchedule.gameDates) {
		for (const game of date.games ?? []) {
			if (isTopExcitementGame(game, league)) {
				eligible.push(game);
			}
		}
	}
	eligible.sort((a, b) => Date.parse(b.gameDateTimeUTC) - Date.parse(a.gameDateTimeUTC));
	return eligible;
}

function getNbaRecapUrl(gameId, awayTeamTricode, homeTeamTricode) {
	const away = String(awayTeamTricode || "").toLowerCase();
	const home = String(homeTeamTricode || "").toLowerCase();

	return `https://www.nba.com/game/${away}-vs-${home}-${gameId}?watchRecap=true`;
}

function getWnbaRecapUrl(gameId) {
	return `https://www.wnba.com/game/${gameId}?watchRecap=true`;
}

function getRecapUrl(game, league) {
	if (league.id === "wnba") {
		return getWnbaRecapUrl(game.gameId);
	}

	return getNbaRecapUrl(
		game.gameId,
		game.awayTeam?.teamTricode,
		game.homeTeam?.teamTricode,
	);
}

function getBroadcastLabels(game) {
	const labels = new Set();
	const broadcasters = [
		...(game.broadcasters?.intlTvBroadcasters || []),
		...(game.broadcasters?.intlOttBroadcasters || []),
	];

	broadcasters.forEach((broadcaster) => {
		const display = broadcaster.broadcasterDisplay || "";
		const abbreviation = broadcaster.broadcasterAbbreviation || "";

		if (
			display.startsWith("Sky Sport") ||
			abbreviation.startsWith("SKYGermany") ||
			abbreviation.startsWith("SkyGermany")
		) {
			labels.add("Sky");
			return;
		}

		if (display) {
			labels.add(display);
		}
	});

	return Array.from(labels);
}

function getTopExcitementTeam(team) {
	return {
		teamId: team?.teamId || null,
		teamTricode: team?.teamTricode || "",
		teamCity: team?.teamCity || "",
		teamName: team?.teamName || "",
	};
}

function buildTopExcitementGameRecord(game, league, season, excitement) {
	return {
		league: league.id,
		season,
		gameId: game.gameId,
		gameDateTimeUTC: game.gameDateTimeUTC,
		awayTeam: getTopExcitementTeam(game.awayTeam),
		homeTeam: getTopExcitementTeam(game.homeTeam),
		awayScore: Number(game.awayTeam?.score) || 0,
		homeScore: Number(game.homeTeam?.score) || 0,
		excitement,
		gameLabel: game.gameLabel || "",
		gameSubLabel: game.gameSubLabel || "",
		broadcastLabels: getBroadcastLabels(game),
		recapUrl: getRecapUrl(game, league),
		recapHost: league.recapHost,
		updatedAt: new Date().toISOString(),
	};
}

function selectTopExcitementBatch(eligibleGames, cachedGameIds, now = new Date()) {
	const recentThreshold = now.getTime() - TOP_EXCITEMENT_RECENT_WINDOW_MS;
	const missingGames = eligibleGames.filter((game) => !cachedGameIds.has(game.gameId));
	const recentGames = missingGames.filter((game) => {
		return new Date(game.gameDateTimeUTC).getTime() >= recentThreshold;
	});
	const olderGames = missingGames.filter((game) => {
		return new Date(game.gameDateTimeUTC).getTime() < recentThreshold;
	});

	return recentGames
		.concat(olderGames)
		.slice(0, TOP_EXCITEMENT_BATCH_SIZE);
}

function getStatsUrl(league, { kind, id, season, seasonType }) {
	const params = new URLSearchParams({ LeagueID: league.leagueId, Season: season, TeamID: id });
	if (kind === "roster") {
		return `https://stats.nba.com/stats/commonteamroster?${params}`;
	}
	const filters = {
		DateFrom: "", DateTo: "", GameSegment: "", ISTRound: "", LastNGames: "0", Location: "",
		MeasureType: "Base", Month: "0", OpponentTeamID: "0", Outcome: "", PORound: "0", PaceAdjust: "N",
		PerMode: "PerGame", Period: "0", PlusMinus: "N", Rank: "N", SeasonSegment: "", SeasonType: seasonType,
		ShotClockRange: "", VsConference: "", VsDivision: "",
	};
	for (const [key, value] of Object.entries(filters)) {
		params.set(key, value);
	}
	if (kind === "teamstats") {
		for (const key of [
			"Conference", "Division", "GameScope", "Height", "PlayerExperience", "PlayerPosition", "StarterBench",
		]) {
			params.set(key, "");
		}
		params.set("TwoWay", "0");
		params.sort();
		return `https://stats.nba.com/stats/leaguedashteamstats?${params}`;
	}
	return `https://stats.nba.com/stats/teamplayerdashboard?${params}`;
}

// === Hoops Replay ===
function normalizeUniform(uniform) {
	if (
		!Number.isSafeInteger(uniform?.teamId) || !/^\d{10}$/.test(String(uniform.teamId)) ||
		!/^#[\da-f]{6}$/i.test(uniform.bG_Color) || !/^#[\da-f]{6}$/i.test(uniform.text_Color)
	) {
		return null;
	}
	return {
		teamId: uniform.teamId,
		edition: typeof uniform.edition_Name === "string" ? uniform.edition_Name.trim() : null,
		shirt: uniform.bG_Color.toLowerCase(),
		ink: uniform.text_Color.toLowerCase(),
	};
}

async function readUniforms(res, gameId, leagueId) {
	if (res.status === 204 || res.status === 404) {
		await res.body?.cancel();
		return null;
	}
	if (!res.ok) {
		await res.body?.cancel();
		throw new Error(`LockerVision returned HTTP ${res.status}`);
	}
	const data = await res.json();
	// Unknown games can return HTTP 200 with null gameId and empty uniform records.
	if (data === null || data.gameId === null) {
		return null;
	}
	if (data.gameId !== gameId) {
		throw new Error("LockerVision returned a different or missing gameId");
	}
	const home = normalizeUniform(data.homeTeamUniform);
	const away = normalizeUniform(data.awayTeamUniform);
	if (!home || !away) {
		return null;
	}
	if (home.teamId === away.teamId) {
		throw new Error("LockerVision returned duplicate team IDs");
	}
	return { gameId, league: leagueId, source: "lockervision", home, away };
}

function replayError(origin, status, message) {
	return new Response(message, {
		status,
		headers: withCors(origin, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }),
	});
}

async function respondWithReplay(req, url, origin, league, kind, id) {
	if (req.method !== "GET") {
		const response = replayError(origin, 405, "Method Not Allowed");
		response.headers.set("Allow", "GET, OPTIONS");
		return response;
	}
	if (!league) {
		return replayError(origin, 400, "Invalid league");
	}
	const query = { kind, id, season: "", seasonType: "" };
	if (kind === "uniforms") {
		if (!/^\d{10}$/.test(id) || !id.startsWith(league.leagueId)) {
			return replayError(origin, 400, "Invalid gameId for league");
		}
	} else {
		if (!/^\d{10}$/.test(id)) {
			return replayError(origin, 400, "Invalid teamId");
		}
		query.season = url.searchParams.get("season") || "";
		const match = /^(\d{4})-(\d{2})$/.exec(query.season);
		const wnba = league.id === "wnba";
		const valid = wnba
			? /^\d{4}$/.test(query.season)
			: match && Number(match[2]) === (Number(match[1]) + 1) % 100;
		if (!valid) {
			return replayError(origin, 400, `A season in ${wnba ? "YYYY" : "YYYY-YY"} format is required`);
		}
		if (kind === "players") {
			query.seasonType = url.searchParams.get("seasonType") || "Regular Season";
			if (!["Regular Season", "Playoffs", "Pre Season"].includes(query.seasonType)) {
				return replayError(origin, 400, "Invalid seasonType");
			}
		}
	}

	try {
		const state = env.LEAGUES.getByName(league.id);
		const feed = await state.getReplayFeed(query, req.headers.get("If-None-Match"));
		const headers = withCors(origin, { "Cache-Control": "no-store" });
		if (feed.contentType) {
			headers["Content-Type"] = feed.contentType;
		}
		if (feed.etag) {
			const remaining = Math.max(0, Math.floor((feed.expires - Date.now()) / 1000));
			const limit = feed.currentPlayers ? PLAYER_HTTP_TTL_SECONDS : 3600;
			headers["Cache-Control"] = `public, max-age=${Math.min(limit, remaining)}`;
			headers.ETag = feed.etag;
		}
		return new Response(feed.body, { status: feed.status, headers });
	} catch (error) {
		console.error("[replay feed failed]", league.id, kind, id, error);
		return replayError(origin, 502, "Upstream request failed");
	}
}

// One object per league serializes season changes and coordinates the shared backfill.
export class LeagueState extends DurableObject {
	constructor(ctx, env) {
		super(ctx, env);
		this.league = LEAGUES[ctx.id.name];
		this.sql = ctx.storage.sql;
		this.sql.exec(`CREATE TABLE IF NOT EXISTS games (
			season TEXT, gameId TEXT, excitement INTEGER, gameDate TEXT, expires INTEGER, record TEXT,
			ratingVersion INTEGER NOT NULL DEFAULT 1,
			PRIMARY KEY (season, gameId)
		)`);
		// All ratings predating version tracking were calculated with version 1.
		const columns = this.sql.exec("PRAGMA table_info(games)").toArray();
		if (!columns.some((column) => column.name === "ratingVersion")) {
			this.sql.exec("ALTER TABLE games ADD COLUMN ratingVersion INTEGER NOT NULL DEFAULT 1");
		}
		this.sql.exec("CREATE INDEX IF NOT EXISTS expiry ON games(expires)");
		this.sql.exec(`CREATE TABLE IF NOT EXISTS gameFeeds (
			gameId TEXT, kind TEXT, body BLOB, headers TEXT, expires INTEGER,
			PRIMARY KEY (gameId, kind)
		)`);
		this.sql.exec("CREATE INDEX IF NOT EXISTS gameFeedExpiry ON gameFeeds(expires)");
		this.sql.exec(`CREATE TABLE IF NOT EXISTS replayFeeds (
			kind TEXT, id TEXT, season TEXT, seasonType TEXT, body BLOB, contentType TEXT, etag TEXT,
			expires INTEGER,
			PRIMARY KEY (kind, id, season, seasonType)
		)`);
		this.sql.exec("CREATE INDEX IF NOT EXISTS replayExpiry ON replayFeeds(expires)");
		this.pendingFeeds = new Map();
		this.liveFeeds = new Map();
		this.processing = false;
	}

	updateSeason({ candidateSeason, hasGames }) {
		const candidateStartYear = getSeasonStartYear(candidateSeason);
		if (!Number.isInteger(candidateStartYear)) {
			throw new Error("Season year missing in schedule response");
		}

		const kv = this.ctx.storage.kv;
		const storedSeason = kv.get("season");
		let season = storedSeason;
		if (hasGames && (!season || candidateStartYear >= getSeasonStartYear(season))) {
			season = candidateSeason;
		} else if (!season) {
			season = getPreviousSeason(candidateSeason);
		}
		if (season !== storedSeason) {
			kv.put("season", season);
		}
		return season;
	}

	// Store feed data only. CORS headers belong to the individual caller.
	async #cachedFeed(key, season, load) {
		const kv = this.ctx.storage.kv;
		// League averages have their own publication deadlines and never trigger ratings backfill.
		const scheduleBound = key !== "teamstats";
		const finals = scheduleBound ? kv.get("finals") : null;
		const pendingKey = `${key}:${season}:${finals}`;
		if (this.pendingFeeds.has(pendingKey)) {
			return this.pendingFeeds.get(pendingKey);
		}
		const cached = kv.get(key);
		if (cached && cached.season === season && cached.finals === finals) {
			// A final reported in either broadcast region shortens both schedules' deadlines.
			const timing = key.startsWith("schedule:") ? kv.get("timing") : null;
			const expires = Math.min(cached.expires, timing?.expires ?? Infinity);
			if (expires > Date.now()) {
				return { ...cached, expires };
			}
		}
		const previous = cached?.season === season ? cached : null;
		const pending = load(previous).then(({ gzipBody, ...entry }) => {
			// A game may have finished while standings or brackets were in flight.
			entry.finals ??= finals;
			if (
				entry.season === kv.get("season") && (!scheduleBound || entry.finals === kv.get("finals")) &&
				entry.expires > Date.now()
			) {
				// Share the fresh body with waiting callers without decompressing it again.
				kv.put(key, gzipBody ? { ...entry, body: gzipBody, encoding: "gzip" } : entry);
				if (scheduleBound) {
					this.#queueBackfill();
				}
			}
			return entry;
		}).catch((error) => {
			if (previous && previous.season === kv.get("season") && Date.now() - previous.expires < FEED_FALLBACK_MS) {
				console.warn("[feed refresh failed]", this.league.id, key, error);
				return { ...previous, stale: true, expires: Date.now() + FINAL_RETRY_MS };
			}
			throw error;
		}).finally(() => this.pendingFeeds.delete(pendingKey));
		this.pendingFeeds.set(pendingKey, pending);
		return await pending;
	}

	async getSchedule(regionCode = DEFAULT_BROADCAST_REGION_CODE, validator = null) {
		const kv = this.ctx.storage.kv;
		const key = `schedule:${regionCode}`;
		const { encoding, ...entry } = await this.#cachedFeed(key, kv.get("season"), async (previous) => {
			const response = await fetchUpstreamResponse(getScheduleUrl(this.league, regionCode));
			if (!response.ok) {
				await response.body?.cancel();
				throw new Error(`Schedule unavailable: ${response.status}`);
			}
			const schedule = await response.json();
			const body = new TextEncoder().encode(JSON.stringify(schedule)).buffer;
			const [etag, gzipBody] = await Promise.all([getFeedTag(body), compressFeed(body)]);
			const context = getSeasonContext(schedule);
			const season = this.updateSeason(context);
			if (!context.hasGames || context.candidateSeason !== season) {
				throw new Error("Schedule missing games or behind active season");
			}
			// A temporary CDN regression must not erase results or block later corrections indefinitely.
			if (
				previous?.season === season && context.finals < previous.finals &&
				Date.now() - previous.expires < FEED_FALLBACK_MS
			) {
				throw new Error("Schedule missing confirmed results");
			}
			if (kv.get("finals") !== context.finals) {
				kv.put("finals", context.finals);
			}
			const { openIds, openGames, recentFinals } = context;
			const last = kv.get("timing");
			const pending = (last?.pending ?? []).filter((id) => openIds.includes(id));
			const now = Date.now();
			const expires = pending.length ? now + FINAL_RETRY_MS : context.expires;
			const timing = {
				season,
				expires,
				openIds,
				openGames,
				pending,
				regionCode,
				gamesPlayed: context.gamesPlayed,
				playerFinals: {},
				playerRefresh: {},
			};
			if (last?.season === season) {
				timing.playerRefresh = last.playerRefresh;
				for (const [id, seen] of Object.entries(last.playerFinals)) {
					if (seen > now - PLAYER_TTL_MS) {
						timing.playerFinals[id] = seen;
					}
				}
			}
			for (const game of recentFinals) {
				// On upgrade, results outside the previous live window are already known.
				if (last && !last.season && !last.openIds.includes(game.gameId)) {
					timing.playerFinals[game.gameId] = now;
					continue;
				}
				this.#recordStatsFinal(timing, game.gameId, [game.awayTeam?.teamId, game.homeTeam?.teamId]);
			}
			for (const id of pending) {
				countTeamGame(timing.gamesPlayed, id, openGames[id]);
				this.#recordStatsFinal(timing, id, openGames[id]);
			}
			kv.put("timing", timing);
			return { season, finals: context.finals, expires, body, etag, gzipBody };
		});
		// Unchanged client copies need neither decompression nor an RPC body.
		if (validator && entry.etag === validator) {
			entry.body = null;
		} else if (encoding === "gzip") {
			entry.body = await decompressFeed(entry.body).arrayBuffer();
		}
		return entry;
	}

	observeFinals(gameIds) {
		// The detail page stops polling after a final. Discard its previous live stats immediately.
		for (const gameId of gameIds) {
			this.liveFeeds.delete(`boxscore:${gameId}`);
			this.liveFeeds.delete(`playbyplay:${gameId}`);
		}
		const kv = this.ctx.storage.kv;
		const timing = kv.get("timing");
		if (!timing) {
			return;
		}
		const added = [...new Set(gameIds)].filter((id) => timing.openIds.includes(id) && !timing.pending.includes(id));
		if (added.length) {
			for (const id of added) {
				if (timing.openGames?.[id]) {
					countTeamGame(timing.gamesPlayed, id, timing.openGames[id]);
					this.#recordStatsFinal(timing, id, timing.openGames[id]);
				}
			}
			timing.pending.push(...added);
			timing.expires = 0;
			kv.put("timing", timing);
			// Until the schedule catches up, the final count alone would still validate the old standings.
			if (added.some((id) => GAME_PHASES[id[2]] === "Regular Season")) {
				const standings = kv.get("standings");
				const retryAt = Date.now() + STANDINGS_RETRY_MS;
				if (standings?.expires > retryAt) {
					kv.put("standings", { ...standings, expires: retryAt });
				}
			}
		}
	}

	#recordStatsFinal(timing, gameId, teamIds) {
		// Live feeds and both schedule regions can report the same result at different times.
		if (timing.playerFinals[gameId] || !teamIds.every((id) => /^\d{10}$/.test(id))) {
			return;
		}
		const now = Date.now();
		timing.playerFinals[gameId] = now;
		// The third digit identifies the phase in both leagues. Cup and play-in use regular season profiles.
		const phase = GAME_PHASES[gameId[2]];
		const seasonType = phase ?? "Regular Season";
		const refreshAt = now + PLAYER_REFRESH_DELAY_MS;
		for (const id of teamIds) {
			timing.playerRefresh[`${id}:${seasonType}`] = refreshAt;
		}
		if (phase === "Regular Season") {
			const kv = this.ctx.storage.kv;
			const stats = kv.get("teamstats");
			if (
				stats && stats.season === timing.season && stats.expires > refreshAt &&
				teamIds.some((id) => (stats.payload.teams[id]?.gp ?? 0) < timing.gamesPlayed[`${id}:Regular Season`])
			) {
				kv.put("teamstats", { ...stats, expires: refreshAt });
			}
		}
		this.sql.exec(
			`UPDATE replayFeeds SET expires = ? WHERE kind = 'players' AND id IN (?, ?) AND season = ?
			AND seasonType = ? AND expires > ?`,
			refreshAt,
			String(teamIds[0]),
			String(teamIds[1]),
			timing.season,
			seasonType,
			refreshAt,
		);
	}

	#nextCheck(timing = this.ctx.storage.kv.get("timing")) {
		const expires = timing?.expires;
		return expires > Date.now() ? expires : Date.now() + GAP_REFRESH_MS;
	}

	async getSeason() {
		const kv = this.ctx.storage.kv;
		const season = kv.get("season");
		if (season) {
			return season;
		}
		try {
			return (await this.getSchedule()).season;
		} catch (error) {
			// An empty preseason schedule can establish the previous season without being cacheable.
			const previous = kv.get("season");
			if (!previous) {
				throw error;
			}
			console.warn("[season fallback]", this.league.id, error);
			return previous;
		}
	}

	async getOdds() {
		// All NBA games share one feed, independent of schedule and standings updates.
		if (this.pendingFeeds.has("odds")) {
			return this.pendingFeeds.get("odds");
		}
		const kv = this.ctx.storage.kv;
		const cached = kv.get("odds");
		if (cached?.expires > Date.now()) {
			return cached;
		}
		const pending = fetchUpstream(NBA_ODDS_URL).then((data) => {
			const payload = buildOddsPayload(data);
			const entry = { payload, expires: Date.parse(payload.updatedAt) + ODDS_TTL_MS };
			kv.put("odds", entry);
			this.#queueBackfill();
			return entry;
		}).finally(() => this.pendingFeeds.delete("odds"));
		this.pendingFeeds.set("odds", pending);
		return await pending;
	}

	async getReplayFeed(query, validator) {
		const { kind, id, season, seasonType } = query;
		const active = season && this.ctx.storage.kv.get("season");
		const historic = active && getSeasonStartYear(season) < getSeasonStartYear(active);
		const currentPlayers = kind === "players" && !historic;
		const now = Date.now();
		const [cached] = this.sql.exec(
			`SELECT body, contentType, etag, expires FROM replayFeeds
			WHERE kind = ? AND id = ? AND season = ? AND seasonType = ? AND expires > ?`,
			kind, id, season, seasonType, now,
		);
		let feed = cached;
		if (!feed) {
			const key = `${kind}:${id}:${season}:${seasonType}`;
			if (!this.pendingFeeds.has(key)) {
				const pending = this.#loadReplay(query, historic).finally(() => this.pendingFeeds.delete(key));
				this.pendingFeeds.set(key, pending);
			}
			feed = await this.pendingFeeds.get(key);
		}
		if (feed.etag && validator && feed.etag === asWeakETag(validator)) {
			return { status: 304, body: null, etag: feed.etag, expires: feed.expires, currentPlayers };
		}
		if (cached) {
			const body = season ? await decompressFeed(cached.body).arrayBuffer() : cached.body;
			return { ...cached, body, status: body === null ? 204 : 200, currentPlayers };
		}
		return { ...feed, currentPlayers };
	}

	async #loadReplay(query, historic) {
		const { kind, id, season, seasonType } = query;
		const started = Date.now();
		const uniforms = kind === "uniforms";
		const url = uniforms
			? `https://lockervision.${this.league.id}.com/api/GetUniformDetails?game_Id=${id}`
			: getStatsUrl(this.league, query);
		const response = await fetchUpstreamResponse(url);
		if (response.headers.has("X-Feed-Error")) {
			throw new Error("Feed container request failed");
		}

		let body;
		let contentType;
		let ttl;
		let played;
		if (uniforms) {
			const data = await readUniforms(response, id, this.league.id);
			body = data ? JSON.stringify(data) : null;
			contentType = data ? "application/json; charset=utf-8" : null;
			ttl = data ? DAY_MS : HOUR_MS;
		} else {
			contentType = response.headers.get("content-type");
			body = response.body ? await response.arrayBuffer() : null;
			if (response.status !== 200) {
				return { status: response.status, contentType, body };
			}
			// Preserve the original Stats payload, but never replace a good profile with an error page.
			let data;
			try {
				data = JSON.parse(new TextDecoder().decode(body));
			} catch (error) {
				console.warn("[invalid Stats response]", kind, id, error);
				return { status: 200, contentType, body };
			}
			const name = kind === "roster" ? "CommonTeamRoster" : "PlayersSeasonTotals";
			const rows = data?.resultSets?.find?.((set) => set.name === name);
			if (!Array.isArray(rows?.headers) || !Array.isArray(rows.rowSet)) {
				return { status: 200, contentType, body };
			}
			if (kind === "players") {
				const overall = data.resultSets.find((set) => set.name === "TeamOverall");
				played = overall?.rowSet?.[0]?.[overall.headers?.indexOf("GP")] ?? 0;
			}
			ttl = historic ? 90 * DAY_MS : kind === "players" ? PLAYER_TTL_MS : DAY_MS;
		}

		const etag = body === null ? null : await getFeedTag(body);
		const stored = uniforms ? body : await compressFeed(body);
		const now = Date.now();
		let expires = now + ttl;
		if (kind === "players") {
			// A cold or in-flight fetch during the publication delay must also expire at its end.
			const timing = this.ctx.storage.kv.get("timing");
			if (timing?.season === season) {
				const key = `${id}:${seasonType}`;
				const refreshAt = timing.playerRefresh[key];
				const check = refreshAt > started
					? refreshAt
					: getPublicationRetry(timing, key, played, now, PLAYER_REFRESH_DELAY_MS);
				expires = Math.min(expires, check);
			}
		}
		const feed = { status: body === null ? 204 : 200, body, contentType, etag, expires };
		if (uniforms) {
			// A direct preview must not pin a provisional jersey selection for the final replay.
			const timing = this.ctx.storage.kv.get("timing");
			if (timing?.openIds.includes(id) && !timing.pending.includes(id)) {
				return feed;
			}
		}
		this.sql.exec("DELETE FROM replayFeeds WHERE expires <= ?", now);
		this.sql.exec(
			`INSERT OR REPLACE INTO replayFeeds (kind, id, season, seasonType, body, contentType, etag, expires)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			kind, id, season, seasonType, stored, contentType, etag, expires,
		);
		return feed;
	}

	async getTeamStats() {
		const kv = this.ctx.storage.kv;
		const season = kv.get("season") ?? null;
		let timing = kv.get("timing");
		const league = this.league;
		const seasonType = "Regular Season";
		const browserTtl = PLAYER_HTTP_TTL_SECONDS * 1000;
		// Older schedules can remain valid until the next game without per-team counts.
		if (timing?.season === season && !timing.gamesPlayed) {
			const entry = kv.get(`schedule:${timing.regionCode}`);
			if (entry?.season === season) {
				const schedule = await readStoredSchedule(entry);
				// A schedule refresh or live final may have arrived during decompression.
				timing = kv.get("timing");
				if (timing?.season === season && !timing.gamesPlayed) {
					timing.gamesPlayed = getSeasonContext(schedule).gamesPlayed;
					for (const id of timing.pending) {
						countTeamGame(timing.gamesPlayed, id, timing.openGames[id]);
					}
					kv.put("timing", timing);
				}
			}
		}
		// The schedule establishes the season. A stats request alone must never wake the schedule or ratings feeds.
		const phaseKeys = Object.keys(timing?.gamesPlayed ?? {});
		if (timing?.season !== season || !phaseKeys.some((key) => key.endsWith(`:${seasonType}`))) {
			const payload = { league: league.id, season, seasonType, teamCount: 0, teams: {} };
			return { payload, expires: Date.now() + browserTtl };
		}
		const entry = await this.#cachedFeed("teamstats", season, async (previous) => {
			const started = Date.now();
			const url = getStatsUrl(league, { kind: "teamstats", id: "0", season, seasonType });
			const data = await fetchUpstream(url);
			const payload = buildTeamStats(data, league, season);
			const etag = await getFeedTag(JSON.stringify(payload));
			// A live final or a season change may have arrived during the fetch.
			const latest = kv.get("timing");
			if (latest.season !== season || kv.get("season") !== season) {
				throw new Error("Season changed during team stats request");
			}
			const now = Date.now();
			if (previous && now - previous.expires < FEED_FALLBACK_MS) {
				for (const [id, row] of Object.entries(previous.payload.teams)) {
					if ((payload.teams[id]?.gp ?? 0) < row.gp) {
						throw new Error("Team stats missing previously published games");
					}
				}
			}
			let expires = now + PLAYER_TTL_MS;
			// Check the schedule side so teams still missing entirely also get a publication retry.
			for (const [key, expected] of Object.entries(latest.gamesPlayed)) {
				const [id, phase] = key.split(":");
				const played = payload.teams[id]?.gp ?? 0;
				if (phase !== seasonType || played >= expected) {
					continue;
				}
				const refreshAt = latest.playerRefresh[key];
				const retry = refreshAt > started
					? refreshAt
					: getPublicationRetry(latest, key, played, now, PLAYER_REFRESH_DELAY_MS);
				expires = Math.min(expires, retry, now + DAY_MS);
			}
			return { season, expires, payload, etag };
		});
		return { ...entry, expires: Math.min(entry.expires, Date.now() + browserTtl) };
	}

	async getStandings() {
		const league = this.league;
		const season = await this.getSeason();
		return this.#cachedFeed("standings", season, async () => {
			const teamTricodeById = getTeamTricodes(league.id);
			const data = await fetchUpstream(getOfficialStandingsUrl(season, league));
			const payload = buildStandingsFromOfficialData(data, season, teamTricodeById);
			if (league.id === "nba") {
				const divisionsData = await fetchUpstream(getOfficialStandingsUrl(season, league, "div"));
				payload.divisions = buildDivisionsFromOfficialData(divisionsData, teamTricodeById);
			}
			const timing = this.ctx.storage.kv.get("timing");
			let expires = this.#nextCheck(timing);
			if (timing?.season === season) {
				const now = Date.now();
				const divisions = Object.values(payload.divisions ?? {}).flat();
				for (const team of [...payload.east, ...payload.west, ...divisions]) {
					const key = `${team.teamId}:Regular Season`;
					const retry = getPublicationRetry(timing, key, team.wins + team.losses, now, STANDINGS_RETRY_MS);
					expires = Math.min(expires, retry);
				}
			}
			return { season, expires, payload };
		});
	}

	async getBracket(key) {
		const season = await this.getSeason();
		const isCup = key === "istbracket";
		const year = getSeasonStartYear(season);
		const file = isCup ? "ISTBracket" : "PlayoffBracket";
		const url = `${this.league.scheduleBaseUrl}/brackets/${year}/${file}.json`;
		try {
			const entry = await this.#cachedFeed(key, season, async (previous) => {
				const response = await fetchUpstreamResponse(url);
				let data = null;
				if (response.ok) {
					data = await response.json();
					const series = data?.bracket?.[isCup ? "istBracketSeries" : "playoffBracketSeries"];
					if (!Array.isArray(series) || (!series.length && previous?.data)) {
						throw new Error("Invalid bracket");
					}
					if (!series.length) {
						data = null;
					}
				} else {
					await response.body?.cancel();
					// Before publication the CDN commonly returns 403 instead of 404.
					if (previous?.data || (response.status !== 403 && response.status !== 404)) {
						throw new Error(`Bracket unavailable: ${response.status}`);
					}
				}
				return { season, expires: this.#nextCheck(), data };
			});
			const payload = entry.data
				? { ...entry.data, season, available: true }
				: { season, available: false, bracket: null };
			return { payload, expires: entry.expires, stale: entry.stale };
		} catch (error) {
			console.warn("[optional upstream unavailable]", this.league.id, url, error);
			return {
				payload: { season, available: false, bracket: null },
				expires: Date.now() + FINAL_RETRY_MS,
				stale: true,
			};
		}
	}

	async getGameFeed(kind, gameId = "", validator = null, backfill = false) {
		const feed = await this.#getSharedGameFeed(kind, gameId, backfill);
		// Concurrent callers share the fetch, but each has its own validator.
		if (feed.status === 200 && validator && feed.headers.etag === asWeakETag(validator)) {
			return { ...feed, body: null, status: 304 };
		}
		// Existing TEXT rows expire normally. New rows contain gzip BLOBs.
		if (feed.body instanceof ArrayBuffer) {
			return { ...feed, body: await decompressFeed(feed.body).text() };
		}
		return feed;
	}

	async #getSharedGameFeed(kind, gameId, backfill) {
		const key = `${kind}:${gameId}`;
		if (this.pendingFeeds.has(key)) {
			const feed = await this.pendingFeeds.get(key);
			// A real visitor can still start the container if the shared background read was skipped.
			if (!backfill && feed.status === 204) {
				return this.#getSharedGameFeed(kind, gameId, false);
			}
			return feed;
		}
		const now = Date.now();
		const live = this.liveFeeds.get(key);
		if (live?.expires > now) {
			return live.feed;
		}
		if (gameId) {
			const [cached] = this.sql.exec(
				"SELECT body, headers FROM gameFeeds WHERE gameId = ? AND kind = ? AND expires > ?",
				gameId,
				kind,
				now,
			);
			if (cached) {
				const headers = JSON.parse(cached.headers);
				if (headers.etag) {
					headers.etag = asWeakETag(headers.etag);
				}
				return { body: cached.body, headers, status: 200, final: true };
			}
		}
		const pending = this.#loadGameFeed(kind, gameId, backfill).then((feed) => {
			if (feed.status === 200 && !feed.final) {
				const fetchedAt = Date.now();
				for (const [id, entry] of this.liveFeeds) {
					if (entry.expires <= fetchedAt) {
						this.liveFeeds.delete(id);
					}
				}
				// Keep the ten-second window shared instead of restarting it in each browser.
				this.liveFeeds.set(key, { feed, expires: fetchedAt + LIVE_FEED_TTL_MS });
			}
			if (!backfill && feed.status === 200) {
				this.#queueBackfill();
			}
			return feed;
		}).finally(() => this.pendingFeeds.delete(key));
		this.pendingFeeds.set(key, pending);
		return await pending;
	}

	async #loadGameFeed(kind, gameId, backfill) {
		const boxscore = kind === "boxscore";
		const base = boxscore ? this.league.boxscoreBaseUrl : this.league.playByPlayBaseUrl;
		const url = kind === "scoreboard" ? this.league.scoreboardUrl : `${base}${gameId}.json`;
		const response = await fetchUpstreamResponse(url, backfill);
		if (backfill && response.status === 204) {
			return { status: 204, final: false };
		}
		if (!response.ok) {
			await response.body?.cancel();
			return { status: response.status, body: "Feed unavailable", final: false };
		}
		let body = await response.text();
		const data = JSON.parse(body);
		const { game, scoreboard } = data;
		if (kind === "scoreboard") {
			if (!Array.isArray(scoreboard?.games)) {
				throw new Error("Invalid scoreboard feed");
			}
			const finals = scoreboard.games.filter((game) => game.gameStatus === 3).map((game) => game.gameId);
			if (finals.length) {
				this.observeFinals(finals);
			}
			const headers = await getFeedHeaders(response, scoreboard);
			return { status: response.status, body, headers, final: false };
		}
		if (
			game?.gameId !== gameId ||
			(boxscore ? !game.awayTeam || !game.homeTeam : !Array.isArray(game.actions))
		) {
			throw new Error(`Invalid ${kind} feed for ${gameId}`);
		}
		const headers = await getFeedHeaders(response, game);
		const final = boxscore ? game.gameStatus === 3 : isFinalPlayByPlay(game);
		if (final) {
			this.observeFinals([gameId]);
			const now = Date.now();
			body = JSON.stringify(data);
			const gzipBody = await compressFeed(body);
			this.sql.exec("DELETE FROM gameFeeds WHERE expires <= ?", now);
			this.sql.exec(
				"INSERT OR REPLACE INTO gameFeeds (gameId, kind, body, headers, expires) VALUES (?, ?, ?, ?, ?)",
				gameId,
				kind,
				gzipBody,
				JSON.stringify(headers),
				now + FINAL_GAME_TTL_MS,
			);
		}
		return { status: response.status, body, headers, final };
	}

	async topExcitement(limit) {
		const season = await this.getSeason();
		const stored = this.ctx.storage.kv.get(`meta:${season}`);
		const meta = (stored?.ratingVersion ?? 1) === EXCITEMENT_VERSION ? stored : null;
		const now = Date.now();
		const eligibleCount = meta?.eligibleCount ?? 0;
		const { cachedCount } = this.sql.exec(
			`SELECT COUNT(*) AS cachedCount FROM games WHERE season = ? AND ratingVersion = ? AND expires > ?
			AND record IS NOT NULL`,
			season,
			EXCITEMENT_VERSION,
			now,
		).one();
		const rows = this.sql.exec(
			`SELECT record FROM games WHERE season = ? AND ratingVersion = ? AND expires > ?
			AND record IS NOT NULL
			ORDER BY excitement DESC, gameDate DESC, gameId LIMIT ?`,
			season,
			EXCITEMENT_VERSION,
			now,
			limit,
		);
		return {
			league: this.league.id,
			season,
			ratingVersion: EXCITEMENT_VERSION,
			updatedAt: meta?.updatedAt ?? null,
			complete: eligibleCount > 0 && cachedCount >= eligibleCount,
			cachedCount,
			eligibleCount,
			items: rows.toArray().map((row) => JSON.parse(row.record)),
		};
	}

	#saveRating(season, game, excitement) {
		// Scores outside the ranking (e.g. preseason) still belong in the shared rating cache.
		const record = isTopExcitementGame(game, this.league)
			? JSON.stringify(buildTopExcitementGameRecord(game, this.league, season, excitement))
			: null;
		this.sql.exec(
			`INSERT OR REPLACE INTO games (season, gameId, excitement, gameDate, expires, record, ratingVersion)
			VALUES (?, ?, ?, ?, ?, ?, ?)`,
			season,
			game.gameId,
			excitement,
			game.gameDateTimeUTC,
			Date.now() + TOP_EXCITEMENT_TTL_MS,
			record,
			EXCITEMENT_VERSION,
		);
	}

	async fetchExcitement(gameIds) {
		// Use the season already established by the schedule, even on a cache miss.
		const season = this.ctx.storage.kv.get("season") ?? null;
		const now = Date.now();
		const scores = {};
		const rows = this.sql.exec(
			`SELECT gameId, excitement FROM games WHERE season = ? AND ratingVersion = ? AND expires > ?
			AND gameId IN (SELECT value FROM json_each(?))`,
			season,
			EXCITEMENT_VERSION,
			now,
			JSON.stringify(gameIds),
		);
		for (const row of rows) {
			scores[row.gameId] = row.excitement;
		}

		const unrated = gameIds.filter((gameId) => !Object.hasOwn(scores, gameId));
		if (unrated.length) {
			await this.#rateRequestedGames(season, unrated, scores);
		}
		const missing = unrated.filter((gameId) => !Object.hasOwn(scores, gameId));
		return { league: this.league.id, season, ratingVersion: EXCITEMENT_VERSION, scores, missing };
	}

	async #rateRequestedGames(season, gameIds, scores) {
		const kv = this.ctx.storage.kv;
		const timing = kv.get("timing");
		const entry = timing && kv.get(`schedule:${timing.regionCode}`);
		const games = new Map();
		if (entry && entry.season === season) {
			const schedule = await readStoredSchedule(entry);
			const requested = new Set(gameIds);
			for (const date of schedule.leagueSchedule.gameDates) {
				for (const game of date.games ?? []) {
					if (requested.has(game.gameId)) {
						games.set(game.gameId, game);
					}
				}
			}
		}

		const rate = (gameId, data) => {
			if (data.game?.gameId === gameId && isFinalPlayByPlay(data.game)) {
				const score = computeGameExcitement(data, this.league.id);
				if (games.has(gameId)) {
					this.#saveRating(season, games.get(gameId), score);
				}
				scores[gameId] = score;
			}
		};
		const rows = this.sql.exec(
			`SELECT gameId, body FROM gameFeeds WHERE kind = 'playbyplay' AND expires > ?
			AND gameId IN (SELECT value FROM json_each(?))`,
			Date.now(),
			JSON.stringify(gameIds),
		);
		for (const { gameId, body } of rows) {
			try {
				const data = typeof body === "string" ? JSON.parse(body) : await decompressFeed(body).json();
				rate(gameId, data);
			} catch (error) {
				console.warn("[cached game rating failed]", this.league.id, gameId, error);
			}
			games.delete(gameId);
		}

		// Only a known final may wake the container. The scoreboard can be ahead of the schedule.
		const finals = [...games.values()].filter((game) =>
			game.gameStatus === 3 || timing.pending.includes(game.gameId)
		);
		for (let index = 0; index < finals.length; index += RATING_CONCURRENCY) {
			const batch = finals.slice(index, index + RATING_CONCURRENCY);
			await Promise.all(batch.map(async ({ gameId }) => {
				try {
					const feed = await this.getGameFeed("playbyplay", gameId);
					if (feed.final) {
						rate(gameId, JSON.parse(feed.body));
					}
				} catch (error) {
					console.warn("[game rating failed]", this.league.id, gameId, error);
				}
			}));
		}
	}

	#queueBackfill() {
		if (!this.processing) {
			this.ctx.waitUntil(this.#backfillExcitement());
		}
	}

	async #backfillExcitement() {
		const league = this.league;
		this.processing = true;
		try {
			const kv = this.ctx.storage.kv;
			const now = Date.now();
			const season = kv.get("season");
			const finals = kv.get("finals");
			const meta = kv.get(`meta:${season}`);
			// Ignore older nextCheck timestamps that included a delay after tip-off.
			if (meta?.ratingVersion === EXCITEMENT_VERSION && meta.finals === finals && meta.recheckAt > now) {
				return;
			}

			// Only a foreground request may refresh the schedule.
			const timing = kv.get("timing");
			if (!timing || timing.expires <= now) {
				return;
			}
			const entry = kv.get(`schedule:${timing.regionCode}`);
			if (!entry || entry.season !== season || entry.finals !== finals || entry.expires <= now) {
				return;
			}
			const schedule = await readStoredSchedule(entry);
			const eligible = getTopExcitementEligibleGames(schedule, league);
			let recheckAt = now + TOP_EXCITEMENT_TTL_MS;
			this.sql.exec("DELETE FROM games WHERE expires <= ?", now);
			const rows = this.sql.exec(
				"SELECT gameId, expires, excitement, record IS NOT NULL AS ranked FROM games WHERE season = ? AND ratingVersion = ?",
				season,
				EXCITEMENT_VERSION,
			);
			const cached = new Set();
			const unranked = new Map();
			for (const row of rows) {
				cached.add(row.gameId);
				if (!row.ranked) {
					unranked.set(row.gameId, row.excitement);
				}
				recheckAt = Math.min(recheckAt, row.expires);
			}
			// Complete the ranking metadata for scores calculated ahead of the final schedule.
			for (const game of eligible) {
				if (unranked.has(game.gameId)) {
					this.#saveRating(season, game, unranked.get(game.gameId));
				}
			}
			const batch = selectTopExcitementBatch(eligible, cached);
			for (const game of batch) {
				try {
					const feed = await this.getGameFeed("playbyplay", game.gameId, null, true);
					if (feed.status === 204) {
						break;
					}
					if (!feed.final) {
						console.warn("[excitement backfill] final play-by-play unavailable", game.gameId, feed.status);
						continue;
					}
					const excitement = computeGameExcitement(JSON.parse(feed.body), league.id);
					this.#saveRating(season, game, excitement);
					cached.add(game.gameId);
				} catch (error) {
					console.warn("[excitement backfill] game skipped", league.id, game.gameId, error);
				}
			}
			if (eligible.some((game) => !cached.has(game.gameId))) {
				recheckAt = Math.min(recheckAt, Date.now() + FINAL_RETRY_MS);
			}
			kv.put(`meta:${season}`, {
				ratingVersion: EXCITEMENT_VERSION,
				eligibleCount: eligible.length,
				finals,
				recheckAt,
				updatedAt: new Date().toISOString(),
			});
		} catch (error) {
			console.warn("[excitement backfill] batch skipped", league.id, error);
		} finally {
			this.processing = false;
		}
	}
}

function methodNotAllowed(origin) {
	return new Response("Method Not Allowed", {
		status: 405,
		headers: withCors(origin, { "content-type": "text/plain; charset=utf-8" }),
	});
}

async function handleFetchExcitement(req, origin, state) {
	let body;

	try {
		body = await req.json();
	} catch (_error) {
		return new Response("Invalid JSON body", {
			status: 400,
			headers: withCors(origin, { "content-type": "text/plain; charset=utf-8" }),
		});
	}

	if (!body || !Array.isArray(body.gameIds)) {
		return new Response("gameIds must be an array", {
			status: 400,
			headers: withCors(origin, { "content-type": "text/plain; charset=utf-8" }),
		});
	}

	const gameIds = Array.from(new Set(body.gameIds.filter((gameId) => typeof gameId === "string")));
	return respondWithCors(await state.fetchExcitement(gameIds), origin);
}

function getTeamTricodes(leagueId) {
	// NBA stats standings use TeamID but the frontend styles teams by tricode.
	return Object.fromEntries(Object.entries(teams[leagueId]).map(([code, team]) => [team.id, code]));
}

function getCell(row, headerIndex, name) {
	return row[headerIndex.get(name)];
}

function buildTeamStats(data, league, season) {
	const { parameters } = data;
	if (parameters && (
		parameters.LeagueID !== league.leagueId || parameters.Season !== season ||
		parameters.SeasonType !== "Regular Season" || parameters.PerMode !== "PerGame" ||
		parameters.MeasureType !== "Base" || parameters.Rank !== "N"
	)) {
		throw new Error("Unexpected league team stats filters");
	}
	const set = data.resultSets?.find((item) => item.name === "LeagueDashTeamStats");
	if (
		!Array.isArray(set?.headers) || !Array.isArray(set.rowSet) ||
		!set.headers.includes("TEAM_ID") || !set.headers.includes("GP") ||
		!TEAM_STATS.some((field) => set.headers.includes(field) && set.headers.includes(`${field}_RANK`))
	) {
		throw new Error("Invalid league team stats response");
	}
	const headerIndex = new Map(set.headers.map((name, index) => [name, index]));
	const teams = {};
	const rows = set.rowSet.filter((row) => getCell(row, headerIndex, "GP") !== 0);
	for (const row of rows) {
		const id = getCell(row, headerIndex, "TEAM_ID");
		const gp = getCell(row, headerIndex, "GP");
		if (!/^\d{10}$/.test(id) || teams[id] || !Number.isInteger(gp) || gp < 1) {
			throw new Error("Invalid team stats row");
		}
		const values = {};
		const ranks = {};
		for (const field of TEAM_STATS) {
			const value = getCell(row, headerIndex, field);
			const rank = getCell(row, headerIndex, `${field}_RANK`);
			values[field] = Number.isFinite(value) ? value : null;
			ranks[field] = Number.isInteger(rank) && rank > 0 && rank <= rows.length ? rank : null;
		}
		teams[id] = { gp, values, ranks };
	}
	return { league: league.id, season, seasonType: "Regular Season", teamCount: rows.length, teams };
}

function createStandingsTeam(row, headerIndex, teamTricode) {
	return {
		teamId: getCell(row, headerIndex, "TeamID"),
		teamTricode,
		teamCity: getCell(row, headerIndex, "TeamCity"),
		teamName: getCell(row, headerIndex, "TeamName"),
		wins: Number(getCell(row, headerIndex, "WINS")) || 0,
		losses: Number(getCell(row, headerIndex, "LOSSES")) || 0,
		winPct: Number(getCell(row, headerIndex, "WinPCT")) || 0,
		gb: Number(getCell(row, headerIndex, "ConferenceGamesBack")) || 0,
		playoffRank: Number(getCell(row, headerIndex, "PlayoffRank")) || 0,
		leagueRank: Number(getCell(row, headerIndex, "LeagueRank")) || 0,
		leagueGb: Number(getCell(row, headerIndex, "LeagueGamesBack")) || 0,
		divisionRank: Number(getCell(row, headerIndex, "DivisionRank")) || 0,
		divisionGb: Number(getCell(row, headerIndex, "DivisionGamesBack")) || 0,
		streak: getCell(row, headerIndex, "strCurrentStreak") || "—",
		home: getCell(row, headerIndex, "HOME") || "0-0",
		away: getCell(row, headerIndex, "ROAD") || "0-0",
		neutral: getCell(row, headerIndex, "NEUTRAL") || "0-0",
		conf: getCell(row, headerIndex, "ConferenceRecord") || "0-0",
		div: getCell(row, headerIndex, "DivisionRecord") || "0-0",
		division: getCell(row, headerIndex, "Division") || "",
		diff: Number(getCell(row, headerIndex, "DiffTotalPoints")) || 0,
		isDivisionLeader: getCell(row, headerIndex, "DivisionRank") === 1,
	};
}

function getStandingsRows(standingsJson) {
	const resultSet = standingsJson?.resultSets?.find((set) => set?.name === "Standings");
	const headers = resultSet?.headers ?? [];
	const rows = resultSet?.rowSet ?? [];

	if (!Array.isArray(headers) || !Array.isArray(rows) || rows.length === 0) {
		throw new Error("Official standings response is missing standings rows");
	}

	return { rows, headerIndex: new Map(headers.map((header, index) => [header, index])) };
}

function buildStandingsFromOfficialData(standingsJson, season, teamTricodeById) {
	const { rows, headerIndex } = getStandingsRows(standingsJson);
	const east = [];
	const west = [];

	for (const row of rows) {
		const teamId = getCell(row, headerIndex, "TeamID");
		const teamTricode = teamTricodeById[teamId];
		const conference = getCell(row, headerIndex, "Conference");
		const target = conference === "East" ? east : conference === "West" ? west : null;

		if (!teamTricode || !target) {
			throw new Error(`Official standings response contains unknown team or conference: ${teamId}`);
		}

		target.push(createStandingsTeam(row, headerIndex, teamTricode));
	}

	return {
		season,
		updatedAt: new Date().toISOString(),
		east,
		west,
	};
}

function buildDivisionsFromOfficialData(standingsJson, teamTricodeById) {
	const { rows, headerIndex } = getStandingsRows(standingsJson);
	const divisions = {};

	for (const row of rows) {
		const teamId = getCell(row, headerIndex, "TeamID");
		const teamTricode = teamTricodeById[teamId];
		const division = getCell(row, headerIndex, "Division");

		if (!teamTricode || !division) {
			throw new Error(`Official division standings response contains unknown team or division: ${teamId}`);
		}

		if (!divisions[division]) {
			divisions[division] = [];
		}

		divisions[division].push(createStandingsTeam(row, headerIndex, teamTricode));
	}

	return divisions;
}

// === Server ===
async function routeRequest(req) {
	const url = new URL(req.url);
	const PATH = url.pathname;
	const origin = req.headers.get("origin") || "";
	const league = getLeague(url);
	const replay = /^\/(roster|players|uniforms)\/(.*)$/.exec(PATH);

	if (!ALLOWED_ORIGINS.has(origin)) {
		if (replay) {
			return replayError(origin, 403, "Forbidden");
		}
		return new Response("Forbidden", {
			status: 403,
			headers: withCors(origin, { "content-type": "text/plain; charset=utf-8" }),
		});
	}

	// CORS preflight
	if (req.method === "OPTIONS") {
		return new Response(null, { status: 204, headers: withCors(origin) });
	}

	if (replay) {
		return respondWithReplay(req, url, origin, league, replay[1], replay[2]);
	}

	if (!league) {
		return new Response("Invalid league", {
			status: 400,
			headers: withCors(origin, { "content-type": "text/plain; charset=utf-8" }),
		});
	}

	if (PATH === "/health") {
		return req.method === "GET" ? respondWithCors({ ok: true }, origin) : methodNotAllowed(origin);
	}

	try {
		if (PATH === "/istbracket" && league.id !== "nba") {
			return new Response("Bracket not available for league", {
				status: 400,
				headers: withCors(origin, { "content-type": "text/plain; charset=utf-8" }),
			});
		}
		const state = env.LEAGUES.getByName(league.id);
		if (PATH === "/schedule") {
			const entry = await state.getSchedule(getBroadcastRegionCode(url), req.headers.get("If-None-Match"));
			return await respondWithSnapshot(req, origin, entry);
		}

		if (PATH === "/odds") {
			if (req.method !== "GET") {
				return methodNotAllowed(origin);
			}
			if (league.id !== "nba") {
				return new Response("Odds not available for league", {
					status: 400,
					headers: withCors(origin, { "content-type": "text/plain; charset=utf-8" }),
				});
			}

			const { payload, expires } = await state.getOdds();
			const remaining = Math.max(0, Math.floor((expires - Date.now()) / 1000));
			const response = respondWithCors(payload, origin);
			response.headers.set("Cache-Control", `public, max-age=${remaining}, must-revalidate`);
			return response;
		}

		if (PATH === "/top-excitement") {
			if (req.method !== "GET") {
				return methodNotAllowed(origin);
			}

			return respondWithCors(await state.topExcitement(getTopExcitementLimit(url)), origin);
		}

		if (PATH === "/backfill-excitement") {
			if (req.method !== "POST") {
				return methodNotAllowed(origin);
			}

			// Older app versions still POST after loading the schedule.
			return respondWithCors({
				league: league.id,
				ratingVersion: EXCITEMENT_VERSION,
				processingQueued: false,
			}, origin);
		}

		if (PATH === "/fetch-excitement") {
			if (req.method !== "POST") {
				return methodNotAllowed(origin);
			}

			return await handleFetchExcitement(req, origin, state);
		}

		if (PATH === "/teamstats") {
			if (req.method !== "GET") {
				return methodNotAllowed(origin);
			}
			return await respondWithSnapshot(req, origin, await state.getTeamStats());
		}

		if (PATH === "/standings") {
			return await respondWithSnapshot(req, origin, await state.getStandings());
		}

		if (PATH === "/playoffbracket" || PATH === "/istbracket") {
			return await respondWithSnapshot(req, origin, await state.getBracket(PATH.slice(1)));
		}

		if (PATH === "/scoreboard") {
			return await respondWithGameFeed(req, origin, state, "scoreboard");
		}

		if (PATH.startsWith("/boxscore/") || PATH.startsWith("/playbyplay/")) {
			const separator = PATH.indexOf("/", 1);
			const kind = PATH.slice(1, separator);
			const gameId = PATH.slice(separator + 1);
			if (!/^\d{10}$/.test(gameId)) {
				return new Response("Invalid gameId", {
					status: 400,
					headers: withCors(origin, {
						"content-type": "text/plain; charset=utf-8",
					}),
				});
			}

			return await respondWithGameFeed(req, origin, state, kind, gameId);
		}

		return new Response("Not Found", {
			status: 404,
			headers: withCors(origin, { "content-type": "text/plain; charset=utf-8" }),
		});
	} catch (err) {
		console.error("[error]", err);
		return new Response("Feed unavailable", {
			status: 502,
			headers: withCors(origin, { "content-type": "text/plain; charset=utf-8" }),
		});
	}
}

export default { fetch: routeRequest };
