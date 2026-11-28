/* Module 2: loadout optimiser (armor + plates, rig, helmet + headset, backpack) under a budget.
 * Every slot becomes a cost/score frontier, combined with the same knapsack helpers as weapons. */
(function () {
  'use strict';
  const { prune, combine } = window.Frontier;
  const K = 150;
  const CLS = [0, 0, 10, 25, 45, 70, 100];   // value of each armor class
  const clsPts = (c) => CLS[Math.max(0, Math.min(6, c || 0))];

  function slotWeight(nameId, plate) {
    const n = (nameId || '').toLowerCase();
    if (/front/.test(n)) return plate ? 1.0 : 0.5;
    if (/back/.test(n)) return plate ? 0.6 : 0.3;
    if (/side|left|right/.test(n)) return plate ? 0.12 : 0.1;
    return 0.1; // groin, collar, shoulders
  }
  const penalty = (p) => (Math.abs(p.speedPenalty || 0) + Math.abs(p.turnPenalty || 0) + Math.abs(p.ergoPenalty || 0)) * 100;

  function leaf(group, id, offer, s, extra) {
    return { c: offer ? offer.price : 0, s, f: 0, pick: { group, id, offer, extra: extra || {} } };
  }
  const NONE = (group) => ({ c: 0, s: 0, f: 0, pick: { group, id: null } });

  function collect(e, out) {
    if (!e) return out;
    if (e.a) { collect(e.a, out); collect(e.b, out); return out; }
    if (e.pick && e.pick.id) out.push(e.pick);
    return out;
  }

  function solve(opts) {
    const wP = opts.prot / 50, wM = opts.mob / 50, wC = opts.cap / 50;
    const B = opts.budget;
    const all = Object.values(DB.items);
    const buyable = (it) => DB.bestOffer(it.id);
    const ptype = (it) => DB.props(it).propertiesType;

    // --- armor (vest or armored rig) with plate choices ---
    function plateOptions(slot, maxCls, required) {
      const out = required ? [] : [NONE('plate')];
      for (const pid of slot.allowedPlates || []) {
        const pl = DB.items[pid];
        const o = pl && DB.bestOffer(pid);
        if (!o) continue;
        const pp = DB.props(pl);
        if ((pp.class || 0) > maxCls) continue;
        const s = wP * slotWeight(slot.nameId, true) * (clsPts(pp.class) + (pp.durability || 0) / 20) - wM * 0.5 * penalty(pp);
        out.push(leaf('plate', pid, o, s, { slot: slot.nameId, cls: pp.class }));
      }
      return prune(out, B, 12);
    }
    /** Front plate is mandatory and decides the level: back plate is mandatory too,
     * side plates are optional; neither may be a higher class than the front plate. */
    function armorFrontier(it, isRig) {
      const p = DB.props(it);
      const o = DB.bestOffer(it.id);
      let soft = 0;
      for (const sl of p.armorSlots || []) if (!sl.allowedPlates && sl.class) soft += slotWeight(sl.nameId, false) * clsPts(sl.class);
      let s = wP * soft - wM * 0.5 * penalty(p);
      if (isRig) s += wC * (p.capacity || 0);
      const base = leaf(isRig ? 'rigArmor' : 'armor', it.id, o, s, {});
      const plateSlots = (p.armorSlots || []).filter((sl) => sl.allowedPlates && sl.allowedPlates.length);
      if (!plateSlots.length) return [base];
      const front = plateSlots.find((sl) => /front/i.test(sl.nameId)) || plateSlots[0];
      const others = plateSlots.filter((sl) => sl !== front);
      const res = [];
      for (const f of plateOptions(front, 6, true)) {
        let acc = combine([base], [f], B, K);
        for (const sl of others) {
          if (!acc.length) break;
          acc = combine(acc, plateOptions(sl, f.pick.extra.cls || 0, /back/i.test(sl.nameId)), B, K);
        }
        res.push(...acc);
      }
      return prune(res, B, K);
    }
    /** thorax class of a chosen armor (best of front plate / front soft armor) */
    function thoraxClass(picks) {
      const armor = picks.find((p) => p.group === 'armor' || p.group === 'rigArmor');
      if (!armor) return 0;
      let c = 0;
      for (const sl of DB.props(DB.items[armor.id]).armorSlots || []) if (/front/i.test(sl.nameId) && sl.class) c = Math.max(c, sl.class);
      for (const p of picks) if (p.group === 'plate' && /front/i.test(p.extra.slot)) c = Math.max(c, p.extra.cls || 0);
      return c;
    }

    const vests = [], armRigs = [], rigs = [], helmets = [], packs = [], headsets = [];
    for (const it of all) {
      if (!buyable(it)) continue;
      const t = ptype(it), p = DB.props(it);
      if (t === 'ItemPropertiesArmor') vests.push(it);
      else if (t === 'ItemPropertiesChestRig') ((p.armorSlots && p.armorSlots.length) || p.class ? armRigs : rigs).push(it);
      else if (t === 'ItemPropertiesHelmet') helmets.push(it);
      else if (t === 'ItemPropertiesBackpack') packs.push(it);
      else if (t === 'ItemPropertiesHeadphone') headsets.push(it);
    }

    // torso: armored rig alone, or (vest | none) + (rig | none)
    const okClass = (e) => thoraxClass(collect(e, [])) >= opts.minArmor;
    const vestF = opts.minArmor > 0 ? [] : [NONE('armor')];
    for (const v of vests) vestF.push(...armorFrontier(v, false).filter(okClass));
    const rigF = opts.requireRig ? [] : [NONE('rig')];
    for (const r of rigs) rigF.push(leaf('rig', r.id, DB.bestOffer(r.id), wC * (DB.props(r).capacity || 0) - wM * 0.5 * penalty(DB.props(r))));
    let torso = combine(prune(vestF, B, K * 3), prune(rigF, B, K), B, K * 4);
    for (const r of armRigs) torso.push(...armorFrontier(r, true).filter(okClass));
    torso = prune(torso, B, K * 2);

    // head: helmet + headset, only pairs that can be worn together
    const DEAF = { None: 0, Low: 6, High: 18 };
    const helmetOpts = opts.minHelmet > 0 ? [] : [NONE('helmet')];
    for (const h of helmets) {
      const p = DB.props(h);
      if ((p.class || 0) < opts.minHelmet) continue;
      const s = wP * 0.6 * (clsPts(p.class) + (p.durability || 0) / 10) - wM * 0.5 * penalty(p) - (DEAF[p.deafening] || 0);
      helmetOpts.push(leaf('helmet', h.id, DB.bestOffer(h.id), s, { cls: p.class }));
    }
    const headsetOpts = opts.headset ? [] : [NONE('headset')];
    for (const hs of headsets) headsetOpts.push(leaf('headset', hs.id, DB.bestOffer(hs.id), 25, {}));
    const conflicts = (a, b) => (a.conflictingItems || []).includes(b.id) || (b.conflictingItems || []).includes(a.id);
    const headF = [];
    for (const h of prune(helmetOpts, B, K)) {
      for (const hs of prune(headsetOpts, B, 12)) {
        if (h.pick.id && hs.pick.id) {
          const hi = DB.items[h.pick.id], si = DB.items[hs.pick.id];
          if (DB.props(hi).blocksHeadset || conflicts(hi, si)) continue;
        }
        if (h.c + hs.c <= B) headF.push({ c: h.c + hs.c, s: h.s + hs.s, f: 0, a: h, b: hs });
      }
    }
    const packF = [NONE('backpack')];
    for (const b of packs) {
      const p = DB.props(b);
      packF.push(leaf('backpack', b.id, DB.bestOffer(b.id), wC * 0.8 * (p.capacity || 0) - wM * 0.5 * penalty(p)));
    }
    let total = combine(torso, prune(headF, B, K), B, K * 2);
    total = combine(total, prune(packF, B, K), B, K * 2);

    return { frontier: total.sort((a, b) => a.c - b.c), thoraxClass };
  }

  // ---------- UI ----------
  /** tab with sections: full kit optimiser + catalogs sorted by price */
  let gearView = localStorage.getItem('th-gear-view') || 'kit';
  function render(root) {
    root.innerHTML = `<div class="subtabs" id="gv-tabs">
        ${[['kit', 'Kit completo (budget)'], ['helmets', 'Caschi'], ['armor', 'Armature'], ['rigs', 'Tattici'], ['packs', 'Zaini']]
          .map(([k, l]) => `<button data-gv="${k}" class="${gearView === k ? 'active' : ''}">${l}</button>`).join('')}
      </div><div id="gv-body"></div>`;
    const body = root.querySelector('#gv-body');
    const show = () => {
      root.querySelectorAll('#gv-tabs button').forEach((b) => b.classList.toggle('active', b.dataset.gv === gearView));
      if (gearView === 'kit') renderKit(body); else window.GearCatalog.render(body, gearView);
    };
    root.querySelector('#gv-tabs').onclick = (e) => {
      const b = e.target.closest('[data-gv]');
      if (!b) return;
      gearView = b.dataset.gv;
      localStorage.setItem('th-gear-view', gearView);
      show();
    };
    show();
  }

  function renderKit(root) {
    const saved = JSON.parse(localStorage.getItem('th-gear-opts') || '{}');
    const wr = window.WeaponModule && window.WeaponModule.state.result;
    root.innerHTML = `
      <div class="layout">
        <aside class="panel form">
          <h2>Equipaggiamento</h2>
          <label>Budget (₽)<input id="g-budget" type="number" step="5000" min="0" value="${saved.budget || 250000}"></label>
          ${wr && wr.res.best.e ? `<label class="check"><input id="g-subweapon" type="checkbox" ${saved.subWeapon ? 'checked' : ''}> Sottrai la build arma calcolata (${DB.rub(wr.res[window.WeaponModule.state.shown || 'best'].e.c)})</label>` : ''}
          <label>Protezione <input id="g-prot" type="range" min="0" max="100" step="5" value="${saved.prot != null ? saved.prot : 70}"></label>
          <label>Mobilità (penalità di peso/ergonomia) <input id="g-mob" type="range" min="0" max="100" step="5" value="${saved.mob != null ? saved.mob : 35}"></label>
          <label>Capienza (tattico e zaino) <input id="g-cap" type="range" min="0" max="100" step="5" value="${saved.cap != null ? saved.cap : 40}"></label>
          <label>Classe minima armatura (torace)
            <select id="g-minarmor">${[0, 2, 3, 4, 5, 6].map((c) => `<option value="${c}" ${(saved.minArmor || 0) == c ? 'selected' : ''}>${c ? 'Classe ' + c : 'Nessun minimo'}</option>`).join('')}</select></label>
          <label>Classe minima elmetto
            <select id="g-minhelmet">${[0, 2, 3, 4, 5, 6].map((c) => `<option value="${c}" ${(saved.minHelmet || 0) == c ? 'selected' : ''}>${c ? 'Classe ' + c : 'Anche senza elmetto'}</option>`).join('')}</select></label>
          <label class="check"><input id="g-headset" type="checkbox" ${saved.headset !== false ? 'checked' : ''}> Cuffie obbligatorie (solo caschi compatibili)</label>
          <label class="check"><input id="g-rig" type="checkbox" ${saved.requireRig !== false ? 'checked' : ''}> Tattico obbligatorio (o tattico corazzato)</label>
          <button id="g-run" class="primary">Calcola equipaggiamento</button>
          <p class="hint">Le piastre balistiche si comprano a parte: il programma sceglie anche quelle per ogni slot del plate carrier.
          La piastra frontale è obbligatoria e decide il livello: la posteriore è obbligatoria, le laterali sono facoltative e mai di classe superiore alla frontale.
Il punteggio premia la protezione, penalizza velocità/ergonomia persa e i caschi che riducono l'udito, e premia la capienza secondo i cursori.</p>
        </aside>
        <section class="panel" id="g-out"><div class="empty">Imposta budget e priorità, poi premi <b>Calcola equipaggiamento</b>.</div></section>
      </div>`;
    const $ = (id) => root.querySelector('#' + id);
    let last = null;
    $('g-run').onclick = async () => {
      if (DB.settings.autoRefresh !== false) {
        $('g-out').innerHTML = '<div class="empty">Controllo se ci sono prezzi aggiornati…</div>';
        await DB.refreshPrices();
      }
      const sub = $('g-subweapon') && $('g-subweapon').checked;
      const wcost = sub ? wr.res[window.WeaponModule.state.shown || 'best'].e.c : 0;
      const opts = {
        budget: Math.max(0, (+$('g-budget').value || 0) - wcost),
        prot: +$('g-prot').value, mob: +$('g-mob').value, cap: +$('g-cap').value,
        minArmor: +$('g-minarmor').value, minHelmet: +$('g-minhelmet').value,
        headset: $('g-headset').checked, requireRig: $('g-rig').checked,
      };
      localStorage.setItem('th-gear-opts', JSON.stringify(Object.assign({}, opts, { budget: +$('g-budget').value, subWeapon: sub })));
      $('g-out').innerHTML = '<div class="empty">Calcolo in corso…</div>';
      setTimeout(() => {
        const t0 = performance.now();
        const r = solve(opts);
        last = { r, opts, wcost, ms: Math.round(performance.now() - t0) };
        const best = r.frontier.reduce((a, b) => (!a || b.s > a.s ? b : a), null);
        show(best);
      }, 20);
    };
    root.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-alt]');
      if (b && last) show(last.r.frontier[+b.dataset.alt]);
    });

    function show(entry) {
      const out = $('g-out');
      const { r, opts, wcost, ms } = last;
      if (!entry) {
        out.innerHTML = `<div class="empty warn">Nessun equipaggiamento rispetta i vincoli entro ${DB.rub(opts.budget)}.
          Aumenta il budget, abbassa le classi minime o controlla trader/Flea nelle Impostazioni.</div>`;
        return;
      }
      const picks = collect(entry, []);
      const by = (g) => picks.filter((p) => p.group === g);
      const card = (title, p, meta) => {
        if (!p) return `<div class="gear-slot"><div><div class="gs-title">${title}</div><div class="gs-name">— nessuno —</div></div></div>`;
        const it = DB.items[p.id];
        return `<div class="gear-slot"><img src="${it.iconLink}" alt="">
          <div><div class="gs-title">${title}</div>
          <div class="gs-name"><a href="${it.link}" target="_blank" rel="noopener">${DB.esc(DB.t(it.name))}</a></div>
          <div class="gs-meta">${meta || ''}<br>${DB.rub(p.offer.price)} · <span class="src">${DB.esc(p.offer.label)}</span></div></div></div>`;
      };
      const armor = by('armor')[0] || by('rigArmor')[0];
      const ap = armor && DB.props(DB.items[armor.id]);
      const plates = by('plate');
      const helmet = by('helmet')[0], rig = by('rig')[0], pack = by('backpack')[0], headset = by('headset')[0];
      const tc = r.thoraxClass(picks);
      const softCls = ap ? Math.max(0, ...(ap.armorSlots || []).filter((s) => !s.allowedPlates && s.class).map((s) => s.class)) : 0;
      const cards = [
        card(armor && armor.group === 'rigArmor' ? 'Tattico corazzato' : 'Armatura', armor,
          armor ? `<span class="pill cls">Torace cl. ${tc}</span><span class="pill">Morbida cl. ${softCls}</span>${ap.capacity ? `<span class="pill">${ap.capacity} slot</span>` : ''}` : ''),
        ...plates.map((p) => card('Piastra · ' + p.extra.slot.replace(/_/g, ' '), p, `<span class="pill cls">Classe ${p.extra.cls}</span>`)),
        armor && armor.group === 'rigArmor' ? '' : card('Tattico', rig, rig ? `<span class="pill">${DB.props(DB.items[rig.id]).capacity} slot</span>` : ''),
        card('Elmetto', helmet, helmet ? `<span class="pill cls">Classe ${helmet.extra.cls}</span>` : ''),
        card('Zaino', pack, pack ? `<span class="pill">${DB.props(DB.items[pack.id]).capacity} slot</span>` : ''),
        card('Cuffie', headset, ''),
      ].join('');
      // alternatives: a few frontier points spread across the budget
      const fr = r.frontier;
      const idxs = new Set();
      for (let k = 1; k <= 6; k++) {
        const target = (opts.budget * k) / 6;
        let bi = -1;
        fr.forEach((e, i) => { if (e.c <= target && (bi < 0 || e.s > fr[bi].s)) bi = i; });
        if (bi >= 0) idxs.add(bi);
      }
      const alts = [...idxs].map((i) => {
        const e = fr[i], pk = collect(e, []);
        const a = pk.find((p) => p.group === 'armor' || p.group === 'rigArmor');
        const h = pk.find((p) => p.group === 'helmet');
        const hs = pk.find((p) => p.group === 'headset');
        return `<tr class="${e === entry ? 'sel' : ''}"><td class="num">${DB.rub(e.c)}</td>
          <td>${a ? DB.esc(DB.itemShort(a.id)) + ' (cl. ' + r.thoraxClass(pk) + ')' : '—'}</td>
          <td>${h ? DB.esc(DB.itemShort(h.id)) + ' (cl. ' + h.extra.cls + ')' : '—'}${hs ? ' + ' + DB.esc(DB.itemShort(hs.id)) : ''}</td>
          <td><a data-alt="${i}" class="ban">mostra</a></td></tr>`;
      }).join('');
      out.innerHTML = `
        <div class="stats-row">
          <div class="stat"><span>Costo equipaggiamento</span><b>${DB.rub(entry.c)}</b><small>su ${DB.rub(opts.budget)} disponibili</small></div>
          ${wcost ? `<div class="stat"><span>+ Build arma</span><b>${DB.rub(wcost)}</b></div><div class="stat"><span>Totale kit</span><b>${DB.rub(entry.c + wcost)}</b></div>` : ''}
          <div class="stat"><span>Classe torace</span><b>${tc || '—'}</b></div>
          <div class="stat"><span>Classe elmetto</span><b>${helmet ? helmet.extra.cls : '—'}</b></div>
        </div>
        <div class="gear-grid">${cards}</div>
        <h3>Alternative per fascia di spesa</h3>
        <table class="tbl"><thead><tr><th>Costo</th><th>Armatura</th><th>Elmetto + cuffie</th><th></th></tr></thead><tbody>${alts}</tbody></table>
        <p class="hint">Calcolato in ${ms} ms.</p>`;
    }
  }

  window.GearModule = { render };
})();
