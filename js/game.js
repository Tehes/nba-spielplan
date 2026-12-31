import {
	applyPageMode,
	canRefresh,
	createRatingCache,
	createScoreboardPoller,
	fetchApi,
	fetchLiveFeed,
	fetchRatings,
	getApiUrl,
	getBroadcastLabels,
	getExcitementVerdictKey,
	getGameState,
	getInitialMode,
	getLiveLabel,
	getLocale,
	getScheduleData,
	getScheduleUrl,
	LEAGUES,
	listenForFeedActivity,
	LIVE_REFRESH_INTERVAL_MS,
	MODES,
	readSnapshot,
	refreshSnapshot,
	saveMode,
	t,
	writeSnapshot,
} from "./game-shared.js";
import { isFinalPlayByPlay } from "./excitement.js";
import { getTeamAverages, loadTeamDashboard, loadTeamRoster, renderRosters } from "./roster.js";
import { createGameRenderer } from "./game-renderer.js";
import { downloadGameCalendar, getDetailPageUrl, sharePage } from "./game-links.js";
import { getMatchupColors, getTeamColorValue, isLeagueTeam } from "./game-colors.js";
import { setTeamLogo } from "./team-logos.js";
import { AUTO_RELOAD_ON_SW_UPDATE, USE_SERVICE_WORKER } from "./service-worker-config.js";
import { initServiceWorker } from "./service-worker-manager.js";

const REFRESH_INTERVAL_MS = 60000;
const PREGAME_STATS_REFRESH_MS = 15 * 60000;
const ODDS_REFRESH_MS = 15 * 60000;
const ODDS_WINDOW_MS = 48 * 60 * 60000;
const scoreboard = createScoreboardPoller(updateLive, handleScoreboardError, refreshLiveStats);
const statsStatus = {};
const statsTags = {};
let gameId = "";
let leagueId = "nba";
let mode = "de";
let scheduleGames = [];
let activeSeason = "";
let game = null;
let liveGame = null;
let matchupColors = null;
let boxscore = null;
let pregameStats = null;
let rosters = null;
let playByPlay = null;
let playByPlayFresh = false;
let renderer = null;
let refreshing = false;
let refreshPending = false;
let refreshTimer = null;
let scheduleRefreshAt = 0;
let scheduleTag = null;
let ratingCache;
let ratingRequested = false;
let finalStatsTimer = null;
let scheduleFromCache = false;
let odds = null;
let oddsRefreshAt = 0;
let activeTab = null;
let calendarTimer = null;

const detailsEl = document.querySelector("#game-details");
const heroEl = document.querySelector("#game-hero");
const contextEl = document.querySelector("#game-context");
const awayEl = document.querySelector("#away-team");
const homeEl = document.querySelector("#home-team");
const stateEl = document.querySelector("#game-state");
const scoreEl = document.querySelector("#game-score");
const bonusEl = document.querySelector("#game-bonus");
const dateEl = document.querySelector("#game-date");
const venueEl = document.querySelector("#game-venue");
const broadcastLinksEl = document.querySelector("#game-broadcast-links");
const broadcastProviderTemplate = document.querySelector("#template-broadcast-provider");
const watchEl = document.querySelector("#game-watch");
const warningEl = document.querySelector("#request-warning");
const messageEl = document.querySelector("#game-message");
const messageTextEl = document.querySelector("#game-message-text");
const retryButton = document.querySelector("#game-retry");
const shareButton = document.querySelector("#game-share");
const scheduleLink = document.querySelector("#schedule-link");
const modePicker = document.querySelector("#mode-picker");
const madeShotsCheckbox = document.querySelector("#playbyplay-panel input");
const tabs = document.querySelectorAll("#game-details .tab");
const playersTab = document.querySelector("[data-target=boxscore]");
const periodsHeading = document.querySelector("#periods-heading");
const periodsEl = document.querySelector("#periods");
const statsHeading = document.querySelector("#team-stats-heading");
const statsNote = document.querySelector("#team-stats-note");
const statsEl = document.querySelector("#team-stats");
const teamsEl = document.querySelector("#teams");
const playsEl = document.querySelector("#playbyplay");
const excitementEl = document.querySelector("#game-excitement");
const excitementValue = document.querySelector("#game-excitement-value");
const excitementLabel = document.querySelector("#game-excitement-label");
const replayEl = document.querySelector("#game-replay-link");
const recapEl = document.querySelector("#game-recap-link");
const calendarButton = document.querySelector("#game-calendar");
const oddsEl = document.querySelector("#game-odds");
const awayOddsName = oddsEl.querySelector(".odds-labels .away");
const homeOddsName = oddsEl.querySelector(".odds-labels .home");
const awayOddsBar = oddsEl.querySelector(".bar.away");
const homeOddsBar = oddsEl.querySelector(".bar.home");

function getCurrentGameState() {
	return getGameState(game, { live: liveGame, boxscore, fromCache: scheduleFromCache });
}

function hasScheduledTipoff() {
	return getCurrentGameState().beforeTipoff && game.gameStatusText !== "TBD" && game.gameStatusText !== "TBA";
}

function isInOddsWindow() {
	return leagueId === "nba" && hasScheduledTipoff() &&
		Date.parse(game.gameDateTimeUTC) - Date.now() <= ODDS_WINDOW_MS;
}

function applyScheduleData(data) {
	const { season, games } = getScheduleData(data);
	const selectedGame = games.find((item) => item.gameId === gameId) || null;
	if (selectedGame) {
		const { awayTeam, homeTeam } = selectedGame;
		if (!awayTeam || !homeTeam) {
			throw new Error("Invalid schedule game");
		}
		if (
			awayTeam.teamTricode !== game?.awayTeam.teamTricode || homeTeam.teamTricode !== game?.homeTeam.teamTricode
		) {
			matchupColors = getMatchupColors(awayTeam.teamTricode, homeTeam.teamTricode, leagueId);
		}
	}
	if (
		season !== activeSeason || selectedGame?.awayTeam.teamId !== game?.awayTeam.teamId ||
		selectedGame?.homeTeam.teamId !== game?.homeTeam.teamId
	) {
		pregameStats = null;
		rosters = null;
	}
	if (season !== activeSeason) {
		activeSeason = season;
		ratingCache = createRatingCache(leagueId, season);
		ratingRequested = ratingCache.get(gameId) !== undefined;
	}
	scheduleGames = games;
	game = selectedGame;
}

async function loadCachedSchedule() {
	const requestedMode = mode;
	const tag = await readSnapshot(getScheduleUrl(leagueId, MODES[mode].broadcastRegion), (data) => {
		if (requestedMode !== mode) {
			return false;
		}
		applyScheduleData(data);
		if (game) {
			scheduleFromCache = true;
			renderGame();
		}
	});
	if (requestedMode === mode) {
		scheduleTag = tag;
	}
}

async function loadSchedule() {
	const requestedMode = mode;
	const result = await refreshSnapshot(getScheduleUrl(leagueId, MODES[mode].broadcastRegion), scheduleTag, (data) => {
		if (requestedMode !== mode) {
			return false;
		}
		applyScheduleData(data);
	});
	if (requestedMode === mode) {
		scheduleTag = result.etag;
		scheduleRefreshAt = result.refreshAt;
		scheduleFromCache = result.stale || !navigator.onLine;
		if (result.stale) {
			warningEl.classList.remove("hidden");
		}
	}
}

function renderPregameStats(request) {
	if (pregameStats !== request || !game) {
		return;
	}
	const { current } = getCurrentGameState();
	if (activeTab === "overview" && current.gameStatus === 1) {
		renderActiveTab(current);
	}
}

async function loadSeasonAverages() {
	const season = activeSeason;
	const url = getApiUrl("/teamstats", leagueId, { season });
	const request = { ...pregameStats, seasonType: "Regular Season", expires: Infinity };
	pregameStats = request;

	function apply(data) {
		if (pregameStats !== request || !game) {
			return false;
		}
		if (
			data?.league !== leagueId || data.season !== season || data.seasonType !== request.seasonType || !data.teams
		) {
			throw new Error("Invalid team stats for the active season");
		}
		const [away, home] = [game.awayTeam, game.homeTeam].map((team) => {
			const row = data.teams[team.teamId];
			return getTeamAverages(row?.values, row?.gp);
		});
		request.averages = away && home ? { away, home } : null;
	}

	if (request.etag === undefined) {
		request.etag = await readSnapshot(url, apply);
		if (request.averages) {
			renderPregameStats(request);
		}
	}
	if (pregameStats !== request || scheduleFromCache || !canRefresh()) {
		request.expires = 0;
		return;
	}
	try {
		const result = await refreshSnapshot(url, request.etag, apply);
		request.etag = result.etag;
		request.expires = Math.max(result.refreshAt, Date.now() + REFRESH_INTERVAL_MS);
	} catch (error) {
		console.warn("Team stats could not be refreshed:", error);
		request.expires = Date.now() + REFRESH_INTERVAL_MS;
		request.averages ??= null;
	}
	renderPregameStats(request);
}

async function loadPregameDashboards() {
	const seasonType = gameId[2] === "1" ? "Pre Season" : gameId[2] === "4" ? "Playoffs" : "Regular Season";
	const dashboards = [game.awayTeam, game.homeTeam].map((team) =>
		loadTeamDashboard(team, leagueId, activeSeason, seasonType)
	);
	const request = { seasonType, dashboards, expires: Infinity, averages: pregameStats?.averages };
	pregameStats = request;
	rosters = null;
	const [away, home] = await Promise.all(dashboards);
	request.expires = Date.now() + (away && home ? PREGAME_STATS_REFRESH_MS : REFRESH_INTERVAL_MS);
	request.averages = away?.averages && home?.averages ? { away: away.averages, home: home.averages } : null;
	renderPregameStats(request);
}

async function loadRosters() {
	const { seasonType = "Regular Season", dashboards } = pregameStats ?? {};
	const request = { seasonType, teams: null, expires: Infinity };
	rosters = request;
	request.teams = await Promise.all(
		[game.awayTeam, game.homeTeam].map((team, index) =>
			loadTeamRoster(team, leagueId, activeSeason, seasonType, dashboards?.[index])
		),
	);
	request.expires = Date.now() +
		(request.teams.some((team) => team.failed) ? REFRESH_INTERVAL_MS : PREGAME_STATS_REFRESH_MS);
	if (rosters !== request || !game || activeTab !== "roster") {
		return;
	}
	const { current } = getCurrentGameState();
	if (current.gameStatus === 1) {
		renderActiveTab(current);
	}
}

function applyOddsData(data) {
	if (!Array.isArray(data?.games)) {
		throw new Error("Invalid odds response");
	}
	const selectedOdds = data.games.find((item) => item.gameId === gameId) || null;
	if (
		selectedOdds &&
		(!Number.isFinite(selectedOdds.awayWinProbability) || !Number.isFinite(selectedOdds.homeWinProbability))
	) {
		throw new Error("Invalid game odds");
	}
	const updatedAt = Date.parse(data.updatedAt);
	oddsRefreshAt = Number.isFinite(updatedAt) ? Math.min(updatedAt, Date.now()) + ODDS_REFRESH_MS : 0;
	odds = selectedOdds;
	renderOdds();
}

async function loadOdds() {
	if (!isInOddsWindow() || Date.now() < oddsRefreshAt) {
		return;
	}
	const url = getApiUrl("/odds", leagueId);
	await readSnapshot(url, applyOddsData);
	if (scheduleFromCache || !canRefresh() || !isInOddsWindow() || Date.now() < oddsRefreshAt) {
		return;
	}
	try {
		const data = await fetchApi(url, { cache: "default" });
		applyOddsData(data);
		await writeSnapshot(url, Response.json(data));
	} catch (error) {
		console.warn("Game odds could not be refreshed:", error);
	}
}

function handleScoreboardError() {
	warningEl.classList.remove("hidden");
	updateLive(new Map());
}

function updateLive(gamesById) {
	const previousStatus = getCurrentGameState().current.gameStatus;
	liveGame = gamesById.get(gameId);
	const state = getCurrentGameState();
	if (state.isLive && state.current.gameStatus === 2 && previousStatus === 2) {
		renderGameStatus(state);
	} else {
		renderGame();
	}
	refreshLiveStats(state);
}

// Game feeds can change independently of the scoreboard.
function refreshLiveStats(state = getCurrentGameState()) {
	if (state.isFinal) {
		handleFinal();
	} else if (!state.isLive) {
		scoreboard.stop();
	}
	if (state.isFinal || (state.isLive && (state.current.gameStatus === 2 || !liveGame))) {
		loadGameStats();
	}
}

function handleFinal() {
	if (scoreboard.running) {
		scoreboard.stop();
		scheduleRefreshAt = 0;
		refreshGame();
	}
	if (!ratingRequested) {
		loadRating();
	}
}

function getStatsToLoad() {
	const feeds = [];
	if (boxscore?.gameStatus !== 3 && statsStatus.boxscore !== "loading") {
		feeds.push("boxscore");
	}
	// Live timeout labels need plays even when the play-by-play tab is hidden.
	const needsPlays = activeTab === "playbyplay" || !getCurrentGameState().isFinal;
	if (needsPlays && !isFinalPlayByPlay(playByPlay?.game) && statsStatus.playbyplay !== "loading") {
		feeds.push("playbyplay");
	}
	return feeds;
}

function loadGameStats(retry = false) {
	if (!game || scheduleFromCache || !canRefresh()) {
		return;
	}
	for (const feed of getStatsToLoad()) {
		loadGameFeed(feed, retry);
	}
}

async function loadGameFeed(feed, retry) {
	const isBoxscore = feed === "boxscore";
	statsStatus[feed] = "loading";
	let previousStatus;
	let unchanged = false;
	try {
		const result = await fetchLiveFeed(getApiUrl(`/${feed}/${gameId}`, leagueId), statsTags[feed]);
		if (result) {
			const dataGame = result.data?.game;
			if (
				dataGame?.gameId !== gameId ||
				(isBoxscore ? !dataGame.awayTeam || !dataGame.homeTeam : !Array.isArray(dataGame.actions))
			) {
				throw new Error(`Invalid ${feed} feed`);
			}
			if (isBoxscore) {
				previousStatus = game && getCurrentGameState().current.gameStatus;
				boxscore = dataGame;
			} else {
				playByPlay = result.data;
				playByPlayFresh = true;
			}
			statsTags[feed] = result.etag;
		} else {
			unchanged = true;
		}
	} catch (error) {
		delete statsTags[feed];
		if (!isBoxscore) {
			playByPlayFresh = false;
		}
		console.warn("Game detail refresh failed:", error);
		warningEl.classList.remove("hidden");
	}
	statsStatus[feed] = "done";
	if (!game || !canRefresh()) {
		return;
	}
	const state = getCurrentGameState();
	if (!unchanged) {
		if (isBoxscore && previousStatus !== state.current.gameStatus) {
			renderGame();
		} else {
			renderGameStatus(state);
			renderActiveTab(state.current, feed);
		}
	}
	if (state.isFinal) {
		handleFinal();
		// A final can arrive while the last live stats are still in flight.
		if (!retry && !finalStatsTimer && getStatsToLoad().length) {
			finalStatsTimer = setTimeout(() => {
				finalStatsTimer = null;
				loadGameStats(true);
			}, LIVE_REFRESH_INTERVAL_MS);
		}
	}
}

async function loadRating() {
	ratingRequested = true;
	const cache = ratingCache;
	try {
		const missing = await fetchRatings(cache, [gameId]);
		if (missing.includes(gameId)) {
			await new Promise((resolve) => setTimeout(resolve, LIVE_REFRESH_INTERVAL_MS));
			if (cache !== ratingCache) {
				return;
			}
			if (!game || !canRefresh() || scheduleFromCache) {
				ratingRequested = false;
				return;
			}
			await fetchRatings(cache, [gameId]);
		}
	} catch (error) {
		console.warn("Game rating unavailable:", error);
		if (cache === ratingCache) {
			ratingRequested = false;
		}
	}
	if (game && cache === ratingCache) {
		renderRating();
	}
}

async function refreshGame() {
	clearTimeout(refreshTimer);
	if (document.hidden) {
		return;
	}
	if (refreshing) {
		refreshPending = true;
		return;
	}
	refreshing = true;
	warningEl.classList.add("hidden");
	try {
		if (!game) {
			await loadCachedSchedule();
			if (game) {
				await loadOdds();
			}
		}
		if (!canRefresh()) {
			if (!game) {
				showMessage("gameLoadFailed", true);
			}
			warningEl.classList.remove("hidden");
			return;
		}
		if (!game || scheduleFromCache || Date.now() >= scheduleRefreshAt) {
			await loadSchedule();
		}
		if (!game) {
			scoreboard.stop();
			showMessage("gameNotFound");
			return;
		}
		renderGame();
		if (!canRefresh() || scheduleFromCache) {
			scoreboard.stop();
			return;
		}
		const { isLive, isFinal } = getCurrentGameState();
		if (isLive) {
			scoreboard.start(leagueId);
		} else {
			scoreboard.stop();
		}
		if (isFinal) {
			handleFinal();
			if (!finalStatsTimer) {
				loadGameStats();
			}
		} else if (!isLive) {
			await loadOdds();
		}
	} catch (error) {
		console.error("Game details could not be loaded:", error);
		if (game) {
			scheduleFromCache = true;
			scoreboard.stop();
			warningEl.classList.remove("hidden");
			renderGame();
		} else {
			showMessage("gameLoadFailed", true);
		}
	} finally {
		refreshing = false;
		if (refreshPending) {
			refreshPending = false;
			scheduleRefreshAt = 0;
			refreshGame();
		} else if (canRefresh() && (!game || scheduleFromCache || !getCurrentGameState().isFinal)) {
			let delay = REFRESH_INTERVAL_MS;
			if (game && !scheduleFromCache) {
				delay = Math.max(LIVE_REFRESH_INTERVAL_MS, scheduleRefreshAt - Date.now());
				if (getCurrentGameState().beforeTipoff) {
					const now = Date.now();
					const start = Date.parse(game.gameDateTimeUTC);
					delay = Math.min(delay, REFRESH_INTERVAL_MS, start - now);
					const nextOdds = Math.max(start - ODDS_WINDOW_MS, oddsRefreshAt);
					if (leagueId === "nba" && nextOdds > now) {
						delay = Math.min(delay, nextOdds - now);
					}
				}
			}
			refreshTimer = setTimeout(refreshGame, delay);
		}
	}
}

function showMessage(key, canRetry = false) {
	messageTextEl.dataset.i18n = key;
	messageTextEl.textContent = t(key);
	retryButton.classList.toggle("hidden", !canRetry);
	messageEl.classList.remove("hidden");
	heroEl.classList.add("hidden");
	watchEl.classList.add("hidden");
	excitementEl.classList.add("hidden");
	detailsEl.classList.add("hidden");
	shareButton.disabled = true;
}

function renderHeroTeam(element, team) {
	if (isLeagueTeam(team.teamTricode, leagueId)) {
		element.href = getDetailPageUrl("team", team.teamTricode, leagueId, mode);
	} else {
		element.removeAttribute("href");
	}
	const logo = element.querySelector(".team-logo");
	setTeamLogo(logo, team.teamTricode, leagueId, matchupColors?.[team.teamTricode]?.hex);
	logo.alt = `${team.teamCity} ${team.teamName}`;
	element.querySelector(".team-city").textContent = team.teamCity;
	element.querySelector(".team-name").textContent = team.teamName;
	element.querySelector(".team-record").textContent = team.wins !== undefined && team.losses !== undefined
		? `${team.wins}–${team.losses}`
		: "";
}

function getGameTitle() {
	return `${game.awayTeam.teamCity} ${game.awayTeam.teamName} @ ${game.homeTeam.teamCity} ${game.homeTeam.teamName}`;
}

function renderBroadcastProviders() {
	broadcastLinksEl.replaceChildren();
	const providers = getBroadcastLabels(game, mode);
	for (const provider of providers) {
		const label = broadcastProviderTemplate.content.firstElementChild.cloneNode(true);
		label.querySelector("span").textContent = provider;
		broadcastLinksEl.appendChild(label);
	}
}

function renderGameStatus(state) {
	const { current: currentGame, isPostponed: postponed, isLive: live, awayScore, homeScore } = state;
	const status = currentGame.gameStatus;
	const date = new Date(game.gameDateTimeUTC);
	stateEl.classList.toggle("is-live", live);
	stateEl.textContent = postponed
		? t("postponed")
		: status === 3
		? t("final")
		: scheduleFromCache
		? ""
		: live
		? getLiveLabel(currentGame, playByPlayFresh ? playByPlay.game.actions : [])
		: t("beforeTipoff");
	scoreEl.textContent = status === 1
		? postponed
			? "–"
			: !Number.isNaN(date.getTime())
			? date.toLocaleTimeString(getLocale(), { hour: "numeric", minute: "2-digit" })
			: t("notScheduled")
		: `${awayScore ?? "–"} : ${homeScore ?? "–"}`;
	const awayBonus = (boxscore?.awayTeam.inBonus ?? currentGame.awayTeam?.inBonus) === "1";
	const homeBonus = (boxscore?.homeTeam.inBonus ?? currentGame.homeTeam?.inBonus) === "1";
	bonusEl.classList.toggle("hidden", scheduleFromCache || status !== 2 || postponed || !(awayBonus || homeBonus));
	bonusEl.classList.toggle("away-bonus", awayBonus);
	bonusEl.classList.toggle("home-bonus", homeBonus);
}

function renderActiveTab(currentGame, updatedFeed) {
	const pregame = currentGame.gameStatus === 1;
	const showPlays = activeTab === "playbyplay";
	const feed = showPlays ? "playbyplay" : "boxscore";
	if (updatedFeed && updatedFeed !== feed) {
		return;
	}
	const data = showPlays ? playByPlay : boxscore;
	const showRosters = activeTab === "roster";
	if (pregame && !showPlays) {
		const regularSeason = gameId.startsWith(LEAGUES[leagueId].regularSeasonPrefix);
		const online = !scheduleFromCache && canRefresh();
		const needsStats = !pregameStats || (online && Date.now() >= pregameStats.expires);
		if (regularSeason && !showRosters && needsStats) {
			loadSeasonAverages();
		} else if (!regularSeason && online && needsStats) {
			loadPregameDashboards();
		}
		if (online && showRosters && (!rosters || Date.now() >= rosters.expires)) {
			loadRosters();
		}
	}
	const waitingForPregame = pregame && navigator.onLine &&
		(!scheduleFromCache || warningEl.classList.contains("hidden"));
	const loading = showRosters
		? !rosters?.teams && waitingForPregame
		: !pregame && !scheduleFromCache && !data && statsStatus[feed] !== "done";
	detailsEl.classList.toggle("is-loading", loading);
	if (loading) {
		return;
	}
	if (showPlays) {
		playsEl.classList.toggle("request-warning", pregame);
		if (!pregame && playByPlay?.game.actions.length) {
			renderer.renderPlayByPlay(playByPlay);
		} else {
			playsEl.textContent = t(pregame ? "statsAfterTipoff" : "noPlayByPlay");
		}
	} else if (showRosters) {
		if (!rosters?.teams) {
			teamsEl.textContent = t("noRoster");
		} else if (rosters.language !== MODES[mode].language) {
			renderRosters(teamsEl, rosters.teams, activeSeason, rosters.seasonType, leagueId);
			rosters.language = MODES[mode].language;
		}
	} else if (activeTab === "boxscore") {
		rosters = null;
		if (boxscore) {
			renderer.renderBoxscore(boxscore);
		} else {
			teamsEl.textContent = t("noBoxscore");
		}
	} else {
		const overview = pregame ? currentGame : boxscore?.gameStatus === 1 ? null : boxscore;
		[periodsHeading, periodsEl, statsHeading].forEach((element) => {
			element.classList.toggle("hidden", !overview);
		});
		const averages = pregame ? pregameStats?.averages : null;
		statsNote.classList.toggle("hidden", !pregame);
		statsEl.classList.toggle("hidden", pregame ? !averages : !overview);
		if (pregame) {
			const phase = pregameStats?.seasonType === "Pre Season" ? "Preseason" : pregameStats?.seasonType;
			statsNote.textContent = averages
				? t("rosterStats", { phase, season: activeSeason })
				: t(averages === undefined && waitingForPregame ? "loading" : "noPlayerStats");
		}
		if (overview) {
			renderer.renderOverview(overview, averages);
		}
		renderOdds();
	}
}

function renderGame() {
	const state = getCurrentGameState();
	const currentGame = state.current;
	const status = currentGame.gameStatus;
	const date = new Date(game.gameDateTimeUTC);
	const validDate = !Number.isNaN(date.getTime());
	renderHeroTeam(awayEl, game.awayTeam);
	renderHeroTeam(homeEl, game.homeTeam);
	document.title = `${getGameTitle()} – ${t("appName")}`;
	contextEl.textContent = [game.gameLabel || game.gameSubtype, game.gameSubLabel].filter(Boolean).join(" · ") ||
		LEAGUES[leagueId].label;
	if (matchupColors) {
		for (const [code, color] of Object.entries(matchupColors)) {
			heroEl.style.setProperty(`--${LEAGUES[leagueId].colorPrefix}${code}`, color.hex);
			detailsEl.style.setProperty(`--${LEAGUES[leagueId].colorPrefix}${code}`, color.hex);
		}
	}
	heroEl.style.setProperty("--away-color", getTeamColorValue(game.awayTeam.teamTricode, leagueId));
	heroEl.style.setProperty("--home-color", getTeamColorValue(game.homeTeam.teamTricode, leagueId));
	renderGameStatus(state);
	dateEl.textContent = validDate
		? date.toLocaleString(getLocale(), {
			weekday: "short",
			day: "numeric",
			month: "long",
			year: "numeric",
			hour: "numeric",
			minute: "2-digit",
			timeZoneName: "short",
		})
		: t("notScheduled");
	venueEl.textContent = [game.arenaName, game.arenaCity].filter(Boolean).join(" · ");
	renderBroadcastProviders();

	detailsEl.dataset.gameId = gameId;
	detailsEl.dataset.awayTeam = game.awayTeam.teamTricode;
	detailsEl.dataset.homeTeam = game.homeTeam.teamTricode;
	playersTab.dataset.target = status === 1 ? "roster" : "boxscore";
	playersTab.dataset.i18n = status === 1 ? "rosters" : "boxscore";
	playersTab.textContent = t(playersTab.dataset.i18n);
	syncTab();
	renderActiveTab(currentGame);
	renderer.renderPreviousMatchups(game, scheduleGames);
	renderRating();
	clearTimeout(calendarTimer);
	const calendarVisible = hasScheduledTipoff();
	calendarButton.classList.toggle("hidden", !calendarVisible);
	const calendarDelay = date.getTime() - Date.now();
	if (calendarVisible && calendarDelay <= 2147483647) {
		calendarTimer = setTimeout(() => renderGame(), calendarDelay);
	}
	replayEl.classList.toggle("hidden", status !== 3);
	recapEl.classList.toggle("hidden", status !== 3);
	if (status === 3) {
		replayEl.href = `https://tehes.github.io/hoops-replay/?game=${gameId}`;
		recapEl.href = leagueId === "wnba"
			? `https://www.wnba.com/game/${gameId}?watchRecap=true`
			: `https://www.nba.com/game/${game.awayTeam.teamTricode.toLowerCase()}-vs-${game.homeTeam.teamTricode.toLowerCase()}-${gameId}?watchRecap=true`;
	}
	watchEl.classList.toggle("hidden", broadcastLinksEl.childElementCount === 0 && status !== 3 && !calendarVisible);
	heroEl.classList.remove("hidden");
	heroEl.classList.remove("is-loading");
	detailsEl.classList.remove("hidden");
	tabs.forEach((tab) => {
		tab.disabled = false;
	});
	messageEl.classList.add("hidden");
	shareButton.disabled = false;
}

function renderOdds() {
	const visible = odds !== null && isInOddsWindow();
	oddsEl.classList.toggle("hidden", !visible);
	if (!visible) {
		return;
	}
	const awayProbability = Math.round(odds.awayWinProbability);
	const homeProbability = 100 - awayProbability;
	awayOddsName.textContent = game.awayTeam.teamName;
	homeOddsName.textContent = game.homeTeam.teamName;
	awayOddsBar.textContent = `${awayProbability} %`;
	homeOddsBar.textContent = `${homeProbability} %`;
	awayOddsBar.style.width = `${awayProbability}%`;
	homeOddsBar.style.width = `${homeProbability}%`;
	awayOddsBar.style.setProperty("--team-color", getTeamColorValue(game.awayTeam.teamTricode, leagueId));
	homeOddsBar.style.setProperty("--team-color", getTeamColorValue(game.homeTeam.teamTricode, leagueId));
}

function renderRating() {
	const rating = ratingCache.get(gameId);
	const visible = getCurrentGameState().isFinal && Number.isFinite(rating);
	excitementEl.classList.toggle("hidden", !visible);
	if (visible) {
		excitementValue.style.width = `${rating}%`;
		excitementValue.textContent = `${rating}%`;
		excitementLabel.textContent = t("ratingLabel", {
			rating: (rating / 10).toFixed(1),
			verdict: t(getExcitementVerdictKey(rating)),
		});
	}
}

function applyMode() {
	applyPageMode(mode, modePicker);
	const url = getDetailPageUrl("game", gameId, leagueId, mode);
	globalThis.history.replaceState(null, "", url + globalThis.location.hash);
	scheduleLink.href = `./?${new URLSearchParams({ league: leagueId, mode })}`;
	if (game) {
		renderGame();
	}
}

function syncTab() {
	const hash = globalThis.location.hash.slice(1);
	let target = hash || "overview";
	if (!["overview", "roster", "boxscore", "playbyplay"].includes(target)) {
		target = activeTab || "overview";
	}
	if (target === "roster" || target === "boxscore") {
		target = playersTab.dataset.target;
	}
	if (hash && target !== hash) {
		globalThis.history.replaceState(null, "", `#${target}`);
	}
	if (target === activeTab) {
		return;
	}
	activeTab = target;
	for (const tab of tabs) {
		const active = tab.dataset.target === target;
		tab.classList.toggle("is-active", active);
		const panel = tab === playersTab ? "players" : tab.dataset.target;
		document.getElementById(`${panel}-panel`).classList.toggle("is-active", active);
	}
}

function switchTab() {
	if (!game) {
		return;
	}
	const previousTab = activeTab;
	syncTab();
	if (previousTab === activeTab) {
		return;
	}
	globalThis.umami?.track("Game", {
		action: "tabChange",
		tab: activeTab,
		league: leagueId,
	});
	if (activeTab === "roster" && canRefresh() && !scheduleFromCache && rosters?.teams?.some((team) => team.failed)) {
		if (pregameStats?.dashboards) {
			pregameStats = null;
		}
		rosters = null;
	}
	const state = getCurrentGameState();
	if (activeTab === "playbyplay" && state.isFinal && !isFinalPlayByPlay(playByPlay?.game)) {
		loadGameStats();
	}
	renderActiveTab(state.current);
}

function init() {
	initServiceWorker({
		useServiceWorker: USE_SERVICE_WORKER,
		autoReloadOnSwUpdate: AUTO_RELOAD_ON_SW_UPDATE,
	});

	const params = new URL(globalThis.location.href).searchParams;
	gameId = params.get("id") || "";
	leagueId = params.get("league") || "nba";
	mode = getInitialMode();
	try {
		madeShotsCheckbox.checked = localStorage.getItem("nba-spielplan_pbp_madeShotsOnly") === "true";
	} catch (error) {
		console.warn("Game preferences could not be read:", error);
	}
	if (!/^\d{10}$/.test(gameId) || !Object.hasOwn(LEAGUES, leagueId)) {
		leagueId = Object.hasOwn(LEAGUES, leagueId) ? leagueId : "nba";
		applyMode();
		showMessage("gameNotFound");
		return;
	}
	renderer = createGameRenderer(detailsEl, leagueId);
	applyMode();
	tabs.forEach((tab) => {
		tab.addEventListener("click", () => {
			globalThis.history.replaceState(null, "", `#${tab.dataset.target}`);
			switchTab();
		});
	});
	globalThis.addEventListener("hashchange", switchTab);
	modePicker.addEventListener("change", () => {
		mode = modePicker.value;
		saveMode(mode);
		applyMode();
		scheduleRefreshAt = 0;
		scheduleTag = null;
		refreshGame();
	});
	madeShotsCheckbox.addEventListener("change", () => {
		try {
			localStorage.setItem("nba-spielplan_pbp_madeShotsOnly", String(madeShotsCheckbox.checked));
		} catch (error) {
			console.warn("Play-by-play preference could not be saved:", error);
		}
		if (activeTab === "playbyplay" && playByPlay) {
			renderer.renderPlayByPlay(playByPlay);
		}
	});
	shareButton.addEventListener("click", () => {
		sharePage(globalThis.location.href, getGameTitle());
	});
	calendarButton.addEventListener("click", () => {
		if (!hasScheduledTipoff()) {
			renderGame();
			return;
		}
		downloadGameCalendar({
			gameId,
			league: leagueId,
			mode,
			title: getGameTitle(),
			start: new Date(game.gameDateTimeUTC),
			location: [game.arenaName, game.arenaCity].filter(Boolean).join(", "),
			description: t("calendarDescription", { league: LEAGUES[leagueId].label }),
		});
		globalThis.umami?.track("Game", {
			action: "calendarDownload",
			league: leagueId,
		});
	});
	retryButton.addEventListener("click", () => refreshGame());
	listenForFeedActivity(() => {
		scheduleRefreshAt = 0;
		refreshGame();
	}, () => {
		scoreboard.stop();
		clearTimeout(refreshTimer);
		clearTimeout(finalStatsTimer);
		finalStatsTimer = null;
		if (!navigator.onLine && game) {
			scheduleFromCache = true;
			warningEl.classList.remove("hidden");
			renderGame();
		}
	});
	refreshGame();
}

init();
