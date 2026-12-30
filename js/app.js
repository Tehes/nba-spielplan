/* --------------------------------------------------------------------------------------------------
Imports
---------------------------------------------------------------------------------------------------*/
import {
	applyPageMode,
	BUCKETS_URL,
	canRefresh,
	createRatingCache,
	createScoreboardPoller,
	fetchApi,
	fetchRatings,
	getApiUrl,
	getBroadcastLabels,
	getGameState,
	getInitialMode,
	getLiveLabel,
	getLocale,
	getScheduleData,
	getScheduleUrl,
	getStandingsUrl,
	LEAGUE_STORAGE_KEY,
	LEAGUES,
	listenForFeedActivity,
	LIVE_REFRESH_INTERVAL_MS,
	MODES,
	readSnapshot,
	refreshSnapshot,
	saveMode,
	SUPPORTED_LEAGUES,
	SUPPORTED_MODES,
	t,
} from "./game-shared.js";
import { getDetailPageUrl } from "./game-links.js";
import { createGameCard, getGameLabel, setCardText, updateCardTeams } from "./game-card.js";
import { getMatchupColors, getTeamColorValue, isLeagueTeam } from "./game-colors.js";
import { setTeamLogo } from "./team-logos.js";
import { AUTO_RELOAD_ON_SW_UPDATE, USE_SERVICE_WORKER } from "./service-worker-config.js";
import { initServiceWorker } from "./service-worker-manager.js";

/* --------------------------------------------------------------------------------------------------
Variables
---------------------------------------------------------------------------------------------------*/
const NBA_DIVISION_ORDER = [
	"Atlantic",
	"Central",
	"Southeast",
	"Northwest",
	"Pacific",
	"Southwest",
];
let currentMode = getInitialMode();
let currentLeague = getInitialLeague();

// Data Holders
let liveById = new Map();
const liveCards = new WeakMap();
const scoreboard = createScoreboardPoller(updateLive, markRequestFailed);
let scheduleFromCache = true;
let ratingCache;
const pendingRatings = new Map();
const topExcitementByLeague = new Map();

let scheduleGames = [];
let standings;
let activeSeason = null;
let games = {
	today: [],
	finished: [],
	scheduled: [],
};
let istBracket = null;
let cupHideAt = Infinity;
let playoffBracket = null;

let showConferenceStandings = false;
let showDivisionStandings = false;

let snapshotTags = new Map();
let refreshAt = 0;
let loading = false;
let refreshPending = false;
let lastCheckedDay = getCalendarDayKey(new Date());
let requestCycleFailed = false;
let selectedDay = getInitialSelectedDay();
let earlierPages = 1;
let laterPages = 1;
const selectedBroadcasters = new Set();
let broadcasterSelectionOnOpen = null;

// DOM Elements
const todayHeadlineEl = document.querySelector("#today-headline");
const todayPrevButton = document.querySelector("#today-prev");
const todayNextButton = document.querySelector("#today-next");
const todayEl = document.querySelector("#today");
const todayInfoEl = document.querySelector("#info");
const moreEl = document.querySelector("#more");
const earlierButton = document.querySelector("#show-earlier");
const scheduleActions = document.querySelector("#schedule-actions");
const moreButton = document.querySelector("#show-more");
const seasonButton = document.querySelector("#show-season");
const topExcitementHeadlineEl = document.querySelector("#top-excitement-headline");
const topExcitementEl = document.querySelector("#top-excitement");
const progressValue = document.querySelector("#progress-value");
const requestWarningEl = document.querySelector("#request-warning");
const modePicker = document.querySelector("#mode-picker");
const leagueTabs = document.querySelectorAll("#league-tabs .tab");
const teamNav = document.querySelector("#team-nav");
const teamList = document.querySelector("#team-list");
const teamListToggle = document.querySelector("#toggle-teams");
const teamLinkTemplate = document.querySelector("#template-team-link");
const standingsOverall = document.querySelector("#overall table");
const standingsEast = document.querySelector("#east table");
const standingsWest = document.querySelector("#west table");
const overallStandingsEl = document.querySelector("#overall-standings");
const conferenceStandingsWrapperEl = document.querySelector(".conference-standings-wrapper");
const conferenceStandingsEls = document.querySelectorAll(".conference-standings");
const checkboxConferenceStandings = document.querySelector(".standings-conference-toggle input");
const divisionStandingsEl = document.querySelector("#division-standings");
const divisionStandingsToggleEl = document.querySelector(".standings-division-toggle");
const checkboxDivisionStandings = document.querySelector(".standings-division-toggle input");
const teamPicker = document.querySelector("#team-picker");
const teamLink = document.querySelector("#team-link");
const broadcasterPicker = document.querySelector("#broadcaster-picker");
const broadcasterSummary = broadcasterPicker.querySelector("summary span");
const broadcasterList = broadcasterPicker.querySelector(".broadcaster-list");
const broadcasterResetButton = broadcasterPicker.querySelector("button");
const broadcasterOptionTemplate = document.querySelector("#template-broadcaster-option");
const checkboxShowScores = document.querySelector(".show-scores input");
const checkboxShowRating = document.querySelector(".show-rating input");
const checkboxHidePastGames = document.querySelector(".hide-past-games input");
const checkboxPrimetime = document.querySelector(".filter-primetime input");
const cupHeadlineEl = document.querySelector("#cup-headline");
const cupEl = document.querySelector("#cup");
const cupWestEl = document.querySelector("#cup-west");
const cupEastEl = document.querySelector("#cup-east");
const cupFinalEl = document.querySelector("#cup-final");
const playoffsHeadlineEl = document.querySelector("#playoffs-headline");
const playoffsEl = document.querySelector("#playoffs");
const westernEl = document.querySelector("#western");
const easternEl = document.querySelector("#eastern");
const finalsEl = document.querySelector("#finals");

// Constants
const RETRY_INTERVAL_MS = 60_000;
const FILTERED_PAGE_SIZE = 20;
const CUP_FINAL_HIDE_MS = 5 * 24 * 60 * 60 * 1000; // 5 days
const FORCE_SHOW_CUP_BRACKET = false;

// Load saved states
checkboxPrimetime.checked = JSON.parse(
	localStorage.getItem("nba-spielplan_primetime") || "false",
);

checkboxShowScores.checked = JSON.parse(
	localStorage.getItem("nba-spielplan_showScores") || "true",
);

checkboxShowRating.checked = JSON.parse(
	localStorage.getItem("nba-spielplan_showRating") || "true",
);

function getInitialLeague() {
	const url = new URL(globalThis.location.href);
	const urlLeague = url.searchParams.get("league");

	if (SUPPORTED_LEAGUES.has(urlLeague)) {
		localStorage.setItem(LEAGUE_STORAGE_KEY, urlLeague);
		return urlLeague;
	}

	const storedLeague = localStorage.getItem(LEAGUE_STORAGE_KEY);
	if (SUPPORTED_LEAGUES.has(storedLeague)) {
		return storedLeague;
	}

	return "nba";
}

function getInitialSelectedDay() {
	const date = new URL(globalThis.location.href).searchParams.get("date");
	if (/^\d{4}-\d{2}-\d{2}$/.test(date || "")) {
		const day = new Date(`${date}T00:00:00`);
		if (!Number.isNaN(day.getTime()) && getCalendarDayKey(day) === date) {
			return day;
		}
	}
	return getStartOfCalendarDay(new Date());
}

function getRelatedFeeds() {
	const season = activeSeason;
	const feeds = [[getStandingsUrl(currentLeague, season), handleStandingsData]];
	if (LEAGUES[currentLeague].supportsIstBracket) {
		feeds.push([
			getApiUrl("/istbracket", currentLeague, { season }),
			(json) => handleBracketData(json, "istBracketSeries"),
		]);
	}
	if (LEAGUES[currentLeague].supportsPlayoffBracket) {
		feeds.push([
			getApiUrl("/playoffbracket", currentLeague, { season }),
			(json) => handleBracketData(json, "playoffBracketSeries"),
		]);
	}
	return feeds;
}

function getStandingsPreferenceStorageKey(preference) {
	return `${LEAGUES[currentLeague].storagePrefix}_${preference}`;
}

function loadStandingsViewPreferences() {
	showConferenceStandings = localStorage.getItem(
		getStandingsPreferenceStorageKey("showConferenceStandings"),
	) === "true";
	showDivisionStandings = localStorage.getItem(
		getStandingsPreferenceStorageKey("showDivisionStandings"),
	) === "true";
}

function storeStandingsViewPreference(preference, value) {
	localStorage.setItem(getStandingsPreferenceStorageKey(preference), String(value));
}

function getCalendarDayKey(date) {
	return [
		date.getFullYear(),
		String(date.getMonth() + 1).padStart(2, "0"),
		String(date.getDate()).padStart(2, "0"),
	].join("-");
}

function getStartOfCalendarDay(date) {
	return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function addCalendarDays(date, days) {
	return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

function isSameCalendarDay(a, b) {
	return getCalendarDayKey(a) === getCalendarDayKey(b);
}

function getCalendarDayTime(date) {
	return getStartOfCalendarDay(date).getTime();
}

function hasValidLocalDate(game) {
	return game?.localDate instanceof Date && !Number.isNaN(game.localDate.getTime());
}

function getScheduleDateBounds() {
	let min = null;
	let max = null;

	scheduleGames.forEach((game) => {
		if (!hasValidLocalDate(game)) {
			return;
		}

		const day = getStartOfCalendarDay(game.localDate);

		if (!min || day < min) {
			min = day;
		}
		if (!max || day > max) {
			max = day;
		}
	});

	return { min, max };
}

function isSelectedDayToday() {
	return isSameCalendarDay(selectedDay, new Date());
}

function formatSelectedDayHeadline() {
	const today = getStartOfCalendarDay(new Date());

	if (isSameCalendarDay(selectedDay, today)) {
		return t("todayHeadline");
	}
	if (isSameCalendarDay(selectedDay, addCalendarDays(today, -1))) {
		return t("yesterdayHeadline");
	}
	if (isSameCalendarDay(selectedDay, addCalendarDays(today, 1))) {
		return t("tomorrowHeadline");
	}

	return selectedDay.toLocaleDateString(getLocale(), {
		day: "2-digit",
		month: "2-digit",
		year: "numeric",
	});
}

function updateTodayNavigation() {
	if (!todayHeadlineEl || !todayPrevButton || !todayNextButton) {
		return;
	}

	const { min, max } = getScheduleDateBounds();
	const selectedTime = selectedDay.getTime();

	todayHeadlineEl.textContent = formatSelectedDayHeadline();
	todayPrevButton.title = t("previousDay");
	todayNextButton.title = t("nextDay");
	todayPrevButton.disabled = !min || selectedTime <= min.getTime();
	todayNextButton.disabled = !max || selectedTime >= max.getTime();
}

function moveSelectedDay(days) {
	const { min, max } = getScheduleDateBounds();

	if (!min || !max) {
		return;
	}

	const nextDay = addCalendarDays(selectedDay, days);

	if (days < 0 && nextDay.getTime() < min.getTime()) {
		return;
	}
	if (days > 0 && nextDay.getTime() > max.getTime()) {
		return;
	}

	selectedDay = nextDay;
	syncScheduleUrl();
	renderTodaysGames();
	resetMoreGames();
}

function compareGameDates(a, b) {
	return a.localDate - b.localDate;
}

function getSelectedDayGames() {
	if (isSelectedDayToday()) {
		return games.today;
	}

	const selectedDayKey = getCalendarDayKey(selectedDay);
	const dayGames = scheduleGames.filter((game) => {
		return hasValidLocalDate(game) && getCalendarDayKey(game.localDate) === selectedDayKey;
	});

	return dayGames.sort(compareGameDates);
}

function getMoreViewGames() {
	const selectedDayTime = selectedDay.getTime();
	const team = teamPicker.value;
	const selectedGameIds = isSelectedDayToday() ? new Set(games.today.map((game) => game.gameId)) : null;
	let gamesToDisplay = games.finished.concat(games.today, games.scheduled).filter((game) => {
		return (!team || game.awayTeam.teamTricode === team || game.homeTeam.teamTricode === team) &&
			hasValidLocalDate(game) &&
			!selectedGameIds?.has(game.gameId) &&
			getCalendarDayTime(game.localDate) !== selectedDayTime;
	});

	if (checkboxHidePastGames.checked) {
		gamesToDisplay = gamesToDisplay.filter((game) => {
			return getCalendarDayTime(game.localDate) > selectedDayTime;
		});
	}

	if (checkboxPrimetime.checked) {
		gamesToDisplay = gamesToDisplay.filter((g) => {
			const gameHour = g.localDate.getHours() + g.localDate.getMinutes() / 60;

			// Primetime
			return gameHour >= 18 && gameHour < 24;
		});
	}

	if (selectedBroadcasters.size) {
		gamesToDisplay = gamesToDisplay.filter((game) => {
			return getBroadcastLabels(game, currentMode)
				.some((provider) => selectedBroadcasters.has(provider));
		});
	}

	return gamesToDisplay.sort(compareGameDates);
}

function getScheduleGameState(game, now) {
	return getGameState(game, { live: liveById.get(game.gameId), now, fromCache: scheduleFromCache });
}

function syncScheduleUrl(url = new URL(globalThis.location.href)) {
	url.searchParams.set("mode", currentMode);
	url.searchParams.delete("lang");
	url.searchParams.delete("region");
	if (isSelectedDayToday()) {
		url.searchParams.delete("date");
	} else {
		url.searchParams.set("date", getCalendarDayKey(selectedDay));
	}
	globalThis.history.replaceState({}, "", url);
}

function rerenderLocalizedUi() {
	lastCheckedDay = getCalendarDayKey(new Date());

	if (scheduleGames.length) {
		prepareGameData();
		updateBroadcasterPicker();
		setProgressBar();
		updateTeamPicker();
		renderTodaysGames();
		renderMoreGames();
		renderTopExcitementGames();
		updateBrackets();
	}

	if (standings) {
		renderStandings();
	}
}

function setMode(mode) {
	if (!SUPPORTED_MODES.has(mode) || mode === currentMode) {
		return;
	}

	currentMode = mode;
	saveMode(mode);
	applyPageMode(mode, modePicker);
	resetLeagueData();
	syncScheduleUrl();
	loadData();
}

function updateLeagueTabs() {
	leagueTabs.forEach((tab) => {
		tab.classList.toggle("is-active", tab.dataset.league === currentLeague);
	});
}

function updateStandingsViewControls() {
	const showOverall = currentLeague === "wnba";
	const showConferences = currentLeague !== "wnba" || showConferenceStandings;
	const showDivisionToggle = currentLeague === "nba";
	const showDivisions = showDivisionToggle && showDivisionStandings;

	overallStandingsEl.classList.toggle("hidden", !showOverall);
	conferenceStandingsWrapperEl.classList.toggle("hidden", !showConferences);
	conferenceStandingsEls.forEach((section) => {
		section.classList.toggle("hidden", !showConferences);
	});
	checkboxConferenceStandings.checked = showConferenceStandings;
	divisionStandingsToggleEl.classList.toggle("hidden", !showDivisionToggle);
	divisionStandingsEl.classList.toggle("hidden", !showDivisions);
	checkboxDivisionStandings.checked = showDivisionStandings;

	standingsWest?.classList.toggle("standings--nba", currentLeague === "nba");
	standingsEast?.classList.toggle("standings--nba", currentLeague === "nba");
}

function resetStandingsRows() {
	document.querySelectorAll(".standings tbody").forEach((tbody) => {
		tbody.replaceChildren();
	});
	divisionStandingsEl.replaceChildren();
}

function isCurrentSeasonResponse(json) {
	return typeof json?.season === "string" && (!activeSeason || json.season === activeSeason);
}

function resetSeasonDependentData() {
	resetSchedulePages();
	standings = null;
	istBracket = null;
	playoffBracket = null;
	pendingRatings.clear();
	resetStandingsRows();
	resetTopExcitementSection();
	resetCupBracket();
	resetPlayoffBracket();
	updateStandingsViewControls();
}

function resetLeagueData() {
	earlierButton.classList.add("hidden");
	scheduleActions.classList.add("hidden");
	selectedBroadcasters.clear();
	broadcasterSelectionOnOpen = null;
	broadcasterPicker.open = false;
	scoreboard.stop();
	scheduleFromCache = true;
	liveById = new Map();
	ratingCache = null;
	topExcitementByLeague.clear();
	scheduleGames = [];
	updateBroadcasterPicker();
	activeSeason = null;
	games = {
		today: [],
		finished: [],
		scheduled: [],
	};
	selectedDay = getStartOfCalendarDay(new Date());
	updateTodayNavigation();
	loadStandingsViewPreferences();
	snapshotTags = new Map();
	resetSeasonDependentData();
	refreshAt = 0;
	loading = false;
	refreshPending = false;
	todayEl.replaceChildren();
	moreEl.replaceChildren();
	progressValue.style.width = "0%";
	progressValue.textContent = "";
	updateTeamPicker();
}

function setLeague(league) {
	if (!SUPPORTED_LEAGUES.has(league) || league === currentLeague) {
		return;
	}

	currentLeague = league;
	localStorage.setItem(LEAGUE_STORAGE_KEY, currentLeague);
	const url = new URL(globalThis.location.href);
	if (currentLeague === "nba") {
		url.searchParams.delete("league");
	} else {
		url.searchParams.set("league", currentLeague);
	}
	updateLeagueTabs();
	resetLeagueData();
	syncScheduleUrl(url);
	globalThis.umami?.track("Schedule", { action: "leagueChange", league: currentLeague });
	loadData();
}

/* --------------------------------------------------------------------------------------------------
PREPARATION
---------------------------------------------------------------------------------------------------*/
function prepareGameData() {
	const now = new Date();
	const todayStart = getStartOfCalendarDay(now);
	const tomorrowStart = addCalendarDays(todayStart, 1);

	games.today = [];
	games.finished = [];
	games.scheduled = [];

	scheduleGames.forEach((game) => {
		game.localDate = new Date(game.gameDateTimeUTC);

		// Format date and time for display
		if (Number.isNaN(game.localDate.getTime())) {
			game.date = t("notScheduled");
			game.time = t("timePlaceholder");
		} else {
			game.date = game.localDate.toLocaleDateString(getLocale(), {
				weekday: "short",
				day: "2-digit",
				month: "2-digit",
				year: "numeric",
			});
			game.time = game.localDate.toLocaleTimeString(getLocale(), {
				hour: "numeric",
				minute: "2-digit",
			});
		}

		const { isPostponed, isFinal, isLive } = getScheduleGameState(game, now);
		const isToday = game.localDate >= todayStart && game.localDate < tomorrowStart;

		if (isToday || isLive) games.today.push(game);
		else if (isFinal) games.finished.push(game);
		else if (game.localDate >= tomorrowStart && !isPostponed) games.scheduled.push(game);
	});

	games.today.sort(compareGameDates);
}

/* --------------------------------------------------------------------------------------------------
PROGRESS BAR
---------------------------------------------------------------------------------------------------*/
function isRegularSeasonGame(game) {
	return game?.gameId?.startsWith(LEAGUES[currentLeague].regularSeasonPrefix) === true;
}

function getRegularSeasonProgressPercentage() {
	const teamCount = standings ? standings.east.length + standings.west.length : 0;
	if (teamCount === 0) {
		return null;
	}

	const done = (games.finished?.filter((g) => g.gameStatus === 3 && isRegularSeasonGame(g)).length ?? 0) +
		(games.today?.filter((g) => g.gameStatus === 3 && isRegularSeasonGame(g)).length ?? 0);
	const total = teamCount * LEAGUES[currentLeague].regularSeasonGamesPerTeam / 2;

	return Math.min(100, Math.floor((done * 100) / total));
}

function setProgressBar() {
	const pct = getRegularSeasonProgressPercentage();
	if (pct === null) {
		progressValue.style.width = "0%";
		progressValue.textContent = "";
		return;
	}

	progressValue.style.width = `${pct}%`;
	progressValue.textContent = `${pct}%`;
}

function showRequestWarning() {
	requestWarningEl.classList.remove("hidden");
}

function markRequestFailed() {
	requestCycleFailed = true;
	showRequestWarning();
}

function updateLive(gamesById) {
	const newFinal = games.today.some((game) =>
		game.gameStatus !== 3 && liveById.get(game.gameId)?.gameStatus !== 3 &&
		gamesById.get(game.gameId)?.gameStatus === 3
	);
	// A game can drop off the scoreboard before the new schedule arrives.
	for (const [id, previous] of liveById) {
		if (previous.gameStatus === 3 && gamesById.get(id)?.gameStatus !== 3) {
			gamesById.set(id, previous);
		}
	}
	liveById = gamesById;
	refreshLiveCards();
	if (newFinal) {
		// Keep the refresh due if the tab is hidden before a pending reload can start.
		refreshAt = 0;
		if (loading) {
			refreshPending = true;
		} else {
			loadData();
		}
	}
}

/* --------------------------------------------------------------------------------------------------
NBA CUP
---------------------------------------------------------------------------------------------------*/

function createMatchupNode(series, extraClass, options = {}) {
	const tmpl = document.getElementById("template-matchup");
	const node = tmpl.content.firstElementChild.cloneNode(true);
	if (extraClass) {
		node.classList.add(extraClass);
	}

	const teamANameEl = node.querySelector(".teamA .teamname");
	const teamBNameEl = node.querySelector(".teamB .teamname");
	const teamAScoreEl = node.querySelector(".teamA .score");
	const teamBScoreEl = node.querySelector(".teamB .score");
	const scoreMode = options.scoreMode || "game";
	const hasSeries = !!series;

	// Defensive: handle falsy series
	const status = Number(series?.nextGameStatus) || 0;
	const isFinal = status === 3;

	// Logical seeds from API
	const highId = series?.highSeedId;
	const lowId = series?.lowSeedId;
	const highCode = series?.highSeedTricode || "";
	const lowCode = series?.lowSeedTricode || "";

	// Visual bracket position from API
	const topId = series?.displayTopTeam;
	const bottomId = series?.displayBottomTeam;

	let topCode = "";
	let bottomCode = "";
	let topScoreNum = null;
	let bottomScoreNum = null;

	if (hasSeries && topId === highId) {
		// Top row = high seed
		topCode = highCode;
		topScoreNum = scoreMode === "series"
			? Number(series?.highSeedSeriesWins)
			: (isFinal ? Number(series?.highSeedScore) : null);
	} else if (hasSeries && topId === lowId) {
		// Top row = low seed
		topCode = lowCode;
		topScoreNum = scoreMode === "series"
			? Number(series?.lowSeedSeriesWins)
			: (isFinal ? Number(series?.lowSeedScore) : null);
	}

	if (hasSeries && bottomId === lowId) {
		// Bottom row = low seed
		bottomCode = lowCode;
		bottomScoreNum = scoreMode === "series"
			? Number(series?.lowSeedSeriesWins)
			: (isFinal ? Number(series?.lowSeedScore) : null);
	} else if (hasSeries && bottomId === highId) {
		// Bottom row = high seed
		bottomCode = highCode;
		bottomScoreNum = scoreMode === "series"
			? Number(series?.highSeedSeriesWins)
			: (isFinal ? Number(series?.highSeedScore) : null);
	}

	const hasTopScore = Boolean(topCode) && Number.isFinite(topScoreNum);
	const hasBottomScore = Boolean(bottomCode) && Number.isFinite(bottomScoreNum);

	teamANameEl.textContent = topCode || "";
	if (topCode) {
		teamANameEl.style.setProperty("background-color", getTeamColorValue(topCode, currentLeague, null));
	}

	teamBNameEl.textContent = bottomCode || "";
	if (bottomCode) {
		teamBNameEl.style.setProperty("background-color", getTeamColorValue(bottomCode, currentLeague, null));
	}

	// Show "-" unless we have a valid final score
	teamAScoreEl.textContent = hasTopScore ? topScoreNum : "-";
	teamBScoreEl.textContent = hasBottomScore ? bottomScoreNum : "-";

	// Only compare and mark "lower" for real final scores
	if (hasTopScore && hasBottomScore) {
		if (topScoreNum > bottomScoreNum) {
			teamBScoreEl.classList.add("lower");
		} else if (bottomScoreNum > topScoreNum) {
			teamAScoreEl.classList.add("lower");
		}
	}

	return node;
}

function resetCupBracket() {
	cupHideAt = Infinity;
	cupWestEl.replaceChildren();
	cupEastEl.replaceChildren();
	cupFinalEl.replaceChildren();
	cupEl.classList.add("hidden");
	cupHeadlineEl.classList.add("hidden");
}

function createCupAdvancementNode(series, extraClass, previousGames) {
	if (!series) {
		return createMatchupNode(series, extraClass);
	}

	const [firstWinner, secondWinner] = previousGames.map((game) =>
		Number(game?.nextGameStatus) === 3 ? game.seriesWinner : 0
	);
	const { displayTopTeam, displayBottomTeam } = series;
	// Use feeder order to break ties when the feed lists a winner in both rows.
	const duplicateTeam = displayTopTeam === displayBottomTeam;
	const showTop = displayTopTeam === firstWinner || (!duplicateTeam && displayTopTeam === secondWinner);
	const showBottom = displayBottomTeam === secondWinner || (!duplicateTeam && displayBottomTeam === firstWinner);
	return createMatchupNode({
		...series,
		displayTopTeam: showTop ? displayTopTeam : 0,
		displayBottomTeam: showBottom ? displayBottomTeam : 0,
	}, extraClass);
}

function updateCupBracket() {
	const series = istBracket?.bracket?.istBracketSeries || [];
	if (!series.length) {
		resetCupBracket();
		return;
	}

	const quarterFinals = series.filter((s) => s.roundNumber === 1);
	const semifinals = series.filter((s) => s.roundNumber === 2);
	const finalSeries = series.find((s) => s.roundNumber === 3);

	const allQuarterTeamsDecided = quarterFinals.length === 4 &&
		quarterFinals.every((s) => s.highSeedTricode && s.lowSeedTricode);

	cupHideAt = finalSeries?.nextGameDateTimeUTC && !FORCE_SHOW_CUP_BRACKET
		? Date.parse(finalSeries.nextGameDateTimeUTC) + CUP_FINAL_HIDE_MS
		: Infinity;

	if (!allQuarterTeamsDecided || Date.now() > cupHideAt) {
		resetCupBracket();
		return;
	}

	const eastQuarters = quarterFinals
		.filter((s) => s.seriesConference === "East")
		.sort((a, b) => a.displayOrderNumber - b.displayOrderNumber);
	const westQuarters = quarterFinals
		.filter((s) => s.seriesConference === "West")
		.sort((a, b) => a.displayOrderNumber - b.displayOrderNumber);

	const westSemiSeries = semifinals.find((s) => s.seriesConference === "West");
	const eastSemiSeries = semifinals.find((s) => s.seriesConference === "East");

	// empty the cup bracket first
	cupWestEl.replaceChildren();
	cupEastEl.replaceChildren();
	cupFinalEl.replaceChildren();

	// Show the cup bracket
	cupHeadlineEl.classList.remove("hidden");
	cupEl.classList.remove("hidden");

	// West Column: Quarterfinal – Semifinal – Quarterfinal
	const westTopQuarter = createMatchupNode(westQuarters[0]);
	const westBottomQuarter = createMatchupNode(westQuarters[1]);
	const westSemiNode = createCupAdvancementNode(westSemiSeries, "west-semifinal", westQuarters);
	cupWestEl.appendChild(westTopQuarter);
	cupWestEl.appendChild(westSemiNode);
	cupWestEl.appendChild(westBottomQuarter);

	// East Column: Quarterfinal – Semifinal – Quarterfinal
	const eastTopQuarter = createMatchupNode(eastQuarters[0]);
	const eastBottomQuarter = createMatchupNode(eastQuarters[1]);
	const eastSemiNode = createCupAdvancementNode(eastSemiSeries, "east-semifinal", eastQuarters);
	cupEastEl.appendChild(eastTopQuarter);
	cupEastEl.appendChild(eastSemiNode);
	cupEastEl.appendChild(eastBottomQuarter);

	// Final in the middle
	const finalNode = createCupAdvancementNode(finalSeries, "final", [westSemiSeries, eastSemiSeries]);
	cupFinalEl.appendChild(finalNode);
}

function resetPlayoffBracket() {
	westernEl.replaceChildren();
	easternEl.replaceChildren();
	finalsEl.replaceChildren();
	delete playoffsEl.dataset.bracketLayout;
	playoffsEl.classList.add("hidden");
	playoffsHeadlineEl.classList.add("hidden");
}

function createPlayoffMatchup(series, classes, options = {}) {
	const node = createMatchupNode(series, null, options);
	node.classList.add(...classes);
	return node;
}

function appendPlayoffSide(columnEl, side, firstRoundSeries, semifinals, finalSeries) {
	const sortedFirstRound = firstRoundSeries
		.slice()
		.sort((a, b) => a.displayOrderNumber - b.displayOrderNumber);
	const sortedSemifinals = semifinals
		.slice()
		.sort((a, b) => a.displayOrderNumber - b.displayOrderNumber);
	const playoffOptions = { scoreMode: "series" };
	const outerBracketClass = side === "left" ? "outer-bracket-left" : "outer-bracket-right";
	const centerConnectorClass = side === "left" ? "center-connector-left" : "center-connector-right";

	columnEl.appendChild(
		createPlayoffMatchup(
			sortedFirstRound[0],
			["round-1", "pair-a", "slot-top"],
			playoffOptions,
		),
	);
	columnEl.appendChild(
		createPlayoffMatchup(
			sortedSemifinals[0],
			["round-2", "pair-a", "slot-top", "semi-conference-finals", outerBracketClass],
			playoffOptions,
		),
	);
	columnEl.appendChild(
		createPlayoffMatchup(
			sortedFirstRound[1],
			["round-1", "pair-a", "slot-bottom"],
			playoffOptions,
		),
	);
	columnEl.appendChild(
		createPlayoffMatchup(
			finalSeries,
			["round-3", "conference-finals", centerConnectorClass],
			playoffOptions,
		),
	);
	columnEl.appendChild(
		createPlayoffMatchup(
			sortedFirstRound[2],
			["round-1", "pair-b", "slot-top"],
			playoffOptions,
		),
	);
	columnEl.appendChild(
		createPlayoffMatchup(
			sortedSemifinals[1],
			["round-2", "pair-b", "slot-bottom", "semi-conference-finals", outerBracketClass],
			playoffOptions,
		),
	);
	columnEl.appendChild(
		createPlayoffMatchup(
			sortedFirstRound[3],
			["round-1", "pair-b", "slot-bottom"],
			playoffOptions,
		),
	);
}

function updatePlayoffBracket() {
	const series = playoffBracket?.bracket?.playoffBracketSeries || [];
	if (!series.length) {
		resetPlayoffBracket();
		return;
	}

	westernEl.replaceChildren();
	easternEl.replaceChildren();
	finalsEl.replaceChildren();
	westernEl.classList.add("conference-west");
	westernEl.classList.remove("conference-east");

	if (currentLeague === "wnba") {
		const firstRound = series.filter((s) => s.roundNumber === 1);
		const semifinals = series.filter((s) => s.roundNumber === 2);
		const wnbaFinals = series.find((s) => s.roundNumber === 3);

		playoffsEl.dataset.bracketLayout = "single-side";
		appendPlayoffSide(westernEl, "left", firstRound, semifinals, wnbaFinals);
		playoffsHeadlineEl.classList.remove("hidden");
		playoffsEl.classList.remove("hidden");
		return;
	}

	const westFirstRound = series.filter((s) => (
		s.roundNumber === 1 && s.seriesConference === "West"
	));
	const eastFirstRound = series.filter((s) => (
		s.roundNumber === 1 && s.seriesConference === "East"
	));
	const westSemifinals = series.filter((s) => (
		s.roundNumber === 2 && s.seriesConference === "West"
	));
	const eastSemifinals = series.filter((s) => (
		s.roundNumber === 2 && s.seriesConference === "East"
	));
	const westConferenceFinal = series.find((s) => (
		s.roundNumber === 3 && s.seriesConference === "West"
	));
	const eastConferenceFinal = series.find((s) => (
		s.roundNumber === 3 && s.seriesConference === "East"
	));
	const nbaFinals = series.find((s) => s.roundNumber === 4);

	delete playoffsEl.dataset.bracketLayout;
	easternEl.classList.add("conference-east");
	easternEl.classList.remove("conference-west");

	playoffsHeadlineEl.classList.remove("hidden");
	playoffsEl.classList.remove("hidden");

	appendPlayoffSide(westernEl, "left", westFirstRound, westSemifinals, westConferenceFinal);
	appendPlayoffSide(
		easternEl,
		"right",
		eastFirstRound,
		eastSemifinals,
		eastConferenceFinal,
	);
	finalsEl.appendChild(createPlayoffMatchup(nbaFinals, ["round-4"], { scoreMode: "series" }));
}

function updateBrackets() {
	if (LEAGUES[currentLeague].supportsIstBracket) {
		updateCupBracket();
	} else {
		resetCupBracket();
	}

	if (LEAGUES[currentLeague].supportsPlayoffBracket) {
		updatePlayoffBracket();
	} else {
		resetPlayoffBracket();
	}
}

/* --------------------------------------------------------------------------------------------------
TODAY
---------------------------------------------------------------------------------------------------*/
function renderEmptyTodayState() {
	const template = document.querySelector("#template-empty-today");
	const clone = template.content.cloneNode(true);
	const emptyState = clone.querySelector(".empty-state");
	const textEl = clone.querySelector(".empty-state-text");
	const ctaEl = clone.querySelector(".empty-state .action-link");

	emptyState.querySelector(".empty-state-title").textContent = isSelectedDayToday()
		? t("noGamesToday")
		: t("noGamesSelectedDay");
	textEl.textContent = t("emptyStateLead");
	ctaEl.href = BUCKETS_URL;
	ctaEl.textContent = t("emptyStateCta");

	todayEl.appendChild(clone);
}

function getFinalLabel(game, date, pendingExcitementRatings) {
	if (!checkboxShowRating.checked) {
		return t("final");
	}
	const cachedScore = ratingCache.get(game.gameId);
	if (cachedScore !== undefined) {
		return formatExcitementRating(cachedScore);
	}
	if (!canRefresh() || scheduleFromCache) {
		return t("final");
	}

	// A schedule refresh can replace the card while its rating is still loading.
	const cacheKey = `${currentLeague}:${game.gameId}`;
	let request = pendingRatings.get(cacheKey);
	if (!request) {
		request = { gameId: game.gameId, cacheKey };
		pendingRatings.set(cacheKey, request);
		pendingExcitementRatings.push(request);
	}
	request.element = date;
	return request.waiting ? t("final") : "…";
}

function renderGameCardState(card, game, state, pendingExcitementRatings = null) {
	const { isLive, isFinal, isPostponed } = state;
	const selected = pendingExcitementRatings !== null;
	const date = card.querySelector(".date");
	date.classList.toggle("live", isLive);
	if (isLive) {
		setCardText(date, getLiveLabel(state.current));
	} else if (isFinal && selected) {
		setCardText(date, getFinalLabel(game, date, pendingExcitementRatings));
	} else {
		setCardText(date, isPostponed ? "PPD" : selected ? game.time : t("scheduledTime", { time: game.time }));
	}

	const showScores = checkboxShowScores.checked && (isLive || isFinal);
	updateCardTeams(card, game, state, currentLeague, showScores);

	// Only today's games can change between schedule refreshes, whichever list contains the card.
	if (games.today.includes(game)) {
		liveCards.set(game, { card, state });
	}
}

function syncGameFeeds(needsPolling, pendingExcitementRatings) {
	if (pendingExcitementRatings.length) {
		hydrateExcitementRatings(pendingExcitementRatings, ratingCache).catch((error) => {
			console.warn("Excitement ratings could not be hydrated:", error);
		});
	}

	if (needsPolling === scoreboard.running) {
		return;
	}
	if (needsPolling) {
		scoreboard.start(currentLeague);
	} else {
		scoreboard.stop();
	}
}

function refreshLiveCards() {
	const now = new Date();
	const pendingExcitementRatings = [];
	let needsPolling = false;
	for (const game of games.today) {
		const state = getScheduleGameState(game, now);
		needsPolling ||= state.isLive;
		const entry = liveCards.get(game);
		if (!entry?.card.isConnected) {
			continue;
		}

		const { card, state: previous } = entry;
		const scoresChanged = checkboxShowScores.checked &&
			(state.homeScore !== previous.homeScore || state.awayScore !== previous.awayScore);
		const statusChanged = state.isLive !== previous.isLive || state.isFinal !== previous.isFinal ||
			state.isPostponed !== previous.isPostponed;
		const clockChanged = state.isLive && state.current !== previous.current &&
			getLiveLabel(state.current) !== getLiveLabel(previous.current);
		if (!scoresChanged && !statusChanged && !clockChanged) {
			continue;
		}
		renderGameCardState(card, game, state, card.parentElement === todayEl ? pendingExcitementRatings : null);
	}
	syncGameFeeds(needsPolling, pendingExcitementRatings);
}

function renderTodaysGames() {
	todayEl.replaceChildren();
	updateTodayNavigation();

	const now = new Date();
	const selectedGames = getSelectedDayGames();
	const needsPolling = games.today.some((game) => getScheduleGameState(game, now).isLive);
	const pendingExcitementRatings = [];

	todayInfoEl.classList.toggle("hidden", selectedGames.length === 0);

	if (selectedGames.length > 0) {
		selectedGames.forEach((g) => {
			const state = getScheduleGameState(g, now);
			const card = createGameCard(g, currentLeague, currentMode, true);
			renderGameCardState(card, g, state, pendingExcitementRatings);
			todayEl.appendChild(card);
		});
	} else {
		renderEmptyTodayState();
	}

	syncGameFeeds(needsPolling, pendingExcitementRatings);
}

function formatExcitementRating(score) {
	return `${(score / 10).toFixed(1)}/10`;
}

async function hydrateExcitementRatings(ratings, cache, retry = false) {
	if (!ratings.length) {
		return;
	}
	let missing = [];
	try {
		missing = await fetchRatings(cache, ratings.map(({ gameId }) => gameId));
	} catch (error) {
		console.warn("Game ratings unavailable:", error);
		markRequestFailed();
	}

	const waiting = [];
	for (const request of ratings) {
		const { gameId, cacheKey, element } = request;
		if (pendingRatings.get(cacheKey) !== request) {
			continue;
		}
		if (element.isConnected && cache === ratingCache) {
			const score = cache.get(gameId);
			element.textContent = score === undefined ? t("final") : formatExcitementRating(score);
			if (!retry && score === undefined && missing.includes(gameId)) {
				request.waiting = true;
				waiting.push(request);
				continue;
			}
		}
		pendingRatings.delete(cacheKey);
	}
	if (!waiting.length) {
		return;
	}
	await new Promise((resolve) => setTimeout(resolve, LIVE_REFRESH_INTERVAL_MS));
	const remaining = waiting.filter((request) => {
		if (pendingRatings.get(request.cacheKey) !== request) {
			return false;
		}
		if (
			canRefresh() && !scheduleFromCache && cache === ratingCache && request.element.isConnected &&
			cache.get(request.gameId) === undefined
		) {
			return true;
		}
		pendingRatings.delete(request.cacheKey);
		return false;
	});
	await hydrateExcitementRatings(remaining, cache, true);
}

/* --------------------------------------------------------------------------------------------------
MORE GAMES
---------------------------------------------------------------------------------------------------*/

function getBroadcasterSelection() {
	return Array.from(selectedBroadcasters).sort().join(" · ") || "all";
}

function updateBroadcasterSummary() {
	broadcasterSummary.textContent = selectedBroadcasters.size
		? Array.from(selectedBroadcasters).sort((a, b) => a.localeCompare(b, getLocale())).join(" · ")
		: t("allBroadcasters");
}

function updateBroadcasterPicker() {
	const providers = Array.from(
		new Set(
			scheduleGames.flatMap((game) => {
				return getBroadcastLabels(game, currentMode);
			}),
		),
	).sort((a, b) => a.localeCompare(b, getLocale()));

	for (const provider of selectedBroadcasters) {
		if (!providers.includes(provider)) {
			selectedBroadcasters.delete(provider);
			broadcasterSelectionOnOpen = null;
		}
	}

	broadcasterPicker.classList.toggle("hidden", providers.length === 0);
	if (!providers.length) {
		broadcasterPicker.open = false;
	}
	broadcasterList.replaceChildren();
	providers.forEach((provider) => {
		const option = broadcasterOptionTemplate.content.cloneNode(true);
		const input = option.querySelector("input");
		option.querySelector(".name").textContent = provider;
		input.value = provider;
		input.checked = selectedBroadcasters.has(provider);
		broadcasterList.appendChild(option);
	});
	updateBroadcasterSummary();
}

function getTeams() {
	const teams = new Map();
	const addTeam = (team) => {
		if (!team?.teamTricode) {
			return;
		}

		const code = team.teamTricode;
		const name = `${team.teamCity || ""} ${team.teamName || ""}`.trim() || code;
		teams.set(code, { code, name });
	};

	standings?.east.forEach(addTeam);
	standings?.west.forEach(addTeam);

	if (!teams.size && scheduleGames.length) {
		scheduleGames.forEach((game) => {
			addTeam(game.awayTeam);
			addTeam(game.homeTeam);
		});
	}

	return Array.from(teams.values()).sort((a, b) => a.name.localeCompare(b.name));
}

function updateTeamScroll() {
	teamList.classList.toggle("has-more", teamList.scrollWidth - teamList.clientWidth - teamList.scrollLeft > 1);
}

function updateTeamListLayout() {
	const multipleRows = teamList.firstElementChild?.offsetTop !== teamList.lastElementChild?.offsetTop;
	const canToggle = multipleRows || teamList.scrollWidth > teamList.clientWidth;
	if (!canToggle) {
		teamList.classList.remove("is-expanded");
	}
	teamListToggle.classList.toggle("hidden", !canToggle);
	teamListToggle.textContent = t(teamList.classList.contains("is-expanded") ? "showFewerTeams" : "showAllTeams");
	updateTeamScroll();
}

function renderTeamNavigation(teams) {
	const leagueTeams = teams.filter(({ code }) => isLeagueTeam(code, currentLeague));
	// Keep focus and scroll position when a standings refresh only changes records.
	if (
		leagueTeams.length === teamList.childElementCount &&
		leagueTeams.every(({ code, name }, index) =>
			teamList.children[index].textContent === code && teamList.children[index].title === name
		)
	) {
		return;
	}

	const links = leagueTeams.map(({ code, name }) => {
		const link = teamLinkTemplate.content.firstElementChild.cloneNode(true);
		link.href = getDetailPageUrl("team", code, currentLeague, currentMode);
		link.title = name;
		link.style.setProperty("--team-color", getTeamColorValue(code, currentLeague));
		link.querySelector("span").textContent = code;
		const logo = link.querySelector("img");
		logo.alt = name;
		setTeamLogo(logo, code, currentLeague);
		return link;
	});
	teamList.replaceChildren(...links);
	teamNav.classList.toggle("hidden", !links.length);
	teamList.scrollLeft = 0;
	updateTeamListLayout();
}

function updateTeamPicker() {
	if (!teamPicker) {
		return;
	}

	const selectedTeam = teamPicker.value;
	const teams = getTeams();
	teamPicker.replaceChildren();

	const allOption = document.createElement("option");
	allOption.value = "";
	allOption.textContent = t("allTeams");
	teamPicker.appendChild(allOption);

	teams.forEach(({ code, name }) => {
		const option = document.createElement("option");
		option.value = code;
		option.textContent = name;
		teamPicker.appendChild(option);
	});

	if (teams.some(({ code }) => code === selectedTeam)) {
		teamPicker.value = selectedTeam;
	}
	updateTeamLink();
	renderTeamNavigation(teams);
}

function updateTeamLink() {
	const code = teamPicker.value;
	teamLink.classList.toggle("hidden", !code || !isLeagueTeam(code, currentLeague));
	teamLink.href = getDetailPageUrl("team", code, currentLeague, currentMode);
}

function renderMoreEmptyState() {
	const emptyState = document.createElement("div");
	emptyState.classList.add("empty-state");
	emptyState.textContent = t("noMoreScheduledGames");
	moreEl.appendChild(emptyState);
}

function resetSchedulePages() {
	earlierPages = 1;
	laterPages = 1;
}

function resetMoreGames() {
	resetSchedulePages();
	renderMoreGames();
}

// Both directions start with the games closest to the selected day.
function getVisibleGames(items, direction, pages, byCount) {
	if (teamPicker.value || pages === Infinity) {
		return items;
	}
	if (byCount) {
		return items.slice(0, pages * FILTERED_PAGE_SIZE);
	}

	let boundary = selectedDay;
	let count = 0;
	for (let page = 0; page < pages && count < items.length; page++) {
		boundary = addCalendarDays(boundary, direction * 7);
		const nextDay = getStartOfCalendarDay(items[count].localDate);
		// Skip empty weeks during season breaks.
		if ((nextDay - boundary) * direction > 0) {
			boundary = addCalendarDays(nextDay, direction * 6);
		}
		while (count < items.length && (getCalendarDayTime(items[count].localDate) - boundary) * direction <= 0) {
			count++;
		}
	}
	return items.slice(0, count);
}

function renderMoreGames() {
	let dateHeadline = "";
	let jumpLinkInserted = false;
	moreEl.replaceChildren();

	const selectedDayTime = selectedDay.getTime();
	const matches = getMoreViewGames();
	const earlier = matches.filter((game) => game.localDate < selectedDay).reverse();
	const later = matches.filter((game) => game.localDate > selectedDay);
	const byCount = checkboxPrimetime.checked || selectedBroadcasters.size > 0;
	const visibleEarlier = getVisibleGames(earlier, -1, earlierPages, byCount);
	const visibleLater = getVisibleGames(later, 1, laterPages, byCount);
	const earlierCount = Math.min(FILTERED_PAGE_SIZE, earlier.length - visibleEarlier.length);
	const laterCount = Math.min(FILTERED_PAGE_SIZE, later.length - visibleLater.length);
	earlierButton.classList.toggle("hidden", earlierCount === 0);
	moreButton.classList.toggle("hidden", laterCount === 0);
	scheduleActions.classList.toggle("hidden", earlierCount === 0 && laterCount === 0);
	earlierButton.textContent = byCount
		? t(earlierCount === 1 ? "showEarlierGame" : "showEarlierGames", { count: earlierCount })
		: t("showEarlierDays");
	moreButton.textContent = byCount
		? t(laterCount === 1 ? "showMoreGame" : "showMoreGames", { count: laterCount })
		: t("showMoreDays");

	const gamesToDisplay = visibleEarlier.reverse().concat(visibleLater);
	if (!gamesToDisplay.length) {
		renderMoreEmptyState();
		return;
	}

	gamesToDisplay.forEach((g) => {
		if (dateHeadline === "" || dateHeadline !== g.date) {
			dateHeadline = g.date;
			const h3El = document.createElement("h3");
			const headlineText = document.createTextNode(g.date);
			h3El.dataset.timestamp = g.localDate.getTime();
			h3El.appendChild(headlineText);
			moreEl.appendChild(h3El);

			if (
				!checkboxHidePastGames.checked &&
				!jumpLinkInserted &&
				getCalendarDayTime(g.localDate) > selectedDayTime
			) {
				const anchorTop = document.createElement("div");
				anchorTop.classList.add("jump-link");
				const anchorLink = document.createElement("a");
				anchorLink.classList.add("action-link");
				anchorLink.textContent = isSelectedDayToday() ? t("jumpToToday") : t("jumpToSelectedDay");
				anchorTop.appendChild(anchorLink);
				anchorLink.href = "#today-headline";
				moreEl.insertBefore(anchorTop, h3El);
				jumpLinkInserted = true;
			}
		}

		const card = createGameCard(g, currentLeague, currentMode);
		renderGameCardState(card, g, getScheduleGameState(g));
		moreEl.appendChild(card);
	});
}

function resetTopExcitementSection() {
	topExcitementEl.replaceChildren();
	topExcitementEl.classList.add("hidden");
	topExcitementHeadlineEl.classList.add("hidden");
}

function formatTopExcitementGameDate(item) {
	const gameDate = new Date(item.gameDateTimeUTC);

	if (Number.isNaN(gameDate.getTime())) {
		return t("notScheduled");
	}

	return gameDate.toLocaleDateString(getLocale(), {
		day: "2-digit",
		month: "2-digit",
		year: "2-digit",
	});
}

function renderTopExcitementCard(item) {
	const template = document.querySelector("#template-top-excitement");
	const clone = template.content.cloneNode(true);
	const card = clone.querySelector(".card");
	const scheduleGame = scheduleGames.find((game) => game.gameId === item.gameId);
	const matchupColors = getMatchupColors(item.awayTeam?.teamTricode, item.homeTeam?.teamTricode, currentLeague);

	clone.querySelector(".rating").textContent = formatExcitementRating(Number(item.excitement));
	clone.querySelector(".date").textContent = formatTopExcitementGameDate(item);
	clone.querySelector(".game-label").textContent = getGameLabel(item);

	const homeScore = Number(item.homeScore);
	const awayScore = Number(item.awayScore);
	const hasScores = Number.isFinite(homeScore) && Number.isFinite(awayScore);
	const sides = [
		[".visiting-team", item.awayTeam, awayScore, homeScore],
		[".home-team", item.homeTeam, homeScore, awayScore],
	];
	for (const [selector, team, score, other] of sides) {
		const side = card.querySelector(selector);
		const code = team?.teamTricode || "";
		const color = matchupColors?.[code]?.hex ?? getTeamColorValue(code, currentLeague, null);
		side.querySelector(".color").style.setProperty("--team-color", color);
		side.querySelector(".name").textContent = `${team?.teamCity || ""} ${team?.teamName || ""}`.trim();
		side.querySelector(".abbr").textContent = code;
		const points = side.querySelector(".score");
		points.textContent = Number.isFinite(score) ? score : "";
		points.classList.toggle("lower", hasScores && score < other);
	}

	if (scheduleGame) {
		card.dataset.gameId = item.gameId;
		card.href = getDetailPageUrl("game", item.gameId, currentLeague, currentMode);
	}

	return clone;
}

function renderTopExcitementGames() {
	const topExcitement = topExcitementByLeague.get(currentLeague);
	const items = Array.isArray(topExcitement?.items)
		? topExcitement.items.filter((item) => Number.isFinite(Number(item.excitement)))
		: [];

	resetTopExcitementSection();

	if (getRegularSeasonProgressPercentage() !== 100 || items.length === 0) {
		return;
	}

	items.forEach((item) => {
		topExcitementEl.appendChild(renderTopExcitementCard(item));
	});

	topExcitementHeadlineEl.classList.remove("hidden");
	topExcitementEl.classList.remove("hidden");
}

async function loadTopExcitementGames() {
	const leagueId = currentLeague;
	if (getRegularSeasonProgressPercentage() !== 100) {
		resetTopExcitementSection();
		return;
	}

	if (topExcitementByLeague.has(leagueId)) {
		renderTopExcitementGames();
		return;
	}

	if (!canRefresh() || scheduleFromCache) {
		return;
	}

	try {
		const data = await fetchApi(getApiUrl("/top-excitement", leagueId, { limit: 10 }));
		if (!ratingCache?.matches(data)) {
			return;
		}
		const items = Array.isArray(data?.items) ? data.items : [];

		if (!items.length) {
			if (currentLeague === leagueId) {
				resetTopExcitementSection();
			}
			return;
		}

		ratingCache.save(items.map((item) => [item.gameId, item.excitement]));
		topExcitementByLeague.set(leagueId, { items });

		if (currentLeague === leagueId) {
			renderTopExcitementGames();
		}
	} catch (error) {
		console.warn("Top excitement games could not be loaded:", error);

		if (currentLeague === leagueId) {
			topExcitementByLeague.delete(leagueId);
			resetTopExcitementSection();
		}
	}
}

function scrollToLastPastHeadline() {
	const headlines = moreEl.querySelectorAll("h3");
	if (!headlines.length) return;

	let bestHeadline = null;
	let bestTimestamp = null;
	const selectedDayTime = selectedDay.getTime();

	headlines.forEach((h3) => {
		const timestamp = Number(h3.dataset.timestamp);
		if (!timestamp) return;

		// Find the latest date group before the selected day
		if (timestamp < selectedDayTime && (!bestTimestamp || timestamp > bestTimestamp)) {
			bestTimestamp = timestamp;
			bestHeadline = h3;
		}
	});

	if (bestHeadline) {
		bestHeadline.scrollIntoView({
			behavior: "smooth",
			block: "start",
		});
	}
}

/* --------------------------------------------------------------------------------------------------
STANDINGS
---------------------------------------------------------------------------------------------------*/

function getOverallStandingsData() {
	return standings.east.concat(standings.west).sort((a, b) => {
		const aRank = Number(a.playoffRank) || Number.POSITIVE_INFINITY;
		const bRank = Number(b.playoffRank) || Number.POSITIVE_INFINITY;

		if (aRank !== bRank) {
			return aRank - bRank;
		}

		if (b.winPct !== a.winPct) {
			return b.winPct - a.winPct;
		}

		if (b.wins !== a.wins) {
			return b.wins - a.wins;
		}

		if (a.losses !== b.losses) {
			return a.losses - b.losses;
		}

		if (b.diff !== a.diff) {
			return b.diff - a.diff;
		}

		return a.teamTricode.localeCompare(b.teamTricode);
	});
}

function createStandingsTable() {
	const table = document.createElement("table");
	const thead = document.createElement("thead");
	const tbody = document.createElement("tbody");
	const headerRow = document.createElement("tr");
	const headers = [
		"",
		t("standingsTeam"),
		"W-L",
		"GB",
		"STR",
		t("standingsHome"),
		t("standingsAway"),
	];

	table.className = "standings";

	headers.forEach((label) => {
		const th = document.createElement("th");
		th.textContent = label;
		headerRow.appendChild(th);
	});

	thead.appendChild(headerRow);
	table.append(thead, tbody);

	return table;
}

function renderStandingsTable(table, data, options = {}) {
	const rankKey = options.rankKey || null;
	const gbKey = options.gbKey || "gb";
	const tbody = table.querySelector("tbody");
	const rows = data.map((team, index) => {
		const row = document.createElement("tr");
		row.style.setProperty("--team-color", getTeamColorValue(team.teamTricode, currentLeague, null));

		[
			rankKey ? team[rankKey] || index + 1 : index + 1,
			team.teamTricode,
			`${team.wins}-${team.losses}`,
			team[gbKey] ?? team.gb,
			team.streak,
			team.home,
			team.away,
		].forEach((value, column) => {
			const cell = document.createElement("td");
			if (column === 1) {
				const link = document.createElement("a");
				link.href = getDetailPageUrl("team", team.teamTricode, currentLeague, currentMode);
				link.textContent = value;
				cell.appendChild(link);
			} else {
				cell.textContent = value;
			}
			row.appendChild(cell);
		});

		return row;
	});

	tbody.replaceChildren(...rows);
}

function renderDivisionStandings() {
	divisionStandingsEl.replaceChildren();

	if (currentLeague !== "nba") {
		return;
	}

	NBA_DIVISION_ORDER.forEach((division) => {
		const data = standings.divisions?.[division];

		if (!data?.length) {
			return;
		}

		const section = document.createElement("div");
		const heading = document.createElement("h3");
		const tableWrapper = document.createElement("div");
		const table = createStandingsTable();

		section.className = "division-standings";
		heading.textContent = division;
		tableWrapper.className = "division-standings-table";

		renderStandingsTable(table, data, {
			rankKey: "divisionRank",
			gbKey: "divisionGb",
		});

		tableWrapper.appendChild(table);
		section.append(heading, tableWrapper);
		divisionStandingsEl.appendChild(section);
	});
}

function renderStandings() {
	updateStandingsViewControls();
	renderStandingsTable(standingsOverall, getOverallStandingsData(), {
		rankKey: "playoffRank",
		gbKey: "leagueGb",
	});
	renderStandingsTable(standingsWest, standings.west);
	renderStandingsTable(standingsEast, standings.east);
	renderDivisionStandings();
}

/* --------------------------------------------------------------------------------------------------
DATA HANDLERS
---------------------------------------------------------------------------------------------------*/

function handleScheduleData(json, fromCache = true) {
	const { season, games: items } = getScheduleData(json);
	if (activeSeason && activeSeason !== season) {
		console.log("Active season changed", activeSeason, season);
		snapshotTags.clear();
		topExcitementByLeague.delete(currentLeague);
		resetSeasonDependentData();
	}
	if (season !== ratingCache?.season) {
		ratingCache = createRatingCache(currentLeague, season);
	}
	activeSeason = season;
	scheduleGames = items;
	scheduleFromCache = fromCache || !navigator.onLine;

	prepareGameData();
	updateBroadcasterPicker();
	if (!standings) {
		updateTeamPicker();
	}
	setProgressBar();
	renderTodaysGames();
	renderMoreGames();
	loadTopExcitementGames();
	updateBrackets();
}

function handleStandingsData(json) {
	if (
		!isCurrentSeasonResponse(json) ||
		!Array.isArray(json.east) ||
		!Array.isArray(json.west)
	) {
		throw new Error("Standings data not available");
	}

	standings = json;
	setProgressBar();
	loadTopExcitementGames();
	updateTeamPicker();
	renderStandings();
}

function handleBracketData(json, seriesKey) {
	const available = isCurrentSeasonResponse(json) && json.available !== false &&
		Array.isArray(json.bracket?.[seriesKey]);
	if (seriesKey === "istBracketSeries") {
		istBracket = available ? json : null;
		updateCupBracket();
	} else {
		playoffBracket = available ? json : null;
		updatePlayoffBracket();
	}
}

async function loadData() {
	if (loading || document.hidden) {
		return;
	}
	loading = true;
	requestCycleFailed = false;
	const tags = snapshotTags;
	const scheduleUrl = getScheduleUrl(currentLeague, MODES[currentMode].broadcastRegion);

	// Switching league or region replaces the map, even if the user quickly switches back.
	const restore = async (url, apply) => {
		if (!tags.has(url)) {
			const tag = await readSnapshot(url, (json) => tags === snapshotTags && apply(json));
			tags.set(url, tag);
		}
	};
	const refresh = async (url, apply) => {
		try {
			const result = await refreshSnapshot(url, tags.get(url), (json, stale) => {
				if (tags !== snapshotTags) {
					return false;
				}
				if (url !== scheduleUrl && !isCurrentSeasonResponse(json)) {
					throw new Error("Season changed during refresh");
				}
				return apply(json, stale);
			});
			if (tags !== snapshotTags) {
				return;
			}
			tags.set(url, result.etag);
			refreshAt = Math.min(refreshAt, result.refreshAt);
			if (result.stale) {
				markRequestFailed();
			}
			return !result.stale;
		} catch (error) {
			if (tags === snapshotTags) {
				console.warn("Data refresh failed:", url, error);
				refreshAt = Math.min(refreshAt, Date.now() + RETRY_INTERVAL_MS);
				markRequestFailed();
			}
			return false;
		}
	};

	try {
		await restore(scheduleUrl, handleScheduleData);
		if (tags === snapshotTags && activeSeason) {
			await Promise.all(getRelatedFeeds().map(([url, apply]) => restore(url, apply)));
		}
		if (tags !== snapshotTags || !canRefresh()) {
			if (!navigator.onLine) {
				showRequestWarning();
			}
			return;
		}
		refreshAt = Infinity;
		const fresh = await refresh(scheduleUrl, handleScheduleData);
		if (tags !== snapshotTags) {
			return;
		}
		// A 304 confirms the local copy without calling handleScheduleData again.
		const fromCache = !fresh || !navigator.onLine;
		if (scheduleGames.length && scheduleFromCache !== fromCache) {
			scheduleFromCache = fromCache;
			rerenderLocalizedUi();
			loadTopExcitementGames();
		}
		if (!fresh || !activeSeason) {
			return;
		}
		if (!canRefresh()) {
			// The schedule deadline does not cover the related feeds we skipped.
			refreshAt = 0;
			return;
		}
		await Promise.all(getRelatedFeeds().map(([url, apply]) => refresh(url, apply)));
		if (tags !== snapshotTags || !canRefresh()) {
			return;
		}
		if (!requestCycleFailed) {
			requestWarningEl.classList.add("hidden");
		}
	} finally {
		if (tags === snapshotTags) {
			loading = false;
			if (refreshPending) {
				refreshPending = false;
				loadData();
			}
		}
	}
}

function refreshIfDue() {
	if (!canRefresh()) {
		return;
	}
	if (lastCheckedDay !== getCalendarDayKey(new Date())) {
		rerenderLocalizedUi();
	} else {
		refreshLiveCards();
	}
	if (Date.now() > cupHideAt) {
		resetCupBracket();
	}
	if (Date.now() >= refreshAt) {
		loadData();
	}
}

function init() {
	initServiceWorker({
		useServiceWorker: USE_SERVICE_WORKER,
		autoReloadOnSwUpdate: AUTO_RELOAD_ON_SW_UPDATE,
	});

	loadStandingsViewPreferences();
	saveMode(currentMode);
	applyPageMode(currentMode, modePicker);
	syncScheduleUrl();
	updateLeagueTabs();
	updateStandingsViewControls();
	updateTeamPicker();
	globalThis.umami?.track("Schedule", {
		action: "init",
		league: currentLeague,
		mode: currentMode,
		language: MODES[currentMode].language,
		broadcastRegion: MODES[currentMode].broadcastRegion,
		showScores: checkboxShowScores.checked,
		showExcitementRating: checkboxShowRating.checked,
		hidePastGames: checkboxHidePastGames.checked,
		primeTimeOnly: checkboxPrimetime.checked,
		showConferenceStandings,
		showDivisionStandings,
	});
	todayPrevButton.addEventListener("click", () => {
		moveSelectedDay(-1);
	});
	todayNextButton.addEventListener("click", () => {
		moveSelectedDay(1);
	});
	document.addEventListener("touchstart", function () {}, false);
	modePicker.addEventListener("change", () => {
		setMode(modePicker.value);
	});
	leagueTabs.forEach((tab) => {
		tab.addEventListener("click", () => {
			setLeague(tab.dataset.league);
		});
	});
	teamListToggle.addEventListener("click", () => {
		teamList.classList.toggle("is-expanded");
		updateTeamListLayout();
	});
	teamList.addEventListener("scroll", updateTeamScroll);
	new ResizeObserver(updateTeamListLayout).observe(teamList);
	checkboxConferenceStandings.addEventListener("change", () => {
		showConferenceStandings = checkboxConferenceStandings.checked;
		storeStandingsViewPreference("showConferenceStandings", showConferenceStandings);
		updateStandingsViewControls();
	});
	checkboxDivisionStandings.addEventListener("change", () => {
		showDivisionStandings = checkboxDivisionStandings.checked;
		storeStandingsViewPreference("showDivisionStandings", showDivisionStandings);
		updateStandingsViewControls();
	});
	broadcasterPicker.addEventListener("toggle", () => {
		const selection = getBroadcasterSelection();
		if (broadcasterPicker.open) {
			broadcasterSelectionOnOpen = selection;
			return;
		}

		const selectionChanged = broadcasterSelectionOnOpen !== null && broadcasterSelectionOnOpen !== selection;
		broadcasterSelectionOnOpen = null;
		if (selectionChanged) {
			globalThis.umami?.track("Schedule", {
				action: "broadcasterFilter",
				broadcasters: selection,
				league: currentLeague,
				mode: currentMode,
			});
		}
	});
	broadcasterList.addEventListener("change", (event) => {
		const input = event.target;
		if (input.checked) {
			selectedBroadcasters.add(input.value);
		} else {
			selectedBroadcasters.delete(input.value);
		}
		updateBroadcasterSummary();
		resetMoreGames();
	});
	broadcasterResetButton.addEventListener("click", () => {
		selectedBroadcasters.clear();
		broadcasterList.querySelectorAll("input").forEach((input) => {
			input.checked = false;
		});
		updateBroadcasterSummary();
		resetMoreGames();
	});
	document.addEventListener("click", (event) => {
		if (!broadcasterPicker.contains(event.target)) {
			broadcasterPicker.open = false;
		}
	});
	document.addEventListener("keydown", (event) => {
		if (event.key === "Escape" && broadcasterPicker.open) {
			broadcasterPicker.open = false;
			broadcasterPicker.querySelector("summary").focus();
		}
	});
	teamPicker.addEventListener("change", () => {
		updateTeamLink();
		globalThis.umami?.track("Schedule", {
			action: "teamFilter",
			league: currentLeague,
			team: teamPicker.value || "all",
		});
		resetMoreGames();
	});
	checkboxHidePastGames.addEventListener("change", () => {
		resetMoreGames();
		if (!checkboxHidePastGames.checked) {
			scrollToLastPastHeadline();
		}
	});

	checkboxPrimetime.addEventListener("change", () => {
		localStorage.setItem("nba-spielplan_primetime", checkboxPrimetime.checked);
		resetMoreGames();
	});

	earlierButton.addEventListener("click", () => {
		earlierPages++;
		renderMoreGames();
	});
	moreButton.addEventListener("click", () => {
		laterPages++;
		renderMoreGames();
	});
	seasonButton.addEventListener("click", () => {
		// Expanding past games also inserts rows above the current viewport.
		const lastCard = moreEl.lastElementChild;
		const top = lastCard.getBoundingClientRect().top;
		earlierPages = Infinity;
		laterPages = Infinity;
		renderMoreGames();
		if (!checkboxHidePastGames.checked) {
			const card = moreEl.querySelector(`[data-game-id="${lastCard.dataset.gameId}"]`);
			globalThis.scrollBy({ top: card.getBoundingClientRect().top - top, behavior: "instant" });
		}
	});

	checkboxShowRating.addEventListener("change", () => {
		localStorage.setItem("nba-spielplan_showRating", checkboxShowRating.checked);
		renderTodaysGames();
	});

	checkboxShowScores.addEventListener("change", () => {
		localStorage.setItem("nba-spielplan_showScores", checkboxShowScores.checked);
		renderTodaysGames();
		renderMoreGames();
	});

	document.addEventListener("DOMContentLoaded", loadData);
	listenForFeedActivity(refreshIfDue, () => {
		scoreboard.stop();
		if (!navigator.onLine && scheduleGames.length) {
			refreshAt = 0;
			scheduleFromCache = true;
			showRequestWarning();
			rerenderLocalizedUi();
		}
	});

	setInterval(refreshIfDue, LIVE_REFRESH_INTERVAL_MS);
}

init();
