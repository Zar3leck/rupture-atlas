'use strict'
// Changes of a save, one kind per need. Each kind checks a request, then gives the changed text of the save (SaveText.rewrite: nothing
// else moves, and the result is read again). The same rules run in the container (supervisor, game stopped) and in a browser (public
// site, on a copy the visitor downloads).
//
// A kind: {label, valid(request, ref), edit(bytes, request, ref) -> {bytes, changed}, told(request, changed)}.
// ref: game data the rules need, {stacks, offered} (item-stacks.json) and {corporations} (corporations.json).
const SaveEdits = (() => {
  const inNode = typeof module !== 'undefined' && module.exports
  const Text = inNode ? require('./text.js') : SaveText, Fog = inNode ? require('./fog.js') : SaveFog, Model = inNode ? require('./model.js') : SaveModel
  const World = inNode ? require('./world.js') : SaveWorld
  const PLAYER = /^[A-Za-z0-9_|.-]{1,128}$/, NONE = '0'.repeat(32)
  const own = (o, k) => typeof k === 'string' && !!o && Object.hasOwn(o, k)
  const isPlayer = id => typeof id === 'string' && PLAYER.test(id)
  const playersOf = json => json.itemData && json.itemData.GameStateData && json.itemData.GameStateData.allCharactersBaseSaveData && json.itemData.GameStateData.allCharactersBaseSaveData.allPlayersSaveData
  const playerOf = (json, id) => { const all = playersOf(json); return all && own(all, id) ? all[id] : null }
  const at = (id, ...rest) => ['itemData', 'GameStateData', 'allCharactersBaseSaveData', 'allPlayersSaveData', id, ...rest]
  const plural = (n, word) => n + ' ' + word + (n > 1 ? 's' : '')
  // Identifier of a new item, as the game writes them: 32 hexadecimal digits.
  const newHandle = () => [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('').toUpperCase()
  const done = (bytes, changes) => (changes.length ? { bytes: Text.rewrite(bytes, changes), changed: changes.length } : { bytes, changed: 0 })

  // ---- Map discovery of the players: reveal the whole map, hide it all again, give several players everything they discovered between
  // them, or paint it by hand. Only "encodedFogOfWar" of the chosen players changes; a tile whose cells stay the same keeps its text.
  const STROKES = 600
  const validStroke = s => Array.isArray(s) && s.length === 4 && [s[0], s[1]].every(n => Number.isFinite(n) && Math.abs(n) <= 2e6)
    && Number.isFinite(s[2]) && s[2] >= 100 && s[2] <= 300000 && (s[3] === 0 || s[3] === 1)
  const tilesOf = (json, id) => {
    const p = playerOf(json, id), list = p && p.mapMenuState && p.mapMenuState.encodedFogOfWar
    if (!Fog.isTiles(list)) throw Error('A chosen player has no map discovery in this save')
    return list
  }
  const sameCells = (a, b) => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true }
  /** Circles painted on a grid, in order. stroke: [x, y, radius, 1 to reveal or 0 to hide], in centimetres of the map. */
  function paint(grid, strokes) {
    for (const [x, y, r, on] of strokes) {
      const cx = (x - Fog.X0) / Fog.CELL, cy = (y - Fog.Y0) / Fog.CELL, rc = r / Fog.CELL, v = on ? 255 : 0
      const x0 = Math.max(0, Math.floor(cx - rc)), x1 = Math.min(Fog.SIDE - 1, Math.ceil(cx + rc))
      const y0 = Math.max(0, Math.floor(cy - rc)), y1 = Math.min(Fog.SIDE - 1, Math.ceil(cy + rc))
      for (let j = y0; j <= y1; j++) for (let i = x0; i <= x1; i++) if ((i + .5 - cx) ** 2 + (j + .5 - cy) ** 2 <= rc * rc) grid[j * Fog.SIDE + i] = v
    }
    return grid
  }
  const discovery = {
    label: 'map discovery',
    // request: {mode: 'reveal' | 'hide' | 'share', players: [identifiers]}, or {mode: 'paint', players: [one identifier], strokes}.
    valid(request) {
      const { mode, players, strokes } = request || {}
      return ['reveal', 'hide', 'share', 'paint'].includes(mode) && Array.isArray(players) && players.length >= (mode === 'share' ? 2 : 1) && players.length <= 64
        && new Set(players).size === players.length && players.every(isPlayer)
        && (mode === 'paint' ? players.length === 1 && Array.isArray(strokes) && strokes.length >= 1 && strokes.length <= STROKES && strokes.every(validStroke) : strokes === undefined)
    },
    edit(bytes, request) {
      if (!discovery.valid(request)) throw Error('Invalid map discovery request')
      const json = Text.parse(bytes), { mode, players } = request
      const old = new Map(players.map(id => [id, tilesOf(json, id)]))
      const painted = mode === 'paint' ? paint(Fog.grid(old.get(players[0])), request.strokes) : null
      const wanted = Array.from({ length: Fog.TILES }, (_, n) => {
        if (mode === 'reveal') return new Uint8Array(Fog.CELLS).fill(255)
        if (mode === 'hide') return new Uint8Array(Fog.CELLS)
        if (mode === 'paint') return Fog.cellsOf(painted, n)
        const cells = new Uint8Array(Fog.CELLS)
        for (const list of old.values()) { const c = Fog.open(list[n]); for (let k = 0; k < c.length; k++) if (c[k] > cells[k]) cells[k] = c[k] }
        return cells
      })
      const packed = wanted.map(cells => Fog.close(cells)), next = new Map()
      for (const [id, list] of old) {
        const tiles = list.map((t, n) => (sameCells(Fog.open(t), wanted[n]) ? t : packed[n]))
        if (tiles.some((t, n) => t !== list[n])) next.set(id, tiles)
      }
      if (!next.size) return { bytes, changed: 0 }
      const out = Text.rewrite(bytes, [...next].map(([id, value]) => ({ path: at(id, 'mapMenuState', 'encodedFogOfWar'), value })))
      const read = Text.parse(out)
      if (![...next.keys()].every(id => tilesOf(read, id).every((t, n) => sameCells(Fog.open(t), wanted[n])))) throw Error('The changed save did not pass its check')
      return { bytes: out, changed: next.size }
    },
    told: ({ mode }, changed) => ' for ' + plural(changed, 'player') + ': '
      + ({ reveal: 'the whole map is revealed.', hide: 'the whole map is hidden again.', share: 'they now share what they discovered.', paint: 'the discovery was redrawn by hand.' })[mode],
  }

  // ---- Data points and corporation levels. A level only goes up: what the levels already reached gave (buildings, features, slots)
  // stays in the world, and only an archive takes it back. The list of the rewards already claimed is left alone, so the rewards of the
  // new levels stay to be claimed in the game, which gives them itself. The reputation counts within a level: it stays right.
  const MAX_POINTS = 999999999
  // The starting corporation ends before the five others open: it is not offered.
  const tops = ref => new Map(((ref && ref.corporations) || []).filter(c => c.id !== 'StartingCorporation').map(c => [c.id, Math.max(...c.levels.map(l => l.level))]))
  const progress = {
    label: 'world progress', MAX_POINTS,
    // request: {dataPoints: number, corporations: [{name, level}]}, one of them at least.
    valid(request, ref) {
      const { dataPoints, corporations = [] } = request || {}, top = tops(ref)
      return (dataPoints === undefined || Number.isInteger(dataPoints) && dataPoints >= 0 && dataPoints <= MAX_POINTS)
        && Array.isArray(corporations) && (dataPoints !== undefined || corporations.length > 0) && corporations.length <= top.size
        && corporations.every(c => c && Number.isInteger(c.level) && c.level >= 1 && c.level <= (top.get(c.name) || 0))
        && new Set(corporations.map(c => c.name)).size === corporations.length
    },
    edit(bytes, request, ref) {
      if (!progress.valid(request, ref)) throw Error('Invalid world progress request')
      const owner = Text.parse(bytes).itemData.CrCorporationsOwner
      if (!owner || !Number.isInteger(owner.dataPoints) || !Array.isArray(owner.corporations)) throw Error('This save has no corporation progress')
      const { dataPoints, corporations = [] } = request, changes = [], path = (...rest) => ['itemData', 'CrCorporationsOwner', ...rest]
      if (dataPoints !== undefined && dataPoints !== owner.dataPoints) changes.push({ path: path('dataPoints'), value: dataPoints })
      if (corporations.length && owner.bStartingCorporationMaxedOut !== true) throw Error('The corporations are not open yet in this world')
      for (const { name, level } of corporations) {
        const n = owner.corporations.findIndex(c => c && c.name === name), now = n < 0 ? null : owner.corporations[n].level
        if (!Number.isInteger(now)) throw Error('A chosen corporation is not in this save')
        if (level < now) throw Error('The level of a corporation cannot go down')
        if (level > now) changes.push({ path: path('corporations', n, 'level'), value: level })
      }
      return done(bytes, changes)
    },
    told: ({ dataPoints, corporations = [] }) => ': ' + [...(dataPoints === undefined ? [] : [dataPoints + ' data points']),
      ...corporations.map(c => c.name.replace('Corporation', '') + ' level ' + c.level)].join(', ') + '.',
  }

  // ---- Inventory of a player: amount of a stack, item removed, item placed in a cell. A cell of the grid points by a handle to an item
  // of the store of the player, listed as owned too: the three lists change together and every other cell stays as the game wrote it.
  // Offered items: item-stacks.json (size of the stacks read in the game files). Blueprints, keys and weapons are left out: the game ties
  // them to a progress this save would not hold.
  // cells: [{c, r, from, item, amount}]. c, r: column and row; from: the item seen there, or null for an empty cell; item: the item
  // wanted, or null to empty the cell.
  function validCells(cells, ref) {
    const stacks = (ref && ref.stacks) || {}, offered = (ref && ref.offered) || {}
    return Array.isArray(cells) && cells.length >= 1 && cells.length <= 128
      && cells.every(x => x && [x.c, x.r].every(n => Number.isInteger(n) && n >= 0 && n < 64)
        && (x.from === null || typeof x.from === 'string' && /^\w{1,100}$/.test(x.from))
        && (x.item === null ? x.from !== null : own(stacks, x.item) && (x.item === x.from || own(offered, x.item)) && Number.isInteger(x.amount) && x.amount >= 1 && x.amount <= stacks[x.item]))
      && new Set(cells.map(x => x.c + ',' + x.r)).size === cells.length
  }
  const itemId = item => String((item && item.itemData) || '').split('/').pop().split('.')[0]
  // An item the game wrote without anything of its own (no module, statistic or component): only those are replaced or removed.
  const plain = item => Object.entries(item).every(([k, v]) => ['handle', 'ownerId', 'amount', 'itemData'].includes(k)
    || Array.isArray(v) && !v.length || v && Array.isArray(v.pool) && !v.pool.length)
  const made = (handle, item, amount, offered) => ({ handle: { handle }, ownerId: { handle }, amount, componentHandles: [], componentsToAdd: [], itemStats: [], statsToGive: [],
    randomItemStats: { pool: [] }, randomAttributes: { pool: [] }, generatedGrantedEffects: [], generatedGrantedPassiveAbilities: [],
    itemData: '/Game/Chimera/' + offered[item] + item + '.' + item + '_C' })
  const inventory = {
    label: 'inventory', validCells,
    // request: {player: identifier, cells}.
    valid: (request, ref) => !!request && isPlayer(request.player) && validCells(request.cells, ref),
    edit(bytes, request, ref) {
      if (!inventory.valid(request, ref)) throw Error('Invalid inventory request')
      const { player, cells } = request, p = playerOf(Text.parse(bytes), player)
      let store = p && p.itemsStoreState && p.itemsStoreState.itemsArray, slots = p && p.inventoryState && p.inventoryState.slots, owned = p && p.inventoryState && p.inventoryState.ownedItems
      if (![store, slots, owned].every(Array.isArray)) throw Error('The chosen player has no inventory in this save')
      const used = new Set(store.map(i => i && i.handle && i.handle.handle))
      let changed = 0
      for (const { c, r, from, item, amount } of cells) {
        const n = slots.findIndex(s => s && s.column === c && s.row === r), handle = n < 0 ? null : slots[n].itemId && slots[n].itemId.handle
        if (!handle) throw Error('A chosen cell is not in this inventory')
        const now = handle === NONE ? null : store.find(i => i && i.handle && i.handle.handle === handle)
        if (now === undefined || (now && itemId(now)) !== from) throw Error('The inventory changed in the meantime')
        if (now && item === from) {
          if (now.amount !== amount) { store = store.map(i => (i === now ? { ...i, amount } : i)); changed++ }
          continue
        }
        if (now) {
          if (!plain(now)) throw Error('An item with its own modules cannot be replaced')
          store = store.filter(i => i !== now); owned = owned.filter(o => !(o && o.itemId && o.itemId.handle === handle))
        }
        let next = NONE
        if (item) {
          do next = newHandle(); while (used.has(next))
          used.add(next); store = [...store, made(next, item, amount, ref.offered)]; owned = [...owned, { itemId: { handle: next } }]
        }
        slots = slots.map((s, i) => (i === n ? { ...s, itemId: { handle: next } } : s)); changed++
      }
      if (!changed) return { bytes, changed: 0 }
      return { changed, bytes: Text.rewrite(bytes, [{ path: at(player, 'itemsStoreState', 'itemsArray'), value: store },
        { path: at(player, 'inventoryState', 'slots'), value: slots }, { path: at(player, 'inventoryState', 'ownedItems'), value: owned }]) }
    },
    told: (request, changed) => ': ' + plural(changed, 'cell') + ' of one player.',
  }

  // ---- Content of a personal storage (small, large, massive): same cells and same rules as the inventory of a player. Only the chosen
  // cells of the text of the entity are written again (see SaveModel for the form of that text).
  const placed = (x, handle, base, n) => `(SlotID=(ID=${x.slot}),Item=(ItemId=(Handle=${handle}),ItemDataBase="${base}",Count=${n})${x.rest})`
  const baseOf = (id, offered) => { const p = '/Game/Chimera/' + offered[id] + id; return `${p}.${id}_C'${p}.Default__${id}_C'` }
  const storage = {
    label: 'storage', content: Model.storageContent,
    // request: {storage: number of the entity, cells}.
    valid: (request, ref) => !!request && Number.isSafeInteger(request.storage) && request.storage > 0 && validCells(request.cells, ref),
    edit(bytes, request, ref) {
      if (!storage.valid(request, ref)) throw Error('Invalid storage request')
      const key = `(ID=${request.storage})`, json = Text.parse(bytes), entities = json.itemData.Mass && json.itemData.Mass.entities
      const entity = own(entities, key) ? entities[key] : null
      if (!Model.isStorage(entity)) throw Error('The storage changed in the meantime')
      const n = Model.storageFragment(entity)
      if (n < 0) throw Error('The storage has an unexpected structure')
      const { entries, before, after } = Model.storageSplit(entity.fragmentValues[n]), cells = entries.map(Model.storageCell)
      let changed = 0
      for (const { c, r, from, item, amount } of request.cells) {
        const i = cells.findIndex(x => x && x.c === c && x.r === r), x = cells[i]
        if (!x) throw Error('A chosen cell is not in this storage')
        if (x.id !== from) throw Error('The storage changed in the meantime')
        if (item && item === from && x.n === amount) continue
        entries[i] = !item ? `(SlotID=(ID=${x.slot})${x.rest})` : item === from ? placed(x, x.handle, x.base, amount) : placed(x, newHandle(), baseOf(item, ref.offered), amount)
        changed++
      }
      if (!changed) return { bytes, changed: 0 }
      return { changed, bytes: Text.rewrite(bytes, [{ path: ['itemData', 'Mass', 'entities', key, 'fragmentValues', n], value: before + entries.join(',') + after }]) }
    },
    told: (request, changed) => ': ' + plural(changed, 'cell') + ' of one storage.',
  }

  // ---- A player: where the character stands, its gauges, the levels of its skills.
  // Place: the transform of the character and the copy the survival data keeps; the floor it stood on is forgotten (no building under
  // it), so that the game looks for the ground again. Gauges: the good ones full, the passing ones (poison, radiation…) at zero.
  const FILLED = ['health', 'shield', 'energy', 'hydration', 'calories', 'oxygen', 'medToolCharge', 'grenadeCharge']
  const EMPTIED = ['toxicity', 'radiation', 'heat', 'drain', 'corrosion', 'infection']
  const NO_ENTITY = 4294967295, STANDING = 98
  const coordinate = (v, most) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= most
  const player = {
    label: 'player', FILLED, EMPTIED, STANDING,
    // request: {player, position: {x, y, z}, refill: true, skills: [{skill, level}]}, one of the three at least.
    valid(request) {
      const { position, refill, skills } = request || {}
      return !!request && isPlayer(request.player) && (position !== undefined || refill !== undefined || skills !== undefined)
        && (position === undefined || !!position && coordinate(position.x, 2e6) && coordinate(position.y, 2e6) && coordinate(position.z, 1e6))
        && (refill === undefined || refill === true)
        && (skills === undefined || Array.isArray(skills) && skills.length >= 1 && skills.length <= 16 && new Set(skills.map(s => s && s.skill)).size === skills.length
          && skills.every(s => s && typeof s.skill === 'string' && /^\w{1,40}$/.test(s.skill) && Number.isInteger(s.level) && s.level >= 1 && s.level <= 100))
    },
    edit(bytes, request) {
      if (!player.valid(request)) throw Error('Invalid player request')
      const { position, refill, skills } = request, id = request.player, p = playerOf(Text.parse(bytes), id), changes = []
      if (!p) throw Error('The chosen player is not in this save')
      const set = (path, now, value) => { if (now !== value) changes.push({ path: at(id, ...path), value }) }
      if (position) {
        const places = [['worldTransform', 'translation'], ['survivalData', 'transform', 'translation']].filter(path => { const t = path.reduce((v, k) => v && v[k], p); return t && ['x', 'y', 'z'].every(k => typeof t[k] === 'number') })
        if (!places.some(path => path[0] === 'worldTransform')) throw Error('The chosen player has no position in this save')
        for (const path of places) for (const k of ['x', 'y', 'z']) set([...path, k], path.reduce((v, key) => v[key], p)[k], position[k])
        // The place given is the middle of the character, about a metre above what it stands on (measured in a save of the game).
        const floor = { ...position, z: position.z - STANDING }
        if (p.floorHitLocation && ['x', 'y', 'z'].every(k => typeof p.floorHitLocation[k] === 'number')) for (const k of ['x', 'y', 'z']) set(['floorHitLocation', k], p.floorHitLocation[k], floor[k])
        if (p.floorPersistentEntityId && typeof p.floorPersistentEntityId.iD === 'number') set(['floorPersistentEntityId', 'iD'], p.floorPersistentEntityId.iD, NO_ENTITY)
      }
      if (refill) {
        const sd = p.survivalData || {}, gauge = k => (sd[k] && typeof sd[k].current === 'number' && typeof sd[k].max === 'number' ? sd[k] : null)
        for (const k of FILLED) if (gauge(k) && sd[k].current < sd[k].max) set(['survivalData', k, 'current'], sd[k].current, sd[k].max)
        for (const k of EMPTIED) if (gauge(k)) set(['survivalData', k, 'current'], sd[k].current, 0)
        if (typeof sd.bDead === 'boolean') set(['survivalData', 'bDead'], sd.bDead, false)
      }
      for (const { skill, level } of skills || []) {
        const list = p.playerProgressionState && p.playerProgressionState.skills, n = Array.isArray(list) ? list.findIndex(s => s && s.skill === skill) : -1
        if (n < 0 || !Number.isInteger(list[n].level)) throw Error('A chosen skill is not in this save')
        set(['playerProgressionState', 'skills', n, 'level'], list[n].level, level)
        // The experience of the save is the one of the level in progress: it starts again from zero.
        if (level !== list[n].level && typeof list[n].experience === 'number') set(['playerProgressionState', 'skills', n, 'experience'], list[n].experience, 0)
      }
      return done(bytes, changes)
    },
    told: ({ position, refill, skills }) => ' of one player: ' + [position ? 'moved' : '', refill ? 'gauges refilled' : '', skills ? plural(skills.length, 'skill level') : ''].filter(Boolean).join(', ') + '.',
  }

  // ---- Any plain value of the save, by its path, written as given (expert use). A value keeps its kind: a number stays a number, a text
  // a text, yes or no stays yes or no. Lists and objects are not written here.
  const kindOf = v => (v === null ? 'null' : typeof v)
  const validPath = path => Array.isArray(path) && path.length >= 1 && path.length <= 40 && path.every(k => typeof k === 'string' ? k.length <= 300 : Number.isInteger(k) && k >= 0)
  const values = {
    label: 'values',
    // request: {changes: [{path, raw}]}: raw is the value as JSON writes it (12, 0.5, true, "text").
    valid(request) {
      const list = request && request.changes
      return Array.isArray(list) && list.length >= 1 && list.length <= 200 && list.every(c => c && validPath(c.path) && typeof c.raw === 'string' && c.raw.length >= 1 && c.raw.length <= 4000)
        && new Set(list.map(c => JSON.stringify(c.path))).size === list.length
    },
    edit(bytes, request) {
      if (!values.valid(request)) throw Error('Invalid values request')
      const changes = []
      for (const { path, raw } of request.changes) {
        let now, next
        try { now = Text.raw(bytes, path) } catch { throw Error('A chosen value is not in this save') }
        try { next = JSON.parse(raw) } catch { throw Error('A value is not written as the save writes it') }
        const before = JSON.parse(now)
        if (!['number', 'string', 'boolean'].includes(kindOf(before)) || kindOf(next) !== kindOf(before) || (typeof next === 'number' && !Number.isFinite(next))) throw Error('A value must keep its kind')
        if (raw !== now) changes.push({ path, raw })
      }
      return done(bytes, changes)
    },
    told: (request, changed) => ': ' + plural(changed, 'value') + ' set by hand.',
  }

  // ---- Buildings removed, with what cannot stay without them (their supports, the rails that end on them, what would no longer reach
  // the ground), and nothing left pointing at them: support, electricity, sub-networks, requests of the drones, base cores (world.js).
  const sound = bytes => { const state = World.inspect(Text.parse(bytes)); return !Object.keys(state.missing).length && !state.unknown.length }
  const building = {
    label: 'buildings',
    // request: {entities: [numbers of the entities], dependents: false to leave in the air what stood on them}.
    valid(request) {
      const list = request && request.entities
      return Array.isArray(list) && list.length >= 1 && list.length <= 20000 && list.every(n => Number.isSafeInteger(n) && n > 0) && new Set(list).size === list.length
        && (request.dependents === undefined || typeof request.dependents === 'boolean')
    },
    /** What the request would remove, without changing anything (world.js, plan). */
    plan(bytes, request) {
      if (!building.valid(request)) throw Error('Invalid buildings request')
      return World.plan(Text.parse(bytes), request.entities, { dependents: request.dependents !== false })
    },
    /**
     * What a page shows before a removal. asked: {entities} or {circles: [[x, y, radius]]} (everything built inside), dependents.
     * Returns {entities (the chosen ones), total, kinds: {config: count}, why: {reason: count}, floating, cores}.
     */
    summary(bytes, asked) {
      const json = Text.parse(bytes)
      let entities = asked && asked.entities
      if (asked && Array.isArray(asked.circles)) {
        if (asked.circles.length > 2000 || !asked.circles.every(c => Array.isArray(c) && c.length === 3 && c.every(Number.isFinite))) throw Error('Invalid buildings request')
        entities = World.built(json).filter(b => asked.circles.some(([x, y, r]) => (b.x - x) ** 2 + (b.y - y) ** 2 <= r * r)).map(b => b.id)
        if (!entities.length) return { entities: [], total: 0, kinds: {}, why: {}, floating: 0, cores: 0 }
      }
      const request = { entities, ...(asked && asked.dependents !== undefined ? { dependents: asked.dependents } : {}) }
      if (!building.valid(request)) throw Error('Invalid buildings request')
      const p = World.plan(json, entities, { dependents: request.dependents !== false }), why = {}
      for (const v of Object.values(p.why)) why[v] = (why[v] || 0) + 1
      return { entities, total: p.ids.length, kinds: p.kinds, why, floating: p.floating, cores: p.cores }
    },
    edit(bytes, request) {
      if (!building.valid(request)) throw Error('Invalid buildings request')
      const json = Text.parse(bytes), { ids } = World.plan(json, request.entities, { dependents: request.dependents !== false })
      const { changes, removed } = World.clean(json, ids)
      const out = Text.rewrite(bytes, changes)
      if (!sound(out)) throw Error('The changed save did not pass its check')
      return { bytes: out, changed: removed.length }
    },
    told: (request, changed) => ': ' + plural(changed, 'building') + ' removed, with everything that pointed at them.',
  }
  // ---- Repair: whatever points at an entity that is not in the save is taken away. A sound save is left as it is.
  const repair = {
    label: 'repair',
    valid: request => !!request && typeof request === 'object' && !Object.keys(request).length,
    inspect: bytes => World.inspect(Text.parse(bytes)),
    edit(bytes, request) {
      if (!repair.valid(request)) throw Error('Invalid repair request')
      const { changes, fixed } = World.clean(Text.parse(bytes), [], { strict: false })
      if (!changes.length) return { bytes, changed: 0 }
      const out = Text.rewrite(bytes, changes)
      if (Object.keys(World.inspect(Text.parse(out)).missing).length) throw Error('The changed save did not pass its check')
      return { bytes: out, changed: Object.values(fixed).reduce((n, x) => n + x, 0) }
    },
    told: (request, changed) => ': ' + plural(changed, 'leftover') + ' of missing buildings taken away.',
  }
  // ---- Name given to a building, as the players give one from the map of the game. An empty name takes it away.
  const name = {
    label: 'name of a building',
    // request: {entity: number, name: text}.
    valid: request => !!request && Number.isSafeInteger(request.entity) && request.entity > 0 && typeof request.name === 'string' && request.name.length <= 64
      && request.name === request.name.trim() && !/[\u0000-\u001f\u007f]/.test(request.name),
    edit(bytes, request) {
      if (!name.valid(request)) throw Error('Invalid name request')
      const json = Text.parse(bytes), key = World.keyOf(request.entity), entities = json.itemData.Mass && json.itemData.Mass.entities
      if (!own(entities, key)) throw Error('The chosen building is not in this save')
      const names = json.itemData.CrBuildingCustomNameSubsystem && json.itemData.CrBuildingCustomNameSubsystem.customNames
      if (!names || typeof names !== 'object' || Array.isArray(names)) throw Error('This save keeps no names of buildings')
      const path = ['itemData', 'CrBuildingCustomNameSubsystem', 'customNames'], now = own(names, key) ? names[key] : null
      if ((now === null ? '' : now) === request.name) return { bytes, changed: 0 }
      const change = !request.name ? { path, drop: [key] } : now === null ? { path, append: request.name, key } : { path: [...path, key], value: request.name }
      return { bytes: Text.rewrite(bytes, [change]), changed: 1 }
    },
    told: request => ': ' + (request.name ? 'a building is now called "' + request.name + '".' : 'a building has no name of its own any more.'),
  }

  // ---- The settings of the game of a world (the options of a custom game), as server/gamesettings.cjs lists them for the game of the
  // server (a test keeps the two lists the same). The site, which has no server, reads them here.
  const MULT = { kind: 'multiplier', min: 0.1, max: 5, step: 0.1 }, LEVEL = { kind: 'level', editable: false }, TOGGLE = { kind: 'toggle' }
  const choice = values => ({ kind: 'choice', values })
  const gameSettings = [
    ['survivalStatsDepletionRate', 'survival', MULT], ['enemiesHpModifier', 'enemies', MULT], ['enemiesDamageDoneModifier', 'enemies', MULT],
    ['enemiesAmount', 'enemies', choice(['Less', 'Normal', 'More'])], ['bDisableAllEnemies', 'enemies', TOGGLE], ['bPassiveEnemies', 'enemies', TOGGLE],
    ['bRandomizeEnemiesSpawn', 'enemies', TOGGLE], ['pointsToLevelUpCorporationsMultiplier', 'progression', MULT], ['corporationStartLevel', 'progression', LEVEL],
    ['playerStartProgressionLevel', 'progression', LEVEL], ['baseAttackFrequency', 'world', choice(['Rarely', 'Normal', 'Often', 'OncePerUpgrade'])],
    ['bDisableBaseAttacks', 'world', TOGGLE], ['fireWaveFrequency', 'world', choice(['Rarely', 'Normal', 'Often'])], ['deathPenalty', 'survival', choice(['Casual', 'Normal', 'Hard'])],
    ['bInfiniteStamina', 'survival', TOGGLE], ['bGodMode', 'survival', TOGGLE], ['bDisableBuildingCosts', 'options', TOGGLE], ['bDisableBuildingStability', 'options', TOGGLE],
    ['bDisableAllCraftingAndUnlocksCosts', 'options', TOGGLE], ['bUnlockAllInventorySlots', 'options', TOGGLE], ['bDisablePowerRequirement', 'options', TOGGLE],
  ].map(([key, group, spec]) => ({ key, group, editable: true, ...spec }))
  const kinds = { discovery, progress, inventory, storage, player, values, building, repair, name }
  /** One change of any kind: {kind, ...request}. */
  function apply(bytes, { kind, ...request }, ref) {
    if (!own(kinds, kind)) throw Error('Invalid change of the save')
    return kinds[kind].edit(bytes, request, ref)
  }
  return { ...kinds, kinds, apply, paint, gameSettings }
})()
if (typeof module !== 'undefined' && module.exports) module.exports = SaveEdits
