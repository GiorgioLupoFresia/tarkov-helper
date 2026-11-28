/* Cultist Circle: cheapest set of at most 5 items whose total base value reaches a threshold.
 * Rules (wiki): up to 5 items in a 9x6 grid; base values are summed;
 * > 350,000: better chance of rare/high value items (14 h);
 * >= 400,000: 25% chance of items for active quests / unfinished hideout (6 h), otherwise 14 h;
 * a Sacred Amulet adds +15% to the value. */
(function () {
  'use strict';
  const KEY = 'th-cultist';
  const MAX_ITEMS = 5, GRID = 54, UNIT = 1000;

  function candidates() {
    return Object.values(DB.items).filter((it) => {
      if (!it.basePrice || it.basePrice < 2000) return false;
      const t = it.types || [];
      if (t.includes('preset') || t.includes('ammo') || t.includes('ammoBox')) return false;
      if (DB.catNames(it).includes('money')) return false;
      return true;
    });
  }

  /** dp[k][v] = cheapest way to reach value bucket v with k items; owned items cost 0 (limited copies) */
  /** cheapest offer the player can use now, honouring the chosen source; flea offers have no limit,
   * trader offers are limited to their buy limit per restock */
  function marketOffer(id, source) {
    const opts = DB.buyOptions(id).filter((o) => o.ok && o.price != null && o.kind !== 'barter' && !/confezione/.test(o.label)
      && (source === 'all' || (source === 'flea' ? o.kind === 'flea' : o.kind === 'trader')));
    if (!opts.length) return null;
    const o = opts.sort((a, b) => a.price - b.price)[0];
    return { price: o.price, label: o.label, kind: o.kind, limit: o.kind === 'trader' && o.limit ? o.limit : MAX_ITEMS };
  }

  function solve(target, mult, owned, source, excluded) {
    source = source || 'all';
    excluded = excluded || new Set();
    const T = Math.ceil(target / UNIT);
    const val = (it) => Math.floor((it.basePrice * mult) / UNIT);
    const dp = Array.from({ length: MAX_ITEMS + 1 }, () => new Float64Array(T + 1).fill(Infinity));
    const par = Array.from({ length: MAX_ITEMS + 1 }, () => new Array(T + 1).fill(null));
    dp[0][0] = 0;
    // owned copies: 0/1 each
    const copies = [];
    for (const [id, n] of Object.entries(owned)) for (let i = 0; i < Math.min(n, MAX_ITEMS); i++) if (DB.items[id]) copies.push(DB.items[id]);
    for (const it of copies) {
      const v = val(it);
      for (let k = MAX_ITEMS; k >= 1; k--) for (let x = 0; x <= T; x++) {
        if (dp[k - 1][x] === Infinity) continue;
        const nx = Math.min(T, x + v);
        if (dp[k - 1][x] < dp[k][nx]) { dp[k][nx] = dp[k - 1][x]; par[k][nx] = { id: it.id, owned: true, prev: x }; }
      }
    }
    // market items: the most efficient ones per value; flea = unlimited copies, trader = up to its buy limit
    const market = candidates().filter((it) => !excluded.has(it.id)).map((it) => ({ it, o: marketOffer(it.id, source), v: val(it) }))
      .filter((x) => x.o && x.v > 0).sort((a, b) => a.o.price / a.v - b.o.price / b.v).slice(0, 400);
    for (const { it, o, v } of market) {
      const pick = (prev) => ({ id: it.id, owned: false, price: o.price, label: o.label, prev });
      if (o.limit >= MAX_ITEMS) {
        for (let k = 1; k <= MAX_ITEMS; k++) for (let x = 0; x <= T; x++) {
          if (dp[k - 1][x] === Infinity) continue;
          const nx = Math.min(T, x + v), c = dp[k - 1][x] + o.price;
          if (c < dp[k][nx]) { dp[k][nx] = c; par[k][nx] = pick(x); }
        }
      } else {
        for (let copy = 0; copy < o.limit; copy++) {
          for (let k = MAX_ITEMS; k >= 1; k--) for (let x = 0; x <= T; x++) {
            if (dp[k - 1][x] === Infinity) continue;
            const nx = Math.min(T, x + v), c = dp[k - 1][x] + o.price;
            if (c < dp[k][nx]) { dp[k][nx] = c; par[k][nx] = pick(x); }
          }
        }
      }
    }
    let bestK = -1;
    for (let k = 1; k <= MAX_ITEMS; k++) if (dp[k][T] < Infinity && (bestK < 0 || dp[k][T] < dp[bestK][T])) bestK = k;
    if (bestK < 0) return null;
    const picks = [];
    let x = T;
    for (let k = bestK; k >= 1; k--) { const p = par[k][x]; picks.push(p); x = p.prev; }
    return { cost: dp[bestK][T], picks, market };
  }

  function render(root) {
    const saved = Object.assign({ target: 400000, amulet: false, owned: {}, source: 'all', excluded: [] }, JSON.parse(localStorage.getItem(KEY) || '{}'));
    const excluded = new Set(saved.excluded || []);
    root.innerHTML = `
      <div class="layout">
        <aside class="panel form">
          <h2>Cerchio dei cultisti</h2>
          <label>Obiettivo
            <select id="cu-target">
              <option value="400000" ${saved.target == 400000 ? 'selected' : ''}>≥ 400.000 ₽ — 25% oggetti per quest/hideout (6 h)</option>
              <option value="350001" ${saved.target == 350001 ? 'selected' : ''}>&gt; 350.000 ₽ — oggetti rari e di valore (14 h)</option>
              <option value="custom" ${![400000, 350001].includes(+saved.target) ? 'selected' : ''}>Valore a scelta…</option>
            </select></label>
          <label id="cu-custom-wrap">Valore base da raggiungere (₽)<input id="cu-custom" type="number" step="10000" value="${saved.target}"></label>
          <label class="check"><input id="cu-amulet" type="checkbox" ${saved.amulet ? 'checked' : ''}> Uso un Sacred Amulet (+15% al valore)</label>
          <label>Dove comprare
            <select id="cu-source">
              <option value="all" ${saved.source === 'all' ? 'selected' : ''}>Flea e trader</option>
              <option value="flea" ${saved.source === 'flea' ? 'selected' : ''}>Solo Flea</option>
              <option value="trader" ${saved.source === 'trader' ? 'selected' : ''}>Solo trader</option>
            </select></label>
          <div id="cu-excl" class="banned"></div>
          <h3>Oggetti che ho già</h3>
          <p class="hint">Aggiungi oggetti della tua stash che vuoi sacrificare: contano come gratuiti.</p>
          <input id="cu-q" type="search" placeholder="Cerca oggetto da aggiungere…" autocomplete="off">
          <div id="cu-res" class="it-results small"></div>
          <div id="cu-owned"></div>
          <button id="cu-run" class="primary">Calcola</button>
          <p class="hint">Regole (wiki): massimo 5 oggetti in una griglia 9×6; conta la somma dei <b>valori base</b>, non il prezzo di mercato.
          Il prezzo d'acquisto è il migliore che puoi pagare ora (trader al tuo LL o Flea).</p>
        </aside>
        <section class="panel" id="cu-out"><div class="empty">Scegli l'obiettivo e premi <b>Calcola</b>.</div></section>
      </div>`;
    const $ = (id) => root.querySelector('#' + id);
    const owned = saved.owned || {};
    const save = () => localStorage.setItem(KEY, JSON.stringify({ target: currentTarget(), amulet: $('cu-amulet').checked, owned, source: $('cu-source').value, excluded: [...excluded] }));
    const drawExcl = () => {
      $('cu-excl').innerHTML = excluded.size ? '<b>Esclusi:</b> ' + [...excluded].map((id) => `<span class="tag">${DB.esc(DB.itemShort(id))} <a data-unex="${id}" title="Rimetti">×</a></span>`).join(' ') : '';
    };
    const currentTarget = () => ($('cu-target').value === 'custom' ? +$('cu-custom').value || 0 : +$('cu-target').value);
    const toggleCustom = () => { $('cu-custom-wrap').style.display = $('cu-target').value === 'custom' ? '' : 'none'; };
    function drawOwned() {
      const ids = Object.keys(owned);
      $('cu-owned').innerHTML = ids.length ? ids.map((id) => `<div class="cu-own"><img src="${DB.icon(id)}" alt=""><span>${DB.esc(DB.itemShort(id))}<small>${DB.rub(DB.items[id].basePrice)}</small></span>
        <input type="number" min="0" max="5" value="${owned[id]}" data-own="${id}"><a data-rm="${id}" title="Togli">×</a></div>`).join('') : '<p class="src">Nessuno.</p>';
    }
    const cands = candidates();
    $('cu-q').oninput = () => {
      const q = $('cu-q').value.trim().toLowerCase();
      $('cu-res').innerHTML = q.length < 2 ? '' : cands.filter((it) => DB.t(it.name).toLowerCase().includes(q) || DB.t(it.shortName).toLowerCase().includes(q)).slice(0, 12)
        .map((it) => `<button class="it-res" data-add="${it.id}"><img src="${it.iconLink}" alt="">${DB.esc(DB.t(it.name))} <small class="src">${DB.rub(it.basePrice)}</small></button>`).join('');
    };
    $('cu-res').onclick = (e) => { const b = e.target.closest('[data-add]'); if (!b) return; owned[b.dataset.add] = (owned[b.dataset.add] || 0) + 1; $('cu-q').value = ''; $('cu-res').innerHTML = ''; save(); drawOwned(); };
    $('cu-owned').oninput = (e) => { const i = e.target.closest('[data-own]'); if (i) { owned[i.dataset.own] = Math.max(0, Math.min(5, +i.value || 0)); if (!owned[i.dataset.own]) delete owned[i.dataset.own]; save(); } };
    $('cu-owned').onclick = (e) => { const a = e.target.closest('[data-rm]'); if (a) { delete owned[a.dataset.rm]; save(); drawOwned(); } };
    $('cu-target').onchange = () => { toggleCustom(); save(); };
    $('cu-amulet').onchange = save;
    $('cu-source').onchange = save;
    $('cu-excl').onclick = (e) => { const a = e.target.closest('[data-unex]'); if (a) { excluded.delete(a.dataset.unex); save(); drawExcl(); run(); } };
    $('cu-out').addEventListener('click', (e) => { const a = e.target.closest('[data-ex]'); if (a) { excluded.add(a.dataset.ex); save(); drawExcl(); run(); } });
    $('cu-run').onclick = run;
    toggleCustom(); drawOwned(); drawExcl();

    async function run() {
      save();
      if (DB.settings.autoRefresh !== false) { $('cu-out').innerHTML = '<div class="empty">Controllo se ci sono prezzi aggiornati…</div>'; await DB.refreshPrices(); }
      const target = currentTarget(), mult = $('cu-amulet').checked ? 1.15 : 1;
      const r = solve(target, mult, owned, $('cu-source').value, excluded);
      if (!r) { $('cu-out').innerHTML = `<div class="empty warn">Impossibile raggiungere ${DB.rub(target)} con 5 oggetti acquistabili con le tue impostazioni (livello, LL, Flea, esclusi).</div>`; return; }
      const items = r.picks.map((p) => ({ p, it: DB.items[p.id] }));
      const total = items.reduce((a, x) => a + x.it.basePrice, 0);
      const cells = items.reduce((a, x) => a + (x.it.width || 1) * (x.it.height || 1), 0);
      const top = r.market.slice(0, 25);  // already filtered by source and exclusions
      $('cu-out').innerHTML = `
        <div class="stats-row">
          <div class="stat"><span>Costo da comprare</span><b>${DB.rub(r.cost)}</b></div>
          <div class="stat"><span>Valore base totale</span><b>${DB.rub(total * mult)}</b><small>${mult > 1 ? DB.rub(total) + ' + 15% amuleto' : 'obiettivo ' + DB.rub(target)}</small></div>
          <div class="stat"><span>Oggetti</span><b>${items.length} / 5</b></div>
          <div class="stat"><span>Spazio</span><b>${cells} / ${GRID}</b><small>${cells > GRID ? '<span class="warn">non entra nella griglia 9×6</span>' : 'celle della griglia'}</small></div>
        </div>
        <table class="tbl"><thead><tr><th>Oggetto</th><th>Valore base</th><th>Prezzo</th><th>Dove</th><th>Dimensione</th><th></th></tr></thead><tbody>
        ${items.map(({ p, it }) => `<tr><td class="itm"><img src="${it.iconLink}" alt="">${DB.esc(DB.t(it.name))}</td><td class="num">${DB.rub(it.basePrice)}</td>
          <td class="num">${p.owned ? '<span class="pos">già tuo</span>' : DB.rub(p.price)}</td>
          <td class="src">${p.owned ? 'stash' : DB.esc(p.label)}${p.owned ? '' : `<div>${DB.buyOptions(it.id).filter((o) => o.kind !== 'barter').map((o) => `<span class="${o.ok ? 'tag-ok' : 'tag-no'}" style="margin:0 6px 0 0">${DB.esc(o.label)} ${o.price != null ? DB.rub(o.price) : ''}${o.ok ? '' : ' (' + DB.esc(o.why) + ')'}</span>`).join('')}</div>`}</td>
          <td class="num">${it.width}×${it.height}</td>
          <td>${p.owned ? '' : `<a class="ban" data-ex="${it.id}" title="Non riesco a comprarlo: escludilo e ricalcola">escludi</a>`}</td></tr>`).join('')}
        </tbody></table>
        <p class="hint">${target >= 400000 ? 'Con almeno 400.000 ₽: 25% di probabilità di ricevere oggetti che ti servono per quest attive e hideout (6 h), altrimenti oggetti di valore (14 h).' : target > 350000 ? 'Sopra 350.000 ₽: più probabilità di oggetti rari e di valore (14 h).' : ''}
        Prima di comprare controlla i prezzi in gioco: le offerte più basse del Flea cambiano spesso.</p>
        <h3>Oggetti più convenienti per il cerchio</h3>
        <p class="hint">Valore base ottenuto per ogni rublo speso (più alto = meglio).</p>
        <table class="tbl"><thead><tr><th>Oggetto</th><th>Valore base</th><th>Prezzo</th><th>Rapporto</th><th>Dove</th></tr></thead><tbody>
        ${top.map((x) => `<tr><td class="itm"><img src="${x.it.iconLink}" alt="" loading="lazy">${DB.esc(DB.t(x.it.name))}</td><td class="num">${DB.rub(x.it.basePrice)}</td><td class="num">${DB.rub(x.o.price)}</td>
          <td class="num"><b>${(x.it.basePrice / x.o.price).toFixed(2)}×</b></td><td class="src">${DB.esc(x.o.label)}</td></tr>`).join('')}
        </tbody></table>`;
    }
  }

  window.CultistModule = { render, solve };
})();
