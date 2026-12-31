import {
	applyPageMode,
	canRefresh,
	createScoreboardPoller,
	getApiUrl,
	getGameState,
	getInitialMode,
	getLocale,
	getScheduleUrl,
	getStandingsUrl,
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
	applyLiveScores,
	getRefreshDelay,
	getTeamSchedule,
	hasRegularResult,
	initTeamColors,
	REGULAR_SEASON,
	renderGameRow,
	renderNextGame,
	renderRankedStats,
	showContent,
	showMessage,
	updateLiveCard,
	updateSeasonPicker,
} from "./team-view.js";
import {
	AVERAGE_FIELDS,
	getStatFormatters,
	loadPortrait,
	loadTeamRoster,
	renderRosters,
	ROSTER_REFRESH_MS,
} from "./roster.js";
import { setTeamLogo } from "./team-logos.js";
import { getRankHistory, getResultsByDay } from "./team-history.js";
import { AUTO_RELOAD_ON_SW_UPDATE, USE_SERVICE_WORKER } from "./service-worker-config.js";
import { initServiceWorker } from "./service-worker-manager.js";

const teamStats = {
	PTS: "points",
	REB: "rebounds",
	AST: "assists",
	STL: "steals",
	BLK: "blocks",
	TOV: "turnovers",
	FG_PCT: "fieldGoalPercentage",
	FG3_PCT: "threePointPercentage",
};
const scoreboard = createScoreboardPoller(updateLive, () => warning.classList.remove("hidden"));
const rosters = new Map();
const feeds = new Map();
const live = new Map();
let code;
let leagueId;
let mode;
let season;
let teamStatsUrl;
let team;
let standing;
let rank;
let rankGroup;
let rankedTeams;
let resultsByDay;
let rankHistory = [];
let rankDate;
let games = [];
let renderedLeaders;
let renderedRoster;
let activeTab;
let sortKey = "PTS";
let descending = true;
let fromCache = true;
let refreshTimer;
let refreshing = false;
let refreshPending = null;

const hero = document.querySelector("#game-hero");
const details = document.querySelector("#game-details");
const tabs = details.querySelectorAll(".tab");
const modePicker = document.querySelector("#mode-picker");
const shareButton = document.querySelector("#game-share");
const retry = document.querySelector("#game-retry");
const warning = document.querySelector("#request-warning");
const form = document.querySelector("#team-form");
const record = document.querySelector("#stat-bars");
const recordValues = record.querySelectorAll("dd");
const formLabel = record.querySelector("#form-label");
const rankSection = document.querySelector("#rank-history");
const plot = rankSection.querySelector(".plot");
const playIn = plot.querySelector(".play-in");
const rankDay = rankSection.querySelector("#rank-day");
const rankOutput = rankSection.querySelector("output");
const recentGames = document.querySelector("#recent-games");
const leaders = document.querySelector("#leaders");
const leaderList = leaders.querySelector("ul");
const leaderTemplate = document.querySelector("#template-leader");
const statsSection = document.querySelector("#season-stats");
const results = document.querySelector("#results");
const upcoming = document.querySelector("#upcoming");
const phasePicker = document.querySelector("#season-type");
const rosterEl = document.querySelector("#teams");
const rosterRetry = document.querySelector("#roster-retry");

function getTeamGame(game) {
	const state = getGameState(game, { live: live.get(game.gameId), fromCache });
	const home = game.homeTeam.teamTricode === code;
	const score = home ? state.homeScore : state.awayScore;
	const against = home ? state.awayScore : state.homeScore;
	const hasScore = Number.isFinite(score) && Number.isFinite(against);
	return {
		...state,
		game,
		outcome: state.isFinal && hasScore && score !== against ? (score > against ? "W" : "L") : "",
	};
}

function applySchedule(data) {
	const current = getTeamSchedule(data, code);
	const { schedule } = current;
	games = current.games;
	team = current.team;
	if (season !== schedule.season) {
		feeds.clear();
		season = schedule.season;
		teamStatsUrl = getApiUrl("/teamstats", leagueId, { season });
		statsSection.classList.add("hidden");
		standing = null;
		live.clear();
		rosters.clear();
		results.open = games.length > 0 && games.every((game) => game.gameStatus === 3);
		phasePicker.value = REGULAR_SEASON;
	}
	updateSeasonPicker(phasePicker, games);
	resultsByDay = getResultsByDay(schedule.games, LEAGUES[leagueId].regularSeasonPrefix);
	renderRankHistory();
}

function applyTeamStats(data) {
	if (
		data?.league !== leagueId || data.season !== season || data.seasonType !== REGULAR_SEASON ||
		!Number.isInteger(data.teamCount) || data.teamCount < 0 || !data.teams
	) {
		throw new Error("Invalid team stats for the active season");
	}
	const stats = data.teams[team.teamId];
	if (stats && (!stats.values || !stats.ranks || !data.teamCount)) {
		throw new Error("Invalid team stats row");
	}
	statsSection.classList.toggle("hidden", !stats);
	if (!stats) {
		return;
	}
	const rankLabel = t("leagueRank", { league: LEAGUES[leagueId].label });
	renderRankedStats(teamStats, stats.values, stats.ranks, data.teamCount, REGULAR_SEASON, season, rankLabel);
}

function applyStandings(data) {
	if (data?.season !== season || !Array.isArray(data.east) || !Array.isArray(data.west)) {
		throw new Error("Invalid standings for the active season");
	}
	const east = data.east.some((row) => row.teamTricode === code);
	const conference = east ? data.east : data.west;
	const index = conference.findIndex((row) => row.teamTricode === code);
	standing = conference[index];
	if (standing) {
		const overall = leagueId === "wnba";
		rank = overall ? standing.playoffRank : index + 1;
		rankGroup = overall ? "WNBA" : `${east ? "Eastern" : "Western"} Conference`;
		rankedTeams = overall ? data.east.concat(data.west) : conference;
	}
	renderRankHistory();
}

async function loadFeed(url, apply, force) {
	let feed = feeds.get(url);
	if (!feed) {
		const etag = await readSnapshot(url, (data) => {
			apply(data);
			if (team && url !== teamStatsUrl) {
				renderPage();
			}
		});
		feed = { etag, refreshAt: 0 };
		feeds.set(url, feed);
	}
	if (!canRefresh()) {
		return false;
	}
	if (force || Date.now() >= feed.refreshAt) {
		try {
			feed = await refreshSnapshot(url, feed.etag, apply);
			feeds.set(url, feed);
		} catch (error) {
			console.warn("Team feed could not be refreshed:", url, error);
			return false;
		}
	}
	return !feed.stale;
}

async function refresh(force = false) {
	clearTimeout(refreshTimer);
	if (document.hidden) {
		return;
	}
	if (refreshing) {
		// A tab switch can wait for the current request without forcing a second download.
		refreshPending ||= force;
		return;
	}
	refreshing = true;
	warning.classList.add("hidden");
	const scheduleUrl = getScheduleUrl(leagueId, MODES[mode].broadcastRegion);
	try {
		fromCache = !await loadFeed(scheduleUrl, applySchedule, force);
		if (!team) {
			showMessage(fromCache ? "teamLoadFailed" : "teamNotFound", fromCache);
			scoreboard.stop();
			return;
		}
		renderPage();
		syncScoreboard();
		const statsRequest = activeTab === "overview" && hasRegularResult(games, live, leagueId)
			? loadFeed(teamStatsUrl, applyTeamStats, force)
			: null;
		const standingsUrl = getStandingsUrl(leagueId, season);
		const fresh = await loadFeed(standingsUrl, applyStandings, force);
		warning.classList.toggle("hidden", fresh && !fromCache);
		renderHeader(games.map(getTeamGame));
		await statsRequest;
	} finally {
		refreshing = false;
		if (refreshPending !== null) {
			const pendingForce = refreshPending;
			refreshPending = null;
			refresh(pendingForce);
		} else if (canRefresh()) {
			let refreshAt = Date.now() + ROSTER_REFRESH_MS;
			for (const [url, feed] of feeds) {
				if (url !== teamStatsUrl || activeTab === "overview") {
					refreshAt = Math.min(refreshAt, feed.refreshAt);
				}
			}
			refreshTimer = setTimeout(refresh, getRefreshDelay(games, live, fromCache, refreshAt));
		}
	}
}

function syncScoreboard() {
	if (!fromCache && games.some((game) => getTeamGame(game).isLive)) {
		scoreboard.start(leagueId);
	} else {
		scoreboard.stop();
	}
}

function updateLive(scores) {
	const finished = applyLiveScores(games, live, scores);
	syncScoreboard();
	if (finished) {
		rosters.clear();
		refresh(true);
	}
	if (finished || !scoreboard.running) {
		renderPage();
	} else {
		const items = games.map(getTeamGame);
		const liveGame = items.find((item) => item.isLive);
		if (!updateLiveCard(liveGame, leagueId)) {
			renderGames(items);
		}
	}
}

function renderHeader(items) {
	const recent = items.filter(({ outcome, game }) =>
		outcome && game.gameId.startsWith(LEAGUES[leagueId].regularSeasonPrefix)
	).slice(-10);
	const wins = recent.filter((item) => item.outcome === "W").length;
	const count = recent.length;
	const label = count === 1 ? t("lastGame") : t("lastGames", { count });
	const name = `${team.teamCity} ${team.teamName}`;
	document.title = `${name} – ${t("appName")}`;
	hero.querySelector("#game-context").textContent = `${LEAGUES[leagueId].label} · ${season}`;
	setTeamLogo(hero.querySelector(".team-logo"), code, leagueId);
	hero.querySelector(".team-city").textContent = team.teamCity;
	hero.querySelector(".team-name").textContent = team.teamName;
	hero.querySelector("#team-rank").textContent = standing && standing.wins + standing.losses
		? `#${rank} ${rankGroup}`
		: t("record");
	hero.querySelector("#game-score").textContent = standing ? `${standing.wins}–${standing.losses}` : "–";
	hero.querySelector("#team-streak").textContent = standing && standing.wins + standing.losses
		? `${t("streak")} · ${standing.streak}`
		: "";
	form.replaceChildren();
	form.title = count ? label : "";
	for (const { game, outcome, awayScore, homeScore } of recent) {
		const dot = document.createElement("span");
		dot.title = `${game.awayTeam.teamTricode} ${awayScore} : ${homeScore} ${game.homeTeam.teamTricode}`;
		dot.dataset.outcome = outcome;
		form.appendChild(dot);
	}
	record.classList.toggle("hidden", !standing);
	if (standing) {
		formLabel.parentElement.classList.toggle("hidden", !count);
		formLabel.textContent = count === 1 ? label : t("lastRecord", { count });
		const splits = [standing.home, standing.away, `${wins}-${count - wins}`];
		splits.forEach((value, index) => {
			const [won, lost] = value.split("-").map(Number);
			const total = won + lost;
			recordValues[index].textContent = value.replace("-", "–");
			recordValues[index].style.setProperty("--bar-share", total ? `${100 * won / total}%` : "0%");
		});
	}
}

function showRankDay(index) {
	const { day, wins, losses, rank, tied } = rankHistory[index];
	const place = t(tied ? "tiedRank" : "rank", { rank });
	rankOutput.textContent = `${rankDate.format(day)} · ${place} · ${wins}–${losses}`;
	plot.style.setProperty("--day", `${100 * index / (rankHistory.length - 1)}%`);
	plot.style.setProperty("--rank", `${100 * (rank - 1) / (rankedTeams.length - 1)}%`);
}

function renderRankHistory() {
	rankHistory = standing ? getRankHistory(resultsByDay, rankedTeams, code, rank) : [];
	const last = rankHistory.length - 1;
	rankSection.classList.toggle("hidden", last < 1);
	if (last < 1) {
		return;
	}

	const nba = leagueId === "nba";
	const count = rankedTeams.length;
	const cutoff = nba ? 6 : 8;
	rankSection.querySelector(".summary span").textContent = rankGroup;
	plot.querySelector("svg").setAttribute("viewBox", `0 1 ${last} ${count - 1}`);
	playIn.classList.toggle("hidden", !nba);
	plot.querySelector(".cutoffs").setAttribute("d", `M0 ${cutoff + 0.5}H${last}` + (nba ? `M0 10.5H${last}` : ""));
	let path = `M0 ${rankHistory[0].rank}`;
	for (let i = 1; i <= last; i++) {
		if (rankHistory[i].rank !== rankHistory[i - 1].rank) {
			path += `H${i}V${rankHistory[i].rank}`;
		}
	}
	plot.querySelector(".trend").setAttribute("d", `${path}H${last}`);

	const scale = plot.querySelector(".scale");
	scale.replaceChildren();
	const addLabel = (label, className, position) => {
		const span = document.createElement("span");
		span.textContent = label;
		span.className = className;
		span.style[className === "date" ? "left" : "top"] = `${100 * position}%`;
		scale.appendChild(span);
	};
	for (const place of nba ? [1, cutoff, 10, count] : [1, cutoff, count]) {
		addLabel(place, "place", (place - 1) / (count - 1));
	}
	addLabel("Playoffs", "zone", (cutoff - 1) / 2 / (count - 1));
	if (nba) {
		addLabel("Play-in", "zone", 7.5 / (count - 1));
	}
	if (last < 45) {
		for (const index of new Set([0, Math.round(last / 2), last])) {
			addLabel(rankDate.format(rankHistory[index].day), "date", index / last);
		}
	} else {
		const month = new Intl.DateTimeFormat(getLocale(), { month: "short", timeZone: "UTC" });
		rankHistory.forEach(({ day }, index) => {
			if (new Date(day).getUTCDate() === 1) {
				addLabel(month.format(day), "date", index / last);
			}
		});
	}
	rankDay.max = last;
	rankDay.value = last;
	showRankDay(last);
}

function renderGames(items) {
	const finished = items.filter((item) => item.isFinal).reverse();
	const liveGame = items.find((item) => item.isLive);
	const remaining = items.filter((item) => !item.isFinal && !item.isLive);
	renderNextGame(liveGame, remaining, leagueId, mode, activeTab === "overview");
	if (activeTab === "overview") {
		const recent = finished.slice(0, 5);
		recentGames.querySelector("h3").textContent = recent.length === 1
			? t("lastGame")
			: t("lastGames", { count: recent.length });
		recentGames.querySelector("div").replaceChildren(...recent.map((item) => renderGameRow(item, leagueId, mode)));
		return;
	}
	if (activeTab === "roster") {
		return;
	}
	results.classList.toggle("hidden", !finished.length);
	results.querySelector("summary").textContent = `${t("results")} (${finished.length})`;
	upcoming.querySelector("h3").textContent = t("upcoming");
	upcoming.classList.toggle("hidden", !remaining.length);
	for (const [section, list] of [[results, finished], [upcoming, remaining]]) {
		const rows = document.createDocumentFragment();
		let month;
		for (const item of list) {
			const date = item.game.localDate;
			const title = date?.toLocaleDateString(getLocale(), { month: "long", year: "numeric" });
			if (title && title !== month) {
				const heading = document.createElement("h4");
				heading.textContent = title;
				rows.appendChild(heading);
				month = title;
			}
			rows.appendChild(renderGameRow(item, leagueId, mode));
		}
		section.querySelector("div").replaceChildren(rows);
	}
}

function renderLeaders(roster) {
	const players = roster.players.filter((player) => player.stats?.GP > 0);
	const best = {};
	const topPlayers = new Set();
	for (const key of AVERAGE_FIELDS) {
		best[key] = Math.max(...players.map((player) => player.stats[key]).filter(Number.isFinite));
		for (const player of players) {
			if (player.stats[key] === best[key]) {
				topPlayers.add(player);
			}
		}
	}

	leaderList.replaceChildren();
	const { decimal } = getStatFormatters();
	for (const player of topPlayers) {
		const row = leaderTemplate.content.firstElementChild.cloneNode(true);
		const number = String(player.NUM ?? "").trim();
		const playerInfo = row.querySelector(".player span");
		row.querySelector("text").textContent = number;
		row.querySelector("strong").textContent = player.PLAYER;
		playerInfo.textContent = player.POSITION;
		const url = getPlayerUrl(player.PLAYER_ID, code, leagueId, mode);
		if (url) {
			row.querySelector("a").href = url;
		}
		loadPortrait(player.PLAYER_ID, leagueId, row.querySelector(".jersey"), "260x190", () => {
			if (number) {
				playerInfo.textContent = [`#${number}`, player.POSITION].filter(Boolean).join(" · ");
			}
		});
		row.querySelectorAll(".averages span").forEach((cell, index) => {
			const key = AVERAGE_FIELDS[index];
			const value = player.stats[key];
			cell.querySelector("b").textContent = Number.isFinite(value) ? decimal.format(value) : "–";
			cell.classList.add(value === best[key] ? "best" : "lower");
		});
		leaderList.appendChild(row);
	}
	leaders.querySelector("p").textContent = topPlayers.size
		? t("rosterStats", { phase: REGULAR_SEASON, season })
		: t("noPlayerStats");
}

function sortRoster(roster) {
	const table = rosterEl.querySelector("table");
	if (!table) {
		return;
	}
	const headers = table.querySelectorAll("th");
	headers.forEach((header) => {
		header.classList.toggle("sorted", header.dataset.stat === sortKey);
		header.classList.toggle("ascending", !descending && header.dataset.stat === sortKey);
	});
	const rows = table.tBodies[0];
	const sorted = roster.players.map((player, index) => ({ player, row: rows.children[index] }));
	sorted.sort(({ player: a }, { player: b }) => {
		const first = a.stats?.[sortKey];
		const second = b.stats?.[sortKey];
		if (!Number.isFinite(first) || !Number.isFinite(second)) {
			return Number.isFinite(second) - Number.isFinite(first);
		}
		return descending ? second - first : first - second;
	});
	rows.replaceChildren(...sorted.map(({ row }) => row));
	roster.players = sorted.map(({ player }) => player);
}

async function showRoster() {
	if (activeTab === "schedule") {
		return;
	}
	if (activeTab === "overview" && !hasRegularResult(games, live, leagueId)) {
		leaders.querySelector("p").textContent = t("noPlayerStats");
		leaderList.replaceChildren();
		return;
	}
	const phase = activeTab === "overview" ? REGULAR_SEASON : phasePicker.value;
	let entry = rosters.get(phase);
	if (!entry || Date.now() >= entry.expires) {
		entry = { expires: Date.now() + ROSTER_REFRESH_MS };
		rosters.set(phase, entry);
		entry.request = loadTeamRoster(team, leagueId, season, phase);
	}
	if (!entry.data) {
		if (activeTab === "overview") {
			leaders.querySelector("p").textContent = t("loading");
			leaderList.replaceChildren();
		} else {
			renderedRoster = null;
			rosterEl.textContent = t("loading");
			rosterRetry.classList.add("hidden");
		}
		entry.data = await entry.request;
		if (rosters.get(phase) !== entry || !team) {
			return;
		}
		if (entry.data.failed) {
			entry.expires = Date.now() + 60000;
		}
	}
	if (activeTab === "overview" && phase === REGULAR_SEASON && renderedLeaders !== entry.data) {
		renderedLeaders = entry.data;
		renderLeaders(entry.data);
	} else if (activeTab === "roster" && phase === phasePicker.value && renderedRoster !== entry.data) {
		renderedRoster = entry.data;
		renderRosters(rosterEl, [entry.data], season, phase, leagueId, mode);
		rosterRetry.classList.toggle("hidden", !entry.data.failed);
		for (const header of rosterEl.querySelectorAll("th[data-stat]")) {
			const button = document.createElement("button");
			button.type = "button";
			button.textContent = header.textContent;
			header.replaceChildren(button);
		}
		sortRoster(entry.data);
	}
}

function renderPage() {
	showContent();
	tabs.forEach((tab) => tab.disabled = false);
	const items = games.map(getTeamGame);
	renderHeader(items);
	recentGames.classList.toggle("hidden", activeTab !== "overview" || !items.some((item) => item.isFinal));
	renderGames(items);
	showRoster();
}

function switchTab() {
	const hash = globalThis.location.hash.slice(1);
	if (hash === "top" && activeTab) {
		globalThis.history.replaceState(null, "", `#${activeTab}`);
		return;
	}
	activeTab = ["schedule", "roster"].includes(hash) ? hash : "overview";
	for (const tab of tabs) {
		const active = tab.dataset.target === activeTab;
		tab.classList.toggle("is-active", active);
		document.getElementById(`${tab.dataset.target}-panel`).classList.toggle("is-active", active);
	}
	if (team) {
		renderPage();
		if (
			activeTab === "overview" && hasRegularResult(games, live, leagueId) &&
			Date.now() >= (feeds.get(teamStatsUrl)?.refreshAt ?? 0)
		) {
			refresh();
		}
	}
}

function init() {
	// Safari can run the module before it applies the stylesheet and its imported team palette.
	if (document.readyState !== "complete" && !getComputedStyle(document.documentElement).getPropertyValue("--card-bg")) {
		globalThis.addEventListener("load", init, { once: true });
		return;
	}
	initServiceWorker({
		useServiceWorker: USE_SERVICE_WORKER,
		autoReloadOnSwUpdate: AUTO_RELOAD_ON_SW_UPDATE,
	});
	const params = new URL(globalThis.location.href).searchParams;
	code = (params.get("id") || "").toUpperCase();
	leagueId = params.get("league") || "nba";
	mode = getInitialMode();
	if (leagueId === "wnba") {
		leaders.querySelector("h3").dataset.i18n = "wnbaLeaders";
	}
	applyPageMode(mode, modePicker);
	rankDate = new Intl.DateTimeFormat(getLocale(), { day: "numeric", month: "short", timeZone: "UTC" });
	rankDay.addEventListener("input", () => showRankDay(rankDay.valueAsNumber));
	rankDay.addEventListener("pointermove", (event) => {
		if (event.pointerType === "mouse" && !event.buttons) {
			const { left, width } = plot.getBoundingClientRect();
			const position = Math.max(0, Math.min(1, (event.clientX - left) / width));
			showRankDay(Math.round(position * (rankHistory.length - 1)));
		}
	});
	rankDay.addEventListener("pointerleave", () => showRankDay(rankDay.valueAsNumber));
	modePicker.addEventListener("change", () => {
		saveMode(modePicker.value);
		globalThis.location.replace(
			getDetailPageUrl("team", code, leagueId, modePicker.value) + globalThis.location.hash,
		);
	});
	const validLeague = Object.hasOwn(LEAGUES, leagueId);
	document.querySelector("#schedule-link").href = `./?league=${validLeague ? leagueId : "nba"}&mode=${mode}`;
	if (!validLeague || !/^[A-Z]{3}$/.test(code)) {
		showMessage("teamNotFound");
		return;
	}
	initTeamColors(code, leagueId);
	globalThis.history.replaceState(
		null,
		"",
		getDetailPageUrl("team", code, leagueId, mode) + globalThis.location.hash,
	);
	shareButton.addEventListener("click", () => sharePage(globalThis.location.href, document.title));
	retry.addEventListener("click", () => refresh(true));
	for (const tab of tabs) {
		tab.addEventListener("click", () => {
			globalThis.history.replaceState(null, "", `#${tab.dataset.target}`);
			switchTab();
		});
	}
	globalThis.addEventListener("hashchange", switchTab);
	phasePicker.addEventListener("change", showRoster);
	rosterRetry.addEventListener("click", () => {
		rosters.delete(phasePicker.value);
		showRoster();
	});
	rosterEl.addEventListener("click", (event) => {
		const key = event.target.closest("th[data-stat]")?.dataset.stat;
		if (key) {
			descending = key === sortKey ? !descending : true;
			sortKey = key;
			sortRoster(renderedRoster);
		}
	});
	listenForFeedActivity(() => refresh(true), () => {
		clearTimeout(refreshTimer);
		scoreboard.stop();
		if (!navigator.onLine && team) {
			fromCache = true;
			warning.classList.remove("hidden");
			renderPage();
		}
	});
	switchTab();
	refresh();
}

init();
