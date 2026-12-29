import { DurableObject, env } from "cloudflare:workers";
import { computeGameExcitement } from "../js/excitement.js";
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
	"Access-Control-Allow-Headers": "Content-Type",
	"Vary": "Origin",
};

const TOP_EXCITEMENT_TTL_MS = 365 * 24 * 60 * 60 * 1000;
const TOP_EXCITEMENT_BATCH_SIZE = 8;
const TOP_EXCITEMENT_MAX_ITEMS = 10;
const TOP_EXCITEMENT_MIN_AGE_MS = 6 * 60 * 60 * 1000;
const TOP_EXCITEMENT_RECENT_WINDOW_MS = 48 * 60 * 60 * 1000;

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

function getSeasonContext(scheduleJson) {
	const dates = scheduleJson?.leagueSchedule?.gameDates ?? [];

	const hasGames = dates.some((date) => {
		return (date.games ?? []).some((game) => {
			const gameDate = new Date(game?.gameDateTimeUTC);
			return typeof game?.gameId === "string" &&
				game.gameId.length > 0 &&
				!Number.isNaN(gameDate.getTime());
		});
	});
	return { candidateSeason: getScheduleSeason(scheduleJson), hasGames };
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
			this.ready = this.#start().catch((error) => {
				this.ready = null;
				throw error;
			});
		}
		await this.ready;
		return this.ctx.container.getTcpPort(8080).fetch(request);
	}
}

function fetchUpstreamResponse(url) {
	return env.FEEDS.getByName("feeds").fetch("http://container/feed", {
		headers: { "X-Feed-Url": url },
	});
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

function respondWithCors(data, origin, cacheMaxAge = 0) {
	const headers = withCors(origin, {
		"content-type": "application/json; charset=utf-8",
	});
	if (cacheMaxAge > 0) {
		headers["Cache-Control"] = `public, max-age=${cacheMaxAge}, stale-while-revalidate=300`;
	}
	return new Response(JSON.stringify(data), { status: 200, headers });
}

async function proxyWithCors(url, origin) {
	const res = await fetchUpstreamResponse(url);
	if (!res.ok) {
		await res.body?.cancel();
		return new Response("Feed unavailable", { status: res.status, headers: withCors(origin) });
	}
	const headers = new Headers(withCors(origin, { "content-type": "application/json; charset=utf-8" }));
	for (const name of ["cache-control", "last-modified", "etag"]) {
		if (res.headers.has(name)) {
			headers.set(name, res.headers.get(name));
		}
	}
	return new Response(res.body, { status: res.status, headers });
}

async function fetchOptionalUpstream(url, league) {
	try {
		return await fetchUpstream(url);
	} catch (error) {
		console.warn("[optional upstream unavailable]", league.id, url, error);
		return null;
	}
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

function respondWithOptionalBracket(data, seriesKey, season, origin) {
	const series = data?.bracket?.[seriesKey];
	const available = Array.isArray(series) && series.length > 0;

	if (!available) {
		return respondWithCors(
			{
				season,
				available: false,
				bracket: null,
			},
			origin,
			60,
		);
	}

	return respondWithCors(
		{
			...data,
			season,
			available: true,
		},
		origin,
		60,
	);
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

function isTopExcitementGame(game, league, now = new Date()) {
	if (game?.gameStatus !== 3 || typeof game?.gameId !== "string") {
		return false;
	}

	if (!league.topExcitementPrefixes.has(game.gameId.slice(0, 3))) {
		return false;
	}

	const gameDate = new Date(game.gameDateTimeUTC);

	return !Number.isNaN(gameDate.getTime()) &&
		now.getTime() - gameDate.getTime() >= TOP_EXCITEMENT_MIN_AGE_MS;
}

function getTopExcitementEligibleGames(scheduleJson, league, now = new Date()) {
	const dates = scheduleJson?.leagueSchedule?.gameDates ?? [];

	return dates
		.flatMap((date) => date.games ?? [])
		.filter((game) => isTopExcitementGame(game, league, now))
		.sort((a, b) => new Date(b.gameDateTimeUTC) - new Date(a.gameDateTimeUTC));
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

// One object per league serializes season changes and coordinates the shared backfill.
export class LeagueState extends DurableObject {
	constructor(ctx, env) {
		super(ctx, env);
		this.league = LEAGUES[ctx.id.name];
		this.sql = ctx.storage.sql;
		this.sql.exec(`CREATE TABLE IF NOT EXISTS games (
			season TEXT, gameId TEXT, excitement INTEGER, gameDate TEXT, expires INTEGER, record TEXT,
			PRIMARY KEY (season, gameId)
		)`);
		this.sql.exec("CREATE INDEX IF NOT EXISTS expiry ON games(expires)");
		this.pendingSchedule = null;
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

	#loadSchedule() {
		this.pendingSchedule ??= fetchUpstream(getScheduleUrl(this.league))
			.then((schedule) => ({ schedule, season: this.updateSeason(getSeasonContext(schedule)) }))
			.finally(() => {
				this.pendingSchedule = null;
			});
		return this.pendingSchedule;
	}

	async getSeason() {
		return this.ctx.storage.kv.get("season") ?? (await this.#loadSchedule()).season;
	}

	async topExcitement(limit) {
		const season = await this.getSeason();
		const meta = this.ctx.storage.kv.get(`meta:${season}`);
		const now = Date.now();
		const eligibleCount = meta?.eligibleCount ?? 0;
		const { cachedCount } = this.sql.exec(
			"SELECT COUNT(*) AS cachedCount FROM games WHERE season = ? AND expires > ?",
			season,
			now,
		).one();
		const rows = this.sql.exec(
			`SELECT record FROM games WHERE season = ? AND expires > ?
			ORDER BY excitement DESC, gameDate DESC, gameId LIMIT ?`,
			season,
			now,
			limit,
		);
		return {
			league: this.league.id,
			season,
			updatedAt: meta?.updatedAt ?? null,
			complete: eligibleCount > 0 && cachedCount >= eligibleCount,
			cachedCount,
			eligibleCount,
			items: rows.toArray().map((row) => JSON.parse(row.record)),
		};
	}

	async fetchExcitement(gameIds) {
		const season = await this.getSeason();
		const scores = {};
		const missing = [];
		const rows = this.sql.exec(
			`SELECT gameId, excitement FROM games WHERE season = ? AND expires > ?
			AND gameId IN (SELECT value FROM json_each(?))`,
			season,
			Date.now(),
			JSON.stringify(gameIds),
		);
		for (const row of rows) {
			scores[row.gameId] = row.excitement;
		}
		for (const gameId of gameIds) {
			if (!Object.hasOwn(scores, gameId)) {
				missing.push(gameId);
			}
		}
		return { league: this.league.id, season, scores, missing };
	}

	async backfillExcitement() {
		const league = this.league;
		const { schedule, season } = await this.#loadSchedule();
		const eligible = season === getScheduleSeason(schedule) ? getTopExcitementEligibleGames(schedule, league) : [];
		this.sql.exec("DELETE FROM games WHERE expires <= ?", Date.now());
		const rows = this.sql.exec("SELECT gameId FROM games WHERE season = ?", season);
		const cached = new Set(rows.toArray().map((row) => row.gameId));
		const batch = selectTopExcitementBatch(eligible, cached);
		const complete = !batch.length;
		const processingQueued = !complete && !this.processing;
		if (processingQueued) {
			this.processing = true;
			this.ctx.waitUntil(this.#processBatch(season, batch, eligible.length));
		}
		return {
			league: league.id,
			season,
			complete,
			processingQueued,
			cachedCount: cached.size,
			eligibleCount: eligible.length,
		};
	}

	async #processBatch(season, batch, eligibleCount) {
		const league = this.league;
		try {
			for (const game of batch) {
				try {
					const data = await fetchUpstream(`${league.playByPlayBaseUrl}${game.gameId}.json`);
					const excitement = computeGameExcitement(data, league.id);
					const record = buildTopExcitementGameRecord(game, league, season, excitement);
					this.sql.exec(
						"INSERT OR REPLACE INTO games (season, gameId, excitement, gameDate, expires, record) VALUES (?, ?, ?, ?, ?, ?)",
						season,
						game.gameId,
						excitement,
						game.gameDateTimeUTC,
						Date.now() + TOP_EXCITEMENT_TTL_MS,
						JSON.stringify(record),
					);
				} catch (error) {
					console.warn("[excitement backfill] game skipped", league.id, game.gameId, error);
				}
			}
			this.ctx.storage.kv.put(`meta:${season}`, { eligibleCount, updatedAt: new Date().toISOString() });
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

function buildStandingsFromOfficialData(standingsJson, season, teamTricodeById) {
	const resultSet = standingsJson?.resultSets?.find((set) => set?.name === "Standings");
	const headers = resultSet?.headers ?? [];
	const rows = resultSet?.rowSet ?? [];

	if (!Array.isArray(headers) || !Array.isArray(rows) || rows.length === 0) {
		throw new Error("Official standings response is missing standings rows");
	}

	const headerIndex = new Map(headers.map((header, index) => [header, index]));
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
	const resultSet = standingsJson?.resultSets?.find((set) => set?.name === "Standings");
	const headers = resultSet?.headers ?? [];
	const rows = resultSet?.rowSet ?? [];

	if (!Array.isArray(headers) || !Array.isArray(rows) || rows.length === 0) {
		throw new Error("Official division standings response is missing standings rows");
	}

	const headerIndex = new Map(headers.map((header, index) => [header, index]));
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

	if (!ALLOWED_ORIGINS.has(origin)) {
		return new Response("Forbidden", {
			status: 403,
			headers: withCors(origin, { "content-type": "text/plain; charset=utf-8" }),
		});
	}

	// CORS preflight
	if (req.method === "OPTIONS") {
		return new Response(null, { status: 204, headers: withCors(origin) });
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
		// --- /schedule: fetch fresh ---
		if (PATH === "/schedule") {
			const response = await proxyWithCors(getScheduleUrl(league, getBroadcastRegionCode(url)), origin);
			if (response.ok) {
				try {
					const schedule = await response.clone().json();
					await state.updateSeason(getSeasonContext(schedule));
				} catch (error) {
					console.warn("[season update failed]", league.id, error);
				}
			}
			return response;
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

			const data = await fetchUpstream(NBA_ODDS_URL);
			const response = respondWithCors(buildOddsPayload(data), origin);
			response.headers.set("Cache-Control", "public, max-age=60");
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

			return respondWithCors(await state.backfillExcitement(), origin);
		}

		if (PATH === "/fetch-excitement") {
			if (req.method !== "POST") {
				return methodNotAllowed(origin);
			}

			return await handleFetchExcitement(req, origin, state);
		}

		// --- /standings: fetch fresh ---
		if (PATH === "/standings") {
			const teamTricodeById = getTeamTricodes(league.id);
			const seasonString = await state.getSeason();
			const standingsUrl = getOfficialStandingsUrl(seasonString, league);
			const data = await fetchUpstream(standingsUrl);
			const payload = buildStandingsFromOfficialData(data, seasonString, teamTricodeById);
			if (league.id === "nba") {
				const divisionsUrl = getOfficialStandingsUrl(seasonString, league, "div");
				const divisionsData = await fetchUpstream(divisionsUrl);
				payload.divisions = buildDivisionsFromOfficialData(divisionsData, teamTricodeById);
			}
			console.log("[/standings] official season", league.id, payload.season);
			return respondWithCors(payload, origin, 60);
		}

		// --- /playoffbracket: use active season ---
		if (PATH === "/playoffbracket") {
			const seasonString = await state.getSeason();
			const year = getSeasonStartYear(seasonString);
			const playoffUrl = `${league.scheduleBaseUrl}/brackets/${year}/PlayoffBracket.json`;
			const data = await fetchOptionalUpstream(playoffUrl, league);
			return respondWithOptionalBracket(data, "playoffBracketSeries", seasonString, origin);
		}

		// --- /istbracket: use active season ---
		if (PATH === "/istbracket") {
			const seasonString = await state.getSeason();
			const year = getSeasonStartYear(seasonString);
			const istBracketUrl = `https://cdn.nba.com/static/json/staticData/brackets/${year}/ISTBracket.json`;
			const data = await fetchOptionalUpstream(istBracketUrl, league);
			return respondWithOptionalBracket(data, "istBracketSeries", seasonString, origin);
		}

		// --- /scoreboard: no cache, always live ---
		if (PATH === "/scoreboard") {
			return await proxyWithCors(league.scoreboardUrl, origin);
		}

		// --- /boxscore/:gameId: no cache, always live ---
		if (PATH.startsWith("/boxscore/")) {
			const gameId = PATH.slice("/boxscore/".length);

			// Basic validation so invalid IDs do not reach the upstream feed.
			if (!/^\d{10}$/.test(gameId)) {
				return new Response("Invalid gameId", {
					status: 400,
					headers: withCors(origin, {
						"content-type": "text/plain; charset=utf-8",
					}),
				});
			}

			const boxscoreUrl = `${league.boxscoreBaseUrl}${gameId}.json`;
			return await proxyWithCors(boxscoreUrl, origin);
		}

		// --- /playbyplay/:gameId: no cache, always live ---
		if (PATH.startsWith("/playbyplay/")) {
			const gameId = PATH.slice("/playbyplay/".length);

			// Basic validation so invalid IDs do not reach the upstream feed.
			if (!/^\d{10}$/.test(gameId)) {
				return new Response("Invalid gameId", {
					status: 400,
					headers: withCors(origin, {
						"content-type": "text/plain; charset=utf-8",
					}),
				});
			}

			const playbyplayUrl = `${league.playByPlayBaseUrl}${gameId}.json`;
			return await proxyWithCors(playbyplayUrl, origin);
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
