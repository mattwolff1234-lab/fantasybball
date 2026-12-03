// The trade finder's search, run off the page so it stays smooth while it works. The page starts a
// few of these at once and gives each some of the other teams.
importScripts("/trade-model.js");

onmessage = ({ data: m }) => {
  const lg = TradeModel.league(m.data, m.out);
  const idx = id => lg.index.get(id), ids = list => list.map(i => lg.players[i].id);
  for (const b of m.partners) {
    const { found, near, checked } = lg.search(m.team, b, { keep: m.keep.map(idx), want: m.want == null ? null : idx(m.want), maxSide: m.maxSide });
    // The page only shows the best few, so there's no need to send thousands back.
    found.sort((x, y) => Math.min(y.ga, y.gb) - Math.min(x.ga, x.gb));
    const send = list => list.map(s => ({ give: ids(s.give), get: ids(s.get), ga: s.ga, gb: s.gb }));
    postMessage({ partner: b, checked, found: send(found.slice(0, 150)), near: send(near) });
  }
};
