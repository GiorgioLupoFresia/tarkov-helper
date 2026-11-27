/* Pareto-frontier helpers for budget optimisation.
 * An entry is { c: cost, s: score, f: flag bitmask, ...payload }.
 * A frontier keeps, for every flag combination, only entries where spending more
 * buys a strictly better score. Frontiers are capped to K entries to stay fast. */
(function () {
  'use strict';

  function prune(list, budget, K) {
    const groups = new Map();
    for (const e of list) {
      if (e.c > budget) continue;
      let g = groups.get(e.f);
      if (!g) groups.set(e.f, (g = []));
      g.push(e);
    }
    const out = [];
    for (const g of groups.values()) {
      g.sort((a, b) => a.c - b.c || b.s - a.s);
      const kept = [];
      let bestS = -Infinity;
      for (const e of g) if (e.s > bestS + 1e-9) { kept.push(e); bestS = e.s; }
      if (kept.length > K) {
        // keep the cheapest, the best and evenly spaced points (by score) in between
        const sampled = [];
        const lo = kept[0].s, hi = kept[kept.length - 1].s;
        let next = lo;
        const stepS = (hi - lo) / (K - 1);
        for (let i = 0; i < kept.length; i++) {
          const e = kept[i];
          if (i === 0 || i === kept.length - 1 || e.s >= next) {
            sampled.push(e);
            next = e.s + stepS;
          }
        }
        out.push(...sampled);
      } else out.push(...kept);
    }
    return out;
  }

  /** Cartesian combination of two frontiers (both choices are made). */
  function combine(A, B, budget, K) {
    const res = [];
    for (const a of A) for (const b of B) {
      const c = a.c + b.c;
      if (c <= budget) res.push({ c, s: a.s + b.s, f: a.f | b.f, g: (a.g || 0) + (b.g || 0), a, b });
    }
    return prune(res, budget, K);
  }

  window.Frontier = { prune, combine };
})();
