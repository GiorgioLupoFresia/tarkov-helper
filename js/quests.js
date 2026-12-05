/* Module 3: quest planner.
 * Select quests -> shopping list of items/keys -> objectives on the map with a suggested route. */
(function () {
  'use strict';
  const SEL_KEY = 'th-quests';
  const state = {
    expanded: new Set(),    // quests whose objectives are shown
    selected: new Set(JSON.parse(localStorage.getItem(SEL_KEY) || '[]')),
    view: 'items',          // 'items' or a map meta key
    start: null,            // {x, z} chosen start
    end: '',                // extract name
    lmap: null,
  };
  const save = () => localStorage.setItem(SEL_KEY, JSON.stringify([...state.selected]));

  // ---------- map metadata ----------
  /** map meta (from tarkov.dev site) for an API map id, merging variants (night factory, GZ 21+...) */
  function metaForMapId(mapId) {
    const m = DB.mapById[mapId];
    if (!m) return null;
    for (const g of DB.mapMeta) {
      const main = (g.maps || []).find((x) => x.projection === 'interactive');
      if (!main) continue;
      if (g.normalizedName === m.normalizedName || (main.altMaps || []).includes(m.normalizedName)) return main;
    }
    return null;
  }
  function mapIdsForMeta(meta) {
    return DB.maps.filter((m) => metaForMapId(m.id) === meta).map((m) => m.id);
  }

  // ---------- quest analysis ----------
  function objText(o) { return DB.t(o.description); }

  function shoppingList(tasks) {
    const need = new Map();   // key -> {id, count, fir, tasks:Set, kind}
    const alts = [];          // "any of" requirements
    const questItems = [];
    const keys = new Map();
    const add = (id, count, fir, task, kind) => {
      const k = id + (fir ? '|fir' : '') + '|' + kind;
      if (!need.has(k)) need.set(k, { id, count: 0, fir, tasks: new Set(), kind });
      const n = need.get(k); n.count += count; n.tasks.add(task.id);
    };
    for (const t of tasks) {
      const giveSets = new Set(t.objectives.filter((o) => o.type === 'giveItem').map((o) => (o.items || []).join(',')));
      for (const o of t.objectives) {
        if (DB.objDone(o)) continue;  // sub-task already done
        const items = o.items || [];
        if (o.type === 'giveItem' || o.type === 'plantItem' || (o.type === 'findItem' && !giveSets.has(items.join(',')))) {
          const kind = o.type === 'plantItem' ? 'piazza' : o.type === 'findItem' ? 'trova' : 'consegna';
          if (items.length === 1) add(items[0], DB.objRemaining(o), !!o.foundInRaid, t, kind);
          else if (items.length > 1) alts.push({ task: t, o, items, kind });
        } else if (o.type === 'mark' && o.markerItem) add(o.markerItem, o.count || 1, false, t, 'segna');
        else if (o.type === 'buildWeapon' && o.item) add(o.item, 1, false, t, 'build');
        else if ((o.type === 'findQuestItem' || o.type === 'giveQuestItem') && o.questItem && o.type === 'findQuestItem') {
          questItems.push({ id: o.questItem, task: t, o });
        }
        for (const alt of o.requiredKeys || []) {
          const ids = Array.isArray(alt) ? alt : [alt];
          const k = ids.join(',');
          if (!keys.has(k)) keys.set(k, { ids, tasks: new Set() });
          keys.get(k).tasks.add(t.id);
        }
      }
      for (const nk of t.neededKeys || []) {
        const k = (nk.keys || []).join(',');
        if (!k) continue;
        if (!keys.has(k)) keys.set(k, { ids: nk.keys, tasks: new Set() });
        keys.get(k).tasks.add(t.id);
      }
    }
    const keyIds = new Set([...keys.values()].flatMap((k) => k.ids));
    const list = [...need.values()].filter((n) => !(n.kind === 'trova' && keyIds.has(n.id)));
    return { need: list, alts, questItems, keys: [...keys.values()] };
  }

  /** objective points for one map (meta), deduplicated */
  function mapPoints(tasks, meta) {
    const ids = new Set(mapIdsForMeta(meta));
    const pts = [];
    const noPos = [];
    const seen = new Set();
    for (const t of tasks) {
      for (const o of t.objectives) {
        if (DB.objDone(o)) continue;  // sub-task already done: not on the map
        const onMap = (o.maps || []).some((m) => ids.has(m)) ||
          (o.zones || []).some((z) => ids.has(z.map)) ||
          (o.possibleLocations || []).some((l) => ids.has(l.map));
        if (!onMap) continue;
        let found = false;
        const push = (pos, outline) => {
          const key = t.id + '|' + o.id + '|' + Math.round(pos.x) + ',' + Math.round(pos.z);
          if (seen.has(key)) { found = true; return; }
          seen.add(key); found = true;
          pts.push({ task: t, o, pos, outline });
        };
        for (const z of o.zones || []) if (ids.has(z.map) && z.position) push(z.position, z.outline);
        for (const l of o.possibleLocations || []) {
          if (!ids.has(l.map) || !(l.positions || []).length) continue;
          const c = l.positions.reduce((a, p) => ({ x: a.x + p.x / l.positions.length, y: a.y + p.y / l.positions.length, z: a.z + p.z / l.positions.length }), { x: 0, y: 0, z: 0 });
          push(c, null);
        }
        if (o.type === 'extract' && o.exitName) {
          for (const mid of ids) {
            const ex = (DB.mapById[mid].extracts || []).find((e) => e.name === o.exitName);
            if (ex && ex.position) { push(ex.position, null); break; }
          }
        }
        if (!found) noPos.push({ task: t, o });
      }
    }
    return { pts, noPos };
  }

  // ---------- routing ----------
  const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z) + Math.abs((a.y || 0) - (b.y || 0)) * 2;
  function route(points, start, end) {
    if (!points.length) return [];
    const rest = points.slice();
    const order = [];
    let cur = start;
    if (!cur) {
      // no start: begin from the point farthest from the centroid (an edge of the cluster)
      const c = rest.reduce((a, p) => ({ x: a.x + p.pos.x / rest.length, y: 0, z: a.z + p.pos.z / rest.length }), { x: 0, y: 0, z: 0 });
      rest.sort((a, b) => dist(b.pos, c) - dist(a.pos, c));
      cur = rest[0].pos;
    }
    while (rest.length) {
      let bi = 0;
      for (let i = 1; i < rest.length; i++) if (dist(cur, rest[i].pos) < dist(cur, rest[bi].pos)) bi = i;
      const p = rest.splice(bi, 1)[0];
      order.push(p); cur = p.pos;
    }
    // 2-opt improvement with fixed start/end
    const nodes = [start, ...order.map((p) => p.pos), end].map((x) => x || null);
    const d = (i, j) => (!nodes[i] || !nodes[j] ? 0 : dist(nodes[i], nodes[j]));
    let improved = true, guard = 0;
    const idx = order.map((_, i) => i + 1);
    const seq = [0, ...idx, nodes.length - 1];
    while (improved && guard++ < 200) {
      improved = false;
      for (let i = 1; i < seq.length - 2; i++) {
        for (let k = i + 1; k < seq.length - 1; k++) {
          const before = d(seq[i - 1], seq[i]) + d(seq[k], seq[k + 1]);
          const after = d(seq[i - 1], seq[k]) + d(seq[i], seq[k + 1]);
          if (after + 0.01 < before) {
            const rev = seq.slice(i, k + 1).reverse();
            seq.splice(i, rev.length, ...rev);
            improved = true;
          }
        }
      }
    }
    return seq.slice(1, -1).map((n) => order[n - 1]);
  }

  // ---------- leaflet map ----------
  function applyRotation(latLng, rotation) {
    if (!latLng.lng && !latLng.lat) return L.latLng(0, 0);
    if (!rotation) return latLng;
    const a = (rotation * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
    const x = latLng.lng, y = latLng.lat;
    return L.latLng(x * sin + y * cos, x * cos - y * sin);
  }
  function makeCRS(meta) {
    const t = meta.transform || [1, 0, 1, 0];
    return L.extend({}, L.CRS.Simple, {
      transformation: new L.Transformation(t[0], t[1], t[2] * -1, t[3]),
      projection: L.extend({}, L.Projection.LonLat, {
        project: (ll) => L.Projection.LonLat.project(applyRotation(ll, meta.coordinateRotation)),
        unproject: (pt) => applyRotation(L.Projection.LonLat.unproject(pt), -meta.coordinateRotation),
      }),
    });
  }
  const pos = (p) => [p.z, p.x];
  const bounds = (b) => L.latLngBounds([b[0][1], b[0][0]], [b[1][1], b[1][0]]);

  async function addBaseLayer(map, meta) {
    if (meta.tilePath) {
      L.tileLayer(meta.tilePath, {
        tileSize: meta.tileSize || 256, minNativeZoom: meta.minZoom, maxNativeZoom: meta.maxZoom, minZoom: 0, maxZoom: meta.maxZoom + 1,
        bounds: bounds(meta.bounds), noWrap: true,
      }).addTo(map);
      return;
    }
    if (meta.svgPath) {
      const txt = await (await fetch(meta.svgPath)).text();
      const doc = new DOMParser().parseFromString(txt, 'image/svg+xml');
      const svg = doc.documentElement;
      for (const l of meta.layers || []) {
        if (!l.svgLayer) continue;
        const g = svg.querySelector('#' + CSS.escape(l.svgLayer));
        if (g) g.style.display = 'none';
      }
      L.svgOverlay(svg, bounds(meta.svgBounds || meta.bounds)).addTo(map);
    }
  }

  // ---------- UI ----------
  function render(root) {
    const traders = [...new Set(DB.tasks.map((t) => t.trader))].map((id) => DB.traders[id]).filter(Boolean);
    const mapsWithTasks = [...new Set(DB.tasks.flatMap((t) => t.objectives.flatMap((o) => o.maps || [])))]
      .map((id) => DB.mapById[id]).filter(Boolean);
    root.innerHTML = `
      <div class="quest-layout">
        <aside class="panel">
          <h2>Quest <span id="q-count" class="src"></span></h2>
          <div class="filters">
            <label class="wide">Cerca<input id="q-search" placeholder="Nome quest…"></label>
            <label>Trader<select id="q-trader"><option value="">Tutti</option>${traders.map((t) => `<option value="${t.id}">${DB.esc(DB.traderName(t.id))}</option>`).join('')}</select></label>
            <label>Mappa<select id="q-mapf"><option value="">Tutte</option>${mapsWithTasks.map((m) => `<option value="${m.id}">${DB.esc(DB.mapName(m.id))}</option>`).join('')}</select></label>
            <label>Stato<select id="q-status">
              <option value="available">Disponibili ora (posso farle)</option>
              <option value="todo">Da fare (non completate)</option>
              <option value="locked">Bloccate</option>
              <option value="done">Completate</option>
              <option value="">Tutte</option></select></label>
            <label>Loyalty level<select id="q-ll"><option value="">Tutti i LL</option><option value="1">LL1</option><option value="2">LL2</option><option value="3">LL3</option><option value="4">LL4</option></select></label>
            <label class="wide">Importanza<select id="q-imp">${DB.IMPORTANCE_OPTIONS}</select></label>
            <label class="check wide"><input id="q-onlysel" type="checkbox"> Mostra solo le selezionate</label>
          </div>
          <div class="subtabs"><button id="q-selall" class="small">Seleziona visibili</button><button id="q-clear" class="small">Deseleziona tutto</button></div>
          <p class="hint" style="margin:0 0 6px">✓ = segna come completata (segna anche le quest precedenti). La casella serve a pianificare: oggetti e mappa.</p>
          <div id="q-toast" class="hint"></div>
          <div id="q-list" class="quest-list"></div>
        </aside>
        <section class="panel">
          <div id="q-selbar" class="q-selbar"></div>
          <div id="q-views" class="subtabs"></div>
          <div id="q-body"></div>
        </section>
      </div>`;
    const $ = (id) => root.querySelector('#' + id);

    function visible() {
      const q = $('q-search').value.trim().toLowerCase();
      const tr = $('q-trader').value, mp = $('q-mapf').value;
      return DB.tasks.filter((t) => {
        if (q && !DB.t(t.name).toLowerCase().includes(q)) return false;
        if (tr && t.trader !== tr) return false;
        if (mp && !(t.map === mp || t.objectives.some((o) => (o.maps || []).includes(mp)))) return false;
        if (!DB.questMatches(t, $('q-ll').value, $('q-imp').value)) return false;
        const want = $('q-status').value;
        if (want) {
          const st = DB.taskStatus(t).status;
          if (want === 'todo' ? st === 'done' : st !== want) return false;
        }
        if ($('q-onlysel').checked && !state.selected.has(t.id)) return false;
        return true;
      });
    }
    function renderList() {
      const v = visible();
      const groups = new Map();
      for (const t of v) { if (!groups.has(t.trader)) groups.set(t.trader, []); groups.get(t.trader).push(t); }
      const listTop = $('q-list').scrollTop;
      $('q-list').innerHTML = [...groups.entries()].map(([tid, ts]) => {
        const tr = DB.traders[tid];
        ts.sort((a, b) => DB.questMeta(a).ll - DB.questMeta(b).ll || DB.t(a.name).localeCompare(DB.t(b.name), 'en', { sensitivity: 'base', numeric: true }));
        let lastLL = 0;
        return `<div class="trader-group"><h4>${tr ? `<img src="${tr.imageLink}" alt="">` : ''}${DB.esc(DB.traderName(tid))} <span>(${ts.length})</span></h4>
          ${ts.map((t) => {
            const m = DB.questMeta(t);
            const head = m.ll !== lastLL ? `<div class="ll-head">LL${m.ll} <span>${ts.filter((x) => DB.questMeta(x).ll === m.ll).length}</span></div>` : '';
            lastLL = m.ll;
            const maps = [...new Set(t.objectives.flatMap((o) => o.maps || []))].map((m) => DB.mapName(m));
            const st = DB.taskStatus(t);
            const os = DB.objSummary(t);
            const open = state.expanded.has(t.id);
            const objs = open && st.status !== 'done' ? `<div class="q-objs">${t.objectives.map((o) => {
              const tot = DB.objTotal(o), pr = DB.objProgress(o), done = pr >= tot;
              return `<div class="q-obj ${done ? 'done' : ''}">
                <label><input type="checkbox" data-obj="${o.id}" data-tot="${tot}" data-task="${t.id}" ${done ? 'checked' : ''}>
                <span>${DB.esc(objText(o))}${o.optional ? ' <i>(facoltativo)</i>' : ''}</span></label>
                ${tot > 1 ? `<span class="q-objn"><input type="number" min="0" max="${tot}" value="${pr}" data-objn="${o.id}" data-tot="${tot}" data-task="${t.id}"> / ${tot}</span>` : ''}
              </div>`;
            }).join('')}</div>` : '';
            return head + `<div class="quest ${st.status}" title="${DB.esc(t.objectives.map(objText).join('\n'))}">
              <label class="q-main">
                <input type="checkbox" data-q="${t.id}" ${state.selected.has(t.id) ? 'checked' : ''} ${st.status === 'done' ? 'disabled' : ''}>
                <span class="q-name">${DB.esc(DB.t(t.name))}
                <div class="q-meta">Liv. ${t.minPlayerLevel || 1}${m.llExplicit ? ` · richiede LL${m.ll}` : ''}${maps.length ? ' · ' + DB.esc([...new Set(maps)].join(', ')) : ''}</div>
                ${m.tags.length ? `<div class="q-badges">${DB.questBadges(t)}</div>` : ''}
                ${st.status !== 'done' && os.total ? `<a class="q-objs-toggle ${os.done ? 'some' : ''}" data-objs="${t.id}">${open ? '▾' : '▸'} obiettivi ${os.done}/${os.total}</a>` : ''}
                ${st.status === 'locked' ? `<div class="q-why">🔒 ${DB.esc(st.why.join(' · '))}${st.special ? ` <a class="q-unlock" data-unlock="${t.id}" title="Hai già soddisfatto in gioco questo requisito">ce l'ho</a>` : ''}${st.notInGame ? ` <a class="q-unlock" data-notingame="${t.id}" data-v="0" title="Togli la correzione manuale">c'è di nuovo</a>` : ''}</div>` : ''}
                ${st.status === 'available' ? `<a class="q-nig" data-notingame="${t.id}" data-v="1" title="Il gioco non te la offre ancora: bloccala finché non compare">non c'è in gioco?</a>` : ''}</span>
              </label>
              <button class="q-done" data-done="${t.id}" title="${st.status === 'done' ? 'Segna come NON completata' : 'Segna come completata'}">${st.status === 'done' ? '✓ Fatta' : '✓ Fatta?'}</button>
              <a href="${t.wikiLink}" target="_blank" rel="noopener" title="Apri sulla wiki">wiki</a>
            </div>${objs}`;
          }).join('')}</div>`;
      }).join('') || '<div class="empty">Nessuna quest con questi filtri.</div>';
      $('q-count').textContent = `${state.selected.size} selezionate`;
      $('q-list').scrollTop = listTop;
    }
    // filters are remembered between visits (default: only the quests I can do now)
    const FILTERS_KEY = 'th-quest-filters';
    const savedF = JSON.parse(localStorage.getItem(FILTERS_KEY) || '{}');
    const KEEP = ['q-trader', 'q-mapf', 'q-ll', 'q-imp', 'q-status'];
    for (const id of KEEP) if (savedF[id] != null && [...$(id).options].some((o) => o.value === savedF[id])) $(id).value = savedF[id];
    const saveFilters = () => localStorage.setItem(FILTERS_KEY, JSON.stringify(Object.fromEntries(KEEP.map((id) => [id, $(id).value]))));
    ['q-search', 'q-trader', 'q-mapf', 'q-ll', 'q-imp', 'q-status', 'q-onlysel'].forEach((id) => {
      $(id).oninput = renderList;
      $(id).onchange = () => { saveFilters(); renderList(); };
    });
    $('q-list').addEventListener('change', (ev) => {
      if (ev.target.closest('.q-objs')) return;
      const cb = ev.target.closest('[data-q]');
      if (!cb) return;
      if (cb.checked) state.selected.add(cb.dataset.q); else state.selected.delete(cb.dataset.q);
      // a selected (accepted) quest can unlock quests that require it to be active
      save(); renderList(); renderRight();
    });
    function afterObjective(taskId) {
      const t = DB.taskById[taskId];
      const os = DB.objSummary(t);
      $('q-toast').innerHTML = os.done >= os.total
        ? `Tutti gli obiettivi di «${DB.esc(DB.t(t.name))}» sono fatti. <button class="q-chip-done" data-done-r="${t.id}">✓ Segna la quest completata</button>`
        : `«${DB.esc(DB.t(t.name))}»: ${os.done}/${os.total} obiettivi fatti.`;
      renderList(); renderRight();
    }
    $('q-list').addEventListener('change', (ev) => {
      const cb = ev.target.closest('[data-obj]');
      if (cb) { DB.setObjProgress(cb.dataset.obj, cb.checked ? +cb.dataset.tot : 0); afterObjective(cb.dataset.task); return; }
      const n = ev.target.closest('[data-objn]');
      if (n) { DB.setObjProgress(n.dataset.objn, Math.max(0, Math.min(+n.dataset.tot, Math.round(+n.value || 0)))); afterObjective(n.dataset.task); }
    });
    $('q-list').addEventListener('click', (ev) => {
      const tg = ev.target.closest('[data-objs]');
      if (tg) {
        ev.preventDefault();
        if (state.expanded.has(tg.dataset.objs)) state.expanded.delete(tg.dataset.objs); else state.expanded.add(tg.dataset.objs);
        renderList();
        return;
      }
      if (ev.target.closest('.q-objs')) return;
      const nig = ev.target.closest('[data-notingame]');
      if (nig) {
        ev.preventDefault();
        const yes = nig.dataset.v === '1';
        DB.setNotInGame(nig.dataset.notingame, yes);
        $('q-toast').textContent = yes
          ? `«${DB.taskName(nig.dataset.notingame)}» bloccata: quando compare in gioco usa «c'è di nuovo» (filtro Stato: tutte/bloccate).`
          : `«${DB.taskName(nig.dataset.notingame)}» di nuovo calcolata normalmente.`;
        renderList(); renderRight();
        return;
      }
      const u = ev.target.closest('[data-unlock]');
      if (u) {
        ev.preventDefault();
        DB.setUnlocked(u.dataset.unlock, true);
        $('q-toast').textContent = `Requisito segnato come soddisfatto: ${DB.taskName(u.dataset.unlock)}`;
        renderList();
        return;
      }
      const b = ev.target.closest('[data-done]');
      if (!b) return;
      toggleDone(b.dataset.done);
    });
    /** mark a quest done (or undo) from anywhere in this tab */
    function toggleDone(id) {
      const nowDone = !DB.isDone(id);
      const changed = DB.setDone(id, nowDone);
      if (nowDone) for (const c of changed) state.selected.delete(c);
      save();
      const msg = nowDone
        ? `✓ Completata: ${DB.taskName(id)}` + (changed.length > 1 ? ` (+ ${changed.length - 1} quest precedenti)` : '') + ' — le quest sbloccate ora compaiono nella lista.'
        : `Rimessa da fare: ${DB.taskName(id)}`;
      $('q-toast').textContent = msg;
      renderList(); renderRight();
      const sb = $('q-selbar-msg');
      if (sb) sb.textContent = msg;
    }
    // done buttons in the right panel (selected bar, route list, map popups)
    root.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-done-r]');
      if (b) { ev.preventDefault(); toggleDone(b.dataset.doneR); return; }
      const x = ev.target.closest('[data-unsel]');
      if (x) { state.selected.delete(x.dataset.unsel); save(); renderList(); renderRight(); }
    });
    $('q-selall').onclick = () => { for (const t of visible()) if (!DB.isDone(t.id)) state.selected.add(t.id); save(); renderList(); renderRight(); };
    $('q-clear').onclick = () => { state.selected.clear(); save(); renderList(); renderRight(); };
    $('q-views').addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-view]');
      if (!b) return;
      state.view = b.dataset.view; state.start = null; state.end = '';
      renderRight();
    });

    function selectedTasks() { return [...state.selected].filter((id) => !DB.isDone(id) && !DB.hidden.has(id)).map((id) => DB.taskById[id]).filter(Boolean); }

    function renderRight() {
      const tasks = selectedTasks();
      $('q-selbar').innerHTML = tasks.length ? `<span class="src">Quest selezionate:</span> ${tasks.map((t) => `<span class="q-chip">${DB.esc(DB.t(t.name))}
          <button class="q-chip-done" data-done-r="${t.id}" title="Segna come completata">✓ Fatta</button><a data-unsel="${t.id}" title="Togli dalla selezione">×</a></span>`).join('')}
          <span id="q-selbar-msg" class="pq-toast"></span>` : '';
      // map tabs with objective counts
      const metas = [];
      for (const g of DB.mapMeta) {
        const main = (g.maps || []).find((x) => x.projection === 'interactive');
        if (!main || (!main.tilePath && !main.svgPath)) continue;
        const n = tasks.length ? mapPoints(tasks, main).pts.length : 0;
        metas.push({ main, n, name: DB.mapName(mapIdsForMeta(main)[0]) || g.normalizedName });
      }
      if (state.view !== 'items' && !metas.some((m) => m.main.key === state.view)) state.view = 'items';
      $('q-views').innerHTML = `<button data-view="items" class="${state.view === 'items' ? 'active' : ''}">Oggetti necessari</button>` +
        metas.filter((m) => m.n > 0 || m.main.key === state.view).map((m) => `<button data-view="${m.main.key}" class="${state.view === m.main.key ? 'active' : ''}">${DB.esc(m.name)}<span class="cnt">${m.n}</span></button>`).join('') +
        `<select id="q-othermap" class="small" style="width:auto;margin:0"><option value="">Altre mappe…</option>${metas.filter((m) => !m.n).map((m) => `<option value="${m.main.key}">${DB.esc(m.name)}</option>`).join('')}</select>`;
      $('q-othermap').onchange = (e) => { if (e.target.value) { state.view = e.target.value; renderRight(); } };
      if (state.lmap) { state.lmap.remove(); state.lmap = null; }
      // without selected quests the item list is empty, but a map still shows exits, transits and BTR stops
      if (!tasks.length && state.view === 'items') { $('q-body').innerHTML = '<div class="empty">Seleziona una o più quest dalla lista a sinistra, oppure apri una mappa da «Altre mappe…».</div>'; return; }
      if (state.view === 'items') renderItems(tasks);
      else renderMap(tasks, metas.find((m) => m.main.key === state.view));
    }

    function renderItems(tasks) {
      const { need, alts, questItems, keys } = shoppingList(tasks);
      const kindLbl = { consegna: 'Consegna', piazza: 'Da piazzare', trova: 'Da trovare', segna: 'Marker', build: 'Arma da modificare' };
      let buyTotal = 0;
      need.sort((a, b) => (b.fir - a.fir) || DB.itemName(a.id).localeCompare(DB.itemName(b.id)));
      const rows = need.map((n) => {
        const o = DB.bestOffer(n.id);
        const tot = o ? o.price * n.count : null;
        if (o && !n.fir) buyTotal += tot;
        return `<tr><td class="itm"><img src="${DB.icon(n.id)}" alt="" loading="lazy">${DB.esc(DB.itemName(n.id))}</td>
          <td class="num"><b>${n.count}</b></td>
          <td>${n.fir ? '<span class="need-fir">FIR</span>' : ''}</td>
          <td class="src">${kindLbl[n.kind]}</td>
          <td class="num">${o ? DB.rub(o.price) : '—'}</td>
          <td class="num">${n.fir ? '<span class="src">trova in raid</span>' : tot != null ? DB.rub(tot) : '—'}</td>
          <td class="src">${DB.esc([...n.tasks].map(DB.taskName).join(', '))}</td></tr>`;
      }).join('');
      const keyRows = keys.map((k) => {
        const o = DB.bestOffer(k.ids[0]);
        return `<tr><td class="itm"><img src="${DB.icon(k.ids[0])}" alt="" loading="lazy">${DB.esc(k.ids.map(DB.itemName).join(' oppure '))}</td>
          <td class="num">${o ? DB.rub(o.price) : '—'}</td><td class="src">${o ? DB.esc(o.label) : ''}</td>
          <td class="src">${DB.esc([...k.tasks].map(DB.taskName).join(', '))}</td></tr>`;
      }).join('');
      $('q-body').innerHTML = `
        <div class="stats-row">
          <div class="stat"><span>Quest selezionate</span><b>${tasks.length}</b></div>
          <div class="stat"><span>Oggetti diversi</span><b>${need.length}</b></div>
          <div class="stat"><span>Da trovare in raid (FIR)</span><b>${need.filter((n) => n.fir).reduce((a, n) => a + n.count, 0)}</b></div>
          <div class="stat"><span>Costo oggetti acquistabili</span><b>${DB.rub(buyTotal)}</b><small>esclusi FIR e chiavi</small></div>
        </div>
        ${need.length ? `<table class="tbl"><thead><tr><th>Oggetto</th><th>Qtà</th><th></th><th>Tipo</th><th>Prezzo</th><th>Totale</th><th>Quest</th></tr></thead><tbody>${rows}</tbody></table>` : '<p class="hint">Nessun oggetto da consegnare.</p>'}
        ${alts.length ? `<h3>Uno qualsiasi tra più oggetti</h3><table class="tbl"><tbody>${alts.map((a) => `<tr><td><b>${a.o.count}×</b> ${a.o.foundInRaid ? '<span class="need-fir">FIR</span> ' : ''}${DB.esc(objText(a.o))}<div class="src">${a.items.length} oggetti validi, es. ${DB.esc(a.items.slice(0, 4).map(DB.itemShort).join(', '))}…</div></td><td class="src">${DB.esc(DB.t(a.task.name))}</td></tr>`).join('')}</tbody></table>` : ''}
        ${keys.length ? `<h3>Chiavi necessarie</h3><table class="tbl"><thead><tr><th>Chiave</th><th>Prezzo</th><th>Dove</th><th>Quest</th></tr></thead><tbody>${keyRows}</tbody></table>` : ''}
        ${questItems.length ? `<h3>Oggetti quest da raccogliere in raid</h3><table class="tbl"><tbody>${questItems.map((q) => `<tr><td class="itm"><img src="${DB.icon(q.id)}" alt="">${DB.esc(DB.itemName(q.id))}</td><td class="src">${DB.esc(objText(q.o))}</td><td class="src">${DB.esc(DB.t(q.task.name))}</td></tr>`).join('')}</tbody></table>` : ''}`;
    }

    async function renderMap(tasks, m) {
      const meta = m.main;
      const ids = mapIdsForMeta(meta);
      const { pts, noPos } = mapPoints(tasks, meta);
      const extracts = [];
      const seenEx = new Set();
      for (const id of ids) for (const e of DB.mapById[id].extracts || []) {
        if (seenEx.has(e.name) || !e.position) continue;
        seenEx.add(e.name); extracts.push(e);
      }
      const pmcEx = extracts.filter((e) => e.faction !== 'scav');
      $('q-body').innerHTML = `
        <div class="map-wrap">
          <div id="q-map"></div>
          <div class="map-ctrl">
            <label>Partenza: <b id="q-start-lbl">${state.start ? 'punto sulla mappa' : 'non impostata'}</b><br>
              <span class="src">Clicca sulla mappa dove sei spawnato per impostarla.</span>
              ${state.start ? ' <a id="q-start-clear" class="ban">rimuovi</a>' : ''}</label>
            <div class="q-exit-opts">
              <label class="check"><input type="checkbox" id="q-show-names" ${state.exitNames !== false ? 'checked' : ''}> Nomi delle uscite</label>
              <label class="check"><input type="checkbox" id="q-show-scav" ${state.exitScav ? 'checked' : ''}> Uscite Scav</label>
              <label class="check"><input type="checkbox" id="q-show-transit" ${state.exitTransit !== false ? 'checked' : ''}> Transiti</label>
              <label class="check"><input type="checkbox" id="q-show-btr" ${state.exitBtr !== false ? 'checked' : ''}> Fermate BTR</label>
            </div>
            <label>Estrazione finale
              <select id="q-end"><option value="">Nessuna</option>${pmcEx.map((e) => `<option value="${DB.esc(e.name)}" ${state.end === e.name ? 'selected' : ''}>${DB.esc(DB.t(e.name))}</option>`).join('')}</select></label>
            <div class="route-list" id="q-route"></div>
          </div>
        </div>`;
      const endEx = pmcEx.find((e) => e.name === state.end);
      const order = route(pts, state.start, endEx ? endEx.position : null);

      const map = L.map('q-map', { crs: makeCRS(meta), attributionControl: false, zoomSnap: 0.25, minZoom: 0, maxZoom: meta.maxZoom + 1 });
      state.lmap = map;
      if (state.vp && state.vp.key === meta.key) map.setView(state.vp.center, state.vp.zoom);
      else {
        const all = [...extracts.map((e) => pos(e.position)), ...pts.map((p) => pos(p.pos))];
        if (all.length > 1) map.fitBounds(L.latLngBounds(all), { padding: [20, 20] });
        else map.fitBounds(bounds(meta.bounds));
      }
      map.on('moveend', () => { state.vp = { key: meta.key, center: map.getCenter(), zoom: map.getZoom() }; });
      // Leaflet stops clicks inside popups from bubbling: wire the "done" button when a popup opens
      map.on('popupopen', (e) => {
        const btn = e.popup.getElement() && e.popup.getElement().querySelector('[data-done-r]');
        if (btn) btn.onclick = (ev) => { ev.preventDefault(); ev.stopPropagation(); map.closePopup(); toggleDone(btn.dataset.doneR); };
      });
      try { await addBaseLayer(map, meta); } catch (e) { console.warn('map layer', e); }
      if (state.lmap !== map) return;

      // exits: PMC / shared always, Scav on request; names shown permanently unless turned off
      for (const e of extracts) {
        const scav = e.faction === 'scav';
        if (scav && !state.exitScav) continue;
        const who = scav ? 'solo Scav' : e.faction === 'shared' ? 'PMC e Scav' : 'PMC';
        const pay = e.transferItem ? (e.transferItem.item === DB.ROUBLES ? DB.rub(e.transferItem.count) : (e.transferItem.count || 1) + '× ' + DB.itemName(e.transferItem.item)) : '';
        const icon = L.divIcon({ className: 'ext-marker exit' + (scav ? ' scav' : e.faction === 'shared' ? ' shared' : ''), html: '⇥', iconSize: [18, 18] });
        L.marker(pos(e.position), { icon, title: DB.t(e.name), zIndexOffset: 500 }).addTo(map)
          .bindTooltip(DB.t(e.name) + (pay ? ' · ' + pay : ''), { className: 'ext-label' + (e.name === state.end ? ' end' : ''), direction: 'top', offset: [0, -8], permanent: state.exitNames !== false || e.name === state.end })
          .bindPopup(`<b>Uscita: ${DB.esc(DB.t(e.name))}</b><br>${who}${pay ? '<br>Si paga: ' + DB.esc(pay) : ''}`);
      }
      if (state.exitBtr !== false) addBtrStops(map, ids, state.exitNames !== false);
      if (state.exitTransit !== false) {
        const seenT = new Set();
        for (const id of ids) for (const tr of DB.mapById[id].transits || []) {
          if (!tr.position || seenT.has(tr.id)) continue;
          seenT.add(tr.id);
          const to = DB.mapName(tr.map);
          L.marker(pos(tr.position), { icon: L.divIcon({ className: 'ext-marker transit', html: '↪', iconSize: [18, 18] }), zIndexOffset: 400 }).addTo(map)
            .bindTooltip('Transito → ' + to, { className: 'ext-label transit', direction: 'top', offset: [0, -8], permanent: state.exitNames !== false })
            .bindPopup(`<b>Transito verso ${DB.esc(to)}</b>`);
        }
      }
      const line = [];
      if (state.start) {
        line.push(pos(state.start));
        L.circleMarker(pos(state.start), { radius: 8, color: '#fff', fillColor: '#7fbf6a', fillOpacity: 1 }).addTo(map).bindTooltip('Partenza');
      }
      order.forEach((p, i) => {
        if (p.outline && p.outline.length > 2) L.polygon(p.outline.map(pos), { color: '#c9a54b', weight: 1, fillOpacity: 0.15 }).addTo(map);
        const icon = L.divIcon({ className: 'num-marker', html: String(i + 1), iconSize: [26, 26] });
        L.marker(pos(p.pos), { icon }).addTo(map)
          .bindPopup(`<b>${i + 1}. ${DB.esc(DB.t(p.task.name))}</b><br>${DB.esc(objText(p.o))}<br><span class="src">${DB.esc(DB.traderName(p.task.trader))}</span><br><button class="q-chip-done" data-done-r="${p.task.id}">✓ Quest completata</button> <a class="q-wiki" href="${p.task.wikiLink}" target="_blank" rel="noopener">wiki ↗</a>`);
        line.push(pos(p.pos));
      });
      if (endEx) line.push(pos(endEx.position));
      if (line.length > 1) L.polyline(line, { color: '#c9a54b', weight: 3, opacity: 0.8, dashArray: '6 6' }).addTo(map);

      let total = 0, prev = state.start;
      const items = order.map((p, i) => {
        const d = prev ? dist(prev, p.pos) : 0; total += d; prev = p.pos;
        return `<li><b>${DB.esc(DB.t(p.task.name))}</b> <button class="q-chip-done small" data-done-r="${p.task.id}" title="Segna la quest come completata">✓ Fatta</button> <a class="q-wiki" href="${p.task.wikiLink}" target="_blank" rel="noopener" title="Apri la quest sulla wiki">wiki ↗</a><small>${DB.esc(objText(p.o))}${d ? ` · ~${Math.round(d)} m` : ''}</small></li>`;
      }).join('');
      if (endEx && prev) total += dist(prev, endEx.position);
      $('q-route').innerHTML = `
        <h3>Percorso consigliato${order.length ? ` · ~${Math.round(total)} m` : ''}</h3>
        ${order.length ? `<ol>${items}${endEx ? `<li><b>Estrazione: ${DB.esc(DB.t(endEx.name))}</b></li>` : ''}</ol>` : '<p class="hint">Nessun obiettivo con posizione su questa mappa.</p>'}
        ${noPos.length ? `<h3>Obiettivi senza posizione</h3><ol>${noPos.map((n) => `<li>${DB.esc(objText(n.o))}<small>${DB.esc(DB.t(n.task.name))}</small></li>`).join('')}</ol>` : ''}
        <p class="hint">Distanze in linea d'aria: il percorso non considera muri, piani o recinzioni.</p>`;

      map.on('click', (ev) => {
        const ll = ev.latlng;
        state.start = { x: ll.lng, y: 0, z: ll.lat };
        renderRight();
      });
      const clr = root.querySelector('#q-start-clear');
      if (clr) clr.onclick = () => { state.start = null; renderRight(); };
      $('q-end').onchange = (e) => { state.end = e.target.value; renderRight(); };
      $('q-show-names').onchange = (e) => { state.exitNames = e.target.checked; renderRight(); };
      $('q-show-scav').onchange = (e) => { state.exitScav = e.target.checked; renderRight(); };
      $('q-show-transit').onchange = (e) => { state.exitTransit = e.target.checked; renderRight(); };
      $('q-show-btr').onchange = (e) => { state.exitBtr = e.target.checked; renderRight(); };
    }

    renderList();
    renderRight();
  }

  function onShow() { if (state.lmap) setTimeout(() => state.lmap.invalidateSize(), 50); }

  // BTR stops missing from tarkov.dev (no stop names in the game files): positions read from the
  // wiki's "Lighthouse BTR stops map" and placed on the same roads of the map. Used only while
  // tarkov.dev has no stops for that map.
  const BTR_FALLBACK = {
    lighthouse: [
      { name: 'Northern Checkpoint', x: 100, z: -927 },
      { name: 'WTP Building 2 Parking', x: -194, z: -774 },
      { name: 'WTP Building 1 Parking', x: 44, z: -565 },
      { name: 'Village Crossroads', x: -203, z: -231 },
      { name: 'Construction Site', x: 0, z: -176 },
      { name: 'UN Checkpoint', x: 2, z: 126 },
      { name: 'Road to Lighthouse', x: -29, z: 472 },
      { name: 'Southern Road', x: -271, z: 424 },
    ],
  };
  function btrStopsOf(id) {
    const m = DB.mapById[id];
    if (!m) return [];
    if ((m.btrStops || []).length) return m.btrStops;
    return (BTR_FALLBACK[m.normalizedName] || []).map((s) => Object.assign({ approx: true }, s));
  }
  /** BTR taxi stops (Woods, Streets of Tarkov, Lighthouse) as labelled markers */
  function addBtrStops(map, mapIds, showNames) {
    const seen = new Set();
    let n = 0;
    for (const id of mapIds) for (const st of btrStopsOf(id)) {
      const key = Math.round(st.x) + ',' + Math.round(st.z);
      if (seen.has(key)) continue;
      seen.add(key); n++;
      const name = DB.t(st.name);
      L.marker([st.z, st.x], { icon: L.divIcon({ className: 'ext-marker btr', html: 'BTR', iconSize: [30, 16] }), zIndexOffset: 450 }).addTo(map)
        .bindTooltip('BTR · ' + name, { className: 'ext-label btr', direction: 'top', offset: [0, -8], permanent: showNames })
        .bindPopup(`<b>Fermata BTR: ${DB.esc(name)}</b><br><span class="src">Il BTR si ferma qui: puoi pagarlo per farti portare a un'altra fermata.${st.approx ? '<br>Posizione ricavata dalla mappa della wiki (tarkov.dev non ha ancora le fermate di questa mappa).' : ''}</span>`);
    }
    return n;
  }
  window.MapUtils = { makeCRS, addBaseLayer, bounds, pos, metaForMapId, mapIdsForMeta, addBtrStops };
  window.QuestModule = { render, onShow, state, _internals: { mapPoints, route, shoppingList, metaForMapId } };
})();
