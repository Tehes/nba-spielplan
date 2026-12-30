import { getTeamColorValue } from "./game-colors.js";
import { formatMinutes, getGameLocalDate, getLocale, t, translateElements } from "./game-shared.js";

export function createGameRenderer(gameOverlayEl, leagueId) {
	const documentEl = gameOverlayEl.ownerDocument;
	const periodsEl = gameOverlayEl.querySelector("#periods");
	const teamStatsEl = gameOverlayEl.querySelector("#team-stats");
	const teamsEl = gameOverlayEl.querySelector("#teams");
	const previousMatchupsSectionEl = documentEl.querySelector("#previous-matchups-section");
	const previousMatchupsEl = documentEl.querySelector("#previous-matchups");
	const checkboxPlayByPlayMadeShots = gameOverlayEl.querySelector("#playbyplay-panel input");
	const playsEl = gameOverlayEl.querySelector("#playbyplay");
	const playTemplate = documentEl.getElementById("template-play-by-play");
	const playerTemplate = documentEl.getElementById("template-boxscore-player");
	const renderedPlays = new Map();
	let lastMadeShotsOnly;

	function renderBoxscore(game) {
		if (!game || game.gameId !== gameOverlayEl.dataset.gameId) {
			return;
		}

		teamsEl.replaceChildren();
		renderBoxscoreTeam(game.awayTeam, game.gameStatus === 2);
		renderBoxscoreTeam(game.homeTeam, game.gameStatus === 2);
	}

	function renderPlay(item, action, previous) {
		if (!previous || action.actionType !== previous.actionType) {
			item.classList.toggle("period-marker", action.actionType === "period" || action.actionType === "game");
		}
		if (action.teamTricode !== previous?.teamTricode) {
			if (action.teamTricode) {
				item.style.setProperty("--team-color", getTeamColorValue(action.teamTricode, leagueId));
			} else {
				item.style.removeProperty("--team-color");
			}
		}

		if (!previous || action.period !== previous.period || action.clock !== previous.clock) {
			const period = Number(action.period);
			const periodLabel = period <= 4 ? `Q${period}` : period === 5 ? "OT" : `OT${period - 4}`;
			const timeLabel = `${periodLabel} - ${formatMinutes(action.clock)}`;
			const timeEl = item.querySelector(".time");
			if (timeEl.textContent !== timeLabel) {
				timeEl.textContent = timeLabel;
			}
		}
		if ((action.description || "") !== (previous?.description || "")) {
			item.querySelector(".description").textContent = action.description || "";
		}

		const made = action.shotResult === "Made";
		const wasMade = previous?.shotResult === "Made";
		if (!previous || made !== wasMade) {
			item.querySelector(".score").classList.toggle("hidden", !made);
		}
		if (!made && !wasMade) {
			return;
		}

		if (made !== wasMade || action.teamTricode !== previous?.teamTricode) {
			const { awayTeam, homeTeam } = gameOverlayEl.dataset;
			if (made !== wasMade) {
				item.querySelector(".score-away .team").textContent = made ? awayTeam : "";
				item.querySelector(".score-home .team").textContent = made ? homeTeam : "";
			}
			const awayValue = item.querySelector(".score-away .score-value");
			const homeValue = item.querySelector(".score-home .score-value");
			awayValue.classList.toggle("made", made && awayTeam === action.teamTricode);
			homeValue.classList.toggle("made", made && homeTeam === action.teamTricode);
		}
		if (made !== wasMade || action.scoreAway !== previous?.scoreAway) {
			item.querySelector(".score-away .score-value").textContent = made ? action.scoreAway : "";
		}
		if (made !== wasMade || action.scoreHome !== previous?.scoreHome) {
			item.querySelector(".score-home .score-value").textContent = made ? action.scoreHome : "";
		}
	}

	function renderPlayByPlay(json) {
		if (json?.game && json.game.gameId !== gameOverlayEl.dataset.gameId) {
			return;
		}
		const actions = json?.game?.actions || [];
		if (!actions.length) {
			renderedPlays.clear();
			const p = documentEl.createElement("p");
			p.textContent = t("loadingPlays");
			playsEl.replaceChildren(p);
			return;
		}

		const madeShotsOnly = checkboxPlayByPlayMadeShots.checked;
		// The game page can replace the list with a status message between feeds.
		const hasMessage = playsEl.hasChildNodes() && !playsEl.firstElementChild?.classList.contains("item");
		if (madeShotsOnly !== lastMadeShotsOnly || hasMessage) {
			renderedPlays.clear();
			playsEl.replaceChildren();
			lastMadeShotsOnly = madeShotsOnly;
		}

		const visible = new Map();
		for (const action of actions) {
			if (action.actionType === "substitution") {
				continue;
			}
			if (
				madeShotsOnly && action.shotResult !== "Made" &&
				action.actionType !== "period" && action.actionType !== "game"
			) {
				continue;
			}
			// Keep actions without a unique number separate instead of overwriting another play.
			const number = action.actionNumber;
			visible.set(visible.has(number) ? action : number ?? action, action);
		}

		for (const [key, { item }] of renderedPlays) {
			if (!visible.has(key)) {
				item.remove();
				renderedPlays.delete(key);
			}
		}

		// The feed determines the order. CSS displays the last action at the top.
		let nextItem = playsEl.firstElementChild;
		for (const [key, action] of visible) {
			const previous = renderedPlays.get(key);
			const item = previous?.item ?? playTemplate.content.firstElementChild.cloneNode(true);
			renderPlay(item, action, previous?.action);
			renderedPlays.set(key, { item, action });
			if (item === nextItem) {
				nextItem = nextItem.nextElementSibling;
			} else {
				playsEl.insertBefore(item, nextItem);
			}
		}
	}

	function renderOverview(game, averages) {
		renderBoxscorePeriods(game);
		if (game.gameStatus !== 1 || averages) {
			renderBoxscoreTeamStats(game, averages);
		}
	}

	function renderBoxscoreTeamStats(game, averages) {
		const homeTeam = game?.homeTeam;
		const awayTeam = game?.awayTeam;
		const homeStats = averages ? averages.home : homeTeam?.statistics;
		const awayStats = averages ? averages.away : awayTeam?.statistics;
		const decimal = averages && new Intl.NumberFormat(getLocale(), {
			minimumFractionDigits: 1,
			maximumFractionDigits: 1,
		});

		teamStatsEl.querySelectorAll(".bar").forEach((bar) => {
			bar.style.width = "50%";
			bar.textContent = "–";
			bar.style.removeProperty("--team-color");
		});

		if (!homeTeam || !awayTeam) {
			return;
		}

		teamStatsEl.querySelectorAll(".stat").forEach((wrapper) => {
			const key = wrapper.dataset.stat;
			if (!key) return;

			const homeBar = wrapper.querySelector(".bar.home");
			const awayBar = wrapper.querySelector(".bar.away");

			const homeValue = Number(homeStats?.[key]) || 0;
			const awayValue = Number(awayStats?.[key]) || 0;

			const total = homeValue + awayValue;
			const homeShare = total ? Math.round((homeValue / total) * 100) : 50;
			const awayShare = total ? 100 - homeShare : 50;

			homeBar.style.setProperty("width", `${Math.min(100, Math.max(0, homeShare))}%`);
			awayBar.style.setProperty("width", `${Math.min(100, Math.max(0, awayShare))}%`);
			homeBar.style.setProperty("--team-color", getTeamColorValue(homeTeam.teamTricode, leagueId));
			awayBar.style.setProperty("--team-color", getTeamColorValue(awayTeam.teamTricode, leagueId));
			homeBar.textContent = decimal ? decimal.format(homeValue) : homeValue;
			awayBar.textContent = decimal ? decimal.format(awayValue) : awayValue;
		});
	}

	function renderBoxscorePeriods(game) {
		const home = game.homeTeam;
		const away = game.awayTeam;
		const pregame = game.gameStatus === 1;
		const periods = pregame
			? [1, 2, 3, 4].map((period) => ({ period, periodType: "REGULAR" }))
			: (home.periods && home.periods.length ? home.periods : away.periods) || [];
		const table = periodsEl.querySelector(".periods-table");
		const thead = table.querySelector("thead");
		const tbody = table.querySelector("tbody");

		thead.replaceChildren();
		tbody.replaceChildren();

		const headRow = document.createElement("tr");
		const teamTh = document.createElement("th");
		teamTh.textContent = t("team");
		headRow.appendChild(teamTh);

		let overtimeIndex = 1;
		periods.forEach((p) => {
			const th = document.createElement("th");
			if (p.periodType === "OVERTIME") {
				th.textContent = `OT${overtimeIndex}`;
				overtimeIndex++;
			} else {
				th.textContent = `Q${p.period}`;
			}
			headRow.appendChild(th);
		});

		const totalTh = document.createElement("th");
		totalTh.textContent = t("total");
		headRow.appendChild(totalTh);

		thead.appendChild(headRow);
		table.appendChild(thead);

		function addTeamRow(team) {
			const row = document.createElement("tr");
			const labelCell = document.createElement("td");
			labelCell.textContent = team.teamTricode;
			row.style.setProperty("--team-color", getTeamColorValue(team.teamTricode, leagueId));
			row.appendChild(labelCell);

			periods.forEach((p) => {
				const cell = document.createElement("td");
				const periodData = team.periods &&
					team.periods.find(
						(tp) => tp.period === p.period && tp.periodType === p.periodType,
					);
				cell.textContent = pregame ? 0 : periodData ? periodData.score : "";
				row.appendChild(cell);
			});

			const totalCell = document.createElement("td");
			totalCell.textContent = pregame ? 0 : team.score ?? "";
			row.appendChild(totalCell);

			tbody.appendChild(row);
		}

		addTeamRow(away);
		addTeamRow(home);

		table.appendChild(tbody);
	}

	function renderBoxscoreTeam(team, isLive) {
		const template = documentEl.querySelector("#template-boxscore");
		const section = template.content.firstElementChild.cloneNode(true);
		translateElements(section);
		section.style.setProperty("--team-color", getTeamColorValue(team.teamTricode, leagueId));

		const teamName = section.querySelector(".team-name");

		teamName.textContent = `${team.teamCity} ${team.teamName}`;

		const players = team.players || [];
		const played = players.filter((p) => p.status === "ACTIVE" && p.played === "1");
		const injured = players.filter((p) =>
			p.played !== "1" && (p.notPlayingReason === "INACTIVE_INJURY" || p.notPlayingReason === "DND_INJURY")
		);

		const starters = played
			.filter((p) => p.starter === "1")
			.sort((a, b) => a.order - b.order);

		const bench = played
			.filter((p) => p.starter !== "1")
			.sort((a, b) => a.order - b.order);

		const startersBody = section.querySelector(".starters tbody");
		const benchBody = section.querySelector(".bench tbody");
		const injuriesBody = section.querySelector(".injuries tbody");
		section.querySelector(".on-court-legend").classList.toggle("hidden", !isLive);

		fillPlayersTable(startersBody, starters, isLive);
		fillPlayersTable(benchBody, bench, isLive);

		if (!bench.length) {
			benchBody.closest(".players-wrapper").remove();
		}

		if (!injured.length) {
			injuriesBody.closest(".players-wrapper").remove();
		} else {
			for (const player of injured) {
				const row = createBoxscorePlayerRow(player);
				row.insertCell().textContent = player.notPlayingDescription?.trim() || "–";
				injuriesBody.appendChild(row);
			}
		}

		teamsEl.appendChild(section);
	}

	function createBoxscorePlayerRow(player) {
		const row = playerTemplate.content.firstElementChild.cloneNode(true);
		row.querySelector(".player-name").textContent = player.nameI || player.name || "";
		return row;
	}

	function fillPlayersTable(tbody, players, isLive) {
		players.forEach((p) => {
			const s = p.statistics || {};
			const tr = createBoxscorePlayerRow(p);
			const playerCell = tr.querySelector(".player-cell");
			if (p.starter === "1") {
				const posSpan = document.createElement("span");
				posSpan.classList.add("player-pos");
				posSpan.textContent = p.position || "";
				playerCell.appendChild(posSpan);
			}
			if (isLive && p.oncourt === "1") {
				const indicator = document.createElement("span");
				indicator.classList.add("on-court-indicator");
				indicator.title = t("onCourt");
				playerCell.appendChild(indicator);
			}
			const minTd = document.createElement("td");
			minTd.textContent = formatMinutes(s.minutes || s.minutesCalculated);
			tr.appendChild(minTd);

			const ptsTd = document.createElement("td");
			ptsTd.textContent = s.points ?? "";
			tr.appendChild(ptsTd);

			const rebTd = document.createElement("td");
			rebTd.textContent = s.reboundsTotal ?? "";
			tr.appendChild(rebTd);

			const astTd = document.createElement("td");
			astTd.textContent = s.assists ?? "";
			tr.appendChild(astTd);

			const stlTd = document.createElement("td");
			stlTd.textContent = s.steals ?? "";
			tr.appendChild(stlTd);

			const blkTd = document.createElement("td");
			blkTd.textContent = s.blocks ?? "";
			tr.appendChild(blkTd);

			const tovTd = document.createElement("td");
			tovTd.textContent = s.turnovers ?? "";
			tr.appendChild(tovTd);

			const pfTd = document.createElement("td");
			pfTd.textContent = s.foulsPersonal ?? "";
			tr.appendChild(pfTd);

			const fgTd = document.createElement("td");
			const fgMade = s.fieldGoalsMade ?? 0;
			const fgAtt = s.fieldGoalsAttempted ?? 0;
			fgTd.textContent = fgAtt ? `${fgMade}-${fgAtt}` : "";
			tr.appendChild(fgTd);

			const tpTd = document.createElement("td");
			const tpm = s.threePointersMade ?? 0;
			const tpa = s.threePointersAttempted ?? 0;
			tpTd.textContent = tpa ? `${tpm}-${tpa}` : "";
			tr.appendChild(tpTd);

			const ftTd = document.createElement("td");
			const ftm = s.freeThrowsMade ?? 0;
			const fta = s.freeThrowsAttempted ?? 0;
			ftTd.textContent = fta ? `${ftm}-${fta}` : "";
			tr.appendChild(ftTd);

			const pmlTd = document.createElement("td");
			pmlTd.textContent = s.plusMinusPoints ?? "";
			tr.appendChild(pmlTd);

			tbody.appendChild(tr);
		});
	}

	function renderPreviousMatchups(currentGame, scheduleGames) {
		const gameId = currentGame.gameId;
		const currentDate = getGameLocalDate(currentGame);
		const currentAway = currentGame.awayTeam.teamTricode;
		const currentHome = currentGame.homeTeam.teamTricode;

		previousMatchupsEl.replaceChildren();

		if (!currentDate || !currentAway || !currentHome) {
			previousMatchupsSectionEl.classList.add("hidden");
			return;
		}

		const previousGames = scheduleGames
			.filter((game) => {
				const gameDate = getGameLocalDate(game);
				const away = game.awayTeam?.teamTricode;
				const home = game.homeTeam?.teamTricode;
				const isSamePair = (away === currentAway && home === currentHome) ||
					(away === currentHome && home === currentAway);

				return game.gameStatus === 3 && game.gameId !== gameId && gameDate && gameDate < currentDate &&
					isSamePair;
			})
			.sort((a, b) => getGameLocalDate(b) - getGameLocalDate(a));

		if (!previousGames.length) {
			previousMatchupsSectionEl.classList.add("hidden");
			return;
		}

		const template = documentEl.querySelector("#template-previous-matchup");

		previousGames.forEach((game) => {
			const item = template.content.firstElementChild.cloneNode(true);
			const gameDate = getGameLocalDate(game);
			const awayTeam = game.awayTeam;
			const homeTeam = game.homeTeam;
			const awayScore = awayTeam.score;
			const homeScore = homeTeam.score;
			const hasScores = awayScore !== null && awayScore !== undefined && awayScore !== "" &&
				homeScore !== null && homeScore !== undefined && homeScore !== "";

			item.querySelector(".date").textContent = gameDate.toLocaleDateString(getLocale(), {
				day: "2-digit",
				month: "2-digit",
				year: "numeric",
			});

			const awayEl = item.querySelector(".away");
			const homeEl = item.querySelector(".home");
			const awayScoreEl = item.querySelector(".away-score");
			const homeScoreEl = item.querySelector(".home-score");

			awayEl.style.setProperty("--team-color", getTeamColorValue(awayTeam.teamTricode, leagueId));
			awayEl.querySelector(".name").textContent = `${awayTeam.teamCity} ${awayTeam.teamName}`.trim();
			awayEl.querySelector(".abbr").textContent = awayTeam.teamTricode;
			homeEl.style.setProperty("--team-color", getTeamColorValue(homeTeam.teamTricode, leagueId));
			homeEl.querySelector(".name").textContent = `${homeTeam.teamCity} ${homeTeam.teamName}`.trim();
			homeEl.querySelector(".abbr").textContent = homeTeam.teamTricode;

			awayScoreEl.textContent = hasScores ? awayScore : "–";
			homeScoreEl.textContent = hasScores ? homeScore : "–";

			if (hasScores) {
				const awayScoreNumber = Number(awayScore);
				const homeScoreNumber = Number(homeScore);
				if (Number.isFinite(awayScoreNumber) && Number.isFinite(homeScoreNumber)) {
					awayScoreEl.classList.toggle("lower", awayScoreNumber < homeScoreNumber);
					homeScoreEl.classList.toggle("lower", homeScoreNumber < awayScoreNumber);
				}
			}

			previousMatchupsEl.appendChild(item);
		});

		previousMatchupsSectionEl.classList.remove("hidden");
	}

	return { renderBoxscore, renderOverview, renderPlayByPlay, renderPreviousMatchups };
}
