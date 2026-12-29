import { EXCITEMENT_VERSION } from "./excitement.js";

export const API_BASE_URL = "https://nba-spielplan.tehes.workers.dev";
export const MODE_STORAGE_KEY = "nba-spielplan_mode";
export const LEAGUE_STORAGE_KEY = "nba-spielplan_league";
export const SCHEDULE_CACHE_VERSION = "4";
export const STANDINGS_CACHE_VERSION = "4";
export const LIVE_REFRESH_INTERVAL_MS = 10_000;
const GAME_MAX_DURATION_MS = 195 * 60_000;
export const MODES = {
	de: {
		language: "de",
		broadcastRegion: "de",
	},
	"en-us": {
		language: "en",
		broadcastRegion: "us",
	},
	en: {
		language: "en",
		broadcastRegion: "none",
	},
};
export const SUPPORTED_MODES = new Set(Object.keys(MODES));
export const LEAGUES = {
	nba: {
		id: "nba",
		label: "NBA",
		storagePrefix: "nba",
		logoPath: "img/NBA",
		colorPrefix: "",
		regularSeasonPrefix: "002",
		postseasonPrefixes: ["004", "005"],
		regularSeasonGamesPerTeam: 82,
		recapHost: "nba.com",
		supportsIstBracket: true,
		supportsPlayoffBracket: true,
	},
	wnba: {
		id: "wnba",
		label: "WNBA",
		storagePrefix: "wnba",
		logoPath: "img/WNBA",
		colorPrefix: "wnba-",
		regularSeasonPrefix: "102",
		postseasonPrefixes: ["104"],
		regularSeasonGamesPerTeam: 44,
		recapHost: "wnba.com",
		supportsIstBracket: false,
		supportsPlayoffBracket: true,
	},
};
export const SUPPORTED_LEAGUES = new Set(Object.keys(LEAGUES));
export const LOCALES = {
	de: "de-DE",
	en: "en-US",
};
export const MANIFEST_BY_LANGUAGE = {
	de: "manifest.json",
	en: "manifest-en.json",
};
export const BUCKETS_URL = "https://tehes.github.io/buckets/";
export const messages = {
	de: {
		appName: "NBA-Spielplan",
		shareGame: "Teilen",
		addToCalendar: "Zum Kalender hinzufügen",
		calendarDescription: "{league} · Geplante Dauer ca. 3 Stunden.",
		backToSchedule: "Spielplan",
		gameNotFound: "Diese Partie ist im aktuellen Spielplan nicht verfügbar.",
		gameLoadFailed: "Die Spieldaten konnten nicht geladen werden.",
		retry: "Erneut versuchen",
		beforeTipoff: "Vor Tip-off",
		statsAfterTipoff: "Statistiken sind nach Spielbeginn verfügbar.",
		noBoxscore: "Keine Boxscore-Daten verfügbar.",
		postponed: "Verschoben",
		documentTitle: "NBA- und WNBA-Spielplan – schnell, werbefrei, offlinefähig",
		metaDescription:
			"Alle NBA- und WNBA-Spiele automatisch in deiner Zeitzone – mit Live-Scores und Prime-Time-Filter. Schnell, werbefrei, offline nutzbar. Einfach zum Homescreen hinzufügen und wie eine App starten.",
		ogTitle: "NBA- und WNBA-Spielplan in deiner Zeitzone – schnell, werbefrei, offline nutzbar",
		ogDescription:
			"Alle NBA- und WNBA-Spiele automatisch in deiner Zeitzone – schnell, werbefrei und auch offline nutzbar. Einfach zum Homescreen hinzufügen und wie eine App starten.",
		seasonProgress: "Saisonfortschritt",
		requestWarning: "Einige Daten konnten nicht aktualisiert werden. Bitte versuche es später erneut.",
		todayHeadline: "Heute",
		yesterdayHeadline: "Gestern",
		tomorrowHeadline: "Morgen",
		previousDay: "Vorheriger Tag",
		nextDay: "Nächster Tag",
		showScores: "Ergebnisse anzeigen",
		showRating: "Spielbewertung anzeigen",
		info: "Info",
		away: "Gast",
		home: "Heim",
		standingsJump: "Zur Tabelle",
		moreGames: "weitere Spiele",
		topExcitementGames: "Top 10 spannendste Spiele",
		noMoreScheduledGames: "Keine weiteren Spiele geplant.",
		allTeams: "Alle Teams",
		allBroadcasters: "Alle Anbieter",
		hidePastGames: "vergangene Spiele ausblenden",
		primetimeOnly: "Nur Prime-Time-Spiele",
		standingsTeam: "Name",
		standingsHome: "Home",
		standingsAway: "Away",
		overallStandings: "Gesamttabelle",
		showConferenceStandings: "Konferenz-Tabellen anzeigen",
		showDivisionStandings: "Division-Tabellen anzeigen",
		backToTop: "Zurück nach oben",
		overview: "Übersicht",
		boxscore: "Boxscore",
		rosters: "Roster",
		rosterStats: "{phase} {season} · pro Spiel",
		noRoster: "Kein Roster verfügbar.",
		noPlayerStats: "Keine Saisonstatistiken verfügbar.",
		playByPlay: "Play by Play",
		excitement: "Spannung",
		quarterByQuarter: "Viertelverlauf",
		teamComparison: "Team-Vergleich",
		previousMatchups: "Letzte Duelle",
		estimatedWinChances: "Geschätzte Siegchancen",
		twoPoints: "2 Punkte",
		threePoints: "3 Punkte",
		freeThrows: "Freiwürfe",
		rebounds: "Rebounds",
		assists: "Assists",
		steals: "Steals",
		blocks: "Blocks",
		turnovers: "Turnover",
		fouls: "Fouls",
		showMadeShotsOnly: "Zeige nur getroffene Würfe",
		noPlayByPlay: "Keine Play-by-Play-Daten verfügbar.",
		starters: "Starter",
		bench: "Bank",
		onCourt: "Auf dem Platz",
		notScheduled: "Noch offen",
		timePlaceholder: "HH:MM",
		loading: "Lädt…",
		final: "Beendet",
		noGamesToday: "Heute keine Spiele.",
		noGamesSelectedDay: "An diesem Tag finden keine Spiele statt.",
		emptyStateLead:
			"Spiel selbst eins: Buckets ist ein Trumpf-Kartenspiel mit Basketball-Stars. Du vergleichst NBA- und WNBA-Spielerkarten, wählst die stärkste Statistik und spielst vier Viertel gegen die CPU.",
		emptyStateCta: "Spiel selbst",
		liveSoon: "in Kürze",
		halftime: "Halbzeit",
		timeout: "Auszeit {team}",
		endQuarter: "Ende Q{period}",
		endOvertime: "Ende {label}",
		loadingPlays: "Lade Spielaktionen…",
		animatedReplay: "Animated Replay",
		recapShort: "Recap",
		team: "Team",
		total: "Gesamt",
		jumpToToday: "zu den heutigen Spielen",
		jumpToSelectedDay: "zum gewählten Tag",
		scheduledTime: "{time} Uhr",
		ratingLabel: "Bewertung: {rating}/10 · {verdict}",
		verdictInstantClassic: "Instant Classic",
		verdictMustWatch: "Pflichtprogramm",
		verdictVeryWatchable: "sehr sehenswert",
		verdictWatchable: "sehenswert",
		verdictSolid: "solide",
		verdictLopsided: "eher einseitig",
		verdictHighlightsOnly: "Highlights reichen",
		verdictSkip: "skippen",
	},
	en: {
		appName: "NBA Schedule",
		shareGame: "Share",
		addToCalendar: "Add to calendar",
		calendarDescription: "{league} · Estimated duration: 3 hours.",
		backToSchedule: "Schedule",
		gameNotFound: "This game is not available in the current schedule.",
		gameLoadFailed: "Game data could not be loaded.",
		retry: "Try again",
		beforeTipoff: "Before tip-off",
		statsAfterTipoff: "Stats will be available after tip-off.",
		noBoxscore: "No boxscore data available.",
		postponed: "Postponed",
		documentTitle: "NBA and WNBA Schedule – fast, ad-free, offline-ready",
		metaDescription:
			"All NBA and WNBA games automatically in your time zone with live scores and a prime-time filter. Fast, ad-free, offline-ready. Add it to your home screen and launch it like an app.",
		ogTitle: "NBA and WNBA schedule in your time zone – fast, ad-free, offline-ready",
		ogDescription:
			"All NBA and WNBA games automatically in your time zone with live scores and a prime-time filter. Fast, ad-free, and available offline. Add it to your home screen and launch it like an app.",
		seasonProgress: "Season Progress",
		requestWarning: "Some data could not be updated. Please try again later.",
		todayHeadline: "Today",
		yesterdayHeadline: "Yesterday",
		tomorrowHeadline: "Tomorrow",
		previousDay: "Previous day",
		nextDay: "Next day",
		showScores: "Show scores",
		showRating: "Show game rating",
		info: "Info",
		away: "Away",
		home: "Home",
		standingsJump: "Jump to standings",
		moreGames: "More games",
		topExcitementGames: "Top 10 most exciting games",
		noMoreScheduledGames: "No more games scheduled.",
		allTeams: "All teams",
		allBroadcasters: "All broadcasters",
		hidePastGames: "Hide past games",
		primetimeOnly: "Prime-time games only",
		standingsTeam: "Team",
		standingsHome: "Home",
		standingsAway: "Away",
		overallStandings: "Overall standings",
		showConferenceStandings: "Show conference standings",
		showDivisionStandings: "Show division standings",
		backToTop: "Back to top",
		overview: "Overview",
		boxscore: "Boxscore",
		rosters: "Rosters",
		rosterStats: "{phase} {season} · per game",
		noRoster: "Roster unavailable.",
		noPlayerStats: "Season stats unavailable.",
		playByPlay: "Play by Play",
		excitement: "Excitement",
		quarterByQuarter: "Quarter by quarter",
		teamComparison: "Team comparison",
		previousMatchups: "Previous matchups",
		estimatedWinChances: "Estimated win probabilities",
		twoPoints: "2 Points",
		threePoints: "3 Points",
		freeThrows: "Free throws",
		rebounds: "Rebounds",
		assists: "Assists",
		steals: "Steals",
		blocks: "Blocks",
		turnovers: "Turnovers",
		fouls: "Fouls",
		showMadeShotsOnly: "Show made shots only",
		noPlayByPlay: "No play-by-play data available.",
		starters: "Starters",
		bench: "Bench",
		onCourt: "On court",
		notScheduled: "TBD",
		timePlaceholder: "HH:MM",
		loading: "Loading…",
		final: "Final",
		noGamesToday: "No games today.",
		noGamesSelectedDay: "No games on this day.",
		emptyStateLead:
			"Play one yourself: Buckets is a Top Trumps-style card game with basketball stars. Compare NBA and WNBA player cards, pick the strongest stat, and play four quarters against the CPU.",
		emptyStateCta: "Play yourself",
		liveSoon: "Soon",
		halftime: "Halftime",
		timeout: "Timeout {team}",
		endQuarter: "End Q{period}",
		endOvertime: "End {label}",
		loadingPlays: "Loading play-by-play…",
		animatedReplay: "Animated Replay",
		recapShort: "Recap",
		team: "Team",
		total: "Total",
		jumpToToday: "jump to today's games",
		jumpToSelectedDay: "jump to selected day",
		scheduledTime: "{time}",
		ratingLabel: "Rating: {rating}/10 · {verdict}",
		verdictInstantClassic: "Instant Classic",
		verdictMustWatch: "must-watch",
		verdictVeryWatchable: "very watchable",
		verdictWatchable: "worth watching",
		verdictSolid: "solid",
		verdictLopsided: "rather one-sided",
		verdictHighlightsOnly: "highlights are enough",
		verdictSkip: "skip it",
	},
};

export function getApiUrl(path, leagueId, params = {}) {
	const url = new URL(path, API_BASE_URL);
	// Preserve the existing offline keys, including the explicit league on NBA odds.
	if (leagueId !== "nba" || path === "/odds") {
		url.searchParams.set("league", leagueId);
	}
	for (const [name, value] of Object.entries(params)) {
		if (value !== null && value !== undefined) {
			url.searchParams.set(name, value);
		}
	}
	return url.href;
}

export function getScheduleUrl(leagueId, region) {
	return getApiUrl("/schedule", leagueId, { region, scheduleVersion: SCHEDULE_CACHE_VERSION });
}

export function getScheduleData(data) {
	const dates = data?.leagueSchedule?.gameDates;
	if (!Array.isArray(dates)) {
		throw new Error("Invalid schedule response");
	}
	const games = dates.flatMap((date) => date.games ?? []);
	const season = data.leagueSchedule.seasonYear || data.meta?.seasonYear;
	const hasDatedGame = games.some((item) =>
		typeof item?.gameId === "string" && item.gameId.length > 0 && Number.isFinite(Date.parse(item.gameDateTimeUTC))
	);
	if (!/^\d{4}/.test(season) || !hasDatedGame) {
		throw new Error("Schedule data not available");
	}
	return { season: String(season), games };
}

export async function fetchApi(url, options = {}) {
	const response = await fetch(url, { cache: "no-store", ...options });
	if (!response.ok) {
		throw new Error(`${url}: HTTP ${response.status}`);
	}
	return response.json();
}

function isRating(score) {
	return Number.isInteger(score) && score >= 0 && score <= 100;
}

export function createRatingCache(leagueId, season) {
	const key = `nba-spielplan_ratings_${leagueId}`;
	const version = EXCITEMENT_VERSION;

	function write(scores) {
		try {
			localStorage.setItem(key, JSON.stringify({ version, season, scores }));
		} catch (error) {
			console.warn("Game ratings could not be saved:", error);
		}
	}

	function read() {
		try {
			const stored = JSON.parse(localStorage.getItem(key));
			if (stored?.version === version && stored.season === season) {
				return stored.scores && typeof stored.scores === "object" && !Array.isArray(stored.scores)
					? stored.scores
					: {};
			}
			// An older tab or a different region's offline schedule must not roll back the cache.
			if (stored?.version > version || stored?.season > season) {
				return null;
			}
			if (stored) {
				write({});
			}
		} catch (error) {
			console.warn("Game ratings could not be loaded:", error);
		}
		return {};
	}

	const scores = read() ?? {};
	return {
		leagueId,
		season,
		matches(data) {
			// The original Worker returns unversioned scores computed with version 1.
			return data.league === leagueId && data.season === season && (data.ratingVersion ?? 1) === version;
		},
		get(gameId) {
			const score = scores[gameId];
			return isRating(score) ? score : undefined;
		},
		save(entries) {
			const changes = {};
			for (const [gameId, score] of entries) {
				if (isRating(score) && scores[gameId] !== score) {
					changes[gameId] = score;
				}
			}
			if (!Object.keys(changes).length) {
				return;
			}
			// Merge ratings saved by the other page since this schedule was opened.
			const stored = read();
			Object.assign(scores, stored, changes);
			if (stored) {
				write(scores);
			}
		},
	};
}

export async function fetchRatings(cache, gameIds) {
	const data = await fetchApi(getApiUrl("/fetch-excitement", cache.leagueId), {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ gameIds }),
	});
	if (cache.matches(data)) {
		cache.save(gameIds.map((id) => [id, data.scores?.[id]]));
		return data.missing;
	}
	return [];
}

export function isFinalPlayByPlay(data) {
	const last = data?.game?.actions?.at(-1);
	return last?.actionType === "game" && last.subType === "end";
}

export function getGameState(game, { live, boxscore, now = Date.now(), fromCache = false } = {}) {
	// A confirmed result wins even if another feed still reports a live game.
	const sources = [live, boxscore, game];
	const current = sources.find((source) => source?.gameStatus === 3) ??
		sources.find((source) => source?.gameStatus === 2) ?? live ?? game;
	const isFinal = current.gameStatus === 3;
	const isPostponed = !isFinal &&
		sources.some((source) => source?.postponedStatus === "Y" || source?.gameStatusText?.toUpperCase() === "PPD");
	const start = getGameLocalDate(game)?.getTime();
	const inWindow = now >= start && now < start + GAME_MAX_DURATION_MS;
	const isLive = !isFinal && !isPostponed && !fromCache && (current.gameStatus === 2 || inWindow);
	const beforeTipoff = current.gameStatus === 1 && !isPostponed && now < start;
	const scores = current.gameStatus >= 2 && sources.find((source) =>
		source?.gameStatus === current.gameStatus &&
		Number.isFinite(source.homeTeam?.score) && Number.isFinite(source.awayTeam?.score)
	);
	return {
		current,
		isFinal,
		isPostponed,
		isLive,
		beforeTipoff,
		homeScore: scores?.homeTeam?.score,
		awayScore: scores?.awayTeam?.score,
	};
}

export function canRefresh() {
	return !document.hidden && navigator.onLine;
}

export function listenForFeedActivity(resume, pause) {
	const update = () => {
		if (canRefresh()) {
			resume();
		} else {
			pause();
		}
	};
	document.addEventListener("visibilitychange", update);
	globalThis.addEventListener("online", update);
	globalThis.addEventListener("offline", update);
}

export async function fetchLiveFeed(url, previousTag) {
	// Native revalidation can return the cached body as a 200 after a network 304.
	const response = await fetch(url, { cache: "default" });
	if (response.status === 304 && previousTag) {
		return null;
	}
	if (!response.ok) {
		throw new Error(`${url}: HTTP ${response.status}`);
	}
	const etag = response.headers.get("ETag");
	if (etag && etag === previousTag) {
		await response.body?.cancel();
		return null;
	}
	return { etag, data: await response.json() };
}

export function createScoreboardPoller(onUpdate, onError, onUnchanged) {
	let active = null;

	async function poll(session) {
		let games;
		let failed = false;
		try {
			const feed = await fetchLiveFeed(getApiUrl("/scoreboard", session.leagueId), session.etag);
			if (feed) {
				games = new Map(feed.data.scoreboard.games.map((game) => [game.gameId, game]));
				session.etag = feed.etag;
			}
		} catch (error) {
			// The game page clears its live score on error.
			session.etag = null;
			failed = true;
			console.warn("Live scoreboard refresh failed:", error);
		}
		if (active !== session || !canRefresh()) {
			return;
		}
		// Stats and schedule requests have their own lifetimes and must not delay the next score.
		session.timer = setTimeout(() => poll(session), LIVE_REFRESH_INTERVAL_MS);
		if (failed) {
			onError();
		} else if (games) {
			onUpdate(games);
		} else {
			onUnchanged?.();
		}
	}

	function stop() {
		clearTimeout(active?.timer);
		active = null;
	}

	return {
		get running() {
			return active !== null;
		},
		start(leagueId) {
			if (active?.leagueId === leagueId || !canRefresh()) {
				return;
			}
			stop();
			active = { leagueId };
			poll(active);
		},
		stop,
	};
}

// A validator is usable only after its matching body has been applied on this page.
export async function readSnapshot(url, apply) {
	if (!("caches" in globalThis)) {
		return null;
	}
	try {
		const cached = await caches.match(url, { cacheName: "nba-data-cache" });
		if (cached) {
			if (apply(await cached.json()) === false) {
				return null;
			}
			return cached.headers.get("ETag") ?? "";
		}
	} catch (error) {
		console.warn("Cached data could not be loaded:", url, error);
	}
	return null;
}

export async function writeSnapshot(url, response) {
	if (!("caches" in globalThis)) {
		return;
	}
	try {
		const cache = await caches.open("nba-data-cache");
		await cache.put(url, response);
	} catch (error) {
		console.warn("Snapshot could not be saved:", url, error);
	}
}

export async function refreshSnapshot(url, etag, apply) {
	const headers = etag ? { "If-None-Match": etag } : {};
	const response = await fetch(url, { cache: "no-store", headers });
	const stale = response.headers.get("X-Feed-Stale") === "1";
	const seconds = Number(response.headers.get("X-Refresh-After") ?? 1800);
	const refreshAt = Date.now() + seconds * 1000;
	if (response.status === 304 && etag) {
		return { etag, refreshAt, stale };
	}
	if (!response.ok) {
		throw new Error(`Snapshot request failed: HTTP ${response.status}`);
	}
	if (stale && etag !== null && etag !== undefined) {
		return { etag, refreshAt, stale };
	}
	const copy = !stale && "caches" in globalThis ? response.clone() : null;
	const applied = apply(await response.json(), stale);
	if (applied !== false && copy) {
		await writeSnapshot(url, copy);
	}
	return { etag: response.headers.get("ETag"), refreshAt, stale };
}

export function formatMinutes(isoDuration) {
	if (!isoDuration || typeof isoDuration !== "string") return "";

	const match = isoDuration.match(/PT(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?/);
	if (!match) return "";

	const minutes = match[1] ? parseInt(match[1], 10) : 0;
	const secondsFloat = match[2] ? parseFloat(match[2]) : 0;
	const totalSeconds = Math.round(minutes * 60 + secondsFloat);

	const m = Math.floor(totalSeconds / 60);
	const s = totalSeconds % 60;

	return `${m}:${String(s).padStart(2, "0")}`;
}

export function getGameLocalDate(game) {
	const localDate = game?.localDate instanceof Date ? game.localDate : new Date(game?.gameDateTimeUTC);

	if (Number.isNaN(localDate.getTime())) {
		return null;
	}

	return localDate;
}

export function getExcitementVerdictKey(score) {
	if (score >= 90) {
		return "verdictInstantClassic";
	}
	if (score >= 80) {
		return "verdictMustWatch";
	}
	if (score >= 70) {
		return "verdictVeryWatchable";
	}
	if (score >= 60) {
		return "verdictWatchable";
	}
	if (score >= 50) {
		return "verdictSolid";
	}
	if (score >= 40) {
		return "verdictLopsided";
	}
	if (score >= 30) {
		return "verdictHighlightsOnly";
	}
	return "verdictSkip";
}

export function getBroadcastLabels(game, currentBroadcastRegion, currentLanguage) {
	if (currentBroadcastRegion === "none") {
		return [];
	}

	const labels = new Set();
	const broadcasters = [
		...(game.broadcasters?.nationalTvBroadcasters || []),
		...(game.broadcasters?.nationalOttBroadcasters || []),
		...(game.broadcasters?.intlTvBroadcasters || []),
		...(game.broadcasters?.intlOttBroadcasters || []),
	];

	broadcasters.forEach((broadcaster) => {
		const display = broadcaster.broadcasterDisplay || "";
		const abbreviation = broadcaster.broadcasterAbbreviation || "";

		if (
			currentLanguage === "de" &&
			(
				display.startsWith("Sky Sport") ||
				abbreviation.startsWith("SKYGermany") ||
				abbreviation.startsWith("SkyGermany")
			)
		) {
			labels.add("Sky");
			return;
		}

		if (display === "NBC Sports Network") {
			labels.add("NBCSN");
			return;
		}

		if (display) {
			labels.add(display);
		}
	});

	return Array.from(labels);
}

export function getLiveLabel(live, t, actions = []) {
	if (!live) return "LIVE";

	// Pregame
	if (live.gameStatus === 1) {
		return t("liveSoon");
	}

	const period = Number(live.period);
	const clockStr = formatMinutes(live.gameClock);
	if (!period || !clockStr) {
		return "LIVE";
	}

	const isOT = period > 4;
	const otIndex = period - 4;
	const otLabel = otIndex === 1 ? "OT" : `OT${otIndex}`;

	// End of periods or OT
	if (clockStr === "0:00") {
		if (period === 2) {
			return t("halftime");
		}
		if (!isOT) {
			return t("endQuarter", { period });
		}
		return t("endOvertime", { label: otLabel });
	}

	const liveLabel = isOT ? `${otLabel} ${clockStr}` : `Q${period} ${clockStr}`;
	if (live.gameStatus === 2) {
		for (let index = actions.length - 1; index >= 0; index--) {
			const action = actions[index];
			if (action.actionType === "substitution") {
				continue;
			}
			if (
				action.actionType === "timeout" && Number(action.period) === period &&
				action.clock === live.gameClock
			) {
				return t("timeout", { team: action.teamTricode || "" }).trim();
			}
			break;
		}
	}

	return liveLabel;
}
