import {
	API_BASE_URL,
	getBroadcastLabels,
	getExcitementVerdictKey,
	getLiveLabel,
	LEAGUES,
	LIVE_REFRESH_INTERVAL_MS,
	LOCALES,
	MANIFEST_BY_LANGUAGE,
	messages,
	MODE_STORAGE_KEY,
	MODES,
	readSnapshot,
	refreshSnapshot,
	SCHEDULE_CACHE_VERSION,
} from "./game-shared.js";
import { createGameRenderer } from "./game-renderer.js";
import { downloadGameCalendar, shareGame } from "./game-links.js";
import { getMatchupColors } from "./game-colors.js";
import { setTeamLogo } from "./team-logos.js";
import { computeGameExcitement } from "./excitement.js";
import { AUTO_RELOAD_ON_SW_UPDATE, USE_SERVICE_WORKER } from "./service-worker-config.js";
import { initServiceWorker } from "./service-worker-manager.js";

const REFRESH_INTERVAL_MS = 60000;
const ODDS_REFRESH_MS = 5 * 60000;
const GAME_MAX_DURATION_MS = (3 * 60 + 15) * 60 * 1000; // 3h 15m
let gameId = "";
let leagueId = "nba";
let mode = "de";
let scheduleGames = [];
let game = null;
let matchupColors = null;
let boxscore = null;
let playByPlay = null;
let playByPlayFresh = false;
let renderer = null;
let refreshing = false;
let refreshPending = false;
let refreshTimer = null;
let scheduleRefreshAt = 0;
let scheduleTag = null;
let rating = null;
let ratingRequested = false;
let statsLoaded = false;
let scheduleFromCache = false;
let odds = null;
let lastOddsRefresh = 0;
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

function getApiUrl(path) {
	const url = new URL(path, API_BASE_URL);
	url.searchParams.set("league", leagueId);
	if (path === "/schedule") {
		url.searchParams.set("region", MODES[mode].broadcastRegion);
	}
	return url;
}

function getScheduleCacheUrl() {
	const url = getApiUrl("/schedule");
	if (leagueId === "nba") {
		url.searchParams.delete("league");
	}
	url.searchParams.set("scheduleVersion", SCHEDULE_CACHE_VERSION);
	return url;
}

async function fetchGameData(path, options) {
	const response = await fetch(getApiUrl(path), { cache: "no-store", ...options });
	if (!response.ok) {
		throw new Error(`${path}: HTTP ${response.status}`);
	}
	return response.json();
}

function getCurrentGameData() {
	return boxscore && boxscore.gameStatus >= game.gameStatus ? boxscore : game;
}

function getGameStatus() {
	return getCurrentGameData().gameStatus;
}

function isLiveGame() {
	const status = getGameStatus();
	const elapsed = Date.now() - Date.parse(game.gameDateTimeUTC);
	return !scheduleFromCache && game.postponedStatus !== "Y" && game.gameStatusText !== "PPD" &&
		(status === 2 || (status === 1 && elapsed >= 0 && elapsed < GAME_MAX_DURATION_MS));
}

function isBeforeTipoff() {
	return getGameStatus() === 1 && game.postponedStatus !== "Y" && game.gameStatusText !== "PPD" &&
		Date.now() < new Date(game.gameDateTimeUTC).getTime();
}

function isCalendarAvailable() {
	return isBeforeTipoff() && game.gameStatusText !== "TBD" && game.gameStatusText !== "TBA";
}

function applyScheduleData(data) {
	if (!Array.isArray(data?.leagueSchedule?.gameDates)) {
		throw new Error("Invalid schedule response");
	}
	const games = data.leagueSchedule.gameDates.flatMap((date) => date.games || []);
	const selectedGame = games.find((item) => item.gameId === gameId) || null;
	if (selectedGame && (!selectedGame.awayTeam || !selectedGame.homeTeam)) {
		throw new Error("Invalid schedule game");
	}
	if (selectedGame && (selectedGame.awayTeam.teamTricode !== game?.awayTeam.teamTricode ||
		selectedGame.homeTeam.teamTricode !== game?.homeTeam.teamTricode)) {
		matchupColors = getMatchupColors(selectedGame.awayTeam.teamTricode, selectedGame.homeTeam.teamTricode, leagueId);
	}
	scheduleGames = games;
	game = selectedGame;
}

async function cacheGameData(url, data) {
	if (!("caches" in globalThis)) {
		return;
	}
	try {
		const cache = await caches.open("nba-data-cache");
		await cache.put(
			url.href,
			new Response(JSON.stringify(data), {
				headers: { "Content-Type": "application/json" },
			}),
		);
	} catch (error) {
		console.warn("Game data could not be cached:", error);
	}
}

async function loadCachedSchedule() {
	const requestedMode = mode;
	const tag = await readSnapshot(getScheduleCacheUrl(), (data) => {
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
	const result = await refreshSnapshot(getScheduleCacheUrl(), scheduleTag, (data) => {
		if (requestedMode !== mode) {
			return false;
		}
		applyScheduleData(data);
	});
	if (requestedMode === mode) {
		scheduleTag = result.etag;
		scheduleRefreshAt = result.refreshAt;
		scheduleFromCache = result.stale;
		if (result.stale) {
			warningEl.classList.remove("hidden");
		}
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
	odds = selectedOdds;
}

async function loadCachedOdds() {
	if (leagueId !== "nba" || !("caches" in globalThis)) {
		return;
	}
	try {
		const response = await caches.match(getApiUrl("/odds").href, { cacheName: "nba-data-cache" });
		if (response) {
			applyOddsData(await response.json());
			if (game) {
				renderOdds();
			}
		}
	} catch (error) {
		console.warn("Cached game odds could not be loaded:", error);
	}
}

async function loadOdds() {
	lastOddsRefresh = Date.now();
	try {
		const data = await fetchGameData("/odds", { cache: "default" });
		applyOddsData(data);
		renderOdds();
		await cacheGameData(getApiUrl("/odds"), data);
	} catch (error) {
		console.warn("Game odds could not be refreshed:", error);
	}
}

async function loadGameStats() {
	playByPlayFresh = false;
	const results = await Promise.allSettled([
		fetchGameData(`/boxscore/${gameId}`),
		fetchGameData(`/playbyplay/${gameId}`),
	]);
	results.forEach((result, index) => {
		if (result.status === "rejected") {
			console.warn("Game detail refresh failed:", result.reason);
			warningEl.classList.remove("hidden");
			return;
		}
		const dataGame = result.value?.game;
		if (
			dataGame?.gameId !== gameId ||
			(index === 0 && (!dataGame.awayTeam || !dataGame.homeTeam)) ||
			(index === 1 && !Array.isArray(dataGame.actions))
		) {
			console.warn("Game detail feed returned invalid data.");
			warningEl.classList.remove("hidden");
			return;
		}
		if (index === 0) {
			boxscore = result.value.game;
		} else {
			playByPlay = result.value;
			playByPlayFresh = true;
		}
	});
	statsLoaded = true;
}

async function loadRating() {
	if (ratingRequested || getGameStatus() !== 3) {
		return;
	}
	ratingRequested = true;
	try {
		const data = await fetchGameData("/fetch-excitement", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ gameIds: [gameId] }),
		});
		const score = data?.scores?.[gameId];
		if (score !== undefined && Number.isFinite(Number(score))) {
			rating = Number(score);
		}
	} catch (error) {
		console.warn("Game rating unavailable; using play-by-play:", error);
	}
}

async function refreshGame() {
	clearTimeout(refreshTimer);
	if (document.visibilityState === "hidden") {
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
			await loadCachedOdds();
		}
		if (!game || scheduleFromCache || Date.now() >= scheduleRefreshAt) {
			await loadSchedule();
		}
		if (!game) {
			showMessage("gameNotFound");
			return;
		}
		renderGame();
		if (document.hidden) {
			return;
		}

		const start = new Date(game.gameDateTimeUTC).getTime();
		if (getGameStatus() !== 3 && Date.now() >= start - 5 * 60000) {
			try {
				const data = await fetchGameData("/scoreboard");
				const live = data?.scoreboard?.games?.find((item) => item.gameId === gameId);
				if (live) {
					game = {
						...game,
						...live,
						awayTeam: { ...game.awayTeam, ...live.awayTeam },
						homeTeam: { ...game.homeTeam, ...live.homeTeam },
					};
				}
			} catch (error) {
				console.warn("Live scoreboard refresh failed:", error);
				warningEl.classList.remove("hidden");
			}
		}

		if (document.hidden) {
			return;
		}
		renderGame();
		if (getGameStatus() >= 2 || game.gameStatus >= 2) {
			await loadGameStats();
			renderGame();
			await loadRating();
		} else if (leagueId === "nba" && isBeforeTipoff() && Date.now() - lastOddsRefresh >= ODDS_REFRESH_MS) {
			await loadOdds();
		}
		renderGame();
	} catch (error) {
		console.error("Game details could not be loaded:", error);
		if (game) {
			warningEl.classList.remove("hidden");
			statsLoaded = true;
			renderGame();
		} else {
			showMessage("gameLoadFailed", true);
		}
	} finally {
		refreshing = false;
		if (refreshPending) {
			refreshPending = false;
			refreshGame();
		} else if (!document.hidden && (!game || scheduleFromCache || getGameStatus() !== 3)) {
			let delay = game && isLiveGame() ? LIVE_REFRESH_INTERVAL_MS : REFRESH_INTERVAL_MS;
			if (game && isBeforeTipoff()) {
				delay = Math.min(delay, Date.parse(game.gameDateTimeUTC) - Date.now());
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

function renderHeroTeam(element, team, liveTeam) {
	const logo = element.querySelector(".team-logo");
	setTeamLogo(logo, team.teamTricode, leagueId, matchupColors?.[team.teamTricode]?.hex);
	logo.alt = `${team.teamCity} ${team.teamName}`;
	element.querySelector(".team-city").textContent = team.teamCity;
	element.querySelector(".team-name").textContent = team.teamName;
	element.querySelector(".team-record").textContent = team.wins !== undefined && team.losses !== undefined
		? `${team.wins}–${team.losses}`
		: "";
	return liveTeam?.score ?? team.score;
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

function renderGame() {
	const currentGame = getCurrentGameData();
	const status = getGameStatus();
	const postponed = game.postponedStatus === "Y" || game.gameStatusText === "PPD";
	const pregame = status === 1;
	const date = new Date(game.gameDateTimeUTC);
	const validDate = !Number.isNaN(date.getTime());
	const live = isLiveGame();
	const awayScore = renderHeroTeam(awayEl, game.awayTeam, currentGame.awayTeam);
	const homeScore = renderHeroTeam(homeEl, game.homeTeam, currentGame.homeTeam);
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
	stateEl.classList.toggle("is-live", live);
	stateEl.textContent = scheduleFromCache
		? ""
		: postponed
		? t("postponed")
		: status === 3
		? t("final")
		: live
		? getLiveLabel(currentGame, t, playByPlayFresh ? playByPlay.game.actions : [])
		: t("beforeTipoff");
	scoreEl.textContent = pregame
		? postponed
			? "–"
			: validDate
			? date.toLocaleTimeString(getLocale(), { hour: "numeric", minute: "2-digit" })
			: t("notScheduled")
		: `${awayScore ?? "–"} : ${homeScore ?? "–"}`;
	const awayBonus = currentGame.awayTeam.inBonus === "1";
	const homeBonus = currentGame.homeTeam.inBonus === "1";
	bonusEl.classList.toggle("hidden", scheduleFromCache || status !== 2 || postponed || !(awayBonus || homeBonus));
	bonusEl.classList.toggle("away-bonus", awayBonus);
	bonusEl.classList.toggle("home-bonus", homeBonus);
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
	teamsEl.classList.toggle("request-warning", pregame);
	playsEl.classList.toggle("request-warning", pregame);
	[periodsHeading, periodsEl, statsHeading, statsEl].forEach((element) => {
		element.classList.toggle("hidden", !pregame && !boxscore);
	});
	if (boxscore && !pregame) {
		renderer.renderBoxscore({ game: boxscore });
	} else {
		if (pregame) {
			renderer.renderOverview(currentGame);
		}
		teamsEl.textContent = t(pregame ? "statsAfterTipoff" : statsLoaded ? "noBoxscore" : "loading");
	}
	renderOdds();
	renderer.renderPreviousMatchups();
	if (playByPlay?.game.actions.length) {
		renderer.renderPlayByPlay(playByPlay);
	} else {
		playsEl.textContent = t(pregame ? "statsAfterTipoff" : statsLoaded ? "noPlayByPlay" : "loading");
	}
	renderRating();
	clearTimeout(calendarTimer);
	const calendarVisible = isCalendarAvailable();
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
	detailsEl.classList.toggle("is-loading", !pregame && !statsLoaded);
	tabs.forEach((tab) => {
		tab.disabled = false;
	});
	messageEl.classList.add("hidden");
	shareButton.disabled = false;
}

function renderOdds() {
	const visible = leagueId === "nba" && isBeforeTipoff() && odds !== null;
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
	const final = getGameStatus() === 3;
	if (final && rating === null && playByPlay?.game.actions.length) {
		rating = computeGameExcitement(playByPlay, leagueId);
	}
	excitementEl.classList.toggle("hidden", !final || rating === null);
	if (final && rating !== null) {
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
	if (activeTab !== null && activeTab !== target) {
		globalThis.umami?.track("Game", {
			action: "tabChange",
			tab: target,
			league: leagueId,
		});
	}
	activeTab = target;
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
		if (playByPlay) {
			renderer.renderPlayByPlay(playByPlay);
		}
	});
	shareButton.addEventListener("click", () => {
		shareGame(gameId, leagueId, mode, getGameTitle());
	});
	calendarButton.addEventListener("click", () => {
		if (!isCalendarAvailable()) {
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
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState === "visible") {
			scheduleRefreshAt = 0;
			refreshGame();
		} else {
			clearTimeout(refreshTimer);
		}
	});
	refreshGame();
}

init();
