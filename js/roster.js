import { getTeamColorValue } from "./game-colors.js";
import { getPlayerUrl } from "./game-links.js";
import { fetchApi, getApiUrl, getLocale, t } from "./game-shared.js";

export const ROSTER_REFRESH_MS = 15 * 60000;
export const AVERAGE_FIELDS = ["PTS", "REB", "AST"];
let statFormatters;

export function getStatFormatters() {
	const locale = getLocale();
	if (statFormatters?.locale !== locale) {
		const format = { minimumFractionDigits: 1, maximumFractionDigits: 1 };
		statFormatters = {
			locale,
			decimal: new Intl.NumberFormat(locale, format),
			percent: new Intl.NumberFormat(locale, { ...format, style: "percent" }),
		};
	}
	return statFormatters;
}

function getHeadCoach(coaches) {
	if (!Array.isArray(coaches?.headers) || !Array.isArray(coaches.rowSet)) {
		return "";
	}
	const typeIndex = coaches.headers.indexOf("COACH_TYPE");
	const nameIndex = coaches.headers.indexOf("COACH_NAME");
	const coach = coaches.rowSet.find((row) => row?.[typeIndex] === "Head Coach");
	const name = coach?.[nameIndex];
	return typeof name === "string" ? name.trim() : "";
}

function getDashboardAverages(overall) {
	const row = overall?.rowSet?.[0];
	if (!row || !Array.isArray(overall.headers)) {
		return null;
	}
	const stats = Object.fromEntries(overall.headers.map((field, index) => [field, row[index]]));
	return getTeamAverages(stats, stats.GP);
}

export function getTeamAverages(stats, gamesPlayed) {
	if (!Number.isFinite(gamesPlayed) || gamesPlayed <= 0 || !Number.isFinite(stats?.FGM)) {
		return null;
	}
	const averages = {
		twoPointersMade: stats.FGM - stats.FG3M,
		threePointersMade: stats.FG3M,
		freeThrowsMade: stats.FTM,
		reboundsTotal: stats.REB,
		assists: stats.AST,
		steals: stats.STL,
		blocks: stats.BLK,
		turnoversTotal: stats.TOV,
		foulsPersonal: stats.PF,
	};
	return Object.values(averages).every(Number.isFinite) ? averages : null;
}

async function fetchPlayerData(url, name) {
	try {
		const data = await fetchApi(url, { cache: "default" });
		const { headers, rowSet } = data.resultSets.find((set) => set.name === name) ?? {};
		if (!headers?.includes("PLAYER_ID") || !Array.isArray(rowSet)) {
			throw new Error(`Invalid ${name} response`);
		}
		const rows = rowSet.map((row) => Object.fromEntries(headers.map((field, index) => [field, row[index]])));
		return {
			rows,
			coaches: data.resultSets.find((set) => set.name === "Coaches"),
			averages: getDashboardAverages(data.resultSets.find((set) => set.name === "TeamOverall")),
		};
	} catch (error) {
		console.warn(`Could not load ${name}:`, error);
		return null;
	}
}

export function loadTeamDashboard(team, leagueId, season, seasonType) {
	if (!/^\d{10}$/.test(team.teamId)) {
		return null;
	}
	return fetchPlayerData(
		getApiUrl(`/players/${team.teamId}`, leagueId, { season, seasonType }),
		"PlayersSeasonTotals",
	);
}

export function loadRosterData(team, leagueId, season) {
	return fetchPlayerData(getApiUrl(`/roster/${team.teamId}`, leagueId, { season }), "CommonTeamRoster");
}

export async function loadTeamRoster(team, leagueId, season, seasonType, dashboard) {
	const { teamId } = team;
	if (!/^\d{10}$/.test(teamId)) {
		return { team, players: [] };
	}
	const [roster, stats] = await Promise.all([
		loadRosterData(team, leagueId, season),
		dashboard ?? loadTeamDashboard(team, leagueId, season, seasonType),
	]);
	const byId = new Map(stats?.rows.map((row) => [String(row.PLAYER_ID), row]));
	const players = (roster?.rows ?? []).map((player) => ({ ...player, stats: byId.get(String(player.PLAYER_ID)) }))
		.sort((a, b) => (b.stats?.PTS ?? -1) - (a.stats?.PTS ?? -1));
	return { team, players, headCoach: getHeadCoach(roster?.coaches), failed: !roster || !stats };
}

export function loadPortrait(id, leagueId, jersey, size, onLoad) {
	if (!/^[1-9]\d*$/.test(id)) {
		return;
	}
	const portrait = new Image();
	portrait.alt = "";
	portrait.referrerPolicy = "no-referrer";
	portrait.onload = () => {
		jersey.replaceWith(portrait);
		onLoad?.();
	};
	portrait.src = `https://cdn.${leagueId}.com/headshots/${leagueId}/latest/${size}/${id}.png`;
}

export function createPlayerRow(displayName, fullName, url) {
	const playerTemplate = document.getElementById("template-player");
	const row = playerTemplate.content.firstElementChild.cloneNode(true);
	const name = row.querySelector(".player-name");
	name.textContent = displayName;
	if (url) {
		name.href = url;
	}
	if (fullName) {
		name.title = fullName;
	}
	return row;
}

function createRosterRow(player, columns, decimal, url) {
	const row = createPlayerRow(player.PLAYER.trim().replace(/^(\S)\S*\s+/u, "$1. "), player.PLAYER, url);
	const number = String(player.NUM ?? "").trim();
	if (number) {
		const badge = document.createElement("span");
		badge.className = "player-number";
		badge.textContent = `#${number}`;
		row.querySelector(".player-cell").appendChild(badge);
	}
	row.insertCell().textContent = player.POSITION || "–";
	for (const column of columns) {
		const value = player.stats?.[column];
		const cell = row.insertCell();
		if (!Number.isFinite(value)) {
			cell.textContent = "–";
		} else if (column === "GP") {
			cell.textContent = value;
		} else {
			cell.textContent = decimal.format(column.endsWith("_PCT") ? value * 100 : value);
		}
	}
	return row;
}

export function renderRosters(teamsEl, rosters, season, seasonType, leagueId, mode) {
	const documentEl = teamsEl.ownerDocument;
	const template = documentEl.getElementById("template-roster");
	const { decimal } = getStatFormatters();
	const phase = seasonType === "Pre Season" ? "Preseason" : seasonType;
	teamsEl.replaceChildren();
	rosters.forEach(({ team, players, headCoach }) => {
		const section = template.content.firstElementChild.cloneNode(true);
		section.style.setProperty("--team-color", getTeamColorValue(team.teamTricode, leagueId));
		section.querySelector(".team-title").textContent = `${team.teamCity} ${team.teamName}`;
		teamsEl.appendChild(section);

		const note = section.querySelector("p");
		if (headCoach) {
			const coach = documentEl.createElement("p");
			coach.textContent = `Head Coach · ${headCoach}`;
			note.before(coach);
		}
		if (!players.length) {
			note.textContent = t("noRoster");
			section.querySelector(".players-wrapper").remove();
			return;
		}
		const headers = section.querySelectorAll("[data-stat]");
		const columns = [];
		if (players.some((player) => player.stats)) {
			note.textContent = t("rosterStats", { phase, season });
			headers.forEach((header) => columns.push(header.dataset.stat));
		} else {
			note.textContent = t("noPlayerStats");
			headers.forEach((header) => header.remove());
		}

		const body = section.querySelector("tbody");
		for (const player of players) {
			const url = getPlayerUrl(player.PLAYER_ID, team.teamTricode, leagueId, mode, seasonType);
			body.appendChild(createRosterRow(player, columns, decimal, url));
		}
	});
}
