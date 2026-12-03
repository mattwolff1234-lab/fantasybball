// The trade finder's search, run off the page so it stays smooth while it works. The page starts a
// few of these at once and gives each some of the other teams.
importScripts("/trade-model.js");

onmessage = ({ data: m }) => {
  const lg = TradeModel.league(m.data, m.out);
  const idx = id => lg.index.get(id), ids = list => list.map(i => lg.players[i].id);
  for (const b of m.partners) {
    const block = m.block.length ? m.block.map(idx) : null;
    const { found, near, checked } = lg.search(m.team, b, { block, want: m.want == null ? null : idx(m.want), maxSide: m.maxSide });
    // The page only shows the best few, so there's no need to send thousands back. Offers for a
    // trading block go best for you first; other ideas best for both first.
    found.sort(block ? (x, y) => y.ga - x.ga : (x, y) => Math.min(y.ga, y.gb) - Math.min(x.ga, x.gb));
    const send = list => list.map(s => ({ give: ids(s.give), get: ids(s.get), ga: s.ga, gb: s.gb, fa: s.fa, fb: s.fb }));
    postMessage({ partner: b, checked, found: send(found.slice(0, 150)), near: send(near) });
  }
};
