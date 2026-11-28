/* Gear catalog: helmets, armor (with the cheapest plates for the chosen class), rigs and backpacks,
 * filtered by a minimum and sorted by price. */
(function () {
  'use strict';
  const KEY = 'th-gearcat';

  const pct = (v) => (v ? Math.round(v * 100) + '%' : '0');
  const pen = (p) => `<span title="velocità / ergonomia / rotazione">${pct(p.speedPenalty)} · ${pct(p.ergoPenalty)} · ${pct(p.turnPenalty)}</span>`;
  const ZONE = {
    helmet_top: 'calotta', helmet_back: 'nuca', helmet_ears: 'orecchie', helmet_eyes: 'occhi', helmet_jaw: 'mascella',
    soft_armor_front: 'torace', soft_armor_back: 'schiena', soft_armor_left: 'fianco sx', soft_armor_right: 'fianco dx',
    collar: 'collo', groin: 'inguine', groin_back: 'glutei', shoulder_l: 'spalla sx', shoulder_r: 'spalla dx',
  };
  const zoneName = (n) => ZONE[String(n).toLowerCase()] || String(n).replace(/_/g, ' ').toLowerCase();
  const DEAF = { None: 'nessuna', Low: 'leggera', High: 'forte' };

  /** best price the player can pay now; if none, the cheapest known option with the reason */
  function price(id) {
    const opts = DB.buyOptions(id).filter((o) => o.price != null);
    const ok = opts.filter((o) => o.ok).sort((a, b) => a.price - b.price)[0];
    if (ok) return { price: ok.price, label: ok.label, ok: true };
    const any = opts.sort((a, b) => a.price - b.price)[0];
    return any ? { price: any.price, label: any.label, ok: false, why: any.why } : null;
  }
  const priceCell = (pr) => (pr ? `${DB.rub(pr.price)}<div class="src">${DB.esc(pr.label)}${pr.ok ? '' : ` · <span class="tag-no" style="margin:0">${DB.esc(pr.why || 'non disponibile')}</span>`}</div>` : '<span class="src">non in vendita</span>');
  const itemCell = (it) => `<td class="itm"><img src="${it.iconLink}" alt="" loading="lazy"><span><a href="${it.link}" target="_blank" rel="noopener">${DB.esc(DB.t(it.name))}</a></span></td>`;

  // ---------- helmets ----------
  function helmets(minCls, onlyBuy) {
    const headsets = Object.values(DB.items).filter((x) => DB.props(x).propertiesType === 'ItemPropertiesHeadphone');
    return Object.values(DB.items).filter((it) => DB.props(it).propertiesType === 'ItemPropertiesHelmet' && (DB.props(it).class || 0) >= minCls)
      .map((it) => {
        const p = DB.props(it);
        const blocked = p.blocksHeadset ? headsets.length : headsets.filter((hs) => (it.conflictingItems || []).includes(hs.id) || (hs.conflictingItems || []).includes(it.id)).length;
        return { it, p, pr: price(it.id), headsetOk: headsets.length - blocked, headsets: headsets.length };
      })
      .filter((r) => r.pr && (!onlyBuy || r.pr.ok))
      .sort((a, b) => (b.pr.ok - a.pr.ok) || a.pr.price - b.pr.price);
  }
  function helmetTable(rows) {
    return `<table class="tbl"><thead><tr><th>Casco</th><th>Classe</th><th>Durab.</th><th>Protegge</th><th>Materiale</th><th>Udito ridotto</th><th>Cuffie</th><th>Penalità</th><th>Prezzo</th></tr></thead><tbody>
      ${rows.map((r) => `<tr>${itemCell(r.it)}<td class="num"><span class="pill cls">${r.p.class}</span></td><td class="num">${r.p.durability || ''}</td>
        <td class="src">${DB.esc((r.p.armorSlots || []).map((s) => zoneName(s.nameId)).join(', '))}</td><td class="src">${DB.esc(r.p.material || '')}</td>
        <td class="${r.p.deafening === 'High' ? 'neg' : ''}">${DEAF[r.p.deafening] || '—'}</td>
        <td class="${r.headsetOk === r.headsets ? 'pos' : r.headsetOk ? 'mid' : 'neg'}">${r.headsetOk === r.headsets ? 'tutte' : r.headsetOk ? r.headsetOk + ' su ' + r.headsets : 'nessuna'}</td>
        <td class="src">${pen(r.p)}</td><td class="num">${priceCell(r.pr)}</td></tr>`).join('') || '<tr><td colspan="9" class="empty">Nessun casco con questi filtri.</td></tr>'}</tbody></table>`;
  }

  // ---------- armor ----------
  /** cheapest buyable plate of at least `cls` for a plate slot */
  function cheapestPlate(slot, cls, onlyBuy = true) {
    let best = null;
    for (const pid of slot.allowedPlates || []) {
      const pl = DB.items[pid];
      if (!pl || (DB.props(pl).class || 0) < cls) continue;
      const pr = price(pid);
      if (!pr || (onlyBuy && !pr.ok)) continue;
      if (!best || (pr.ok && !best.pr.ok) || ((pr.ok === best.pr.ok) && pr.price < best.pr.price)) best = { pl, pr };
    }
    return best;
  }
  function armors(minCls, onlyBuy) {
    const out = [];
    for (const it of Object.values(DB.items)) {
      const p = DB.props(it);
      const isVest = p.propertiesType === 'ItemPropertiesArmor';
      const isRig = p.propertiesType === 'ItemPropertiesChestRig' && ((p.armorSlots && p.armorSlots.length) || p.class);
      if (!isVest && !isRig) continue;
      const slots = p.armorSlots || [];
      const soft = slots.filter((s) => !s.allowedPlates && s.class);
      const softFront = Math.max(0, ...soft.filter((s) => /front/i.test(s.nameId)).map((s) => s.class));
      const softBack = Math.max(0, ...soft.filter((s) => /back/i.test(s.nameId)).map((s) => s.class));
      const plateSlots = slots.filter((s) => s.allowedPlates && s.allowedPlates.length);
      const front = plateSlots.find((s) => /front/i.test(s.nameId));
      const back = plateSlots.find((s) => /back/i.test(s.nameId));
      const plates = [];
      let ok = true;
      // front must reach the class (soft armor or a plate); back gets a plate of the same class if it has a slot
      if (minCls > 0 && softFront < minCls) {
        const c = front && cheapestPlate(front, minCls, onlyBuy);
        if (!c) ok = false; else plates.push({ slot: 'davanti', ...c });
      }
      if (ok && minCls > 0 && back && softBack < minCls) {
        const c = cheapestPlate(back, minCls, onlyBuy);
        if (c) plates.push({ slot: 'dietro', ...c });
      }
      if (!ok) continue;
      const pr = price(it.id);
      if (!pr || (onlyBuy && !pr.ok)) continue;
      const frontCls = Math.max(softFront, ...plates.filter((x) => x.slot === 'davanti').map((x) => DB.props(x.pl).class));
      if (frontCls < minCls) continue;
      const total = pr.price + plates.reduce((a, x) => a + x.pr.price, 0);
      const penalty = ['speedPenalty', 'ergoPenalty', 'turnPenalty'].reduce((o, k) => (o[k] = (p[k] || 0) + plates.reduce((a, x) => a + (DB.props(x.pl)[k] || 0), 0), o), {});
      out.push({ it, p, pr, plates, total, frontCls, softFront, soft, isRig, penalty, plateSlots: plateSlots.length });
    }
    return out.sort((a, b) => (b.pr.ok - a.pr.ok) || a.total - b.total);
  }
  function armorTable(rows, minCls) {
    return `<table class="tbl"><thead><tr><th>Armatura</th><th>Tipo</th><th>Torace</th><th>Parte morbida</th><th>Piastre ${minCls ? '(classe ' + minCls + '+)' : ''}</th><th>Penalità</th><th>Prezzo armatura</th><th>Totale</th></tr></thead><tbody>
      ${rows.map((r) => `<tr>${itemCell(r.it)}
        <td class="src">${r.isRig ? 'tattico corazzato' + (r.p.capacity ? ' · ' + r.p.capacity + ' slot' : '') : 'giubbotto'}${r.plateSlots ? ' · ' + r.plateSlots + ' slot piastre' : ''}</td>
        <td class="num"><span class="pill cls">${r.frontCls || '—'}</span></td>
        <td class="src">${r.softFront ? 'classe ' + r.softFront + ': ' : ''}${DB.esc(r.soft.map((s) => zoneName(s.nameId)).join(', ') || '—')}</td>
        <td class="src">${r.plates.length ? r.plates.map((x) => `${x.slot}: ${DB.esc(DB.t(x.pl.shortName))} (cl. ${DB.props(x.pl).class}) ${DB.rub(x.pr.price)} <span class="src">${DB.esc(x.pr.label)}</span>${x.pr.ok ? '' : ` <span class="tag-no" style="margin:0">${DB.esc(x.pr.why || 'non disponibile')}</span>`}`).join('<br>') : (r.plateSlots ? 'nessuna necessaria' : '—')}</td>
        <td class="src">${pen(r.penalty)}</td><td class="num">${priceCell(r.pr)}</td><td class="num"><b>${DB.rub(r.total)}</b></td></tr>`).join('') || `<tr><td colspan="8" class="empty">Nessuna armatura di classe ${minCls} che puoi comprare ora (spesso mancano le piastre di quella classe ai tuoi LL o sul Flea).
        Togli la spunta «Solo quelli che posso comprare ora» per vederle con cosa ti serve per sbloccarle.</td></tr>`}</tbody></table>`;
  }

  // ---------- rigs and backpacks ----------
  function containers(type, minCap, onlyBuy) {
    return Object.values(DB.items).filter((it) => {
      const p = DB.props(it);
      if (type === 'rig') return p.propertiesType === 'ItemPropertiesChestRig' && !((p.armorSlots && p.armorSlots.length) || p.class);
      return p.propertiesType === 'ItemPropertiesBackpack';
    }).map((it) => ({ it, p: DB.props(it), pr: price(it.id) }))
      .filter((r) => r.pr && (r.p.capacity || 0) >= minCap && (!onlyBuy || r.pr.ok))
      .sort((a, b) => (b.pr.ok - a.pr.ok) || a.pr.price - b.pr.price);
  }
  function containerTable(rows, label) {
    return `<table class="tbl"><thead><tr><th>${label}</th><th>Capienza</th><th>Dimensioni</th><th>Penalità</th><th>₽ per slot</th><th>Prezzo</th></tr></thead><tbody>
      ${rows.map((r) => `<tr>${itemCell(r.it)}<td class="num"><b>${r.p.capacity || 0}</b> slot</td><td class="num">${r.it.width}×${r.it.height}</td>
        <td class="src">${pen(r.p)}</td><td class="num">${r.p.capacity ? DB.rub(r.pr.price / r.p.capacity) : '—'}</td><td class="num">${priceCell(r.pr)}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">Niente con questi filtri.</td></tr>'}</tbody></table>`;
  }

  function render(root, view) {
    const saved = Object.assign({ minCls: 4, minCap: 0, onlyBuy: true }, JSON.parse(localStorage.getItem(KEY) || '{}'));
    const isCap = view === 'rigs' || view === 'packs';
    root.innerHTML = `
      <div class="panel">
        <div class="ammo-filters">
          ${isCap
            ? `<label>Capienza minima (slot)<input id="gc-cap" type="number" min="0" step="2" value="${saved.minCap}"></label>`
            : `<label>Classe minima<select id="gc-cls">${[0, 1, 2, 3, 4, 5, 6].map((c) => `<option value="${c}" ${saved.minCls === c ? 'selected' : ''}>${c ? 'Classe ' + c : 'Qualsiasi'}</option>`).join('')}</select></label>`}
          <label class="check"><input id="gc-buy" type="checkbox" ${saved.onlyBuy ? 'checked' : ''}> Solo quelli che posso comprare ora</label>
        </div>
        <p class="hint">${view === 'armor'
          ? 'Ordinate per costo totale. I plate carrier si vendono vuoti: il totale include le piastre più economiche (davanti e dietro) che raggiungono la classe scelta, al prezzo che puoi pagare ora.'
          : 'Ordinati dal più economico, al prezzo migliore che puoi pagare ora (trader al tuo LL o Flea con offerte recenti).'} Penalità = velocità · ergonomia · rotazione.</p>
        <div class="tbl-wrap" id="gc-body"></div>
      </div>`;
    const $ = (id) => root.querySelector('#' + id);
    const draw = () => {
      const s = {
        minCls: $('gc-cls') ? +$('gc-cls').value : saved.minCls,
        minCap: $('gc-cap') ? +$('gc-cap').value || 0 : saved.minCap,
        onlyBuy: $('gc-buy').checked,
      };
      localStorage.setItem(KEY, JSON.stringify(s));
      $('gc-body').innerHTML = view === 'helmets' ? helmetTable(helmets(s.minCls, s.onlyBuy))
        : view === 'armor' ? armorTable(armors(s.minCls, s.onlyBuy), s.minCls)
        : view === 'rigs' ? containerTable(containers('rig', s.minCap, s.onlyBuy), 'Tattico')
        : containerTable(containers('pack', s.minCap, s.onlyBuy), 'Zaino');
    };
    root.querySelector('.ammo-filters').addEventListener('change', draw);
    if ($('gc-cap')) $('gc-cap').oninput = draw;
    draw();
  }

  window.GearCatalog = { render };
})();
