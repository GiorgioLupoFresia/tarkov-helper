/* Module 1: weapon build optimiser.
 * Walks the weapon's slot tree, builds a cost/score Pareto frontier for every
 * slot and item (tree knapsack), then picks the best builds inside the budget. */
(function () {
  'use strict';
  const { prune, combine } = window.Frontier;
  const K = 150;
  const SIGHT = 1;

  const state = {
    gunId: localStorage.getItem('th-gun') || '',
    banned: new Set(JSON.parse(localStorage.getItem('th-banned') || '[]')),
    result: null,
    shown: null,
  };

  // ---------- optimiser ----------
  function modStats(it) {
    const p = DB.props(it);
    return { ergo: p.ergonomics || 0, rec: p.recoilModifier || 0 };
  }

  const OPTIC_CATS = new Set(['assault-scope', 'compact-reflex-sight', 'reflex-sight', 'scope', 'special-scope']);
  const isOptic = (it) => DB.catNames(it).some((c) => OPTIC_CATS.has(c));
  const maxZoom = (it) => Math.max(1, ...((DB.props(it).zoomLevels || []).flat().filter(Number.isFinite)));

  /** Engagement range profiles: how much each stat counts and which optics fit. */
  const RANGE = {
    short: { label: 'Corta (CQB)', ergo: 1.5, rec: 1.0, acc: 0, vel: 0, weight: 3,
      optic: (it) => maxZoom(it) <= 1.5 && !DB.catNames(it).includes('special-scope'),
      opticText: 'red dot / olografici (1x)' },
    mid: { label: 'Media', ergo: 1.0, rec: 1.0, acc: 0.5, vel: 0.3, weight: 1,
      optic: (it) => maxZoom(it) > 1.5 && maxZoom(it) <= 6 && !DB.catNames(it).includes('special-scope'),
      opticText: 'ottiche 2x–6x (ACOG, variabili)' },
    long: { label: 'Lunga', ergo: 0.6, rec: 1.2, acc: 1.5, vel: 1.0, weight: 0,
      optic: (it) => maxZoom(it) >= 4 && !DB.catNames(it).includes('special-scope'),
      opticText: 'cannocchiali da 4x in su' },
  };
  /** accuracy points: accuracy modifier + barrel precision (lower centerOfImpact = tighter groups) */
  function accPoints(it) {
    const p = DB.props(it);
    let a = (p.accuracyModifier || 0) * 100;
    if (p.propertiesType === 'ItemPropertiesBarrel' && p.centerOfImpact != null) a += (0.08 - p.centerOfImpact) * 400;
    return a;
  }

  /** shared: { base: Map, parents: Map } reused across solves of the same run.
   * The unbanned solve fills `base`; solves with banned parts reuse every item frontier
   * whose subtree cannot contain a banned part (only the banned parts' ancestors are recomputed). */
  function makeSolver(opts, bans, shared) {
    const visiting = new Set();
    const isBase = !shared || bans.size === 0;
    const memo = shared && isBase ? shared.base : new Map();
    let invalid = null;
    if (shared && !isBase) {
      invalid = new Set(bans);
      const queue = [...bans];
      while (queue.length) {
        const id = queue.pop();
        for (const par of shared.parents.get(id) || []) if (!invalid.has(par)) { invalid.add(par); queue.push(par); }
      }
    }
    const wE = (100 - opts.mix) / 50, wR = opts.mix / 50;
    const R = RANGE[opts.range] || RANGE.mid;
    const scoreOf = (it) => {
      const s = modStats(it);
      return wE * R.ergo * s.ergo + wR * R.rec * (-s.rec * 100) + R.acc * accPoints(it) + R.vel * (it.velocity || 0) - R.weight * (it.weight || 0);
    };
    const flagOf = (it) => (opts.requireSight && isOptic(it) ? SIGHT : 0);

    function slotCandidates(slot) {
      const f = slot.filters || {};
      const excluded = new Set(f.excludedItems || []);
      let ids = (f.allowedItems || []).filter((id) => !excluded.has(id));
      if (slot.nameId === 'mod_magazine' && opts.minMag > 0) {
        ids = ids.filter((id) => (DB.props(DB.items[id]).capacity || 0) >= opts.minMag);
      }
      // optics that do not fit the chosen range are never used
      return ids.filter((id) => DB.items[id] && !bans.has(id) && !state.banned.has(id) && (!isOptic(DB.items[id]) || R.optic(DB.items[id])));
    }

    function slotFrontier(slot, depth, parentId) {
      const required = slot.required || (opts.requireMag && slot.nameId === 'mod_magazine');
      const label = DB.t(slot.name) || slot.nameId;
      const opts2 = required ? [] : [{ c: 0, s: 0, f: 0, slot: label, pick: null }];
      for (const id of slotCandidates(slot)) {
        if (shared && isBase) {
          if (!shared.parents.has(id)) shared.parents.set(id, new Set());
          shared.parents.get(id).add(parentId);
        }
        for (const e of itemFrontier(id, depth + 1)) opts2.push({ c: e.c, s: e.s, f: e.f, g: e.g, slot: label, pick: e });
      }
      return prune(opts2, opts.budget, opts.K || K);
    }

    function slotsFrontier(slots, depth, parentId) {
      let acc = [{ c: 0, s: 0, f: 0, start: true }];
      for (const slot of slots || []) {
        const sf = slotFrontier(slot, depth, parentId);
        if (!sf.length) return [];
        acc = combine(acc, sf, opts.budget, opts.K || K);
        if (!acc.length) return [];
      }
      return acc;
    }

    function itemFrontier(id, depth) {
      if (memo.has(id)) return memo.get(id);
      if (invalid && !invalid.has(id) && shared.base.has(id)) return shared.base.get(id);
      if (visiting.has(id) || depth > 10) return [];
      const it = DB.items[id];
      // parts of the stock weapon come with it: no extra cost (some are not even sold separately)
      const offer = opts.included && opts.included.has(id) ? { price: 0, source: 'included', label: "incluso con l'arma" } : DB.bestOffer(id);
      if (!offer) { memo.set(id, []); return []; }
      visiting.add(id);
      const sub = slotsFrontier(DB.props(it).slots, depth, id);
      visiting.delete(id);
      const s0 = scoreOf(it), f0 = flagOf(it), g0 = modStats(it).ergo;
      const res = prune(sub.map((e) => ({ c: e.c + offer.price, s: e.s + s0, f: e.f | f0, g: (e.g || 0) + g0, item: id, offer, sub: e })), opts.budget, opts.K || K);
      memo.set(id, res);
      return res;
    }

    return function solveRoot(gun, gunPrice) {
      const budget = opts.budget;
      const sub = slotsFrontier(DB.props(gun).slots, 0, gun.id);
      // ergonomics is capped at 100 in game: points above the cap are worth nothing
      const gunErgo = DB.props(gun).ergonomics || 0;
      const root = sub.map((e) => {
        const over = Math.max(0, gunErgo + (e.g || 0) - 100);
        return { c: e.c + gunPrice, s: e.s - wE * R.ergo * over, f: e.f, item: gun.id, offer: null, sub: e, root: true };
      });
      return prune(root, budget, 400).filter((e) => !opts.requireSight || (e.f & SIGHT));
    };
  }

  /** flatten an entry into rows {id, offer, slot, depth} */
  function flatten(entry) {
    const rows = [];
    function walkAcc(e, depth) {
      if (!e || e.start) return;
      if (e.a) { walkAcc(e.a, depth); walkAcc(e.b, depth); return; }
      if ('slot' in e) {
        if (e.pick) walkItem(e.pick, depth, e.slot);
      }
    }
    function walkItem(e, depth, slot) {
      rows.push({ id: e.item, offer: e.offer, slot, depth });
      walkAcc(e.sub, depth + 1);
    }
    walkItem(entry, 0, 'Arma');
    return rows;
  }

  function buildStats(gun, rows) {
    const gp = DB.props(gun);
    let ergo = gp.ergonomics || 0, rec = 0, cost = 0, weight = gun.weight || 0, vel = 0, optic = null;
    for (const r of rows) {
      if (r.offer) cost += r.offer.price;
      if (r.depth === 0) continue;
      const it = DB.items[r.id];
      const s = modStats(it);
      ergo += s.ergo; rec += s.rec; weight += it.weight || 0; vel += it.velocity || 0;
      if (!optic && isOptic(it)) optic = it;
    }
    return {
      ergo: Math.max(0, Math.min(100, Math.round(ergo))),
      recV: Math.round((gp.recoilVertical || 0) * (1 + rec)),
      recH: Math.round((gp.recoilHorizontal || 0) * (1 + rec)),
      recPct: Math.round(rec * 1000) / 10,
      weight: Math.round(weight * 100) / 100,
      vel: Math.round(vel * 10) / 10,
      optic: optic ? DB.itemShort(optic.id) + ' (' + maxZoom(optic) + 'x)' : null,
      modsCost: cost,
    };
  }

  function findConflict(rows) {
    const ids = new Set(rows.map((r) => r.id));
    for (const r of rows) {
      const it = DB.items[r.id];
      for (const c of (it && it.conflictingItems) || []) {
        const cid = typeof c === 'string' ? c : c.id;
        if (ids.has(cid) && cid !== r.id) return [r.id, cid];
      }
    }
    return null;
  }

  /** choose an entry on the frontier according to a profile */
  function pick(frontier, profile) {
    if (!frontier.length) return null;
    const byCost = [...frontier].sort((a, b) => a.c - b.c);
    const top = frontier.reduce((a, b) => (b.s > a.s ? b : a));
    // never pay more for a practically identical build: cheapest entry within ~1 point of the top score
    const best = byCost.find((e) => e.s >= top.s - Math.max(1, Math.abs(top.s) * 0.01)) || top;
    if (profile === 'best') return best;
    if (profile === 'cheap') return byCost[0];
    const lo = byCost[0].s;
    const target = lo + 0.9 * (best.s - lo);
    return byCost.find((e) => e.s >= target - 1e-9) || best;
  }

  /** Solve, then repair incompatible parts with a small beam search:
   * on a conflict (A x B) branch into "ban A" and "ban B", keep the best few states. */
  function solveProfile(gun, gunPrice, opts, profile, cache) {
    const BEAM = 4, MAX_ITER = 60;
    function run(bans) {
      const key = [...bans].sort().join(',');
      if (!cache.shared) cache.shared = { base: new Map(), parents: new Map() };
      if (!cache.has(key)) {
        if (key !== '' && !cache.has('')) cache.set('', makeSolver(opts, new Set(), cache.shared)(gun, gunPrice));
        cache.set(key, makeSolver(opts, bans, cache.shared)(gun, gunPrice));
      }
      const fr = cache.get(key);
      const e = pick(fr, profile);
      const rows = e ? flatten(e) : null;
      return { e, rows, bans, key, conflict: rows ? findConflict(rows) : null };
    }
    const better = (x, y) => (profile === 'cheap'
      ? x.e.c - y.e.c
      : y.e.s - x.e.s || x.e.c - y.e.c);
    let beam = [run(new Set())].filter((r) => r.e);
    let bestFinal = null;
    const seen = new Set();
    for (let i = 0; i < MAX_ITER && beam.length; i++) {
      const next = [];
      for (const st of beam) {
        if (!st.conflict) {
          if (!bestFinal || better(st, bestFinal) < 0) bestFinal = st;
          continue;
        }
        if (bestFinal && better(st, bestFinal) >= 0) continue; // cannot beat the final we have
        for (const id of st.conflict) {
          const b = new Set(st.bans); b.add(id);
          const key = [...b].sort().join(',');
          if (seen.has(key)) continue;
          seen.add(key);
          const r = run(b);
          if (r.e) next.push(r);
        }
      }
      next.sort(better);
      beam = next.slice(0, BEAM);
    }
    return bestFinal || { e: null };
  }

  /** can any optic be mounted somewhere in the weapon's slot tree? (pistols like the PM cannot) */
  const opticCache = new Map();
  function canMountOptic(gun, range) {
    const key = gun.id + '|' + (range || '');
    if (opticCache.has(key)) return opticCache.get(key);
    const fits = (x) => isOptic(x) && (!range || RANGE[range].optic(x));
    const seen = new Set();
    const walk = (it, d) => {
      if (!it || d > 6 || seen.has(it.id)) return false;
      seen.add(it.id);
      for (const sl of DB.props(it).slots || []) for (const id of (sl.filters && sl.filters.allowedItems) || []) {
        const x = DB.items[id];
        if (!x) continue;
        if (fits(x) || walk(x, d + 1)) return true;
      }
      return false;
    };
    const r = walk(gun, 0);
    opticCache.set(key, r);
    return r;
  }

  /** cheapest way to get the weapon: the bare gun or its stock preset (traders often sell only the preset) */
  function gunOffer(g) {
    const a = DB.bestOffer(g.id);
    const pid = DB.props(g).defaultPreset;
    const b0 = pid ? DB.bestOffer(pid) : null;
    const b = b0 ? Object.assign({}, b0, { label: b0.label + ' (preset di serie)' }) : null;
    if (a && b) return a.price <= b.price ? a : b;
    return a || b;
  }

  /** capacity of the magazine the weapon ships with (used as the default minimum) */
  function defaultMagCapacity(gun) {
    for (const c of gun.containsItems || []) {
      const it = DB.items[c.item];
      if (it && DB.props(it).propertiesType === 'ItemPropertiesMagazine') return DB.props(it).capacity || 0;
    }
    return 0;
  }

  /** explain why no build was found */
  function diagnose(gun, gunPrice, opts) {
    const feasible = (o) => makeSolver(o, new Set())(gun, gunPrice);
    const big = Object.assign({}, opts, { budget: 1e12 });
    const reasons = [];
    if (opts.requireMag && opts.minMag > 0 && !feasible(big).length
        && feasible(Object.assign({}, big, { minMag: 0 })).length) {
      let maxCap = 0;
      for (const sl of DB.props(gun).slots || []) if (sl.nameId === 'mod_magazine') {
        for (const id of sl.filters.allowedItems) if (DB.items[id] && DB.bestOffer(id)) maxCap = Math.max(maxCap, DB.props(DB.items[id]).capacity || 0);
      }
      reasons.push(`Nessun caricatore da almeno ${opts.minMag} colpi è acquistabile con i tuoi livelli trader/Flea` +
        (maxCap ? ` (il più capiente disponibile è da ${maxCap}): abbassa la capienza minima.` : '.'));
    }
    if (opts.requireSight && !feasible(big).length && feasible(Object.assign({}, big, { requireSight: false })).length) {
      reasons.push("Nessuna ottica montabile è acquistabile: togli la spunta «Includi un'ottica».");
    }
    const any = feasible(Object.assign({}, big, { requireSight: false, minMag: 0 }));
    if (!any.length) reasons.push("Alcuni pezzi obbligatori dell'arma non sono acquistabili con le tue impostazioni (livello, trader, Flea).");
    else if (!reasons.length) {
      const min = Math.min(...feasible(big).map((e) => e.c));
      if (isFinite(min)) reasons.push(`Servono almeno <b>${DB.rub(min)}</b> per una build valida con questi vincoli.`);
    }
    return reasons.join('<br>');
  }

  // ---------- UI ----------
  function guns() {
    return Object.values(DB.items).filter((it) => (it.types || []).includes('gun') && DB.props(it).slots)
      .sort((a, b) => DB.catLabel(a).localeCompare(DB.catLabel(b)) || DB.t(a.name).localeCompare(DB.t(b.name)));
  }

  /** "Assembled build": the slot tree drawn as an org chart, plus stock vs build bars */
  function assembled(gun, rows, st) {
    const root = { row: rows[0], kids: [] };
    const stack = [root];
    for (const row of rows.slice(1)) {
      const node = { row, kids: [] };
      while (stack.length > row.depth) stack.pop();
      stack[stack.length - 1].kids.push(node);
      stack.push(node);
    }
    const tile = (n) => {
      const it = DB.items[n.row.id];
      return `<div class="asm-tile ${n.row.depth === 0 ? 'gun' : ''}" title="${DB.esc(DB.t(it.name))}">
        <span class="asm-slot">${DB.esc(n.row.slot)}</span>
        <img src="${n.row.depth === 0 ? (it.gridImageLink || it.iconLink) : it.iconLink}" alt="" loading="lazy">
        <span class="asm-name">${DB.esc(DB.t(it.shortName))}</span></div>`;
    };
    const tree = (n) => `<li>${tile(n)}${n.kids.length ? `<ul>${n.kids.map(tree).join('')}</ul>` : ''}</li>`;
    const base = DB.props(gun);
    const bar = (label, b, v, max, lowerBetter) => {
      const better = lowerBetter ? v < b : v > b;
      return `<div class="asm-bar"><span>${label}</span>
        <div class="track"><div class="b-base" style="width:${Math.min(100, (b / max) * 100)}%"></div>
        <div class="b-new ${better ? 'good' : 'bad'}" style="width:${Math.min(100, (v / max) * 100)}%"></div></div>
        <b>${b} → ${v}</b></div>`;
    };
    const maxR = Math.max(base.recoilVertical || 1, st.recV) * 1.1, maxH = Math.max(base.recoilHorizontal || 1, st.recH) * 1.1;
    return `<h3>Build montata</h3>
      <div class="asm">
        <div class="asm-bars">
          ${bar('Ergonomia', base.ergonomics, st.ergo, 100, false)}
          ${bar('Rinculo vert.', base.recoilVertical, st.recV, maxR, true)}
          ${bar('Rinculo orizz.', base.recoilHorizontal, st.recH, maxH, true)}
          <span class="src">barra sottile grigia = arma base, barra colorata = questa build</span>
        </div>
        <div class="asm-tree"><ul class="tree">${tree(root)}</ul></div>
      </div>`;
  }

  function render(root) {
    const list = guns();
    const cats = [...new Set(list.map(DB.catLabel))];
    const saved = JSON.parse(localStorage.getItem('th-weapon-opts') || '{}');
    root.innerHTML = `
      <div class="layout">
        <aside class="panel form">
          <h2>Build arma</h2>
          <label>Categoria
            <select id="w-cat"><option value="">Tutte</option>${cats.map((c) => `<option>${DB.esc(c)}</option>`).join('')}</select>
          </label>
          <label>Arma
            <input id="w-search" type="search" placeholder="Scrivi per cercare (es. M4, AK, MP7…)" autocomplete="off">
            <select id="w-gun" size="7" class="gun-list"></select>
            <span id="w-found" class="src"></span>
          </label>
          <div id="w-gun-card" class="gun-card"></div>
          <label>Budget totale (₽)
            <input id="w-budget" type="number" step="5000" min="0" value="${saved.budget || 150000}">
          </label>
          <label class="check"><input id="w-owned" type="checkbox" ${saved.owned ? 'checked' : ''}> Ho già l'arma (non conteggiare il suo prezzo)</label>
          <label>Distanza di ingaggio
            <div class="seg" id="w-range">
              ${Object.entries(RANGE).map(([k, v]) => `<button type="button" data-range="${k}" class="${(saved.range || 'mid') === k ? 'active' : ''}">${v.label}</button>`).join('')}
            </div>
            <span id="w-range-hint" class="src"></span>
          </label>
          <label>Priorità: <span id="w-mix-label"></span>
            <input id="w-mix" type="range" min="0" max="100" step="5" value="${saved.mix != null ? saved.mix : 50}">
            <span class="range-ends"><span>Ergonomia</span><span>Rinculo</span></span>
          </label>
          <label class="check"><input id="w-sight" type="checkbox" ${saved.sight !== false ? 'checked' : ''}> Includi un'ottica / mirino red dot</label>
          <label class="check"><input id="w-mag" type="checkbox" ${saved.mag !== false ? 'checked' : ''}> Includi il caricatore</label>
          <label>Capienza minima caricatore
            <input id="w-minmag" type="number" min="0" step="5" placeholder="auto (come quello di serie)" value="${saved.minMag || ''}">
          </label>
          <button id="w-run" class="primary">Calcola build</button>
          <div id="w-banned" class="banned"></div>
          <p class="hint">Le statistiche si calcolano come in gioco: ergonomia = base + somma delle mod; rinculo = base × (1 + somma dei modificatori).
          Il prezzo dell'arma è quello del corpo base; i prezzi vengono dai trader che hai sbloccato (Impostazioni) o dal Flea.</p>
        </aside>
        <section class="panel" id="w-out"><div class="empty">Scegli un'arma e un budget, poi premi <b>Calcola build</b>.</div></section>
      </div>`;

    const $ = (id) => root.querySelector('#' + id);
    const norm = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9а-я]/g, '');
    function fillGuns() {
      const cat = $('w-cat').value;
      const q = norm($('w-search').value);
      const l = list.filter((g) => (!cat || DB.catLabel(g) === cat) &&
        (!q || norm(DB.t(g.name)).includes(q) || norm(DB.t(g.shortName)).includes(q) || norm(DB.props(g).caliber).includes(q)));
      $('w-gun').innerHTML = l.map((g) => `<option value="${g.id}">${DB.esc(DB.t(g.name))}</option>`).join('');
      $('w-found').textContent = q ? `${l.length} armi trovate` : '';
      if (l.some((g) => g.id === state.gunId)) $('w-gun').value = state.gunId;
      else if (l.length) $('w-gun').value = l[0].id;
      if ($('w-gun').value) state.gunId = $('w-gun').value;
      gunCard();
    }
    let range = saved.range || 'mid';
    function rangeHint() {
      $('w-range-hint').textContent = `Ottica: ${RANGE[range].opticText}. ` +
        (range === 'short' ? 'Premia ergonomia e leggerezza.' : range === 'long' ? 'Premia precisione della canna, velocità del proiettile e rinculo.' : 'Equilibrio tra ergonomia, rinculo e precisione.');
    }
    function gunCard() {
      const g = DB.items[state.gunId];
      if (!g) { $('w-gun-card').innerHTML = ''; return; }
      const p = DB.props(g), o = gunOffer(g);
      $('w-gun-card').innerHTML = `<img src="${g.iconLink}" alt="">
        <div><b>${DB.esc(DB.t(g.shortName))}</b> · ${DB.esc(DB.t('' + p.caliber).replace('Caliber', ''))}<br>
        Ergo ${p.ergonomics} · Rinculo V ${p.recoilVertical} / H ${p.recoilHorizontal}<br>
        ${o ? `${DB.rub(o.price)} <span class="src">${DB.esc(o.label)}</span>` : '<span class="warn">Non acquistabile con le tue impostazioni</span>'}</div>`;
      localStorage.setItem('th-gun', state.gunId);
    }
    function mixLabel() {
      const v = +$('w-mix').value;
      $('w-mix-label').textContent = v === 50 ? 'bilanciata' : v < 50 ? `${100 - v}% ergonomia` : `${v}% rinculo`;
    }
    function renderBanned() {
      if (!state.banned.size) { $('w-banned').innerHTML = ''; return; }
      $('w-banned').innerHTML = '<b>Esclusi:</b> ' + [...state.banned].map((id) =>
        `<span class="tag">${DB.esc(DB.itemShort(id))} <a data-unban="${id}" title="Rimetti">×</a></span>`).join(' ');
    }
    root.addEventListener('click', (ev) => {
      const ub = ev.target.closest('[data-unban]');
      if (ub) { state.banned.delete(ub.dataset.unban); saveBans(); renderBanned(); run(); }
      const bn = ev.target.closest('[data-ban]');
      if (bn) { state.banned.add(bn.dataset.ban); saveBans(); renderBanned(); run(); }
      const pr = ev.target.closest('[data-profile]');
      if (pr && state.result) { state.shown = pr.dataset.profile; renderResult(); }
    });
    const saveBans = () => localStorage.setItem('th-banned', JSON.stringify([...state.banned]));

    $('w-cat').onchange = fillGuns;
    $('w-search').oninput = fillGuns;
    $('w-search').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); run(); } };
    $('w-range').onclick = (e) => {
      const b = e.target.closest('[data-range]');
      if (!b) return;
      range = b.dataset.range;
      $('w-range').querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
      rangeHint();
    };
    $('w-gun').onchange = () => { state.gunId = $('w-gun').value; gunCard(); };
    $('w-mix').oninput = mixLabel;
    $('w-run').onclick = run;
    fillGuns(); mixLabel(); renderBanned(); rangeHint();

    async function run() {
      if (DB.settings.autoRefresh !== false) {
        $('w-out').innerHTML = '<div class="empty">Controllo se ci sono prezzi aggiornati…</div>';
        if (await DB.refreshPrices()) gunCard();
      }
      const g = DB.items[state.gunId];
      if (!g) return;
      const opts = {
        budget: +$('w-budget').value || 0,
        mix: +$('w-mix').value,
        range,
        requireSight: $('w-sight').checked && canMountOptic(g, range),
        requireMag: $('w-mag').checked,
        minMag: $('w-minmag').value === '' ? defaultMagCapacity(g) : +$('w-minmag').value,
        included: new Set((g.containsItems || []).map((c) => c.item)),
      };
      const owned = $('w-owned').checked;
      localStorage.setItem('th-weapon-opts', JSON.stringify({ budget: opts.budget, mix: opts.mix, range, sight: opts.requireSight, mag: opts.requireMag, minMag: $('w-minmag').value === '' ? '' : opts.minMag, owned }));
      const gOffer = gunOffer(g);
      const out = $('w-out');
      if (!owned && !gOffer) {
        out.innerHTML = `<div class="empty warn">Quest'arma non è acquistabile con i tuoi livelli trader / Flea. Spunta "Ho già l'arma" oppure cambia le impostazioni.</div>`;
        return;
      }
      const gunPrice = owned ? 0 : gOffer.price;
      out.innerHTML = '<div class="empty">Calcolo in corso…</div>';
      setTimeout(() => {
        const t0 = performance.now();
        const cache = new Map();
        const res = {};
        for (const p of ['best', 'balanced', 'cheap']) res[p] = solveProfile(g, gunPrice, opts, p, cache);
        // conflict repair can make "balanced" worse than "best": never show a pricier, weaker build
        if (res.best.e && (!res.balanced.e || res.balanced.e.c >= res.best.e.c)) res.balanced = res.best;
        const ms = Math.round(performance.now() - t0);
        state.result = { gun: g, gunPrice, gunOffer: owned ? null : gOffer, res, opts, ms };
        state.shown = 'best';
        renderResult();
      }, 20);
    }

    function renderResult() {
      const out = $('w-out');
      const { gun, res, opts, ms } = state.result;
      if (!res.best.e) {
        out.innerHTML = `<div class="empty warn">Nessuna build valida entro ${DB.rub(opts.budget)}.<br>${diagnose(gun, state.result.gunPrice, opts)}</div>`;
        return;
      }
      const titles = { best: 'Migliore nel budget', balanced: 'Bilanciata (90% del meglio)', cheap: 'Più economica' };
      const cards = Object.keys(titles).map((p) => {
        const r = res[p];
        if (!r.e) return '';
        const st = buildStats(gun, r.rows);
        const total = r.e.c;
        return `<button class="build-card ${state.shown === p ? 'active' : ''}" data-profile="${p}">
          <span class="bc-title">${titles[p]}</span>
          <span class="bc-price">${DB.rub(total)}</span>
          <span class="bc-stats">Ergo <b>${st.ergo}</b> · Rinculo V <b>${st.recV}</b> H <b>${st.recH}</b></span>
        </button>`;
      }).join('');
      const r = res[state.shown];
      const st = buildStats(gun, r.rows);
      const base = DB.props(gun);
      const rows = r.rows.map((row) => {
        const it = DB.items[row.id];
        const s = modStats(it);
        const isGun = row.depth === 0;
        const price = isGun ? state.result.gunPrice : row.offer.price;
        const src = isGun ? (state.result.gunOffer ? state.result.gunOffer.label : 'già posseduta') : row.offer.label;
        return `<tr>
          <td class="slot" style="padding-left:${8 + row.depth * 16}px">${DB.esc(row.slot)}</td>
          <td class="itm"><img src="${it.iconLink}" alt="" loading="lazy"><a href="${it.link}" target="_blank" rel="noopener">${DB.esc(DB.t(it.name))}</a></td>
          <td class="num ${s.ergo > 0 ? 'pos' : s.ergo < 0 ? 'neg' : ''}">${isGun ? base.ergonomics : (s.ergo > 0 ? '+' : '') + s.ergo}</td>
          <td class="num ${s.rec < 0 ? 'pos' : s.rec > 0 ? 'neg' : ''}">${isGun ? '' : s.rec ? (s.rec * 100).toFixed(0) + '%' : '0'}</td>
          <td class="num">${DB.rub(price)}</td>
          <td class="src">${DB.esc(src)}</td>
          <td>${isGun ? '' : `<a class="ban" data-ban="${row.id}" title="Escludi questo oggetto e ricalcola">escludi</a>`}</td>
        </tr>`;
      }).join('');
      out.innerHTML = `
        <div class="build-cards">${cards}</div>
        <div class="stats-row">
          <div class="stat"><span>Prezzo totale</span><b>${DB.rub(r.e.c)}</b></div>
          <div class="stat"><span>Ergonomia</span><b>${st.ergo}</b><small>base ${base.ergonomics}</small></div>
          <div class="stat"><span>Rinculo verticale</span><b>${st.recV}</b><small>base ${base.recoilVertical} (${st.recPct}%)</small></div>
          <div class="stat"><span>Rinculo orizzontale</span><b>${st.recH}</b><small>base ${base.recoilHorizontal}</small></div>
          <div class="stat"><span>Peso</span><b>${st.weight} kg</b></div>
          <div class="stat"><span>Velocità proiettile</span><b>${st.vel > 0 ? '+' : ''}${st.vel}%</b></div>
          <div class="stat"><span>Ottica</span><b style="font-size:14px">${DB.esc(st.optic || '—')}</b><small>distanza ${RANGE[opts.range].label.toLowerCase()}</small></div>
        </div>
        <table class="tbl build">
          <thead><tr><th>Slot</th><th>Oggetto</th><th>Ergo</th><th>Rinculo</th><th>Prezzo</th><th>Dove</th><th></th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
        ${assembled(gun, r.rows, st)}
        ${$('w-sight').checked && !opts.requireSight ? `<p class="hint">${canMountOptic(gun) ? `Nessuna ottica adatta alla distanza ${RANGE[opts.range].label.toLowerCase()} si può montare su quest'arma: build senza ottica. ${opts.range !== 'short' ? 'Con la distanza corta puoi avere un red dot.' : ''}` : "Quest'arma non può montare ottiche: build senza ottica."}</p>` : ''}
        <p class="hint">Calcolato in ${ms} ms. Budget ${DB.rub(opts.budget)}. Clicca "escludi" per scartare un pezzo (es. non ti piace o non lo trovi) e ricalcolare.</p>`;
    }
  }

  window.WeaponModule = { render, state, buildStats, _internals: { makeSolver, flatten, findConflict, pick, solveProfile } };
})();
