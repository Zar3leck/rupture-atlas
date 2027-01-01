'use strict'
// What the players built in a save, and what ties one building to the others: support, electricity, rails, requests of the drones,
// base cores. With it a building is removed together with what cannot stay without it, nothing is left pointing at it, and a save
// that holds such leftovers is repaired.
// Shared by the container and a browser; nothing here reads a file or writes one: it gives the changes for SaveText.rewrite.
const SaveWorld = (() => {
  const NONE = 4294967295
  // Number of the sub-network of a node tied to nothing.
  const ALONE = -1
  const keyOf = id => '(ID=' + id + ')'
  const idOf = key => { const m = /^\(ID=(\d+)\)$/.exec(key); return m ? Number(m[1]) : null }
  const configOf = e => String((e && e.spawnData && e.spawnData.entityConfigDataPath) || '').split('/').pop().split('.')[0]
  const cited = (text, field) => [...text.matchAll(new RegExp('\\b' + field + '=\\(ID=(\\d+)\\)', 'g'))].map(m => Number(m[1]))
  // The level itself and what is found in it: never removed. A part belongs to a building and goes with it, never alone.
  const FIXED = /^DA_(?:AlienObelisk|Antena|ForgottenEngine|InfectionCyst|Hub$|StartingItemPrinter|DroppedItems|CloningBed_Lander$|Airlock_StartingHUB$|(?:Drone_)?Foundable)|_Loot$|_NonDeconstructible$/
  const PART = /^DA_(?:Modular_ConnectingPlatformStability|DroneInvisiblePole)$/
  // Fragments of an entity that name other entities, and the field that names them. Any other "X=(ID=n)" is a tie this file does not
  // know (but the cells of an inventory, numbered apart).
  const RAIL = 'AuSplineConnectionFragment(', LINES = 'CrLogisticsIntersectionFragment(', SOCKETS = 'CrLogisticsSocketsFragment(', INFECTION = 'CrStandaloneInfectionFragment('
  const FIELD = { StartEntity: RAIL, EndEntity: RAIL, Entity: LINES, SocketPairInvisibleConnector: SOCKETS, InfectedBuilding: INFECTION }
  const LINE = /\(Entity=\(Entity=\(ID=(\d+)\)\),MoveSpeed=[^()]*\)/g, LINES_HEAD = '/Script/Chimera.CrLogisticsIntersectionFragment(CachedMoveSpeedPerLine=(', LINES_NONE = '/Script/Chimera.CrLogisticsIntersectionFragment()'

  /** Everything the other functions need, read once from the save (SaveText.parse). */
  function read(json) {
    const it = (json && json.itemData) || {}, M = it.Mass || {}, ents = M.entities || {}, st = M.stabilitySubsystemState || {}, el = M.electricitySubsystemState || {}
    const config = new Map(), rails = [], lines = [], infections = [], owned = new Map(), strange = []
    for (const [key, e] of Object.entries(ents)) {
      const id = idOf(key)
      if (id === null) continue
      config.set(id, configOf(e))
      for (const [n, f] of ((e && e.fragmentValues) || []).entries()) {
        if (typeof f !== 'string' || !f.includes('=(ID=')) continue
        if (f.includes(RAIL)) rails.push({ id, ends: [...cited(f, 'StartEntity'), ...cited(f, 'EndEntity')] })
        if (f.includes(LINES)) lines.push({ id, n, text: f, of: cited(f, 'Entity') })
        if (f.includes(SOCKETS)) owned.set(id, [...new Set(cited(f, 'SocketPairInvisibleConnector'))])
        if (f.includes(INFECTION)) infections.push({ id, on: cited(f, 'InfectedBuilding') })
        for (const m of f.matchAll(/\b(\w+)=\(ID=(\d+)\)/g)) if (m[1] !== 'SlotID' && !(FIELD[m[1]] && f.includes(FIELD[m[1]]))) strange.push({ id, field: m[1], to: Number(m[2]) })
      }
    }
    const graph = st.graphData || {}, found = M.foundableEntitiesSpawnData || {}
    // Support: who touches whom (0 is the ground), which pieces carry which building.
    const near = new Map(Object.entries(graph.neighbours || {}).map(([k, v]) => [k === '()' ? 0 : idOf(k), ((v && v.values) || []).map(h => h.iD)]))
    const supports = id => (((st.buildingFoundationData || {})[keyOf(id)] || {}).values || []).map(h => h.iD)
    const carried = id => (((st.customConnectionData || {})[keyOf(id)] || {}).buildings || []).map(h => h.iD)
    const connectors = new Map(Object.entries(el.connectorData || {}).map(([k, c]) => [idOf(k), [c && c.node1 && c.node1.iD, c && c.node2 && c.node2.iD]]))
    const parts = new Set([...owned.values()].flat())
    const removable = id => { const c = config.get(id); return !!c && !FIXED.test(c) && !Object.hasOwn(found, keyOf(id)) && !parts.has(id) && !(PART.test(c) && carried(id).length) }
    const part = id => PART.test(config.get(id) || '')
    return { it, M, ents, st, el, config, rails, lines, infections, owned, strange, near, supports, carried, connectors, removable, part }
  }

  // What stands: everything that reaches the ground through what touches it, the removed pieces left out.
  function standing(w, gone) {
    const seen = new Set([0]), queue = [0]
    while (queue.length) for (const n of w.near.get(queue.pop()) || []) if (!seen.has(n) && !gone.has(n)) { seen.add(n); queue.push(n) }
    return seen
  }
  // What cannot stay once `gone` is removed: its own parts and supports, the rails that end on it, the infections that sit on it.
  function follow(w, gone, add) {
    for (let again = true; again;) {
      again = false
      for (const id of [...gone.keys()]) {
        for (const p of w.owned.get(id) || []) again = add(p, 'part') || again
        for (const s of w.supports(id)) if (w.carried(s).every(b => gone.has(b))) again = add(s, 'part') || again
      }
      for (const r of w.rails) if (r.ends.some(e => gone.has(e) || !w.config.has(e))) again = add(r.id, 'rail') || again
      for (const [id, ends] of w.connectors) if (ends.some(e => gone.has(e) || !w.config.has(e))) again = add(id, 'rail') || again
      for (const x of w.infections) if (x.on.some(b => gone.has(b) || !w.config.has(b))) again = add(x.id, 'infection') || again
    }
  }

  /**
   * What removing the chosen buildings takes with it. wanted: numbers of entities. options.dependents (default true): what would no
   * longer reach the ground goes too; false leaves it in the air.
   * Returns {ids, why: {id: 'asked' | 'part' | 'rail' | 'infection' | 'support'}, kinds: {config: count}, floating, cores}.
   */
  function plan(json, wanted, options = {}) {
    const w = read(json), gone = new Map(), keep = options.dependents === false
    for (const id of wanted) {
      if (!w.config.has(id)) throw Error('A chosen building is not in this save')
      if (!w.removable(id)) throw Error('A chosen thing belongs to the level or to another building: it cannot be removed')
      gone.set(id, 'asked')
    }
    const add = (id, why) => { if (!w.config.has(id) || gone.has(id)) return false; gone.set(id, why); return true }
    const before = standing(w, new Set())
    let floating = []
    for (let again = true; again;) {
      follow(w, gone, add)
      const now = standing(w, gone)
      floating = [...before].filter(id => id && !gone.has(id) && !now.has(id))
      again = false
      // What belongs to the level stays where it is, whatever it stood on.
      if (!keep) for (const id of floating) if (w.removable(id) || w.part(id)) again = add(id, 'support') || again
      if (again) floating = []
    }
    const kinds = {}
    for (const id of gone.keys()) { const c = w.config.get(id); kinds[c] = (kinds[c] || 0) + 1 }
    return { ids: [...gone.keys()], why: Object.fromEntries(gone), kinds, floating: floating.length, cores: [...gone.keys()].filter(id => w.config.get(id) === 'DA_BaseCore').length }
  }

  /**
   * The changes that remove the entities `removed` and leave nothing pointing at an entity that is not there. With nothing to remove,
   * it repairs: what points at a missing entity is taken away. Returns {changes (for SaveText.rewrite), removed: [ids], fixed: {place:
   * count}, unknown: [what could not be handled]}. options.strict (default true): an unknown tie to a removed entity is an error.
   */
  function clean(json, removed = [], options = {}) {
    const w = read(json), gone = new Map(removed.map(id => [id, 'asked'])), fixed = {}, unknown = [], changes = []
    const strict = options.strict !== false
    for (const id of gone.keys()) if (!w.config.has(id)) throw Error('A chosen building is not in this save')
    follow(w, gone, (id, why) => { if (!w.config.has(id) || gone.has(id)) return false; gone.set(id, why); return true })
    const alive = id => w.config.has(id) && !gone.has(id)
    const count = (place, n = 1) => { if (n) fixed[place] = (fixed[place] || 0) + n }
    // A handle {iD} kept only when it names a living entity; each one dropped is counted for its place.
    const live = place => h => { const ok = !!h && alive(h.iD); if (!ok) count(place); return ok }
    const MASS = ['itemData', 'Mass']

    // ---- Entities, and the texts of the living ones that name a removed one.
    const dead = [...gone.keys()].filter(id => Object.hasOwn(w.ents, keyOf(id)))
    for (const x of w.strange) if (alive(x.id) && !alive(x.to)) unknown.push('fragment ' + x.field + ' of ' + w.config.get(x.id))
    for (const [id, parts] of w.owned) if (alive(id) && parts.some(p => !alive(p))) unknown.push('connector of ' + w.config.get(id))
    for (const l of w.lines) {
      if (!alive(l.id) || l.of.every(alive)) continue
      const all = l.text.match(LINE) || [], kept = all.filter(x => alive(Number(/ID=(\d+)/.exec(x)[1])))
      // Rewritten only in the exact form the game writes; anything else is left and reported.
      if (l.text !== LINES_HEAD + all.join(',') + '))') { unknown.push('lines of ' + w.config.get(l.id)); continue }
      changes.push({ path: [...MASS, 'entities', keyOf(l.id), 'fragmentValues', l.n], value: kept.length ? LINES_HEAD + kept.join(',') + '))' : LINES_NONE })
      count('lines', all.length - kept.length)
    }
    if (dead.length) changes.push({ path: [...MASS, 'entities'], drop: dead.map(keyOf) })

    // ---- Support: every key and every neighbour that is gone. Both ways of a tie go together, so the graph stays reciprocal.
    const st = w.st
    if (st.graphData) {
      const kept = place => k => { const ok = k === '()' || alive(idOf(k)); if (!ok) count(place); return ok }
      const list = place => v => ({ ...v, values: ((v && v.values) || []).filter(h => (h && h.iD === 0) || live(place)(h)) })
      const each = (o, place, f) => Object.fromEntries(Object.entries(o || {}).filter(([k]) => kept(place)(k)).map(([k, v]) => [k, f(v)]))
      const filled = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v.values.length))
      const next = { ...st,
        graphData: { ...st.graphData, neighbours: filled(each(st.graphData.neighbours, 'support', list('support'))), nodeDatas: each(st.graphData.nodeDatas, 'support', v => v) },
        customConnectionData: each(st.customConnectionData, 'sockets', v => ({ ...v, ramps: ((v && v.ramps) || []).filter(live('sockets')), buildings: ((v && v.buildings) || []).filter(live('sockets')),
          socketConnections: filled(Object.fromEntries(Object.entries((v && v.socketConnections) || {}).map(([s, x]) => [s, list('sockets')(x)]))) })),
        rampConnectionData: filled(each(st.rampConnectionData, 'sockets', list('sockets'))),
        buildingFoundationData: filled(each(st.buildingFoundationData, 'foundations', list('foundations'))) }
      if (JSON.stringify(next) !== JSON.stringify(st)) changes.push({ path: [...MASS, 'stabilitySubsystemState'], value: next })
    }

    // ---- Electricity and rails: nodes, connectors, and the sub-networks. A sub-network is one connected set: when it is cut in two,
    // the largest piece keeps its number and each other piece takes a new one. A node left alone belongs to no sub-network: the game
    // gives it the number -1 and lists it nowhere (seen on 26 December 2026, after a rail was dismantled in the game).
    const el = w.el
    if (el.nodeData) {
      const nodes = {}, byId = new Map()
      for (const [k, v] of Object.entries(el.nodeData)) {
        const id = v && v.handle && v.handle.iD
        if (!alive(id)) { count('power'); continue }
        nodes[k] = { ...v, neighbourData: (v.neighbourData || []).filter(x => live('power')(x && x.neighbour)).map(x => ({ ...x, connectors: (x.connectors || []).filter(live('power')) })) }
        byId.set(id, nodes[k])
      }
      const wires = {}
      for (const [k, c] of Object.entries(el.connectorData || {})) { if (alive(idOf(k)) && c && byId.has(c.node1 && c.node1.iD) && byId.has(c.node2 && c.node2.iD)) wires[k] = c; else count('power') }
      const numbers = [...Object.values(el.subgraphData || {}).map(g => g && g.subGraph && g.subGraph.subGraphId), ...Object.values(el.nodeData).map(v => v && v.subGraph && v.subGraph.subGraphId)].filter(Number.isFinite)
      let top = Math.max(0, ...numbers)
      const graphs = {}
      for (const [k, g] of Object.entries(el.subgraphData || {})) {
        const members = (g.nodes || []).filter(h => h && byId.has(h.iD)), lines = (g.connectors || []).filter(h => h && Object.hasOwn(wires, keyOf(h.iD)))
        if (members.length === (g.nodes || []).length && lines.length === (g.connectors || []).length && members.length !== 1) { graphs[k] = g; continue }
        count('power', (g.nodes || []).length - members.length + (g.connectors || []).length - lines.length)
        const left = new Set(members.map(h => h.iD)), pieces = []
        while (left.size) {
          const first = left.values().next().value, piece = new Set([first]), queue = [first]
          left.delete(first)
          while (queue.length) for (const x of byId.get(queue.pop()).neighbourData) { const n = x.neighbour.iD; if (left.has(n)) { left.delete(n); piece.add(n); queue.push(n) } }
          pieces.push(piece)
        }
        pieces.sort((a, b) => b.size - a.size)
        pieces.forEach((piece, n) => {
          if (piece.size === 1) { const node = byId.get([...piece][0]); node.subGraph = { ...node.subGraph, subGraphId: ALONE }; count('networks'); return }
          const number = n ? ++top : g.subGraph.subGraphId
          graphs['(SubGraphId=' + number + ')'] = { ...g, nodes: members.filter(h => piece.has(h.iD)), connectors: lines.filter(h => piece.has(wires[keyOf(h.iD)].node1.iD)), subGraph: { ...g.subGraph, subGraphId: number } }
          if (n) { count('networks'); for (const id of piece) { const node = byId.get(id); node.subGraph = { ...node.subGraph, subGraphId: number } } }
        })
      }
      const next = { ...el, nodeData: nodes, subgraphData: graphs, connectorData: wires }
      if (JSON.stringify(next) !== JSON.stringify(el)) changes.push({ path: [...MASS, 'electricitySubsystemState'], value: next })
    }

    // ---- The rest of the world: requests of the drones, entities in the fire wave, beds, names, base cores, attack, players.
    const drop = (path, holder, gone_, place) => { const keys = Object.keys(holder || {}).filter(gone_); if (keys.length) { changes.push({ path, drop: keys }); count(place, keys.length) } }
    const requests = (w.M.logisticsRequestSubsystemState || {}).requestData
    drop([...MASS, 'logisticsRequestSubsystemState', 'requestData'], requests, k => { const r = requests[k]; return !(r && r.requesterEntity && alive(r.requesterEntity.iD)) }, 'requests')
    const wave = ((w.M.enviroWaveSubsystemState || {}).entitiesInWave || {}).values
    if (Array.isArray(wave)) { const kept = wave.filter(live('wave')); if (kept.length !== wave.length) changes.push({ path: [...MASS, 'enviroWaveSubsystemState', 'entitiesInWave', 'values'], value: kept }) }
    drop([...MASS, 'buildingSpawnPointsSaveData', 'spawnPointOwnerships'], (w.M.buildingSpawnPointsSaveData || {}).spawnPointOwnerships, k => idOf(k) !== null && !alive(idOf(k)), 'beds')
    drop(['itemData', 'CrBuildingCustomNameSubsystem', 'customNames'], (w.it.CrBuildingCustomNameSubsystem || {}).customNames, k => idOf(k) !== null && !alive(idOf(k)), 'names')
    const none = (path, holder, name, place) => { const h = holder && holder[name]; if (h && typeof h.iD === 'number' && h.iD !== NONE && !alive(h.iD)) { changes.push({ path: [...path, name, 'iD'], value: NONE }); count(place) } }
    const cores = w.it.BaseCoreReplicationHelperSaveData
    if (cores) {
      const lost = (cores.baseCoreSaveData || []).map((c, n) => (c && c.baseCore && alive(c.baseCore.iD) ? -1 : n)).filter(n => n >= 0)
      if (lost.length) { changes.push({ path: ['itemData', 'BaseCoreReplicationHelperSaveData', 'baseCoreSaveData'], drop: lost }); count('cores', lost.length) }
      for (const name of ['baseCoreAwaitingForBaseAttackAfterUpgradeSaved', 'currentBaseCoreBaseAttackTargetSaved']) none(['itemData', 'BaseCoreReplicationHelperSaveData'], cores, name, 'cores')
    }
    for (const name of ['attackedBaseCoreHandlePersistent', 'initialTargetEntity', 'spawnerEntity']) none(['itemData', 'BaseSiteAttackData'], w.it.BaseSiteAttackData, name, 'attack')
    const players = ((w.it.GameStateData || {}).allCharactersBaseSaveData || {}).allPlayersSaveData || {}
    for (const [id, p] of Object.entries(players)) none(['itemData', 'GameStateData', 'allCharactersBaseSaveData', 'allPlayersSaveData', id], p, 'floorPersistentEntityId', 'players')

    // ---- Anywhere else: a removed entity named in a place this file does not know stops everything.
    if (dead.length) {
      const KNOWN = new Set(['Mass', 'CrBuildingCustomNameSubsystem', 'BaseCoreReplicationHelperSaveData', 'BaseSiteAttackData', 'AntennasData', 'GameStateData'])
      const lost = new Set(dead), walk = (v, where) => {
        if (v === null || typeof v !== 'object' || unknown.length > 20) return
        if (Array.isArray(v)) { for (const x of v) walk(x, where); return }
        const keys = Object.keys(v)
        if (keys.length === 1 && keys[0] === 'iD' && lost.has(v.iD)) { unknown.push(where); return }
        for (const k of keys) { if (lost.has(idOf(k))) unknown.push(where); walk(v[k], where) }
      }
      for (const [name, v] of Object.entries(w.it)) if (!KNOWN.has(name)) walk(v, name)
      const M = w.M
      for (const name of Object.keys(M)) if (!['entities', 'stabilitySubsystemState', 'electricitySubsystemState', 'enviroWaveSubsystemState', 'buildingSpawnPointsSaveData', 'foundableEntitiesSpawnData', 'foundableEntityToPersistentIdMap'].includes(name)) {
        walk(name === 'logisticsRequestSubsystemState' ? { ...M[name], requestData: null } : M[name], 'Mass.' + name)
      }
    }
    if (strict && unknown.length) throw Error('A building is tied to something in a way this tool does not know (' + [...new Set(unknown)].slice(0, 3).join(', ') + '): nothing was changed')
    return { changes, removed: dead, fixed, unknown: [...new Set(unknown)] }
  }

  /** What is wrong in a save, without changing it: {missing: {place: count}, unknown, floating, oneWay}. Nothing wrong: all empty. */
  function inspect(json) {
    const w = read(json), { fixed, unknown } = clean(json, [], { strict: false })
    let oneWay = 0
    for (const [a, list] of w.near) for (const b of list) if (!(w.near.get(b) || []).includes(a)) oneWay++
    const stands = standing(w, new Set()), nodes = Object.keys((w.st.graphData || {}).nodeDatas || {}).map(idOf)
    // The pieces of the starting module hang on the hub, which is no part of the graph: they are not in the air.
    const floating = nodes.filter(id => !stands.has(id) && !FIXED.test(w.config.get(id) || '')).length
    return { missing: fixed, unknown, floating, oneWay, entities: w.config.size }
  }
  /** Buildings a player may remove, in a save: [{id, config, x, y}], for the lists and the tools of the interface. */
  function built(json) {
    const w = read(json), out = []
    for (const [id, config] of w.config) {
      if (!w.removable(id)) continue
      const t = (((w.ents[keyOf(id)] || {}).spawnData || {}).transform || {}).translation
      if (t && Number.isFinite(t.x) && Number.isFinite(t.y)) out.push({ id, config, x: Math.round(t.x), y: Math.round(t.y) })
    }
    return out
  }

  return { NONE, keyOf, idOf, read, plan, clean, inspect, built, FIXED, PART }
})()
if (typeof module !== 'undefined' && module.exports) module.exports = SaveWorld
