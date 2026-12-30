import { getMatchupColors, getTeamColorValue } from "./game-colors.js";
import { getDetailPageUrl } from "./game-links.js";
import { getBroadcastLabels, LEAGUES } from "./game-shared.js";
import { setTeamLogo } from "./team-logos.js";

const todayTemplate = document.querySelector("#template-today");
const moreTemplate = document.querySelector("#template-more");

export function getGameLabel(game, featured = false) {
	const label = (game.gameLabel || (featured && game.gameSubtype) || "").trim();
	const subLabel = (game.gameSubLabel || "").trim();
	return [label, subLabel].filter(Boolean).join(" – ");
}

export function createGameCard(game, leagueId, mode, featured = false) {
	const template = featured ? todayTemplate : moreTemplate;
	const card = template.content.firstElementChild.cloneNode(true);
	const { awayTeam, homeTeam } = game;
	const colors = getMatchupColors(awayTeam.teamTricode, homeTeam.teamTricode, leagueId);
	card.dataset.gameId = game.gameId;
	card.href = getDetailPageUrl("game", game.gameId, leagueId, mode);

	for (const [selector, team] of [[".visiting-team", awayTeam], [".home-team", homeTeam]]) {
		const side = card.querySelector(selector);
		const code = team.teamTricode;
		const color = colors?.[code]?.hex;
		const background = featured ? side : side.querySelector(".color");
		background.style.setProperty("--team-color", color ?? getTeamColorValue(code, leagueId, null));
		if (featured) {
			setTeamLogo(side.querySelector(".logo"), code, leagueId, color);
		}
		side.querySelector(".name").textContent = `${team.teamCity} ${team.teamName}`.trim();
		side.querySelector(".abbr").textContent = code;
	}

	card.querySelector(".game-label").textContent = getGameLabel(game, featured);
	const broadcasts = getBroadcastLabels(game, mode);
	card.querySelector(".broadcast-label").textContent = broadcasts.join(" · ");
	return card;
}

export function setCardText(element, value) {
	const text = String(value);
	if (element.textContent !== text) {
		element.textContent = text;
	}
}

export function updateCardTeams(card, game, state, leagueId, showScores) {
	const { isLive, isFinal, homeScore, awayScore } = state;
	const showSeeds = !showScores && isFinal &&
		LEAGUES[leagueId].postseasonPrefixes.some((prefix) => game.gameId.startsWith(prefix));
	const sides = [
		[".visiting-team", game.awayTeam, awayScore, homeScore],
		[".home-team", game.homeTeam, homeScore, awayScore],
	];
	for (const [selector, team, score, other] of sides) {
		const side = card.querySelector(selector);
		const points = side.querySelector(".score");
		setCardText(points, showScores ? score ?? (isLive ? "—" : "") : "");
		points.classList.toggle("lower", showScores && isFinal && score < other);
		const record = showSeeds && Number(team.seed) > 0 ? `#${Number(team.seed)}` : `${team.wins}-${team.losses}`;
		setCardText(side.querySelector(".wl"), showScores ? "" : record);
	}
}
