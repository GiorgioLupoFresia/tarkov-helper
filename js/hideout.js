/* Module 4: hideout. The player sets each station's current level by hand;
 * the app shows what the next upgrades need and a combined shopping list. */
(function () {
  'use strict';
  const ROUBLES = '5449016a4bdc2d6f028b456f';
  const OPTS_KEY = 'th-hideout-opts';

  const isMoney = (id) => { const it = DB.items[id]; return !!it && DB.catNames(it).includes('money'); };
  const qty = (id, n) => (id === ROUBLES ? DB.rub(n) : isMoney(id) ? n.toLocaleString('it-IT') + ' ' + DB.itemShort(id) : '×' + n);

  function unitPrice(id) {
    if (id === ROUBLES) return 1;
    const o = DB.bestOffer(id);
    return o ? o.price : null;
  }

  function levelInfo(station, lvl) {
    const L = station.levels.find((l) => l.level === lvl);
    if (!L) return null;
    const reqs = [];
    let ready = true;
    for (const r of L.stationLevelRequirements || []) {
      const ok = DB.stationLevel(r.station) >= r.level;
      ready = ready && ok;
      reqs.push({ ok, text: `${DB.stationName(r.station)} liv. ${r.level}` });
    }
    for (const r of L.traderRequirements || []) {
      if (r.requirementType && r.requirementType !== 'level') continue;
      const v = r.value != null ? r.value : r.level;
      const ok = DB.traderLevel(r.trader) >= v;
      ready = ready && ok;
      reqs.push({ ok, text: `${DB.traderName(r.trader)} LL${v}` });
    }
    for (const r of L.skillRequirements || []) reqs.push({ ok: null, text: `Skill ${r.skill || r.name} liv. ${r.level}` });
    return { L, reqs, ready };
  }

  function shopping(opts) {
    const need = new Map();
    for (const st of DB.hideout) {
      const cur = DB.stationLevel(st.id);
      const max = st.levels.length;
      const upTo = opts.scope === 'max' ? max : Math.min(max, cur + 1);
      for (let l = cur + 1; l <= upTo; l++) {
        const info = levelInfo(st, l);
        if (!info) continue;
        if (opts.onlyReady && l === cur + 1 && !info.ready) break;
        for (const r of info.L.itemRequirements || []) {
          const fir = !!(r.attributes && r.attributes.foundInRaid);
          const k = r.item + (fir ? '|fir' : '');
          if (!need.has(k)) need.set(k, { id: r.item, fir, count: 0, where: new Set() });
          const n = need.get(k);
          n.count += r.count;
          n.where.add(`${DB.stationName(st.id)} ${l}`);
        }
      }
    }
    return [...need.values()].sort((a, b) => (a.id === ROUBLES) - (b.id === ROUBLES) || (b.fir - a.fir) || DB.itemName(a.id).localeCompare(DB.itemName(b.id)));
  }

  function render(root) {
    const opts = Object.assign({ scope: 'next', onlyReady: false }, JSON.parse(localStorage.getItem(OPTS_KEY) || '{}'));
    root.innerHTML = `
      <div class="panel">
        <h2>Hideout</h2>
        <p class="hint">Imposta il livello attuale di ogni stazione. Il programma mostra cosa serve per il prossimo livello
        (✔ requisito soddisfatto, ✘ mancante, in base ai livelli trader del tuo profilo) e la lista degli oggetti da procurarti.</p>
        <div id="h-stats" class="stats-row"></div>
        <div class="hideout-grid" id="h-grid"></div>
      </div>
      <div class="panel" style="margin-top:16px">
        <div class="h-head">
          <h2 style="margin:0">Oggetti da procurarti</h2>
          <select id="h-scope" style="width:auto">
            <option value="next" ${opts.scope === 'next' ? 'selected' : ''}>Solo il prossimo livello di ogni stazione</option>
            <option value="max" ${opts.scope === 'max' ? 'selected' : ''}>Tutti i livelli fino al massimo</option>
          </select>
          <label class="check"><input id="h-ready" type="checkbox" ${opts.onlyReady ? 'checked' : ''}> Solo stazioni già costruibili</label>
        </div>
        <div id="h-list"></div>
      </div>`;
    const $ = (id) => root.querySelector('#' + id);

    function renderGrid() {
      const stations = [...DB.hideout].sort((a, b) => DB.stationName(a.id).localeCompare(DB.stationName(b.id)));
      $('h-grid').innerHTML = stations.map((st) => {
        const cur = DB.stationLevel(st.id), max = st.levels.length;
        const info = cur < max ? levelInfo(st, cur + 1) : null;
        const items = info ? (info.L.itemRequirements || []).map((r) => {
          const fir = r.attributes && r.attributes.foundInRaid;
          return `<span class="h-item" title="${DB.esc(DB.itemName(r.item))}${fir ? ' (FIR)' : ''}"><img src="${DB.icon(r.item)}" alt="" loading="lazy">
            ${qty(r.item, r.count)}${fir ? '<i>FIR</i>' : ''}</span>`;
        }).join('') : '';
        return `<div class="h-card ${cur >= max ? 'maxed' : info && info.ready ? 'ready' : 'blocked'}">
          <div class="h-top">
            <img src="${st.imageLink}" alt="">
            <div class="h-title"><b>${DB.esc(DB.stationName(st.id))}</b>
              <span class="src">${cur >= max ? 'Livello massimo' : info.ready ? 'Prossimo livello costruibile' : 'Prossimo livello bloccato'}</span></div>
            <select data-station="${st.id}">
              ${Array.from({ length: max + 1 }, (_, i) => `<option value="${i}" ${i === cur ? 'selected' : ''}>${i === 0 ? 'Non costruita' : 'Liv. ' + i}</option>`).join('')}
            </select>
          </div>
          ${info ? `<div class="h-next"><span class="src">Per il livello ${cur + 1}:</span>
            ${info.reqs.length ? `<div class="h-reqs">${info.reqs.map((r) => `<span class="${r.ok === null ? '' : r.ok ? 'ok' : 'ko'}">${r.ok === null ? '•' : r.ok ? '✔' : '✘'} ${DB.esc(r.text)}</span>`).join('')}</div>` : ''}
            <div class="h-items">${items}</div>
            <button class="small" data-build="${st.id}">Costruito → liv. ${cur + 1}</button></div>` : ''}
        </div>`;
      }).join('');
      const maxH = DB.hideout.reduce((a, s) => a + s.levels.length, 0);
      const curH = DB.hideout.reduce((a, s) => a + DB.stationLevel(s.id), 0);
      const ready = DB.hideout.filter((s) => DB.stationLevel(s.id) < s.levels.length && levelInfo(s, DB.stationLevel(s.id) + 1).ready).length;
      $('h-stats').innerHTML = `<div class="stat"><span>Livelli costruiti</span><b>${curH} / ${maxH}</b></div>
        <div class="stat"><span>Stazioni al massimo</span><b>${DB.hideout.filter((s) => DB.stationLevel(s.id) >= s.levels.length).length} / ${DB.hideout.length}</b></div>
        <div class="stat"><span>Upgrade costruibili ora</span><b>${ready}</b><small>se hai gli oggetti</small></div>`;
    }

    function renderList() {
      const list = shopping(opts);
      let buy = 0, missing = 0;
      const rows = list.map((n) => {
        const up = unitPrice(n.id);
        const tot = up != null ? up * n.count : null;
        if (!n.fir) { if (tot != null) buy += tot; else missing++; }
        return `<tr><td class="itm"><img src="${DB.icon(n.id)}" alt="" loading="lazy">${DB.esc(DB.itemName(n.id))}</td>
          <td class="num"><b>${isMoney(n.id) ? qty(n.id, n.count) : n.count}</b></td>
          <td>${n.fir ? '<span class="need-fir">FIR</span>' : ''}</td>
          <td class="num">${n.id === ROUBLES ? '' : up != null ? DB.rub(up) : '—'}</td>
          <td class="num">${n.fir ? '<span class="src">trova in raid</span>' : tot != null ? DB.rub(tot) : '—'}</td>
          <td class="src">${DB.esc([...n.where].join(', '))}</td></tr>`;
      }).join('');
      const fir = list.filter((n) => n.fir).reduce((a, n) => a + n.count, 0);
      $('h-list').innerHTML = list.length ? `
        <div class="stats-row" style="margin-top:12px">
          <div class="stat"><span>Oggetti diversi</span><b>${list.length}</b></div>
          <div class="stat"><span>Da trovare in raid (FIR)</span><b>${fir}</b></div>
          <div class="stat"><span>Costo (rubli + oggetti acquistabili)</span><b>${DB.rub(buy)}</b>${missing ? `<small>${missing} oggetti senza prezzo</small>` : ''}</div>
        </div>
        <table class="tbl"><thead><tr><th>Oggetto</th><th>Qtà</th><th></th><th>Prezzo</th><th>Totale</th><th>Serve per</th></tr></thead><tbody>${rows}</tbody></table>`
        : '<div class="empty">Niente da procurarti con questi filtri.</div>';
    }

    root.addEventListener('change', (ev) => {
      const sel = ev.target.closest('[data-station]');
      if (sel) { DB.setStationLevel(sel.dataset.station, +sel.value); renderGrid(); renderList(); }
    });
    root.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-build]');
      if (b) { const id = b.dataset.build; DB.setStationLevel(id, DB.stationLevel(id) + 1); renderGrid(); renderList(); }
    });
    const saveOpts = () => localStorage.setItem(OPTS_KEY, JSON.stringify(opts));
    $('h-scope').onchange = (e) => { opts.scope = e.target.value; saveOpts(); renderList(); };
    $('h-ready').onchange = (e) => { opts.onlyReady = e.target.checked; saveOpts(); renderList(); };
    renderGrid();
    renderList();
  }

  window.HideoutModule = { render };
})();
