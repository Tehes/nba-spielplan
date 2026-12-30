const dayMs = 24 * 60 * 60 * 1000;

export function getResultsByDay(games, regularSeasonPrefix) {
	const byDay = new Map();
	for (const game of games) {
		if (game.gameStatus !== 3 || !game.gameId.startsWith(regularSeasonPrefix)) {
			continue;
		}
		// League dates group late games with the rest of their US game day in every time zone.
		const day = Date.parse(game.gameDateEst);
		const { homeTeam, awayTeam } = game;
		if (
			!Number.isFinite(day) || !Number.isFinite(homeTeam?.score) || !Number.isFinite(awayTeam?.score) ||
			homeTeam.score === awayTeam.score
		) {
			continue;
		}
		if (!byDay.has(day)) {
			byDay.set(day, []);
		}
		const [winner, loser] = homeTeam.score > awayTeam.score ? [homeTeam, awayTeam] : [awayTeam, homeTeam];
		byDay.get(day).push({ winner: winner.teamTricode, loser: loser.teamTricode });
	}
	return byDay;
}

export function getRankHistory(byDay, teams, code, currentRank) {
	if (!byDay.size) {
		return [];
	}

	const records = new Map(teams.map((team) => [team.teamTricode, { wins: 0, losses: 0 }]));
	const team = records.get(code);
	const history = [];
	const lastDay = Math.max(...byDay.keys());
	for (let day = Math.min(...byDay.keys()); day <= lastDay; day += dayMs) {
		for (const { winner, loser } of byDay.get(day) ?? []) {
			if (records.has(winner)) {
				records.get(winner).wins++;
			}
			if (records.has(loser)) {
				records.get(loser).losses++;
			}
		}
		const { wins, losses } = team;
		if (!wins && !losses) {
			continue;
		}
		const pct = wins / (wins + losses);
		let rank = 1;
		let tied = false;
		for (const other of records.values()) {
			if (other === team || (!other.wins && !other.losses)) {
				continue;
			}
			const otherPct = other.wins / (other.wins + other.losses);
			if (otherPct > pct) {
				rank++;
			} else if (otherPct === pct) {
				tied = true;
			}
		}
		history.push({ day, wins, losses, rank, tied });
	}

	// Only resolve the last tie if the official standings cover the same results.
	const latest = history.at(-1);
	const matchesRecord = ({ teamTricode, wins, losses }) => {
		const record = records.get(teamTricode);
		return record.wins === wins && record.losses === losses;
	};
	if (latest?.tied && currentRank && teams.every(matchesRecord)) {
		latest.rank = currentRank;
		latest.tied = false;
	}
	return history;
}
