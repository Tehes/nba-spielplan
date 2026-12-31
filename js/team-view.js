import {
	getGameLocalDate,
	getGameState,
	getLiveLabel,
	getLocale,
	getScheduleData,
	LEAGUES,
	LIVE_REFRESH_INTERVAL_MS,
	t,
} from "./game-shared.js";
import { createGameCard, updateCardTeams } from "./game-card.js";
import { getJerseyNumberColor, getTeamChartColor, getTeamColorValue } from "./game-colors.js";
import { getStatFormatters } from "./roster.js";

export const REGULAR_SEASON = "Regular Season";

const page = document.querySelector("#game-page");
const hero = document.querySelector("#game-hero");
const details = document.querySelector("#game-details");
const overview = document.querySelector("#overview-panel");
const barValue = document.querySelector("#stat-bars dd");
const nextGame = document.querySelector("#next-game");
const recentGames = document.querySelector("#recent-games");
const message = document.querySelector("#game-message");
const messageText = document.querySelector("#game-message-text");
const retry = document.querySelector("#game-retry");
const shareButton = document.querySelector("#game-share");
const statsSection = document.querySelector("#season-stats");
const statsSummary = statsSection.querySelectorAll(".summary span");
const statsList = statsSection.querySelector("ul");
const statTemplate = document.querySelector("#template-team-stat");

export function getTeamSchedule(data, code) {
	const schedule = getScheduleData(data);
	const games = schedule.games.filter((game) =>
		game.homeTeam && game.awayTeam && (game.homeTeam.teamTricode === code || game.awayTeam.teamTricode === code)
	);
	for (const game of games) {
		game.localDate = getGameLocalDate(game);
	}
	games.sort((a, b) => (a.localDate ?? Infinity) - (b.localDate ?? Infinity));
	const first = games[0];
	const team = first?.homeTeam.teamTricode === code ? first.homeTeam : first?.awayTeam;
	return { schedule, games, team };
}

export function updateSeasonPicker(picker, games) {
	const hasPlayoffs = games.some((game) => game.gameId[2] === "4");
	picker.classList.toggle("hidden", !hasPlayoffs);
	if (!hasPlayoffs) {
		picker.value = REGULAR_SEASON;
	}
}

export function hasRegularResult(games, live, leagueId) {
	return games.some((game) =>
		game.gameId.startsWith(LEAGUES[leagueId].regularSeasonPrefix) &&
		getGameState(game, { live: live.get(game.gameId) }).isFinal
	);
}

export function applyLiveScores(games, live, scores) {
	let finished = false;
	for (const game of games) {
		const score = scores.get(game.gameId);
		if (score && !getGameState(game, { live: live.get(game.gameId) }).isFinal) {
			live.set(game.gameId, score);
			finished ||= score.gameStatus === 3;
		}
	}
	return finished;
}

export function getRefreshDelay(games, live, fromCache, refreshAt) {
	const now = Date.now();
	const next = games.find((game) =>
		game.localDate > now && !getGameState(game, { live: live.get(game.gameId) }).isPostponed
	);
	const due = refreshAt - now;
	const delay = fromCache || due <= 0 ? 60000 : Math.max(LIVE_REFRESH_INTERVAL_MS, due);
	return next ? Math.min(next.localDate - now, delay) : delay;
}

export function showMessage(key, canRetry = false) {
	messageText.textContent = t(key);
	message.classList.remove("hidden");
	retry.classList.toggle("hidden", !canRetry);
	hero.classList.add("hidden");
	details.classList.add("hidden");
	nextGame.classList.add("hidden");
	recentGames?.classList.add("hidden");
	shareButton.disabled = true;
}

export function showContent() {
	message.classList.add("hidden");
	hero.classList.remove("hidden", "is-loading");
	details.classList.remove("hidden", "is-loading");
	shareButton.disabled = false;
}

export function initTeamColors(code, leagueId) {
	const primary = getTeamColorValue(code, leagueId);
	const alternate = `var(--${LEAGUES[leagueId].colorPrefix}${code}-alternate)`;
	hero.style.setProperty("--away-color", primary);
	hero.style.setProperty("--home-color", alternate);
	page.style.setProperty("--team-color", primary);
	page.style.setProperty("--team-alternate", alternate);
	page.style.setProperty("--jersey-number", getJerseyNumberColor(code, leagueId));
	updateChartColor(code, leagueId);
	globalThis.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
		updateChartColor(code, leagueId);
	});
}

function updateChartColor(code, leagueId) {
	const backgrounds = [
		getComputedStyle(details).backgroundColor,
		getComputedStyle(barValue, "::after").backgroundColor,
	];
	const [card, track] = backgrounds.map((rgb) => {
		const channels = rgb.match(/\d+/g).slice(0, 3);
		return `#${channels.map((value) => Number(value).toString(16).padStart(2, "0")).join("")}`;
	});
	overview.style.setProperty("--chart-color", getTeamChartColor(code, leagueId, card, track));
}

export function renderRankedStats(fields, values, ranks, count, phase, season, rankLabel) {
	const { decimal, percent } = getStatFormatters();
	statsSummary[0].textContent = t("rosterStats", { phase, season });
	statsSummary[1].textContent = rankLabel;
	const rows = document.createDocumentFragment();
	for (const [field, label] of Object.entries(fields)) {
		const row = statTemplate.content.firstElementChild.cloneNode(true);
		const value = values[field];
		const place = ranks[field];
		const formatter = field.endsWith("_PCT") ? percent : decimal;
		row.querySelector("span").textContent = t(label);
		row.querySelector("b").textContent = Number.isFinite(value) ? formatter.format(value) : "–";
		const ranked = Number.isInteger(place) && place > 0 && place <= count;
		row.querySelector("strong").textContent = ranked ? `#${place}` : "–";
		if (ranked) {
			row.style.setProperty("--rank-share", `${100 * (count - place + 1) / count}%`);
		}
		rows.appendChild(row);
	}
	statsList.replaceChildren(rows);
}

export function renderGameRow(item, leagueId, mode, featured = false) {
	const { game, outcome, current, isFinal, isLive, isPostponed } = item;
	const card = createGameCard(game, leagueId, mode, featured);
	updateCardTeams(card, game, item, leagueId, isLive || isFinal || current.gameStatus === 2);
	const date = card.querySelector("time");
	if (game.localDate) {
		date.dateTime = game.localDate.toISOString();
		date.textContent = game.localDate.toLocaleDateString(getLocale(), {
			day: "2-digit",
			month: "2-digit",
		});
	}
	const status = card.querySelector(".game-status");
	if (isFinal) {
		card.querySelector(".broadcast-label").remove();
		status.textContent = outcome || t("final");
		if (outcome) {
			status.dataset.outcome = outcome;
			card.querySelector(".home-team").after(status);
		}
	} else if (isPostponed) {
		status.textContent = t("postponed");
	} else if (isLive) {
		date.remove();
		card.querySelector(".date").classList.add("live");
		status.textContent = getLiveLabel(current);
	} else if (game.localDate && !["TBA", "TBD"].includes(game.gameStatusText) && current.gameStatus === 1) {
		const time = game.localDate.toLocaleTimeString(getLocale(), { hour: "numeric", minute: "2-digit" });
		if (featured) {
			status.textContent = time;
		} else {
			date.textContent += `, ${t("scheduledTime", { time })}`;
			status.remove();
		}
	} else if (current.gameStatus !== 2) {
		status.textContent = t("notScheduled");
	}
	return card;
}

export function updateLiveCard(liveGame, leagueId) {
	const card = nextGame.querySelector(".date.live")?.closest(".card");
	if (!liveGame || nextGame.classList.contains("hidden") || card?.dataset.gameId !== liveGame.game.gameId) {
		return false;
	}
	updateCardTeams(card, liveGame.game, liveGame, leagueId, true);
	card.querySelector(".game-status").textContent = getLiveLabel(liveGame.current);
	return true;
}

export function renderNextGame(liveGame, remaining, leagueId, mode, showUpcoming = true) {
	nextGame.classList.toggle("hidden", !showUpcoming && !liveGame);
	if (liveGame || showUpcoming) {
		const next = liveGame ?? remaining.find((item) => !item.isPostponed);
		if (liveGame) {
			details.before(nextGame);
		} else {
			details.after(nextGame);
		}
		nextGame.querySelector("h3").textContent = liveGame ? "Live" : t("nextGame");
		const content = next ? renderGameRow(next, leagueId, mode, true) : t("noMoreScheduledGames");
		nextGame.querySelector("div").replaceChildren(content);
	}
}
