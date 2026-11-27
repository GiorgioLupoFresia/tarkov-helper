/* Crafts (hideout) profit per hour and trader barters that are cheaper than the flea. */
(function () {
  'use strict';
  const KEY = 'th-crafts-opts';
  const state = { view: 'crafts' };

  /** value of selling an item: flea 24h average, or the best trader if it cannot go on the flea */
  function sellValue(id) {
    const s = DB.sellOptions(id);
    if (s.flea) return { price: s.flea.price, label: 'Flea' };
    if (s.trader) return { price: s.trader.price, label: s.trader.label };
    return null;
  }
  function inputsCost(reqs) {
    let cost = 0, missing = [];
    for (const r of reqs || []) {
      if (r.attributes && r.attributes.tool) continue;  // tools are not consumed
      if (r.item === DB.ROUBLES) { cost += r.count; continue; }
      const o = DB.bestOffer(r.item);
      if (o) cost += o.price * r.count; else missing.push(r.item);
    }
    return { cost, missing };
  }
  const hours = (sec) => sec / 3600;
  const dur = (sec) => { const h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60); return h ? `${h}h ${m ? m + 'm' : ''}` : `${m}m`; };
  const reqList = (reqs) => (reqs || []).map((r) => `<span class="h-item" title="${DB.esc(DB.itemName(r.item))}"><img src="${DB.icon(r.item)}" alt="" loading="lazy">${r.item === DB.ROUBLES ? DB.rub(r.count) : '×' + r.count}${r.attributes && r.attributes.tool ? '<i>attrezzo</i>' : ''}</span>`).join('');

  function render(root) {
    const saved = JSON.parse(localStorage.getItem(KEY) || '{}');
    root.innerHTML = `
      <div class="panel">
        <div class="subtabs" id="cr-tabs"><button data-v="crafts">Craft dell'hideout</button><button data-v="barters">Baratti dei trader</button></div>
        <div class="ammo-filters">
          <label class="check"><input id="cr-mine" type="checkbox" ${saved.mine !== false ? 'checked' : ''}> Solo quelli che posso fare (livelli hideout / LL del mio profilo)</label>
          <label>Cerca<input id="cr-q" type="search" placeholder="oggetto…"></label>
          <label id="cr-st-wrap">Stazione<select id="cr-st"><option value="">Tutte</option>${[...new Set(DB.crafts.map((c) => c.station))].map((id) => `<option value="${id}">${DB.esc(DB.stationName(id))}</option>`).join('')}</select></label>
        </div>
        <div id="cr-body"></div>
      </div>`;
    const $ = (id) => root.querySelector('#' + id);
    const save = () => localStorage.setItem(KEY, JSON.stringify({ mine: $('cr-mine').checked }));
    $('cr-tabs').onclick = (e) => { const b = e.target.closest('[data-v]'); if (b) { state.view = b.dataset.v; draw(); } };
    $('cr-mine').onchange = () => { save(); draw(); };
    $('cr-q').oninput = draw;
    $('cr-st').onchange = draw;

    function draw() {
      root.querySelectorAll('#cr-tabs button').forEach((b) => b.classList.toggle('active', b.dataset.v === state.view));
      $('cr-st-wrap').style.display = state.view === 'crafts' ? '' : 'none';
      if (state.view === 'crafts') drawCrafts(); else drawBarters();
    }
    const match = (id) => { const q = $('cr-q').value.trim().toLowerCase(); return !q || DB.itemName(id).toLowerCase().includes(q); };

    function drawCrafts() {
      const mine = $('cr-mine').checked, st = $('cr-st').value;
      const rows = DB.crafts.filter((c) => c.productItem && (!st || c.station === st)).map((c) => {
        const can = DB.stationLevel(c.station) >= (c.level || 1) && (!c.taskUnlock || DB.isDone(c.taskUnlock));
        const inp = inputsCost(c.requiredItems);
        const sv = sellValue(c.productItem.item);
        const value = sv ? sv.price * c.productItem.count : 0;
        // without a price for every ingredient (or for the product) the profit is unknown
        const known = sv && !inp.missing.length;
        const profit = known ? value - inp.cost : null;
        return { c, can, inp, sv, value, profit, perHour: known ? (c.duration ? profit / hours(c.duration) : profit) : null };
      }).filter((r) => (!mine || r.can) && (match(r.c.productItem.item) || (r.c.requiredItems || []).some((x) => match(x.item))))
        .sort((a, b) => (b.perHour == null ? -Infinity : b.perHour) - (a.perHour == null ? -Infinity : a.perHour));
      $('cr-body').innerHTML = `
        <p class="hint">Costo = ingredienti al prezzo migliore che puoi pagare ora (gli attrezzi non si consumano). Valore = media Flea 24h del prodotto
        (o il miglior trader se non si vende sul Flea). Commissione Flea e carburante non inclusi. Tempi senza bonus della skill Crafting.</p>
        <table class="tbl"><thead><tr><th>Prodotto</th><th>Stazione</th><th>Ingredienti</th><th>Durata</th><th>Costo</th><th>Valore</th><th>Profitto</th><th>Profitto/ora</th></tr></thead><tbody>
        ${rows.slice(0, 150).map((r) => `<tr class="${r.can ? '' : 'dim'}">
          <td class="itm"><img src="${DB.icon(r.c.productItem.item)}" alt="" loading="lazy"><span>${r.c.productItem.count > 1 ? r.c.productItem.count + '× ' : ''}${DB.esc(DB.itemName(r.c.productItem.item))}</span></td>
          <td class="src">${DB.esc(DB.stationName(r.c.station))} ${r.c.level}${r.can ? '' : '<br><span class="tag-no">non disponibile</span>'}</td>
          <td><div class="h-items">${reqList(r.c.requiredItems)}</div>${r.inp.missing.length ? '<span class="src">prezzo mancante per ' + r.inp.missing.length + ' ingredienti</span>' : ''}</td>
          <td class="num">${dur(r.c.duration)}</td><td class="num">${DB.rub(r.inp.cost)}</td>
          <td class="num">${r.sv ? DB.rub(r.value) : '—'}</td>
          <td class="num ${r.profit == null ? '' : r.profit >= 0 ? 'pos' : 'neg'}">${r.profit == null ? '<span class="src">non calcolabile</span>' : DB.rub(r.profit)}</td>
          <td class="num ${r.perHour == null ? '' : r.perHour >= 0 ? 'pos' : 'neg'}"><b>${r.perHour == null ? '—' : DB.rub(r.perHour)}</b></td></tr>`).join('') || '<tr><td colspan="8" class="empty">Nessun craft. Imposta i livelli dell\'hideout nel tab Hideout.</td></tr>'}
        </tbody></table>`;
    }

    function drawBarters() {
      const mine = $('cr-mine').checked;
      const rows = DB.barters.filter((b) => b.offeredItem).map((b) => {
        const can = DB.traderLevel(b.trader) >= b.minTraderLevel && (!b.taskUnlock || DB.isDone(b.taskUnlock));
        const inp = inputsCost(b.requiredItems);
        const it = DB.items[b.offeredItem.item];
        const flea = it && !(it.types || []).includes('noFlea') ? (it.lastLowPrice || it.avg24hPrice) : null;
        const value = flea ? flea * (b.offeredItem.count || 1) : null;
        return { b, can, inp, value, save: value != null ? value - inp.cost : null };
      }).filter((r) => (!mine || r.can) && r.save != null && r.save > 0 && !r.inp.missing.length && match(r.b.offeredItem.item))
        .sort((a, b) => b.save - a.save);
      $('cr-body').innerHTML = `
        <p class="hint">Baratti in cui gli oggetti richiesti (al prezzo migliore che puoi pagare) costano meno dell'oggetto sul Flea:
        conviene il baratto invece di comprarlo. Utile soprattutto per oggetti non vendibili sul Flea o con limite.</p>
        <table class="tbl"><thead><tr><th>Ottieni</th><th>Trader</th><th>Paghi con</th><th>Costo</th><th>Prezzo Flea</th><th>Risparmio</th></tr></thead><tbody>
        ${rows.slice(0, 150).map((r) => `<tr class="${r.can ? '' : 'dim'}">
          <td class="itm"><img src="${DB.icon(r.b.offeredItem.item)}" alt="" loading="lazy"><span>${(r.b.offeredItem.count || 1) > 1 ? r.b.offeredItem.count + '× ' : ''}${DB.esc(DB.itemName(r.b.offeredItem.item))}</span></td>
          <td class="src">${DB.esc(DB.traderName(r.b.trader))} LL${r.b.minTraderLevel}${r.b.taskUnlock ? ' (quest)' : ''}${r.can ? '' : '<br><span class="tag-no">non disponibile</span>'}</td>
          <td><div class="h-items">${reqList(r.b.requiredItems)}</div></td>
          <td class="num">${DB.rub(r.inp.cost)}</td><td class="num">${DB.rub(r.value)}</td>
          <td class="num pos"><b>${DB.rub(r.save)}</b> <small>(${Math.round((r.save / Math.max(1, r.value)) * 100)}%)</small></td></tr>`).join('') || '<tr><td colspan="6" class="empty">Nessun baratto conveniente con questi filtri.</td></tr>'}
        </tbody></table>`;
    }
    draw();
  }

  window.CraftsModule = { render };
})();
