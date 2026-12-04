/* Ammo table: stats, effectiveness against armor classes, best price and every way to buy it. */
(function () {
  'use strict';
  const KEY = 'th-ammo-opts';

  /** 0-6 rating of how well a round deals with an armor class (common community rule of thumb:
   * penetration vs class x 10). 6 = goes through easily, 0 = practically useless. */
  function eff(pen, cls) {
    const d = pen - cls * 10;
    if (d >= 10) return 6;
    if (d >= 4) return 5;
    if (d >= 0) return 4;
    if (d >= -5) return 3;
    if (d >= -10) return 2;
    if (d >= -15) return 1;
    return 0;
  }
  const calName = (c) => String(c || '').replace('Caliber', '').replace(/x/, '×');

  function ammoList() {
    // every round in the game, 40 mm grenade-launcher rounds included
    return Object.values(DB.items).filter((it) => DB.props(it).propertiesType === 'ItemPropertiesAmmo' && !(it.types || []).includes('preset'));
  }

  function render(root) {
    const all = ammoList();
    const cals = [...new Set(all.map((a) => DB.props(a).caliber))].sort((a, b) => calName(a).localeCompare(calName(b), undefined, { numeric: true }));
    const saved = JSON.parse(localStorage.getItem(KEY) || '{}');
    const gun = DB.items[(window.WeaponModule && window.WeaponModule.state.gunId) || ''];
    // the weapon's caliber name can differ from its rounds' (PP-9: 9x18PMM uses 9x18PM rounds): use what it actually accepts
    const gunCal = gun ? ((DB.props(gun).allowedAmmo || []).map((id) => DB.items[id] && DB.props(DB.items[id]).caliber).find((c) => cals.includes(c)) || DB.props(gun).caliber) : null;
    const defCal = saved.cal != null ? saved.cal : (gunCal || cals[0]);
    const st = { sort: saved.sort || 'pen', dir: saved.dir || -1, open: new Set() };
    root.innerHTML = `
      <div class="panel">
        <h2>Munizioni</h2>
        <div class="ammo-filters">
          <label>Calibro<select id="a-cal"><option value="">Tutti i calibri</option>${cals.map((c) => `<option value="${c}" ${c === defCal ? 'selected' : ''}>${DB.esc(calName(c))}</option>`).join('')}</select></label>
          <label>Cerca<input id="a-q" type="search" placeholder="es. M855A1, BT, PS…"></label>
          <label class="check"><input id="a-buy" type="checkbox" ${saved.buy ? 'checked' : ''}> Solo quelle che posso comprare ora</label>
        </div>
        <p class="hint">Colonne 1–6 = efficacia contro quella classe di armatura (6 = la passa facilmente, 0 = inutile), stimata dalla penetrazione.
        tarkov.dev rileva il prezzo Flea solo delle <b>confezioni</b> (mostrato a colpo), mai dei colpi sfusi: per quelli vedi i trader
        oppure apri la riga e inserisci il prezzo che vedi in gioco, che verrà usato ovunque.
        Il prezzo è il migliore tra quelli che puoi usare ora (trader al tuo LL, Flea se sbloccato, baratti); clicca una riga per vedere tutte le opzioni d'acquisto.</p>
        <div class="tbl-wrap"><table class="tbl ammo"><thead></thead><tbody></tbody></table></div>
      </div>`;
    const $ = (id) => root.querySelector('#' + id);
    const cols = [
      ['name', 'Munizione'], ['dmg', 'Danno'], ['pen', 'Pen.'], ['adm', 'Danno arm.'], ['frag', 'Framm.'], ['vel', 'Vel.'], ['rec', 'Rinculo'],
      ['c1', '1'], ['c2', '2'], ['c3', '3'], ['c4', '4'], ['c5', '5'], ['c6', '6'], ['price', 'Prezzo/colpo'], ['where', 'Dove'],
    ];
    function rows() {
      const cal = $('a-cal').value, q = $('a-q').value.trim().toLowerCase(), onlyBuy = $('a-buy').checked;
      return all.filter((a) => (!cal || DB.props(a).caliber === cal) && (!q || DB.t(a.name).toLowerCase().includes(q) || DB.t(a.shortName).toLowerCase().includes(q)))
        .map((a) => {
          const p = DB.props(a);
          const opts = DB.buyOptions(a.id);
          const best = opts.find((o) => o.ok && o.price != null);
          return {
            a, p, opts, best,
            name: DB.t(a.name), dmg: (p.damage || 0) * (p.projectileCount || 1), pen: p.penetrationPower || 0,
            adm: p.armorDamage || 0, frag: Math.round((p.fragmentationChance || 0) * 100), vel: p.initialSpeed || 0, rec: p.recoilModifier || 0,
            price: best ? best.price : Infinity, where: best ? best.label : '',
          };
        })
        .filter((r) => !onlyBuy || r.best);
    }
    function draw() {
      const list = rows();
      const k = st.sort;
      list.sort((x, y) => {
        let a = x[k], b = y[k];
        if (/^c\d$/.test(k)) { a = x.pen; b = y.pen; }
        if (typeof a === 'string') return st.dir * a.localeCompare(b);
        return st.dir * ((a === Infinity ? 1e12 : a) - (b === Infinity ? 1e12 : b));
      });
      root.querySelector('thead').innerHTML = '<tr>' + cols.map(([key, label]) =>
        `<th data-sort="${key}" class="${/^c\d$/.test(key) ? 'cls' : ''} ${st.sort === key ? 'sorted' : ''}">${label}${st.sort === key ? (st.dir > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('') + '</tr>';
      root.querySelector('tbody').innerHTML = list.map((r) => {
        const effs = [1, 2, 3, 4, 5, 6].map((c) => { const e = eff(r.pen, c); return `<td class="eff e${e}">${e}</td>`; }).join('');
        const open = st.open.has(r.a.id);
        return `<tr class="ammo-row" data-id="${r.a.id}">
          <td class="itm"><img src="${r.a.iconLink}" alt="" loading="lazy"><span>${DB.esc(r.name)}${r.p.tracer ? ' <span class="pill">tracciante</span>' : ''}${!r.opts.some((o) => o.kind === 'flea' && o.price != null) && !DB.ownPrice(r.a.id) ? ' <span class="pill" title="tarkov.dev non rileva il prezzo Flea di questa munizione">Flea: prezzo non noto</span>' : ''}${DB.ownPrice(r.a.id) ? ' <span class="pill">prezzo tuo</span>' : ''}</span></td>
          <td class="num">${r.dmg}${r.p.projectileCount > 1 ? `<small> (${r.p.projectileCount}×${r.p.damage})</small>` : ''}</td>
          <td class="num"><b>${r.pen}</b></td><td class="num">${r.adm}%</td><td class="num">${r.frag}%</td><td class="num">${r.vel}</td>
          <td class="num ${r.rec < 0 ? 'pos' : r.rec > 0 ? 'neg' : ''}">${r.rec ? Math.round(r.rec * 100) + '%' : '0'}</td>
          ${effs}
          <td class="num">${r.best ? DB.rub(r.price) : '<span class="src">—</span>'}</td>
          <td class="src">${r.best ? DB.esc(r.where) : 'non disponibile'}</td></tr>
          ${open ? `<tr class="ammo-detail"><td colspan="${cols.length}">${detail(r)}</td></tr>` : ''}`;
      }).join('') || `<tr><td colspan="${cols.length}" class="empty">Nessuna munizione con questi filtri.</td></tr>`;
    }
    function detail(r) {
      const own = `<div class="own-price">Prezzo a colpo che vedi in gioco: <input type="number" min="0" step="1" data-own="${r.a.id}" value="${DB.ownPrice(r.a.id) || ''}" placeholder="es. 350"> ₽
        <span class="src">utile quando tarkov.dev non ha il prezzo Flea; viene usato ovunque</span></div>`;
      if (!r.opts.length) return own + '<span class="src">Nessuna offerta conosciuta (solo loot o craft).</span>';
      return own + `<div class="buy-opts">${r.opts.map((o) => `<div class="buy-opt ${o.ok ? 'ok' : 'no'}">
        <b>${DB.esc(o.label)}</b> — ${o.price != null ? DB.rub(o.price) + ' a colpo' : 'prezzo non noto'}
        ${o.limit ? `<span class="src">· limite ${o.limit} a reset</span>` : ''}
        ${o.kind === 'barter' ? `<div class="src">per ${o.count} colpi: ${o.items.map((i) => `${i.item === DB.ROUBLES ? DB.rub(i.count) : i.count + '× ' + DB.esc(DB.itemName(i.item))}`).join(' + ')}</div>` : ''}
        ${o.ok ? '<span class="tag-ok">disponibile</span>' : `<span class="tag-no">${DB.esc(o.why)}</span>`}</div>`).join('')}</div>`;
    }
    const save = () => localStorage.setItem(KEY, JSON.stringify({ cal: $('a-cal').value, buy: $('a-buy').checked, sort: st.sort, dir: st.dir }));
    $('a-cal').onchange = () => { save(); draw(); };
    $('a-buy').onchange = () => { save(); draw(); };
    $('a-q').oninput = draw;
    root.querySelector('thead').addEventListener('click', (ev) => {
      const th = ev.target.closest('[data-sort]');
      if (!th) return;
      if (st.sort === th.dataset.sort) st.dir *= -1; else { st.sort = th.dataset.sort; st.dir = th.dataset.sort === 'name' || th.dataset.sort === 'price' || th.dataset.sort === 'where' ? 1 : -1; }
      save(); draw();
    });
    root.querySelector('tbody').addEventListener('change', (ev) => {
      const i = ev.target.closest('[data-own]');
      if (i) { DB.setOwnPrice(i.dataset.own, +i.value || 0); draw(); }
    });
    root.querySelector('tbody').addEventListener('click', (ev) => {
      if (ev.target.closest('[data-own]')) return;
      const tr = ev.target.closest('.ammo-row');
      if (!tr) return;
      const id = tr.dataset.id;
      if (st.open.has(id)) st.open.delete(id); else st.open.add(id);
      draw();
    });
    draw();
  }

  window.AmmoModule = { render, eff };
})();
