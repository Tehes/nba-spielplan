import { getTeamColors } from "./game-colors.js";
import { LEAGUES } from "./game-shared.js";

let teamsPromise;

async function loadTeams() {
	try {
		const response = await fetch(new URL("../data/teams.json", import.meta.url));
		if (!response.ok) {
			throw new Error(`Team data returned status ${response.status}.`);
		}
		return await response.json();
	} catch (error) {
		console.warn("Team data unavailable, using default logos:", error);
		return {};
	}
}

async function getTeamLogoSrc(code, leagueId, backgroundColor) {
	teamsPromise ??= loadTeams();
	const teamsByLeague = await teamsPromise;
	const league = LEAGUES[leagueId];
	const variants = teamsByLeague[leagueId]?.[code]?.logos;
	if (!variants) {
		return `${league.logoPath}/${code}.svg`;
	}
	const colors = getTeamColors(code, leagueId);
	const background = backgroundColor?.trim().toUpperCase() ?? colors[0];
	// Variants are matched to reviewed backgrounds, not an arbitrary lightness cutoff.
	const variant = Object.values(variants).find((item) => colors[item.background] === background);
	return `${league.logoPath}/${variant?.file ?? `${code}.svg`}`;
}

export async function setTeamLogo(image, code, leagueId = "nba", backgroundColor) {
	const src = await getTeamLogoSrc(code, leagueId, backgroundColor);
	if (image.getAttribute("src") === src) {
		return;
	}
	const fallback = `${LEAGUES[leagueId].logoPath}/${code}.svg`;
	image.onerror = () => {
		if (image.getAttribute("src") !== fallback) {
			image.src = fallback;
			return;
		}
		image.onerror = null;
		image.src = "img/no-logo.svg";
	};
	image.src = src;
}
