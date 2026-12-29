import {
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
	getLiveLabel,
	getScheduleData,
	getScheduleUrl,
	isFinalPlayByPlay,
	LEAGUES,
	listenForFeedActivity,
	LIVE_REFRESH_INTERVAL_MS,
	LOCALES,
	MANIFEST_BY_LANGUAGE,
	messages,
	MODE_STORAGE_KEY,
	MODES,
	readSnapshot,
	refreshSnapshot,
	writeSnapshot,
} from "./game-shared.js";
import { createGameRenderer } from "./game-renderer.js";
import { downloadGameCalendar, shareGame } from "./game-links.js";
import { getMatchupColors } from "./game-colors.js";
import { setTeamLogo } from "./team-logos.js";
import { AUTO_RELOAD_ON_SW_UPDATE, USE_SERVICE_WORKER } from "./service-worker-config.js";
import { initServiceWorker } from "./service-worker-manager.js";

const REFRESH_INTERVAL_MS = 60000;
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
const manifestLink = document.querySelector("#app-manifest");
const appleAppTitle = document.querySelector("meta[data-i18n-content=appName]");
const madeShotsCheckbox = document.querySelector("#playbyplay-panel input");
const tabs = document.querySelectorAll("#game-details .tab");
const boxscoreTab = document.querySelector("[data-target=boxscore-panel]");
const periodsHeading = document.querySelector("#periods-heading");
const periodsEl = document.querySelector("#periods");
const statsHeading = document.querySelector("#team-stats-heading");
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

function t(key, replacements = {}) {
	let text = messages[MODES[mode].language][key] || messages.de[key] || key;
	Object.entries(replacements).forEach(([name, value]) => {
		text = text.split(`{${name}}`).join(String(value));
	});
	return text;
}

function getLocale() {
	return LOCALES[MODES[mode].language];
}

function getTeamColorValue(code) {
	return `var(--${LEAGUES[leagueId].colorPrefix}${code}, var(--neutral400))`;
}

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

async function fetchPlayerRows(url, name) {
	try {
		const data = await fetchApi(url, { cache: "default" });
		const { headers, rowSet } = data.resultSets.find((set) => set.name === name) ?? {};
		if (!headers?.includes("PLAYER_ID") || !Array.isArray(rowSet)) {
			throw new Error(`Invalid ${name} response`);
		}
		return rowSet.map((row) => Object.fromEntries(headers.map((field, index) => [field, row[index]])));
	} catch (error) {
		console.warn(`Could not load ${name}:`, error);
		return null;
	}
}

async function loadTeamRoster(team, season, seasonType) {
	const { teamId } = team;
	if (!/^\d{10}$/.test(teamId)) {
		return { team, players: [] };
	}
	const [roster, stats] = await Promise.all([
		fetchPlayerRows(getApiUrl(`/roster/${teamId}`, leagueId, { season }), "CommonTeamRoster"),
		fetchPlayerRows(getApiUrl(`/players/${teamId}`, leagueId, { season, seasonType }), "PlayersSeasonTotals"),
	]);
	const byId = new Map(stats?.map((row) => [String(row.PLAYER_ID), row]));
	const players = (roster ?? []).map((player) => ({ ...player, stats: byId.get(String(player.PLAYER_ID)) }))
		.sort((a, b) => (b.stats?.PTS ?? -1) - (a.stats?.PTS ?? -1));
	return { team, players, failed: !roster || !stats };
}

async function loadRosters() {
	const seasonType = gameId[2] === "1" ? "Pre Season" : gameId[2] === "4" ? "Playoffs" : "Regular Season";
	const request = { seasonType, teams: null };
	rosters = request;
	request.teams = await Promise.all(
		[game.awayTeam, game.homeTeam].map((team) => loadTeamRoster(team, activeSeason, seasonType)),
	);
	if (rosters !== request || !game || activeTab !== "boxscore") {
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
	if (needsPlays && !isFinalPlayByPlay(playByPlay) && statsStatus.playbyplay !== "loading") {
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
	const { broadcastRegion, language } = MODES[mode];
	const providers = getBroadcastLabels(game, broadcastRegion, language);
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
		? getLiveLabel(currentGame, t, playByPlayFresh ? playByPlay.game.actions : [])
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
	const showRosters = pregame && activeTab === "boxscore";
	if (showRosters && !rosters && !scheduleFromCache && canRefresh()) {
		loadRosters();
	}
	const loading = showRosters
		? !rosters?.teams && navigator.onLine && (!scheduleFromCache || warningEl.classList.contains("hidden"))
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
			renderer.renderRosters(rosters.teams, activeSeason, rosters.seasonType);
			rosters.language = MODES[mode].language;
		}
	} else if (activeTab === "boxscore") {
		rosters = null;
		if (boxscore) {
			renderer.renderBoxscore({ game: boxscore });
		} else {
			teamsEl.textContent = t("noBoxscore");
		}
	} else {
		[periodsHeading, periodsEl, statsHeading, statsEl].forEach((element) => {
			element.classList.toggle("hidden", !pregame && !boxscore);
		});
		if (pregame || boxscore) {
			renderer.renderOverview(pregame ? currentGame : boxscore);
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
	heroEl.style.setProperty("--away-color", getTeamColorValue(game.awayTeam.teamTricode));
	heroEl.style.setProperty("--home-color", getTeamColorValue(game.homeTeam.teamTricode));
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
	boxscoreTab.dataset.i18n = status === 1 ? "rosters" : "boxscore";
	boxscoreTab.textContent = t(boxscoreTab.dataset.i18n);
	renderActiveTab(currentGame);
	renderer.renderPreviousMatchups();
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
	awayOddsBar.style.setProperty("--team-color", getTeamColorValue(game.awayTeam.teamTricode));
	homeOddsBar.style.setProperty("--team-color", getTeamColorValue(game.homeTeam.teamTricode));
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
	const { language } = MODES[mode];
	document.documentElement.lang = language;
	modePicker.value = mode;
	manifestLink.setAttribute("href", MANIFEST_BY_LANGUAGE[language]);
	appleAppTitle.content = t("appName");

	document.querySelectorAll("[data-i18n]").forEach((element) => {
		element.textContent = t(element.dataset.i18n);
	});
	const url = new URL(globalThis.location.href);
	url.search = new URLSearchParams({ id: gameId, league: leagueId, mode }).toString();
	globalThis.history.replaceState(null, "", url);
	scheduleLink.href = `./?${new URLSearchParams({ league: leagueId, mode })}`;
	if (game) {
		renderGame();
	}
}

function switchTab() {
	const hash = globalThis.location.hash.slice(1);
	if (hash && !["overview", "boxscore", "playbyplay"].includes(hash)) {
		return;
	}
	const target = ["boxscore", "playbyplay"].includes(globalThis.location.hash.slice(1))
		? globalThis.location.hash.slice(1)
		: "overview";
	tabs.forEach((tab) => {
		tab.classList.toggle("is-active", tab.dataset.target === `${target}-panel`);
	});
	detailsEl.querySelectorAll(".panel").forEach((panel) => {
		panel.classList.toggle("is-active", panel.id === `${target}-panel`);
	});
	if (activeTab === target) {
		return;
	}
	if (activeTab !== null) {
		globalThis.umami?.track("Game", {
			action: "tabChange",
			tab: target,
			league: leagueId,
		});
	}
	activeTab = target;
	if (target === "boxscore" && canRefresh() && !scheduleFromCache && rosters?.teams?.some((team) => team.failed)) {
		rosters = null;
	}
	if (game) {
		const state = getCurrentGameState();
		if (target === "playbyplay" && state.isFinal && !isFinalPlayByPlay(playByPlay)) {
			loadGameStats();
		}
		renderActiveTab(state.current);
	}
}

function init() {
	initServiceWorker({
		useServiceWorker: USE_SERVICE_WORKER,
		autoReloadOnSwUpdate: AUTO_RELOAD_ON_SW_UPDATE,
	});

	const params = new URL(globalThis.location.href).searchParams;
	gameId = params.get("id") || "";
	leagueId = params.get("league") || "nba";
	let storedMode = null;
	try {
		storedMode = localStorage.getItem(MODE_STORAGE_KEY);
		madeShotsCheckbox.checked = localStorage.getItem("nba-spielplan_pbp_madeShotsOnly") === "true";
	} catch (error) {
		console.warn("Game preferences could not be read:", error);
	}
	const preferredMode = params.get("mode") || storedMode;
	mode = Object.hasOwn(MODES, preferredMode)
		? preferredMode
		: navigator.language?.toLowerCase().startsWith("de")
		? "de"
		: "en-us";
	if (!/^\d{10}$/.test(gameId) || !Object.hasOwn(LEAGUES, leagueId)) {
		leagueId = Object.hasOwn(LEAGUES, leagueId) ? leagueId : "nba";
		applyMode();
		showMessage("gameNotFound");
		return;
	}
	renderer = createGameRenderer(detailsEl, {
		t,
		getTeamColorValue,
		getScheduleGames: () => scheduleGames,
		getLocale,
	});
	applyMode();
	switchTab();
	tabs.forEach((tab) => {
		tab.addEventListener("click", () => {
			const hash = tab.dataset.target.replace("-panel", "");
			globalThis.history.replaceState(null, "", `#${hash}`);
			switchTab();
		});
	});
	globalThis.addEventListener("hashchange", switchTab);
	modePicker.addEventListener("change", () => {
		mode = modePicker.value;
		try {
			localStorage.setItem(MODE_STORAGE_KEY, mode);
		} catch (error) {
			console.warn("Game language could not be saved:", error);
		}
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
		shareGame(gameId, leagueId, mode, getGameTitle());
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
