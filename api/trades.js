import { SEASON, NBA, connected, espn, teamsOf } from "../lib/espn.js";

// What the Trades page needs besides /api/players: which days each NBA team still plays, every
// fantasy roster with who sits on IR, the lineup spots and roster rules, and when each injured
// player is expected back. The page and its search do all the math from this.
const IR = 13, BENCH = 12;
const OPENING = Date.UTC(2026, 9, 20); // ESPN's day 1
const POS = { 1: "PG", 2: "SG", 3: "SF", 4: "PF", 5: "C" };
const HURT = ["OUT", "INJURY_RESERVE", "SUSPENSION"];

export default async function handler(req, res) {
  if (!connected()) return res.status(503).json({ error: "The site is not connected to ESPN yet." });
  try {
    const [league, nba] = await Promise.all([
      espn(SEASON, ["mTeam", "mRoster", "mSettings", "mStatus"]),
      fetch(`https://lm-api-reads.fantasy.espn.com/apis/v3/games/fba/seasons/${SEASON}?view=proTeamSchedules_wl`).then(r => r.json()),
    ]);
    const today = league.status.latestScoringPeriod, final = league.status.finalScoringPeriod, now = Date.now();
    const { rosterSettings, scheduleSettings, tradeSettings } = league.settings;

    // A game today still counts until it tips off.
    const schedule = {};
    for (const t of nba.settings?.proTeams || []) if (NBA[t.id]) schedule[NBA[t.id]] = [...new Set(Object.values(t.proGamesByScoringPeriod || {}).flat()
      .filter(g => g.scoringPeriodId >= today && g.scoringPeriodId <= final && g.date > now).map(g => g.scoringPeriodId))].sort((a, b) => a - b);

    const names = teamsOf(league);
    const teams = league.teams.map(t => ({
      id: t.id, owner: names[t.id].owner, locked: !!t.isTransactionLocked,
      players: (t.roster?.entries || []).map(e => e.playerId),
      ir: (t.roster?.entries || []).filter(e => e.lineupSlotId === IR).map(e => e.playerId),
    }));

    // Only ESPN's player card has the expected return date, so ask for it just for the injured.
    const hurt = league.teams.flatMap(t => (t.roster?.entries || []).filter(e => HURT.includes(e.playerPoolEntry?.player?.injuryStatus)).map(e => e.playerId));
    const injuries = {};
    if (hurt.length) {
      const cards = await espn(SEASON, ["kona_playercard"], {}, { players: { filterIds: { value: hurt }, filterStatsForTopScoringPeriodIds: { value: 1, additionalValue: ["00" + SEASON] } } });
      for (const { player: p } of cards.players || []) {
        const d = p.injuryDetails || {};
        const back = Array.isArray(d.expectedReturnDate) ? Math.round((Date.UTC(d.expectedReturnDate[0], d.expectedReturnDate[1] - 1, d.expectedReturnDate[2]) - OPENING) / 864e5) + 1 : null;
        injuries[p.id] = { back, season: !!d.outForSeason };
      }
    }

    const counts = rosterSettings.lineupSlotCounts;
    const spots = Object.entries(counts).flatMap(([slot, n]) => +slot < BENCH ? Array(n).fill(+slot) : []);
    const playoffWeeks = Object.keys(scheduleSettings.matchupPeriods || {}).length - scheduleSettings.matchupPeriodCount;
    res.setHeader("Cache-Control", "public, max-age=0, s-maxage=60, stale-while-revalidate=300");
    res.status(200).json({
      year: SEASON, today, final,
      playoffStart: playoffWeeks > 0 ? final - 7 * playoffWeeks * (scheduleSettings.playoffMatchupPeriodLength || 1) + 1 : final + 1,
      deadline: tradeSettings?.deadlineDate || null,
      spots, roster: spots.length + (counts[BENCH] || 0), irSlots: counts[IR] || 0,
      // Most players of one position a team may keep outside IR (this league: 4 centers).
      limits: Object.fromEntries(Object.entries(rosterSettings.positionLimits || {}).filter(([id, n]) => POS[id] && n > 0).map(([id, n]) => [POS[id], n])),
      schedule, teams, injuries,
    });
  } catch (e) {
    console.error(e);
    res.setHeader("Cache-Control", "no-store");
    res.status(502).json({ error: "Could not reach ESPN." });
  }
}
