/* Items tab: "keep or sell?", the found-in-raid list (quests + hideout) and trader/flea arbitrage. */
(function () {
  'use strict';
  const state = { view: 'search', itemId: null };

  const tradable = () => Object.values(DB.items).filter((it) => !(it.types || []).includes('preset') && it.id !== DB.ROUBLES);
  const norm = (s) => String(s || '').toLowerCase();

  /** everything still needed (quests not done + hideout levels not built), aggregated per item */
  function allNeeds() {
    const need = new Map();
    const add = (id, count, fir, source, kind) => {
      if (!need.has(id)) need.set(id, { id, fir: 0, any: 0, quest: 0, hideout: 0, sources: [] });
      const n = need.get(id);
      if (fir) n.fir += count; else n.any += count;
      n[kind] += count;
      n.sources.push(source + (count > 1 ? ' ×' + count : ''));
    };
    for (const t of DB.tasks) {
      if (DB.isDone(t.id)) continue;
      for (const o of t.objectives) {
        if (o.optional || DB.objDone(o)) continue;
        const items = o.items || [];
        if ((o.type === 'giveItem' || o.type === 'plantItem') && items.length === 1) add(items[0], DB.objRemaining(o), !!o.foundInRaid, DB.t(t.name), 'quest');
      }
    }
    for (const st of DB.hideout) {
      const cur = DB.stationLevel(st.id);
      for (const L of st.levels) {
        if (L.level <= cur) continue;
        for (const r of L.itemRequirements || []) {
          if (r.item === DB.ROUBLES || (DB.items[r.item] && DB.catNames(DB.items[r.item]).includes('money'))) continue;
          add(r.item, r.count, !!(r.attributes && r.attributes.foundInRaid), DB.stationName(st.id) + ' ' + L.level, 'hideout');
        }
      }
    }
    return [...need.values()];
  }

  function render(root) {
    root.innerHTML = `
      <div class="panel">
        <div class="subtabs" id="it-tabs">
          <button data-v="search">Lo tengo o lo vendo?</button>
          <button data-v="fir">Da conservare (FIR)</button>
          <button data-v="arb">Arbitraggio trader ↔ Flea</button>
        </div>
        <div id="it-body"></div>
      </div>`;
    const $ = (id) => root.querySelector('#' + id);
    $('it-tabs').onclick = (e) => { const b = e.target.closest('[data-v]'); if (b) { state.view = b.dataset.v; draw(); } };

    function draw() {
      root.querySelectorAll('#it-tabs button').forEach((b) => b.classList.toggle('active', b.dataset.v === state.view));
      if (state.view === 'search') drawSearch();
      else if (state.view === 'fir') drawFir();
      else drawArb();
    }

    // ---------- keep or sell ----------
    function drawSearch() {
      $('it-body').innerHTML = `
        <div class="keep-layout">
          <div><input id="it-q" type="search" placeholder="Scrivi il nome di un oggetto (es. Bolts, LEDX, Salewa…)" autocomplete="off">
          <div id="it-results" class="it-results"></div></div>
          <div id="it-card"></div>
        </div>`;
      const all = tradable();
      const q = $('it-q');
      const results = () => {
        const s = norm(q.value).trim();
        if (s.length < 2) { $('it-results').innerHTML = '<p class="hint">Scrivi almeno 2 lettere.</p>'; return; }
        const list = all.filter((it) => norm(DB.t(it.name)).includes(s) || norm(DB.t(it.shortName)).includes(s)).slice(0, 40);
        $('it-results').innerHTML = list.map((it) => `<button class="it-res ${it.id === state.itemId ? 'active' : ''}" data-item="${it.id}"><img src="${it.iconLink}" alt="" loading="lazy"><span>${DB.esc(DB.t(it.name))}</span></button>`).join('') || '<p class="hint">Nessun oggetto trovato.</p>';
      };
      q.oninput = results;
      $('it-results').onclick = (e) => { const b = e.target.closest('[data-item]'); if (b) { state.itemId = b.dataset.item; results(); card(); } };
      if (state.itemId) { q.value = DB.t(DB.items[state.itemId].shortName); results(); card(); }
      q.focus();
    }

    function card() {
      const it = DB.items[state.itemId];
      if (!it) return;
      const needs = DB.itemNeeds(it.id);
      const sell = DB.sellOptions(it.id);
      const buy = DB.buyOptions(it.id);
      const totalFir = needs.filter((n) => n.fir).reduce((a, n) => a + n.count, 0);
      const totalAny = needs.filter((n) => !n.fir).reduce((a, n) => a + n.count, 0);
      const bestSell = [sell.trader, sell.flea].filter(Boolean).sort((a, b) => b.price - a.price)[0];
      const slots = (it.width || 1) * (it.height || 1);
      let verdict, cls;
      if (needs.length) { verdict = `TIENILO — ti serve ancora ${totalFir ? totalFir + ' trovato in raid (FIR)' : ''}${totalFir && totalAny ? ' + ' : ''}${totalAny ? totalAny + ' anche non FIR' : ''}`; cls = 'keep'; }
      else if (bestSell) { verdict = `VENDILO — rende di più ${bestSell === sell.flea ? 'sul Flea' : 'a ' + bestSell.label} (${DB.rub(bestSell.price)})`; cls = 'sell'; }
      else { verdict = 'Non vendibile ai trader né sul Flea'; cls = ''; }
      const html = `
        <div class="it-card">
          <div class="it-head"><img src="${it.gridImageLink || it.iconLink}" alt="">
            <div><h3 style="margin:0">${DB.esc(DB.t(it.name))}</h3><span class="src">${DB.esc(DB.catLabel(it))} · ${it.width}×${it.height} (${slots} slot)</span>
            <div><a href="${it.link}" target="_blank" rel="noopener">tarkov.dev</a> · <a href="${it.wikiLink}" target="_blank" rel="noopener">wiki</a></div></div></div>
          <div class="verdict ${cls}">${verdict}</div>
          <div class="stats-row">
            <div class="stat"><span>Vendi sul Flea (netto)</span><b>${sell.flea ? DB.rub(sell.flea.price) : sell.noFlea ? 'prezzo non noto' : '—'}</b>${sell.flea ? `<small>media 24h ${DB.rub(sell.flea.gross)} − commissione ${DB.rub(sell.flea.fee)}</small>` : ''}</div>
            <div class="stat"><span>Miglior trader</span><b>${sell.trader ? DB.rub(sell.trader.price) : '—'}</b><small>${sell.trader ? DB.esc(sell.trader.label) : ''}</small></div>
            <div class="stat"><span>Per slot</span><b>${bestSell ? DB.rub(bestSell.price / slots) : '—'}</b></div>
            <div class="stat"><span>Valore base (cerchio)</span><b>${DB.rub(it.basePrice)}</b><small>${bestSell ? 'rapporto ' + (it.basePrice / bestSell.price).toFixed(2) + '× il prezzo' : ''}</small></div>
          </div>
          <h3>A cosa ti serve ancora</h3>
          ${needs.length ? `<table class="tbl"><tbody>${needs.map((n) => `<tr><td>${n.kind === 'quest' ? 'Quest' : 'Hideout'}</td><td><b>${DB.esc(n.name)}</b>${n.anyOf ? ' <span class="src">(uno tra più oggetti)</span>' : ''}</td><td class="num">×${n.count}</td><td>${n.fir ? '<span class="need-fir">FIR</span>' : ''}</td></tr>`).join('')}</tbody></table>` : '<p class="hint">Niente: non serve per le quest che ti mancano né per l\'hideout.</p>'}
          <div class="own-price">Prezzo che vedi in gioco (opzionale): <input id="it-own" type="number" min="0" step="100" value="${DB.ownPrice(it.id) || ''}" placeholder="es. 1200"> ₽
            <span class="src">viene usato ovunque al posto dei dati di tarkov.dev se è più basso o se mancano</span></div>
          <h3>Dove comprarlo</h3>
          ${buy.length ? `<div class="buy-opts">${buy.map((o) => `<div class="buy-opt ${o.ok ? 'ok' : 'no'}"><b>${DB.esc(o.label)}</b> — ${o.price != null ? DB.rub(o.price) : '?'} ${o.ok ? '<span class="tag-ok">disponibile</span>' : `<span class="tag-no">${DB.esc(o.why)}</span>`}</div>`).join('')}</div>` : '<p class="hint">Non si compra: solo loot o craft.</p>'}
        </div>`;
      $('it-card').innerHTML = html;
      $('it-own').onchange = (e) => { DB.setOwnPrice(it.id, +e.target.value || 0); card(); };
    }

    // ---------- FIR list ----------
    function drawFir() {
      const list = allNeeds().filter((n) => n.fir > 0).sort((a, b) => b.fir - a.fir || DB.itemName(a.id).localeCompare(DB.itemName(b.id)));
      const total = list.reduce((a, n) => a + n.fir, 0);
      $('it-body').innerHTML = `
        <p class="hint">Oggetti che devi trovare in raid (FIR) per le quest non completate e per i livelli dell'hideout non ancora costruiti, in base al tuo profilo.
        Se ne trovi uno in raid, tienilo.</p>
        <div class="stats-row"><div class="stat"><span>Oggetti diversi</span><b>${list.length}</b></div><div class="stat"><span>Pezzi FIR totali</span><b>${total}</b></div></div>
        <input id="fir-q" type="search" placeholder="Filtra…" style="max-width:320px">
        <table class="tbl"><thead><tr><th>Oggetto</th><th>FIR</th><th>Quest</th><th>Hideout</th><th>Flea</th><th>Serve per</th></tr></thead><tbody id="fir-body"></tbody></table>`;
      const body = () => {
        const q = norm($('fir-q').value);
        $('fir-body').innerHTML = list.filter((n) => !q || norm(DB.itemName(n.id)).includes(q)).map((n) => {
          const it = DB.items[n.id];
          return `<tr><td class="itm"><img src="${DB.icon(n.id)}" alt="" loading="lazy"><a data-goto="${n.id}">${DB.esc(DB.itemName(n.id))}</a></td>
            <td class="num"><b>${n.fir}</b></td><td class="num">${n.quest || ''}</td><td class="num">${n.hideout || ''}</td>
            <td class="num">${it && (it.avg24hPrice || it.lastLowPrice) ? DB.rub(it.avg24hPrice || it.lastLowPrice) : '—'}</td>
            <td class="src">${DB.esc(n.sources.join(', '))}</td></tr>`;
        }).join('');
      };
      $('fir-q').oninput = body;
      $('fir-body').onclick = (e) => { const a = e.target.closest('[data-goto]'); if (a) { state.itemId = a.dataset.goto; state.view = 'search'; draw(); } };
      body();
    }

    // ---------- arbitrage ----------
    function drawArb() {
      const a = [], b = [];
      for (const it of tradable()) {
        if ((it.types || []).includes('noFlea')) continue;
        const low = it.lastLowPrice, avg = it.avg24hPrice;
        if (!low || !avg) continue;
        // A: buy from a trader you have unlocked, resell on the flea
        const tr = DB.buyOptions(it.id).find((o) => o.kind === 'trader' && o.ok);
        const net = low - DB.fleaFee(it, low);
        if (tr && tr.price < net && !DB.fleaUnreliable(it)) a.push({ it, buy: tr.price, sell: net, where: tr.label, limit: tr.limit, gain: net - tr.price });
        // B: buy the cheapest flea offer, sell to the best trader
        const st = DB.sellOptions(it.id).trader;
        if (st && st.price > low && !DB.fleaUnreliable(it)) b.push({ it, buy: low, sell: st.price, where: st.label, gain: st.price - low });
      }
      a.sort((x, y) => y.gain - x.gain); b.sort((x, y) => y.gain - x.gain);
      const table = (rows, buyLbl, sellLbl, extra) => `<table class="tbl"><thead><tr><th>Oggetto</th><th>${buyLbl}</th><th>${sellLbl}</th><th>Guadagno</th><th>%</th><th></th></tr></thead><tbody>${rows.slice(0, 40).map((r) => `<tr>
        <td class="itm"><img src="${r.it.iconLink}" alt="" loading="lazy">${DB.esc(DB.t(r.it.name))}</td>
        <td class="num">${DB.rub(r.buy)}</td><td class="num">${DB.rub(r.sell)}</td><td class="num pos"><b>${DB.rub(r.gain)}</b></td>
        <td class="num">${Math.round((r.gain / r.buy) * 100)}%</td><td class="src">${DB.esc(extra(r))}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">Nessuna occasione ora.</td></tr>'}</tbody></table>`;
      $('it-body').innerHTML = `
        <p class="hint">Differenze di prezzo da sfruttare, con i trader al tuo LL. Quando rivendi sul Flea il guadagno è già <b>al netto della commissione</b> (formula del gioco, senza bonus dell'Intelligence Center);
        solo oggetti con offerte recenti. I prezzi del Flea cambiano di continuo: controlla sempre in gioco prima di comprare.</p>
        <h3>Compra dal trader → rivendi sul Flea</h3>
        ${table(a, 'Prezzo trader', 'Flea netto', (r) => r.where + (r.limit ? ' · limite ' + r.limit : ''))}
        <h3>Compra sul Flea → vendi al trader</h3>
        ${table(b, 'Flea (più basso)', 'Paga il trader', (r) => 'vendi a ' + r.where)}`;
    }

    draw();
  }

  window.ItemsModule = { render, allNeeds };
})();
