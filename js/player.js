import {
	applyPageMode,
	canRefresh,
	createScoreboardPoller,
	getGameState,
	getInitialMode,
	getLocale,
	getScheduleUrl,
	LEAGUES,
	listenForFeedActivity,
	MODES,
	readSnapshot,
	refreshSnapshot,
	saveMode,
	t,
} from "./game-shared.js";
import { getDetailPageUrl, getPlayerUrl, sharePage } from "./game-links.js";
import {
	AVERAGE_FIELDS,
	getStatFormatters,
	loadPortrait,
	loadRosterData,
	loadTeamDashboard,
	ROSTER_REFRESH_MS,
} from "./roster.js";
import {
	applyLiveScores,
	getRefreshDelay,
	getTeamSchedule,
	hasRegularResult,
	initTeamColors,
	REGULAR_SEASON,
	renderNextGame,
	renderRankedStats,
	showContent,
	showMessage,
	updateLiveCard,
	updateSeasonPicker,
} from "./team-view.js";
import { setTeamLogo } from "./team-logos.js";
import { AUTO_RELOAD_ON_SW_UPDATE, USE_SERVICE_WORKER } from "./service-worker-config.js";
import { initServiceWorker } from "./service-worker-manager.js";

const shootingFields = ["FG", "FG3", "FT"];
const fields = {
	PTS: "points",
	REB: "rebounds",
	AST: "assists",
	MIN: "minutes",
	STL: "steals",
	BLK: "blocks",
	TOV: "turnovers",
	PF: "fouls",
	PLUS_MINUS: "+/−",
};
const months = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const positions = { G: "Guard", F: "Forward", C: "Center" };
const scoreboard = createScoreboardPoller(updateLive, () => warning.classList.remove("hidden"));
const live = new Map();
let id;
let playerName;
let code;
let leagueId;
let mode;
let team;
let games = [];
let season;
let statsSeason;
let fromCache = true;
let snapshot;
let refreshTimer;
let refreshing = false;
let refreshPending = false;
let roster;
let dashboard;
let playerRefreshAt = 0;

const hero = document.querySelector("#game-hero");
const teamLink = document.querySelector("#player-team");
const jersey = hero.querySelector(".jersey");
const averages = document.querySelector("#averages");
const profile = document.querySelector("#profile");
const factTemplate = document.querySelector("#template-fact");
const stats = document.querySelector("#season-stats");
const shooting = document.querySelector("#stat-bars");
const appearances = document.querySelector("#appearances");
const phasePicker = document.querySelector("#season-type");
const modePicker = document.querySelector("#mode-picker");
const shareButton = document.querySelector("#game-share");
const retry = document.querySelector("#game-retry");
const warning = document.querySelector("#request-warning");

function renderProfile(player) {
	const facts = profile.querySelector("dl");
	facts.replaceChildren();
	if (player) {
		const imperial = mode === "en-us";
		const height = /^(\d+)-(\d+)$/.exec(player.HEIGHT);
		const pounds = Number(player.WEIGHT);
		const birth = /^([A-Z]{3}) (\d{1,2}), (\d{4})$/.exec(player.BIRTH_DATE);
		const month = birth && months.indexOf(birth[1]);
		const born = birth && month >= 0 && new Date(Date.UTC(birth[3], month, birth[2]));
		const years = Number(player.EXP);
		const rookie = player.EXP === "R" || player.EXP === "0";
		const entries = [
			["born", born && born.toLocaleDateString(getLocale(), {
				day: "numeric",
				month: "short",
				year: "numeric",
				timeZone: "UTC",
			})],
			["height", height && (imperial
				? `${height[1]}′ ${height[2]}″`
				: `${Math.round((height[1] * 12 + Number(height[2])) * 2.54)} cm`)],
			["weight", pounds > 0 && (imperial ? `${pounds} lb` : `${Math.round(pounds * 0.45359237)} kg`)],
			["experience", rookie ? "Rookie" : years > 0 && t(years === 1 ? "oneYear" : "years", { years })],
			["priorTeam", player.SCHOOL],
			["acquired", player.HOW_ACQUIRED],
		];
		for (const [label, value] of entries) {
			if (!value) {
				continue;
			}
			const fact = factTemplate.content.firstElementChild.cloneNode(true);
			fact.classList.toggle("wide", label === "priorTeam" || label === "acquired");
			fact.querySelector("dt").textContent = t(label, { league: LEAGUES[leagueId].label });
			fact.querySelector("dd").textContent = value;
			facts.appendChild(fact);
		}
	}
	profile.classList.toggle("hidden", !facts.childElementCount);
}

function renderStats(row, phase) {
	const available = row?.GP > 0;
	for (const section of [averages, shooting, appearances, stats.querySelector("ul")]) {
		section.classList.toggle("hidden", !available);
	}
	if (!available) {
		const summary = stats.querySelectorAll(".summary span");
		summary[0].textContent = t("noPlayerStats");
		summary[1].textContent = "";
		return;
	}
	const { decimal, percent } = getStatFormatters();
	averages.querySelector("#game-context").textContent = `${phase} ${statsSeason}`;
	averages.querySelectorAll("dd").forEach((cell, index) => {
		const value = row[AVERAGE_FIELDS[index]];
		cell.textContent = Number.isFinite(value) ? decimal.format(value) : "–";
	});
	const ranks = Object.fromEntries(Object.keys(fields).map((field) => [field, row[`${field}_RANK`]]));
	renderRankedStats(fields, row, ranks, dashboard.rows.length, phase, statsSeason, t("teamRank"));
	shooting.querySelectorAll("dd").forEach((cell, index) => {
		const key = shootingFields[index];
		const value = row[`${key}_PCT`];
		const attempted = (value > 0 || row[`${key}A`] > 0) && Number.isFinite(value);
		cell.textContent = attempted ? percent.format(value) : "–";
		cell.style.setProperty("--bar-share", `${attempted ? value * 100 : 0}%`);
	});
	const record = Number.isFinite(row.W) && Number.isFinite(row.L) ? `${row.W}–${row.L}` : "–";
	const totals = [row.GP, record, row.DD2, row.TD3];
	appearances.querySelectorAll("dd").forEach((cell, index) => cell.textContent = totals[index] ?? "–");
}

function renderPlayer() {
	const matches = (row) => String(row.PLAYER_ID) === id;
	const player = roster?.rows.find(matches);
	const row = dashboard?.rows.find(matches);
	playerName = player?.PLAYER || row?.PLAYER_NAME || playerName;
	if (!playerName) {
		const failed = !roster || !dashboard;
		scoreboard.stop();
		showMessage(failed ? "playerLoadFailed" : "playerNotFound", failed);
		return;
	}
	document.title = `${playerName} – ${t("appName")}`;
	teamLink.querySelector("span").textContent = `${team.teamCity} ${team.teamName}`;
	hero.querySelector("h1").textContent = playerName;
	const number = String(player?.NUM ?? "").trim();
	const position = player?.POSITION?.split("-").map((key) => positions[key] ?? key).join(" / ");
	hero.querySelector(".team-city").textContent = [number && `#${number}`, position].filter(Boolean).join(" · ");
	jersey.querySelector("text").textContent = number;
	if (hero.classList.contains("is-loading")) {
		loadPortrait(id, leagueId, jersey, "1040x760");
	}
	renderProfile(player);
	renderStats(row, phasePicker.value);
	showContent();
	renderGame();
}

function renderGame() {
	const items = games.map((game) => ({ game, ...getGameState(game, { live: live.get(game.gameId), fromCache }) }));
	const current = items.find((item) => item.isLive);
	if (!updateLiveCard(current, leagueId)) {
		renderNextGame(current, items.filter((item) => !item.isFinal && !item.isLive), leagueId, mode);
	}
	if (current) {
		scoreboard.start(leagueId);
	} else {
		scoreboard.stop();
	}
}

function updateLive(scores) {
	if (applyLiveScores(games, live, scores)) {
		playerRefreshAt = 0;
		refresh();
	}
	renderGame();
}

function applySchedule(data) {
	const current = getTeamSchedule(data, code);
	if (season !== current.schedule.season) {
		season = current.schedule.season;
		playerName = null;
		live.clear();
		playerRefreshAt = 0;
	}
	team = current.team;
	games = current.games;
}

async function refreshSchedule() {
	const url = getScheduleUrl(leagueId, MODES[mode].broadcastRegion);
	if (!snapshot) {
		snapshot = { etag: await readSnapshot(url, applySchedule), refreshAt: 0 };
	}
	fromCache = true;
	if (canRefresh()) {
		try {
			snapshot = await refreshSnapshot(url, snapshot.etag, applySchedule);
			fromCache = snapshot.stale;
		} catch (error) {
			console.warn("Player schedule could not be refreshed:", error);
		}
	}
}

function getStatsSeason(phase) {
	// During the offseason the schedule and roster can already belong to the next season.
	if (phase === "Playoffs" || hasRegularResult(games, live, leagueId)) {
		return season;
	}
	const year = Number(season.slice(0, 4));
	return leagueId === "wnba" ? String(year - 1) : `${year - 1}-${season.slice(2, 4)}`;
}

async function refresh(phaseChange = false) {
	clearTimeout(refreshTimer);
	if (refreshing) {
		refreshPending = true;
		return;
	}
	if (document.hidden) {
		return;
	}
	refreshing = true;
	phasePicker.disabled = true;
	try {
		if (!phaseChange) {
			await refreshSchedule();
			if (refreshPending) {
				return;
			}
		}
		if (!team) {
			scoreboard.stop();
			showMessage(fromCache ? "playerLoadFailed" : "teamNotFound", fromCache);
			return;
		}
		updateSeasonPicker(phasePicker, games);
		const phase = phasePicker.value;
		globalThis.history.replaceState(null, "", getPlayerUrl(id, code, leagueId, mode, phase));
		const target = getStatsSeason(phase);
		if (phaseChange || statsSeason !== target || Date.now() >= playerRefreshAt) {
			statsSeason = target;
			[roster, dashboard] = await Promise.all([
				phaseChange && roster ? roster : loadRosterData(team, leagueId, season),
				loadTeamDashboard(team, leagueId, statsSeason, phase),
			]);
			if (refreshPending) {
				return;
			}
			playerRefreshAt = Date.now() + (roster && dashboard ? ROSTER_REFRESH_MS : 60000);
		}
		warning.classList.toggle("hidden", !fromCache && !!roster && !!dashboard);
		renderPlayer();
	} finally {
		refreshing = false;
		phasePicker.disabled = false;
		if (refreshPending) {
			// A final score can arrive while the old player stats are still in flight.
			refreshPending = false;
			playerRefreshAt = 0;
			refresh();
		} else if (canRefresh()) {
			const refreshAt = Math.min(snapshot.refreshAt, playerRefreshAt);
			refreshTimer = setTimeout(refresh, getRefreshDelay(games, live, fromCache, refreshAt));
		}
	}
}

function init() {
	if (document.readyState !== "complete" && !getComputedStyle(document.documentElement).getPropertyValue("--card-bg")) {
		globalThis.addEventListener("load", init, { once: true });
		return;
	}
	initServiceWorker({
		useServiceWorker: USE_SERVICE_WORKER,
		autoReloadOnSwUpdate: AUTO_RELOAD_ON_SW_UPDATE,
	});
	const params = new URL(globalThis.location.href).searchParams;
	id = params.get("id");
	code = (params.get("team") || "").toUpperCase();
	leagueId = params.get("league") || "nba";
	mode = getInitialMode();
	applyPageMode(mode, modePicker);
	const validLeague = Object.hasOwn(LEAGUES, leagueId);
	document.querySelector("#schedule-link").href = `./?league=${validLeague ? leagueId : "nba"}&mode=${mode}`;
	if (!validLeague || !getPlayerUrl(id, code, leagueId, mode)) {
		showMessage("playerNotFound");
		return;
	}
	teamLink.href = getDetailPageUrl("team", code, leagueId, mode);
	setTeamLogo(teamLink.querySelector("img"), code, leagueId);
	initTeamColors(code, leagueId);
	phasePicker.value = params.get("phase") === "playoffs" ? "Playoffs" : REGULAR_SEASON;
	modePicker.addEventListener("change", () => {
		saveMode(modePicker.value);
		globalThis.location.replace(getPlayerUrl(id, code, leagueId, modePicker.value, phasePicker.value));
	});
	shareButton.addEventListener("click", () => sharePage(globalThis.location.href, document.title));
	phasePicker.addEventListener("change", () => refresh(true));
	retry.addEventListener("click", () => {
		playerRefreshAt = 0;
		refresh();
	});
	listenForFeedActivity(refresh, () => {
		clearTimeout(refreshTimer);
		scoreboard.stop();
		if (!navigator.onLine && team && !shareButton.disabled) {
			fromCache = true;
			warning.classList.remove("hidden");
			renderGame();
		}
	});
	refresh();
}

init();
