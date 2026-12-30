import { LEAGUES } from "./game-shared.js";

// Primary and alternative backgrounds used by the matchup color selection.
// Visually reviewed UI thresholds, not standardized perceptual limits.
const SIMILARITY_DEFAULTS = {
	hue: 45,
	lightness: 0.30,
	chroma: 0.04,
	improvement: 0.04,
	contrastImprovement: 0.5,
};
const CHART_MIN_CONTRAST = 3;
const teamColors = {};

function hexToLinearRgb(hex) {
	return hex.slice(1).match(/../g).map((channel) => {
		const value = parseInt(channel, 16) / 255;
		return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
	});
}

// Matrices: https://bottosson.github.io/posts/oklab/ (linear sRGB to OKLab).
function hexToOklab(hex) {
	const [r, g, b] = hexToLinearRgb(hex);
	const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
	const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
	const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
	return [
		0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
		1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
		0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
	];
}

function getColorContrast(firstHex, secondHex) {
	const luminances = [firstHex, secondHex].map((hex) => {
		const [r, g, b] = hexToLinearRgb(hex);
		return 0.2126 * r + 0.7152 * g + 0.0722 * b;
	});
	return (Math.max(...luminances) + 0.05) / (Math.min(...luminances) + 0.05);
}

function selectAwayColor(primary, alternate, home) {
	const settings = SIMILARITY_DEFAULTS;
	const first = hexToOklab(primary);
	const second = hexToOklab(home);
	const neutral = [first, second].some((lab) => Math.hypot(lab[1], lab[2]) < settings.chroma);
	if (neutral) {
		// Neutral primary pairs need light-dark separation even if OKLab distance barely changes.
		if (Math.abs(first[0] - second[0]) >= settings.lightness) {
			return primary;
		}
		const improvement = getColorContrast(alternate, home) - getColorContrast(primary, home);
		return improvement >= settings.contrastImprovement ? alternate : primary;
	}

	const angles = [first, second].map((lab) => Math.atan2(lab[2], lab[1]) * 180 / Math.PI);
	const angle = Math.abs(angles[0] - angles[1]);
	if (Math.min(angle, 360 - angle) >= settings.hue) {
		return primary;
	}
	const distance = (lab) => Math.hypot(...lab.map((value, index) => value - second[index]));
	const improvement = distance(hexToOklab(alternate)) - distance(first);
	return improvement >= settings.improvement ? alternate : primary;
}

function getPalette(leagueId) {
	if (!LEAGUES[leagueId]) {
		return null;
	}
	if (!teamColors[leagueId]) {
		// Read root tokens once; detail-page overrides must not become the base palette.
		const styles = getComputedStyle(document.documentElement);
		const prefix = `--${LEAGUES[leagueId].colorPrefix}`;
		const palette = {};
		for (const property of styles) {
			const code = property.slice(prefix.length);
			if (!property.startsWith(prefix) || !/^[A-Z]{3}$/.test(code)) {
				continue;
			}
			const colors = [property, `${property}-alternate`].map((name) =>
				styles.getPropertyValue(name).trim().toUpperCase()
			);
			if (!colors.every((hex) => /^#[0-9A-F]{6}$/.test(hex))) {
				throw new Error(`Missing or invalid team colors: ${leagueId}/${code}`);
			}
			palette[code] = colors;
		}
		if (!Object.keys(palette).length) {
			throw new Error(`Team color stylesheet not loaded: ${leagueId}`);
		}
		teamColors[leagueId] = palette;
	}
	return teamColors[leagueId];
}

export function isLeagueTeam(code, leagueId) {
	return Object.hasOwn(getPalette(leagueId), code);
}

export function getJerseyNumberColor(code, leagueId) {
	const primary = getTeamColors(code, leagueId)?.[0];
	return primary && getColorContrast(primary, "#FFFFFF") < 3 ? "var(--neutral800)" : "var(--neutral-white)";
}

export function getTeamChartColor(code, leagueId, card, track) {
	const colors = getTeamColors(code, leagueId);
	if (!colors) {
		return "var(--team-color)";
	}
	const [primary, alternate] = colors;
	// Both the chart line and the bars must stand out against their backgrounds.
	const minimumContrast = (color) => Math.min(getColorContrast(color, card), getColorContrast(color, track));
	const primaryContrast = minimumContrast(primary);
	if (primaryContrast >= CHART_MIN_CONTRAST) {
		return primary;
	}
	const alternateContrast = minimumContrast(alternate);
	if (alternateContrast >= CHART_MIN_CONTRAST) {
		return alternate;
	}

	// Keep chart accents out of the two-color matchup and logo palette.
	const property = `--${LEAGUES[leagueId].colorPrefix}${code}-accent`;
	const accent = getComputedStyle(document.documentElement).getPropertyValue(property).trim().toUpperCase();
	const accentContrast = /^#[0-9A-F]{6}$/.test(accent) ? minimumContrast(accent) : 0;
	if (accentContrast >= CHART_MIN_CONTRAST) {
		return accent;
	}

	// At low contrast, a saturated team color can still stand out clearly against gray.
	const backgrounds = [card, track].map(hexToOklab);
	const minimumDistance = (color) => {
		const [l, a, b] = hexToOklab(color);
		return Math.min(...backgrounds.map(([x, y, z]) => Math.hypot(l - x, a - y, b - z)));
	};
	const primaryDistance = minimumDistance(primary);
	const alternateDistance = minimumDistance(alternate);
	const contrastGain = accentContrast - Math.max(primaryContrast, alternateContrast);
	if (contrastGain > 0) {
		const distanceGain = minimumDistance(accent) - Math.max(primaryDistance, alternateDistance);
		// When OKLab distances are close, let a clear contrast gain break the tie.
		if (
			distanceGain >= SIMILARITY_DEFAULTS.improvement ||
			(distanceGain > -SIMILARITY_DEFAULTS.improvement && contrastGain >= SIMILARITY_DEFAULTS.contrastImprovement)
		) {
			return accent;
		}
	}
	const difference = alternateDistance - primaryDistance;
	if (Math.abs(difference) >= SIMILARITY_DEFAULTS.improvement) {
		return difference > 0 ? alternate : primary;
	}
	return alternateContrast > primaryContrast ? alternate : primary;
}

export function getTeamColors(code, leagueId) {
	return getPalette(leagueId)[code];
}

export function getTeamColorValue(code, leagueId, fallback = "var(--neutral400)") {
	const property = `--${LEAGUES[leagueId].colorPrefix}${code}`;
	return fallback ? `var(${property}, ${fallback})` : `var(${property})`;
}

export function getMatchupColors(awayCode, homeCode, leagueId = "nba") {
	const palette = getPalette(leagueId);
	if (!palette || awayCode === homeCode || ![awayCode, homeCode].every((code) => Object.hasOwn(palette, code))) {
		return null;
	}
	const [primary, alternate] = palette[awayCode];
	const [home] = palette[homeCode];
	return {
		[awayCode]: { hex: selectAwayColor(primary, alternate, home) },
		[homeCode]: { hex: home },
	};
}
