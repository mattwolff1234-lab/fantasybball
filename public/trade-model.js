// The trade machine's math, shared by the Trades page and its background search (trade-worker.js).
// A team is worth the points its best daily lineup should score from now to the end of the season:
// each player scores his expected points a game on the days his NBA team plays, and each day the
// best of the players who play fill the starting spots.
(function () {
  const BIT = { PG: 1, SG: 2, SF: 4, PF: 8, C: 16 };
  // The positions each of ESPN's starting spots takes, by slot id (G, F, UTIL and the doubles too).
  const SPOT = { 0: 1, 1: 2, 2: 4, 3: 8, 4: 16, 5: 3, 6: 12, 7: 6, 8: 15, 9: 24, 10: 28, 11: 31 };
  // Statuses ESPN lets a team put on IR, so a player traded in with one doesn't need a roster spot.
  const IR_OK = ["Out", "Injured reserve"];
  // Free agents a team picks up to fill an open spot: the 5th best and on, as on the Rankings page.
  const PICKUP = 5;
  // Star power, what managers weigh besides points: it grows faster than points above a free agent,
  // so one star outweighs two good players who add up to the same points, as in 2K.
  const STAR = 1.5;
  // A team takes a deal only if the star power it gets back is at least this share of what it gives.
  const FAIR = 0.9;

  // data: /api/trades plus `players` from /api/players with an `exp` (expected points a game) each.
  // out: player id -> the day he's back, from the page's injury settings (Infinity: not this season).
  function league(data, out = {}) {
    const first = data.today, D = data.final - first + 1, po = data.playoffStart - first;
    const players = data.players, N = players.length;
    const index = new Map(players.map((p, i) => [p.id, i]));
    const exp = new Float64Array(N), mask = new Uint8Array(N), isC = new Uint8Array(N), irOk = new Uint8Array(N);
    const play = new Uint8Array(N * D), games = new Int16Array(N), backAt = new Int16Array(N), onIr = new Uint8Array(N);
    players.forEach((p, i) => {
      exp[i] = Math.max(0, p.exp || 0);
      mask[i] = p.pos.reduce((m, x) => m | BIT[x], 0) || 31;
      isC[i] = p.main === "C" ? 1 : 0;
      irOk[i] = IR_OK.includes(p.injury) ? 1 : 0;
      const hurt = data.injuries[p.id];
      const back = p.id in out ? out[p.id] : hurt ? (hurt.season ? Infinity : hurt.back || first) : first;
      backAt[i] = Math.min(D, Math.max(0, back - first));
      for (const d of data.schedule[p.team] || []) if (d >= back && d >= first) { play[i * D + d - first] = 1; games[i]++; }
    });
    const spots = Int8Array.from(data.spots.map(s => SPOT[s] ?? 31)), S = spots.length;
    const owner = new Int16Array(S), seen = new Uint8Array(S);
    const cLimit = data.limits.C ?? Infinity;

    // Free agents who could fill an open spot, best first.
    const pickups = players.map((p, i) => i).filter(i => !players[i].fantasy && !players[i].waivers && !players[i].injury && exp[i] > 0)
      .sort((a, b) => exp[b] - exp[a]).slice(PICKUP - 1, PICKUP + 15);
    const rep = pickups.length ? exp[pickups[0]] : 0;
    const star = Float64Array.from(exp, (x, i) => games[i] * Math.max(0, x - rep) ** STAR);
    const starOf = list => list.reduce((n, p) => n + star[p], 0);
    // Star power a side gets back for each bit it gives (Infinity when it gives none).
    const ratio = (gives, gets) => { const out = starOf(gives); return out ? starOf(gets) / out : Infinity; };

    // Puts player p in a starting spot if he fits, moving others around if needed.
    function place(p) {
      const m = mask[p];
      for (let s = 0; s < S; s++) if (spots[s] & m && !seen[s]) {
        seen[s] = 1;
        if (owner[s] < 0 || place(owner[s])) { owner[s] = p; return true; }
      }
      return false;
    }
    // [points from now to the end, points in the playoffs] for this roster. Players on IR take no
    // roster spot until they're back; from then on the roster can only hold so many, so the least
    // useful players stop counting, as if dropped.
    function sim(active, ir, cap = data.roster) {
      const r = active.concat(ir).sort((a, b) => exp[b] - exp[a]);
      for (const p of ir) onIr[p] = 1;
      let total = 0, late = 0;
      for (let d = 0; d < D; d++) {
        let pts = 0, used = 0, present = 0;
        owner.fill(-1);
        for (let k = 0; k < r.length; k++) {
          const p = r[k];
          if (onIr[p] && d < backAt[p]) continue;
          if (++present > cap) break;
          if (!play[p * D + d] || exp[p] <= 0) continue;
          seen.fill(0);
          if (place(p)) { pts += exp[p]; if (++used === S) break; }
        }
        total += pts;
        if (d >= po) late += pts;
      }
      for (const p of ir) onIr[p] = 0;
      return [total, late];
    }

    function fill(active) {
      const fills = [];
      let c = active.reduce((n, p) => n + isC[p], 0);
      for (const p of pickups) {
        if (active.length + fills.length >= data.roster) break;
        if (active.includes(p) || (isC[p] && c >= cLimit)) continue;
        fills.push(p); c += isC[p];
      }
      return fills;
    }

    // Players a free agent would beat. A team could swap them out today without a trade, so every
    // team is measured as if it already had: a trade gets no credit for forcing a drop it could make anyway.
    const below = new Uint8Array(N);
    const teams = {};
    for (const t of data.teams) {
      const ir = t.ir.map(id => index.get(id)).filter(i => i != null);
      const active = t.players.map(id => index.get(id)).filter(i => i != null && !ir.includes(i));
      const team = { id: t.id, owner: t.owner, locked: t.locked, active, ir, all: active.concat(ir) };
      // What each player adds over the free agent who would take his spot. Cutting one changes what
      // the rest are worth, so it repeats until nobody left is worse than a free agent.
      let keep = active, worth;
      for (let round = 0; round < 5; round++) {
        team.base = sim(keep.concat(fill(keep)), ir)[0];
        worth = new Map(keep.map(p => {
          const rest = keep.filter(x => x !== p);
          return [p, team.base - sim(rest.concat(fill(rest)), ir)[0]];
        }));
        const cut = keep.filter(p => worth.get(p) < 0);
        if (!cut.length) break;
        keep = keep.filter(p => !cut.includes(p));
        team.worth = new Map([...(team.worth || []), ...cut.map(p => [p, worth.get(p)])]);
      }
      team.worth = new Map([...(team.worth || []), ...worth]);
      team.keep = keep;
      team.added = new Map();
      for (const p of active) if (!keep.includes(p)) below[p] = 1;
      [team.base, team.late] = sim(keep.concat(fill(keep)), ir);
      teams[t.id] = team;
    }

    // What a player from another team would add to team t, on the same footing as t.worth for its own
    // players: points over the free agent who'd otherwise have the spot. Worked out once per player.
    function added(t, p) {
      if (!t.added.has(p)) {
        const score = x => { const r = t.keep.concat(x); return sim(r.concat(fill(r)), t.ir, data.roster + 1)[0]; };
        if (t.overFa == null) t.overFa = score(pickups.find(f => !t.keep.includes(f)) ?? []);
        t.added.set(p, score(p) - t.overFa);
      }
      return t.added.get(p);
    }

    // A team's roster after giving `give` and getting `get`. To make room it lets go of its least
    // useful players, and the ones it just got count too: a team that takes four players for one
    // cuts whoever is worst, new or not, and an incoming player no better than a free agent is cut
    // as well. `drops` picks who goes instead; `open` is how many more roster spots it leaves for
    // free agents; `kept` is who of `get` stays.
    function after(t, give, get, drops = []) {
      const active = t.active.filter(p => !give.includes(p)), ir = t.ir.filter(p => !give.includes(p));
      for (const p of get) (irOk[p] && ir.length < data.irSlots ? ir : active).push(p);
      const worthOf = p => t.worth.has(p) ? t.worth.get(p) : added(t, p);
      const can = [...active].sort((x, y) => worthOf(x) - worthOf(y));
      const dropped = drops.filter(p => can.includes(p)).slice(0, Math.max(0, active.length - data.roster));
      for (const p of can) if (active.length - dropped.length > data.roster && !dropped.includes(p)) dropped.push(p);
      if (active.length - dropped.length > data.roster) return { error: "roster" };
      let left = active.filter(p => !dropped.includes(p));
      // Over the center limit: the least useful center goes too.
      while (left.reduce((n, p) => n + isC[p], 0) > cLimit) {
        const c = can.find(p => isC[p] && left.includes(p));
        if (c == null) return { error: "centers" };
        dropped.push(c);
        left = left.filter(p => p !== c);
      }
      const keep = left.filter(p => t.worth.has(p) ? !below[p] : worthOf(p) > 0);
      const cut = left.filter(p => get.includes(p) && !keep.includes(p));
      return { active: keep.concat(fill(keep)), ir, drops: dropped, cut, can, kept: get.filter(p => keep.includes(p) || ir.includes(p)),
        open: (data.roster - left.length) - Math.max(0, data.roster - t.active.length), toIr: get.filter(p => ir.includes(p)) };
    }

    // What a trade does to every team in it. sides: a name for each team -> { team, give, get, drops }
    // (player indexes); the result has the same names. Two teams or more, the math is the same.
    function evaluateAll(sides) {
      const res = {};
      for (const [k, s] of Object.entries(sides)) {
        res[k] = after(teams[s.team], s.give, s.get, s.drops);
        if (res[k].error) return { error: res[k].error, team: s.team };
      }
      for (const [k, s] of Object.entries(sides)) {
        const r = res[k], T = teams[s.team], [total, late] = sim(r.active, r.ir);
        // Star power only counts for players a team keeps: a pile of players it would cut right away
        // gives it nothing.
        const stars = ratio(s.give, r.kept);
        res[k] = { gain: total - T.base, late: late - T.late, drops: r.drops, cut: r.cut, can: r.can, open: r.open, toIr: r.toIr, stars, fair: stars >= FAIR,
          // Star power gained or lost, as a share of all the team has.
          swing: (starOf(r.kept) - starOf(s.give)) / (starOf(T.all) || 1) };
      }
      return res;
    }
    // A trade between two teams. give: from team a, get: from team b.
    const evaluate = (a, b, give, get, dropsA, dropsB) => evaluateAll({ a: { team: a, give, get, drops: dropsA }, b: { team: b, give: get, get: give, drops: dropsB } });

    // Trades between a and b, up to maxSide players a side, where both teams gain points and neither
    // gives up much more star power than it gets. There are far too many to try them all, so it starts
    // from every one-for-one and keeps growing the most promising ones a player at a time: the ones that
    // create the most points between the two teams, the ones closest to being good for both, and the
    // most even in star power.
    // `block` is a trading block, as in 2K: team a's side is exactly those players, and the offers are
    // every package of b's, up to maxSide players, that b would take and a gains from.
    function search(a, b, { want = null, block = null, maxSide = 4, beam = 12 } = {}) {
      const A = teams[a], B = teams[b];
      // Players a free agent beats change nothing in a trade, so they're left out of the search.
      const mine = A.all.filter(p => !below[p]), theirs = B.all.filter(p => !below[p]);
      const tried = new Set(), found = [], near = [];
      let checked = 0;
      const key = (g, r) => [...g].sort((x, y) => x - y) + "|" + [...r].sort((x, y) => x - y);
      function attempt(give, get, into) {
        const k = key(give, get);
        if (tried.has(k)) return;
        tried.add(k);
        checked++;
        const e = evaluate(a, b, give, get);
        if (e.error) return;
        const s = { give, get, ga: e.a.gain, gb: e.b.gain, fa: e.a.fair, fb: e.b.fair, even: Math.min(e.a.stars, e.b.stars) };
        // The finder searches for team a, so a trade only counts if a comes out ahead. Offers for a
        // block skip a's star power check: a chose to shop those players.
        if (s.ga > 0 && s.gb > 0 && s.fb && (block || s.fa)) found.push(s);
        // The near misses are ones a gains from that b would still need talking into.
        else if (s.ga > 0) near.push(s);
        into.push(s);
      }
      if (block) {
        // With one side fixed there are few enough packages to try every one.
        const pool = theirs.filter(y => y !== want);
        const grow = (get, from) => {
          if (get.length) attempt(block, get, []);
          if (get.length < maxSide) for (let k = from; k < pool.length; k++) grow([...get, pool[k]], k + 1);
        };
        grow(want == null ? [] : [want], 0);
        // For when they'd take none: the ones that come closest, fair in star power first.
        near.sort((x, y) => (y.fb - x.fb) || (y.gb - x.gb));
        return { found, near: near.slice(0, 10), checked };
      }
      let level = [];
      for (const x of mine) for (const y of want == null ? theirs : [want]) attempt([x], [y], level);
      for (let size = 3; size <= 2 * maxSide && level.length; size++) {
        const bySum = [...level].sort((x, y) => (y.ga + y.gb) - (x.ga + x.gb)).slice(0, beam);
        const byMin = [...level].sort((x, y) => Math.min(y.ga, y.gb) - Math.min(x.ga, x.gb)).slice(0, beam);
        const byStar = level.filter(s => s.ga > 0 && s.gb > 0).sort((x, y) => y.even - x.even).slice(0, beam);
        const next = [];
        for (const s of new Set([...bySum, ...byMin, ...byStar])) {
          if (s.give.length < maxSide) for (const x of mine) if (!s.give.includes(x)) attempt([...s.give, x], s.get, next);
          if (s.get.length < maxSide) for (const y of theirs) if (!s.get.includes(y)) attempt(s.give, [...s.get, y], next);
        }
        level = next;
      }
      // For when nothing works for both: the trades that come closest, fair in star power first.
      near.sort((x, y) => ((y.fa && y.fb) - (x.fa && x.fb)) || (Math.min(y.ga, y.gb) - Math.min(x.ga, x.gb)));
      return { found, near: near.slice(0, 10), checked };
    }

    return { players, index, teams, exp, games, below, pickups, weeks: D / 7, fairShare: FAIR, evaluate, evaluateAll, search, sim };
  }

  self.TradeModel = { league };
})();
