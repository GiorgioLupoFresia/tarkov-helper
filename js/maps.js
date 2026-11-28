/* Maps tab: extracts (with requirements), transits, bosses, loot containers, minefields and locked doors. */
(function () {
  'use strict';
  const KEY = 'th-maps-opts';
  const DEFAULT_LOOT = ['Safe', 'Bank safe', 'PC block', 'Weapon box', 'Medcase', 'Toolbox', 'Jacket', 'Duffle bag', 'Ground cache', 'Buried barrel cache'];
  let lmap = null;

  function render(root) {
    const metas = [];
    for (const g of DB.mapMeta) {
      const main = (g.maps || []).find((x) => x.projection === 'interactive');
      if (!main || (!main.tilePath && !main.svgPath)) continue;
      const ids = MapUtils.mapIdsForMeta(main);
      if (!ids.length) continue;
      metas.push({ main, ids, name: DB.mapName(ids[0]) });
    }
    metas.sort((a, b) => a.name.localeCompare(b.name));
    const saved = Object.assign({ map: 'customs', layers: { names: true, btr: true, pmc: true, scav: false, transit: true, boss: true, loot: true, hazard: true, locks: false }, loot: DEFAULT_LOOT }, JSON.parse(localStorage.getItem(KEY) || '{}'));
    if (saved.layers.names === undefined) saved.layers.names = true;  // older saved settings
    if (saved.layers.btr === undefined) saved.layers.btr = true;
    const lootNames = [...new Set(Object.values(DB.containerTypes).map((c) => DB.t(c.name)))].sort();
    root.innerHTML = `
      <div class="map-wrap maps-tab">
        <div id="mp-map"></div>
        <div class="panel map-ctrl">
          <label>Mappa<select id="mp-sel">${metas.map((m) => `<option value="${m.main.key}" ${m.main.key === saved.map ? 'selected' : ''}>${DB.esc(m.name)}</option>`).join('')}</select></label>
          <div class="mp-layers">
            ${[['names', 'Nomi di uscite e transiti sempre visibili'], ['pmc', 'Estrazioni PMC / condivise'], ['scav', 'Estrazioni Scav'], ['transit', 'Transiti verso altre mappe'], ['btr', 'Fermate del BTR'], ['boss', 'Boss'], ['loot', 'Contenitori di loot'], ['hazard', 'Mine e zone pericolose'], ['locks', 'Porte chiuse (chiavi)']]
              .map(([k, l]) => `<label class="check"><input type="checkbox" data-layer="${k}" ${saved.layers[k] ? 'checked' : ''}> ${l}</label>`).join('')}
          </div>
          <details id="mp-loot-box"><summary>Tipi di contenitori</summary>
            <div class="mp-loot">${lootNames.map((n) => `<label class="check"><input type="checkbox" data-loot="${DB.esc(n)}" ${saved.loot.includes(n) ? 'checked' : ''}> ${DB.esc(n)}</label>`).join('')}</div>
          </details>
          <div id="mp-info" class="route-list"></div>
        </div>
      </div>`;
    const $ = (id) => root.querySelector('#' + id);
    const opts = () => ({
      map: $('mp-sel').value,
      layers: Object.fromEntries([...root.querySelectorAll('[data-layer]')].map((i) => [i.dataset.layer, i.checked])),
      loot: [...root.querySelectorAll('[data-loot]')].filter((i) => i.checked).map((i) => i.dataset.loot),
    });
    const save = () => localStorage.setItem(KEY, JSON.stringify(opts()));
    root.querySelector('.map-ctrl').addEventListener('change', () => { save(); draw(); });
    draw();

    async function draw() {
      const o = opts();
      const m = metas.find((x) => x.main.key === o.map) || metas[0];
      if (!m) return;
      const meta = m.main;
      if (lmap) { lmap.remove(); lmap = null; }
      const map = L.map('mp-map', { crs: MapUtils.makeCRS(meta), attributionControl: false, zoomSnap: 0.25, minZoom: 0, maxZoom: meta.maxZoom + 1, preferCanvas: true });
      lmap = map;
      map.fitBounds(MapUtils.bounds(meta.bounds));
      try { await MapUtils.addBaseLayer(map, meta); } catch (e) { /* map image unavailable */ }
      if (lmap !== map) return;
      const pos = MapUtils.pos;
      const maps = m.ids.map((id) => DB.mapById[id]);
      const base = maps[0];
      const info = [];
      const seen = new Set();
      const once = (key) => (seen.has(key) ? false : (seen.add(key), true));

      // extracts
      for (const mp of maps) for (const e of mp.extracts || []) {
        if (!e.position || !once('ex' + e.name)) continue;
        const isScav = e.faction === 'scav';
        if ((isScav && !o.layers.scav) || (!isScav && !o.layers.pmc)) continue;
        const req = [];
        if (e.transferItem) req.push('si paga: ' + (e.transferItem.item === DB.ROUBLES ? DB.rub(e.transferItem.count) : (e.transferItem.count || 1) + '× ' + DB.itemName(e.transferItem.item)));
        const icon = L.divIcon({ className: 'ext-marker exit' + (isScav ? ' scav' : e.faction === 'shared' ? ' shared' : ''), html: '⇥', iconSize: [18, 18] });
        L.marker(pos(e.position), { icon, zIndexOffset: 500 }).addTo(map)
          .bindTooltip(DB.t(e.name) + (req.length ? ' · ' + req.join(' · ').replace('si paga: ', '') : ''), { className: 'ext-label', direction: 'top', offset: [0, -8], permanent: o.layers.names !== false })
          .bindPopup(`<b>${DB.esc(DB.t(e.name))}</b><br>${isScav ? 'Solo Scav' : e.faction === 'shared' ? 'PMC e Scav' : 'Solo PMC'}${req.length ? '<br>' + req.map(DB.esc).join('<br>') : ''}`);
        if (!isScav) info.push(`<li><b>${DB.esc(DB.t(e.name))}</b><small>${e.faction === 'shared' ? 'PMC e Scav' : 'PMC'}${req.length ? ' · ' + DB.esc(req.join(' · ')) : ''}</small></li>`);
      }
      // transits
      if (o.layers.transit) for (const mp of maps) for (const t of mp.transits || []) {
        if (!t.position || !once('tr' + t.id)) continue;
        const to = DB.mapName(t.map);
        L.marker(pos(t.position), { icon: L.divIcon({ className: 'ext-marker transit', html: '↪', iconSize: [18, 18] }), zIndexOffset: 400 }).addTo(map)
          .bindTooltip('Transito → ' + to, { className: 'ext-label transit', direction: 'top', offset: [0, -8], permanent: o.layers.names !== false }).bindPopup(`<b>Transito verso ${DB.esc(to)}</b>${t.description ? '<br>' + DB.esc(DB.t(t.description)) : ''}${t.conditions ? '<br><span class="src">' + DB.esc(DB.t(t.conditions)) + '</span>' : ''}`);
      }
      // BTR stops
      const btrN = o.layers.btr ? MapUtils.addBtrStops(map, m.ids, o.layers.names !== false) : 0;
      // bosses
      const bossInfo = [];
      if (o.layers.boss) for (const b of base.bosses || []) {
        const mob = DB.mobs[b.mob];
        const name = mob ? DB.t(mob.name) : DB.t(b.mob);
        if (!once('boss' + b.mob)) continue;
        const pct = Math.round((b.spawnChance || 0) * 100);
        const escorts = (b.escorts || []).map((x) => { const em = DB.mobs[x.mob]; const max = Math.max(...(x.amount || []).map((a) => a.count)); return `${max}× ${em ? DB.t(em.name) : x.mob}`; }).join(', ');
        bossInfo.push(`<li><b>${DB.esc(name)}</b> — ${pct}%<small>${(b.spawnLocations || []).map((l) => DB.esc(l.name.replace(/^Zone/, '')) + ' ' + Math.round(l.chance * 100) + '%').join(', ')}${escorts ? '<br>scorta: ' + DB.esc(escorts) : ''}</small></li>`);
        for (const l of b.spawnLocations || []) for (const p of l.positions || []) {
          L.marker(pos(p), { icon: L.divIcon({ className: 'boss-marker', html: '☠', iconSize: [20, 20] }) }).addTo(map)
            .bindPopup(`<b>${DB.esc(name)}</b><br>Probabilità di spawn: ${pct}%<br>Zona ${DB.esc(l.name.replace(/^Zone/, ''))} (${Math.round(l.chance * 100)}%)${escorts ? '<br>Scorta: ' + DB.esc(escorts) : ''}`);
        }
      }
      // loot containers
      let lootCount = 0;
      if (o.layers.loot) {
        const wanted = new Set(o.loot);
        for (const c of base.lootContainers || []) {
          const type = DB.containerTypes[c.lootContainer];
          const name = type ? DB.t(type.name) : '?';
          if (!wanted.has(name) || !c.position) continue;
          lootCount++;
          L.circleMarker(pos(c.position), { radius: 4, color: '#1a1508', weight: 1, fillColor: lootColor(name), fillOpacity: 0.95 }).addTo(map).bindTooltip(name);
        }
      }
      // hazards
      if (o.layers.hazard) for (const h of base.hazards || []) {
        if (h.outline && h.outline.length > 2) L.polygon(h.outline.map(pos), { color: '#d06a5a', weight: 1, fillOpacity: 0.25 }).addTo(map).bindTooltip(h.hazardType === 'minefield' ? 'Campo minato' : (h.hazardType || 'Pericolo'));
        else if (h.position) L.circleMarker(pos(h.position), { radius: 6, color: '#d06a5a' }).addTo(map).bindTooltip(h.hazardType || 'Pericolo');
      }
      // locked doors
      if (o.layers.locks) for (const lk of base.locks || []) {
        if (!lk.position) continue;
        L.marker(pos(lk.position), { icon: L.divIcon({ className: 'lock-marker', html: '🔑', iconSize: [16, 16] }) }).addTo(map)
          .bindPopup(`<b>${lk.key ? DB.esc(DB.itemName(lk.key)) : 'Porta chiusa'}</b>${lk.needsPower ? '<br>richiede corrente' : ''}${lk.key && DB.bestOffer(lk.key) ? '<br>' + DB.rub(DB.bestOffer(lk.key).price) + ' · ' + DB.esc(DB.bestOffer(lk.key).label) : ''}`);
      }
      $('mp-info').innerHTML = `
        <h3>${DB.esc(m.name)}</h3>
        <p class="src">Durata raid ${base.raidDuration || '?'} min · giocatori ${DB.esc(base.players || '?')}${o.layers.loot ? ' · ' + lootCount + ' contenitori mostrati' : ''}</p>
        ${btrN ? `<p class="src">${btrN} fermate del BTR su questa mappa.</p>` : ''}
        ${bossInfo.length ? `<h3>Boss</h3><ol>${bossInfo.join('')}</ol>` : ''}
        ${info.length ? `<h3>Estrazioni PMC</h3><ol>${info.join('')}</ol>` : ''}
        <p class="hint">Clicca un simbolo sulla mappa per i dettagli. Le probabilità dei boss vengono da tarkov.dev e possono cambiare con gli eventi.</p>`;
    }
  }
  function lootColor(name) {
    if (/safe/i.test(name)) return '#e0c36a';
    if (/pc block/i.test(name)) return '#8fc1df';
    if (/weapon|grenade|ammo/i.test(name)) return '#d06a5a';
    if (/med/i.test(name)) return '#7fbf6a';
    if (/tool|technical/i.test(name)) return '#c98f4b';
    if (/cache|barrel/i.test(name)) return '#d3a0e0';
    return '#cfcfcf';
  }
  function onShow() { if (lmap) setTimeout(() => lmap.invalidateSize(), 50); }

  window.MapsModule = { render, onShow };
})();
