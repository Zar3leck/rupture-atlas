'use strict'
// What the interface shows of a save: players, buildings, lootable things, rails, machines, world progress. Pulled out of the object read
// from the save (SaveText.parse), never written back. Missing parts become empty values. Shared by the container and a browser.
const SaveModel = (() => {
  const Fog = typeof module !== 'undefined' && module.exports ? require('./fog.js') : SaveFog
  const r1 = v => Math.round(v)
  const assetName = p => String(p || '').split('/').pop().split('.')[0].replace(/'$/, '')

  // Items placed in a grid of the player (inventory, L.E.M.): the slots point at items of a store by handle.
  function gridItems(state, store) {
    if (!state || !Array.isArray(state.slots)) return null
    const byHandle = new Map(((store && store.itemsArray) || []).filter(x => x && x.handle).map(x => [x.handle.handle, x]))
    const items = state.slots.map(sl => {
      const it = sl && sl.itemId && byHandle.get(sl.itemId.handle)
      return it && it.itemData ? { c: sl.column | 0, r: sl.row | 0, id: assetName(it.itemData), n: Number(it.amount) || 1 } : null
    }).filter(Boolean).sort((a, b) => a.r - b.r || a.c - b.c)
    return { columns: state.gridColumns | 0, rows: state.gridRows | 0, items }
  }
  // Class of each item of a store, to ask the running game how many the player carries (live/bag.cjs). Never sent to the page.
  const itemClasses = store => Object.fromEntries(((store && store.itemsArray) || []).filter(x => x && /^\/Game\/[\w/.]+_C$/.test(x.itemData)).map(x => [assetName(x.itemData), x.itemData]))
  // Gauges of the character at the save (current and maximum) and the timed effects then active (food, medicine...).
  const VITALS = ['health', 'shield', 'energy', 'hydration', 'calories', 'toxicity', 'infection', 'oxygen', 'radiation', 'heat', 'corrosion', 'drain']
  function vitals(sd) {
    if (!sd) return null
    const out = {}
    for (const k of VITALS) { const v = sd[k]; if (v && typeof v.current === 'number' && typeof v.max === 'number') out[k] = [Math.round(v.current * 10) / 10, v.max] }
    return out
  }
  // Inside of the Forgotten Engine: a block of its own, far from the island (rows of the map that hold their height, to know the floor).
  const insideReactor = t => t.x >= -3000 && t.x <= 24000 && t.y >= 431000 && t.y <= 453000
  // Content of a lootable thing: the items left in it (CrInventoryFragment, empty slots skipped) and its spawner
  // (CrMassFoundableFragment.OwningSpawnerGuid); null without an inventory in the save (nothing known).
  function lootOf(e) {
    const fr = (e.fragmentValues || []).filter(f => typeof f === 'string')
    const inv = fr.find(f => f.includes('CrInventoryFragment('))
    if (!inv) return null
    const items = []
    for (const m of inv.matchAll(/ItemDataBase="[^"]*?\/(I_[A-Za-z0-9_]+)\.[^"]*",Count=(\d+)/g)) items.push([m[1], Number(m[2])])
    const g = /OwningSpawnerGuid=([0-9A-F]+)/.exec(fr.join(' '))
    return { items, guid: g ? g[1] : null }
  }
  // A rail (DA_DroneRailT1, T2, T3) or a zipline rail: kind, length in cm and its points [x, y, tangent x, tangent y] (a cubic
  // Hermite curve between two points, as Unreal draws its splines); null for any other entity.
  function railOf(e, n) {
    const f = (e.fragmentValues || []).find(v => typeof v === 'string' && v.includes('AuSplineConnectionFragment('))
    if (!f) return null
    const data = f.slice(f.indexOf('SplineData='), f.indexOf('SplineLocationWS=') > 0 ? f.indexOf('SplineLocationWS=') : undefined)
    const pts = []
    for (const m of data.matchAll(/Position=\(X=([-\d.]+),Y=([-\d.]+),Z=[-\d.]+\),Tangent=\(X=([-\d.]+),Y=([-\d.]+),Z=[-\d.]+\)/g)) pts.push([r1(Number(m[1])), r1(Number(m[2])), r1(Number(m[3])), r1(Number(m[4]))])
    const len = /SplineRealLength=([\d.]+)/.exec(f)
    if (pts.length < 2) return null
    const k = /DroneRailT(\d)/.exec(n)
    return { kind: k ? 'T' + k[1] : /Zip/.test(n) ? 'zip' : 'other', len: len ? Math.round(Number(len[1])) : 0, pts }
  }
  // What a machine does (CrCraftingFragment): the recipe it runs (an extractor's recipe names the ore and the purity
  // of its deposit, CR_<Ore>Ore<Impure|Pure>_<Drill>), output full, items missing; null for a building that crafts nothing.
  function craftOf(e) {
    const f = (e.fragmentValues || []).find(v => typeof v === 'string' && v.includes('CrCraftingFragment(') && v.includes('Recipe='))
    if (!f) return null
    const r = /CurrentRecipe="[^"]*?\/(CR_[A-Za-z0-9_]+)\./.exec(f) || /SelectedRecipe="[^"]*?\/(CR_[A-Za-z0-9_]+)\./.exec(f)
    if (!r) return null
    return { recipe: r[1], full: /bOutputFull=True/.test(f), missing: /bIsMissingItems=True/.test(f) }
  }
  // Place of the last death of a player (survivalData.deathTransform; 0, 0, 0 when the player never died). The game shows it only to
  // that player, on their map ("Death Spot").
  function deathSpot(sd) {
    const t = sd && sd.deathTransform && sd.deathTransform.translation
    if (!t || !(Math.abs(t.x) + Math.abs(t.y) > 1)) return null
    return { x: r1(t.x), y: r1(t.y), z: r1(t.z) }
  }
  const effects = sd => (sd && Array.isArray(sd.activeGEWithDuration) ? sd.activeGEWithDuration : [])
    .filter(e => e && e.gameplayEffectClass).map(e => ({ id: assetName(e.gameplayEffectClass), left: Math.round(Number(e.timeLeft) || 0) }))
    .filter(e => e.left > 1 && !/ClampValue/.test(e.id))

  // Weapons and tools by slot (slottedItemInWeaponComponent: class of each slot), with the ammunition and the mods applied
  // (slotedItemsInstancesSaveData: mod slot -> data asset of the mod, kept in the folder of its item), and the first hotbar
  // (10 cells: a weapon slot or an object).
  const classOf = v => { const m = /'([^']+)'/.exec(String(v)); return assetName(m ? m[1] : v).replace(/_C$/, '') }
  const slotNumber = k => { const m = /SlotNumber=(\d+)/.exec(k); return m ? Number(m[1]) : 0 }
  const tagOf = k => { const m = /TagName="([^"]+)"/.exec(k); return m ? m[1] : null }
  function equipment(p) {
    const slots = p.slottedItemInWeaponComponent
    if (!slots || typeof slots !== 'object') return null
    const inst = (p.itemsStoreState && p.itemsStoreState.slotedItemsInstancesSaveData) || {}
    return Object.entries(slots).map(([k, v]) => {
      const i = inst[k] || {}
      const mods = Object.entries(i.appliedMods || {}).map(([t, da]) => {
        const m = /^\/Game\/Chimera\/(.+\/)[^/]+$/.exec(String(da).split('.')[0])
        return { slot: String(tagOf(t) || '').split('.').pop(), folder: m ? m[1] : null }
      }).filter(m => m.slot && m.folder)
      return { slot: slotNumber(k), tag: tagOf(k), cls: classOf(v), ammo: typeof i.currentAmmo === 'number' ? i.currentAmmo : null, mods }
    }).sort((a, b) => a.slot - b.slot)
  }
  function hotbar(p) {
    const bar = Array.isArray(p.hotbars) && p.hotbars[0] && Array.isArray(p.hotbars[0].slotsArray) ? p.hotbars[0].slotsArray : null
    if (!bar) return null
    return bar.map(s => {
      if (!s) return null
      if (s.slotType === 'Weapon' && s.weaponSlot) return { weapon: Number(s.weaponSlot.slotNumber) || 0 }
      if (s.object && s.object !== 'None') return { object: classOf(s.object) }
      return null
    })
  }

  // ---- Personal storages: their content is a text of the entity (CrInventoryFragment, the form of the engine), one entry per cell with
  // its item inside when it holds one. The identifier of an item is written there and nowhere else (checked on build 27247824).
  const STORAGE = /\/DA_PersonalStorage(?:Big|Massive)?\./, FRAGMENT = '/Script/Chimera.CrInventoryFragment(MainInventoryContainer=(Items=('
  const ENTRY = /^\(SlotID=\(ID=(\d+)\)(?:,Item=\(ItemId=\(Handle=([0-9A-F]{32})\),ItemDataBase="([^"]+)",Count=(\d+)\))?((?:,Column=(\d+))?(?:,Row=(\d+))?,ReplicationID=\d+,ReplicationKey=\d+)\)$/
  const itemOfPath = path => String(path).split("'")[0].split('/').pop().split('.')[0]
  const isStorage = entity => STORAGE.test((entity && entity.spawnData && entity.spawnData.entityConfigDataPath) || '')
  const storageFragment = entity => ((entity && entity.fragmentValues) || []).findIndex(f => typeof f === 'string' && f.startsWith(FRAGMENT))
  /** Text of the fragment -> its entries (as written) and what surrounds them. */
  function storageSplit(text) {
    const wrong = () => { throw Error('The storage has an unexpected structure') }
    if (!text.startsWith(FRAGMENT)) wrong()
    const from = FRAGMENT.length, entries = []
    let depth = 0, start = from, i = from
    for (;; i++) {
      const c = text[i]
      if (c === undefined) wrong()
      if (c === '"') { i = text.indexOf('"', i + 1); if (i < 0) wrong() }
      else if (c === '(') depth++
      else if (c === ')' && !depth--) break
      else if (c === ',' && !depth) { entries.push(text.slice(start, i)); start = i + 1 }
    }
    if (i > start) entries.push(text.slice(start, i))
    return { entries, before: text.slice(0, from), after: text.slice(i) }
  }
  /** One entry -> its cell and its item; null when it holds more than the game writes for a plain item. */
  function storageCell(entry) {
    const m = ENTRY.exec(entry)
    return m && { slot: m[1], c: Number(m[6] || 0), r: Number(m[7] || 0), rest: m[5], id: m[3] ? itemOfPath(m[3]) : null, handle: m[2], base: m[3], n: Number(m[4] || 0) }
  }
  /** Content for the interface: {columns, rows, items: [{c, r, id, n}]}, or null when this entity is not a storage that can be read. */
  function storageContent(entity) {
    if (!isStorage(entity)) return null
    const at = storageFragment(entity), text = at < 0 ? null : entity.fragmentValues[at]
    if (!text) return null
    try {
      const cells = storageSplit(text).entries.map(storageCell)
      if (!cells.length || cells.includes(null)) return null
      return { columns: Math.max(...cells.map(x => x.c)) + 1, rows: Math.max(...cells.map(x => x.r)) + 1,
        items: cells.filter(x => x.id).map(({ c, r, id, n }) => ({ c, r, id, n })).sort((a, b) => a.r - b.r || a.c - b.c) }
    } catch { return null }
  }

  // Base cores (level, upgrade in progress) placed by their Mass entity, and the base attack of the aliens (state, wave, target core,
  // position of the obelisk it comes from). The handle 4294967295 means "none".
  const NONE = 4294967295
  const vec = v => (v && (v.x || v.y) ? { x: r1(v.x), y: r1(v.y) } : null)
  function baseCores(it) {
    const bc = it.BaseCoreReplicationHelperSaveData, ents = (it.Mass && it.Mass.entities) || {}
    // Names given by the players (renamed from the map of the game): CrBuildingCustomNameSubsystem.customNames, by entity "(ID=n)".
    const names = (it.CrBuildingCustomNameSubsystem && it.CrBuildingCustomNameSubsystem.customNames) || {}
    if (!bc || !Array.isArray(bc.baseCoreSaveData)) return null
    return bc.baseCoreSaveData.map(x => {
      const id = x && x.baseCore ? x.baseCore.iD : null, e = ents[`(ID=${id})`], t = e && e.spawnData && e.spawnData.transform && e.spawnData.transform.translation
      // Infection of the core (Mass fragment CrBuildingInfectionFragment): 0 to 3, 3 = core lost (attack of 14 December 2026).
      // foci = infection spawners grown around a lost core (InfectedBaseCoreLocalSpawners): the tumours to destroy to restore it.
      const frags = e && Array.isArray(e.fragmentValues) ? e.fragmentValues.filter(f => typeof f === 'string') : []
      const inf = frags.find(f => f.includes('CrBuildingInfectionFragment(')), lvl = inf && /CurrentInfectionLevel=([\d.]+)/.exec(inf)
      const core = frags.find(f => f.includes('CrMassBuildingBaseCoreFragment(')), foci = core ? (core.match(/SpawnerID=/g) || []).length : 0
      const name = typeof names[`(ID=${id})`] === 'string' ? names[`(ID=${id})`].trim().slice(0, 64) : ''
      return { id, name: name || null, level: Number(x.upgradeLevel) || 0, infection: x.infectionSphere === true, upgradingTo: Number(x.selectedLevelToUpgrade) >= 0 ? Number(x.selectedLevelToUpgrade) : null,
        x: t ? r1(t.x) : null, y: t ? r1(t.y) : null, infectionLevel: lvl ? Math.round(Number(lvl[1]) * 100) / 100 : 0, foci }
    })
  }
  function baseAttack(it) {
    const a = it.BaseSiteAttackData
    if (!a || typeof a !== 'object') return null
    const target = a.attackedBaseCoreHandlePersistent && a.attackedBaseCoreHandlePersistent.iD !== NONE ? a.attackedBaseCoreHandlePersistent.iD : null
    return { state: a.baseAttackState || null, wave: Number(a.currentAttackWave) || 0, maxWaves: Number(a.currentAttackMaxWaves) || 0,
      startedAt: Number(a.attackStartTimestamp) || 0, evaluatedAt: Number(a.lastBaseAttackEvaluationTimestamp) || 0, target,
      obelisk: vec(a.alienObeliskPosition), position: vec(a.attackSimulatedPosition), coreLevel: Number(a.lastAttackedCoreLevel) || 0 }
  }

  /** The model of a save read by SaveText.parse. */
  function model(o) {
    if (!o || !o.itemData) throw Error('The save file has an unexpected structure')
    const it = o.itemData, gsd = it.GameStateData || {}
    const all = (gsd.allCharactersBaseSaveData && gsd.allCharactersBaseSaveData.allPlayersSaveData) || {}
    const players = Object.entries(all).map(([id, p]) => {
      const t = p.worldTransform && p.worldTransform.translation
      const map = p.mapMenuState || {}
      return {
        id,
        profession: p.profession,
        skills: (p.playerProgressionState && p.playerProgressionState.skills) || [],
        discoveredBuildings: (p.discoveredBuildings || []).length,
        lem: gridItems(p.gemsInventoryState, p.gemsStoreState),
        inventory: gridItems(p.inventoryState, p.itemsStoreState), itemClasses: itemClasses(p.itemsStoreState),
        vitals: vitals(p.survivalData), effects: effects(p.survivalData), death: deathSpot(p.survivalData),
        equipment: equipment(p), hotbar: hotbar(p),
        position: t ? { x: r1(t.x), y: r1(t.y), z: r1(t.z) } : null,
        footsteps: (map.playerFootstepPositionsArray || []).map(f => [r1(f.x), r1(f.y)]),
        fog: map.encodedFogOfWar || [],
        markerFilters: map.mapMenuMarkerFiltersOnOffStatus || [],
      }
    })
    // Abandoned bases: each lootable thing and blueprint chest of a base is known by the spawner that made it.
    const baseList = (it.AbandonBaseReplicationSaveData && it.AbandonBaseReplicationSaveData.abandonBasesSaveData) || []
    const baseOf = new Map(), chestGuids = new Set()
    for (const b of baseList) {
      for (const x of b.foundablesCollectedStatus || []) baseOf.set(x.item, b.abandonBasePOIId)
      for (const x of b.blueprintChestsCollectedStatus || []) { baseOf.set(x.item, b.abandonBasePOIId); chestGuids.add(x.item) }
    }
    const names = [], index = new Map(), buildings = [], places = [], loot = [], rails = [], machines = {}, grids = {}, labels = {}, storages = {}, entityIds = []
    // Names given by the players to any building (teleporters…), by the index of its row.
    const custom = (it.CrBuildingCustomNameSubsystem && it.CrBuildingCustomNameSubsystem.customNames) || {}
    // Electricity: each node of the network is an entity, in a sub-network (electricitySubsystemState.nodeData).
    const indoor = {}
    const es = it.Mass && it.Mass.electricitySubsystemState, gridOf = new Map()
    for (const v of Object.values((es && es.nodeData) || {})) if (v && v.handle && v.subGraph) gridOf.set(v.handle.iD, v.subGraph.subGraphId)
    for (const [key, e] of Object.entries((it.Mass && it.Mass.entities) || {})) {
      const sd = e.spawnData
      if (!sd || !sd.transform || !sd.transform.translation) continue
      const id = Number((/ID=(\d+)/.exec(key) || [])[1])
      if (gridOf.has(id)) grids[buildings.length] = gridOf.get(id)
      if (custom[key] && String(custom[key]).trim()) labels[buildings.length] = String(custom[key]).trim()
      const n = String(sd.entityConfigDataPath).split('/').pop().split('.')[0]
      if (!index.has(n)) { index.set(n, names.length); names.push(n) }
      if (insideReactor(sd.transform.translation)) indoor[buildings.length] = r1(sd.transform.translation.z)
      const row = [index.get(n), r1(sd.transform.translation.x), r1(sd.transform.translation.y)]
      // A machine: its recipe and state (CrCraftingFragment), by the index of its row.
      const craft = craftOf(e)
      if (craft) machines[buildings.length] = craft
      // Personal storages: their number and content, for the administrators.
      const held = storageContent(e)
      if (held && id) storages[buildings.length] = { id, ...held }
      // Rails and ziplines: their curve (points and tangents) and their real length (AuSplineConnectionFragment).
      const rail = railOf(e, n)
      if (rail) rails.push(rail)
      // A lootable thing (body, drone, crate, wrecked machine, blueprint chest): what it still holds, and its base if any.
      const l = /Foundable|_Loot$/.test(n) ? lootOf(e) : null
      if (l) {
        loot.push({ items: l.items, base: baseOf.get(l.guid) || null, chest: chestGuids.has(l.guid) })
        row.push(loot.length - 1)
      }
      entityIds.push(Number.isFinite(id) ? id : null)
      buildings.push(row)
      // Where it stands in space, by the index of its row: height and turn (a quaternion), for the map in 3D.
      const q = sd.transform.rotation || {}, r3 = v => Math.round((Number(v) || 0) * 1000) / 1000
      places.push([r1(sd.transform.translation.z), r3(q.x), r3(q.y), r3(q.z), q.w === undefined ? 1 : r3(q.w)])
    }
    // Blueprints: the recipes unlocked, and the blueprints found for the recipes still locked (one blueprint per recipe CR_X:
    // I_XBlueprint). A blueprint already found turns into a "Duplicate Blueprint" in the next chest (CrCraftingRecipeOwner).
    const ro = it.CrCraftingRecipeOwner || {}
    const recipesUnlocked = (Array.isArray(ro.unlockedRecipes) ? ro.unlockedRecipes : []).map(assetName)
    const blueprintsFound = []
    for (const v of Object.values(ro.lockedRecipes || {})) for (const x of (v && v.items) || []) {
      const id = classOf(x.item)
      if (/Blueprint$/.test(id) && Number(x.count) >= 1) blueprintsFound.push(id)
    }
    const foundables = Object.values((it.Mass && it.Mass.foundableEntitiesSpawnData) || {})
      .filter(f => f && f.updatedTransform && f.updatedTransform.translation).map(f => [r1(f.updatedTransform.translation.x), r1(f.updatedTransform.translation.y)])
    const done = list => [(list || []).filter(x => x.status).length, (list || []).length]
    // Depleted gatherables (kept for good by the game): their positions, to tell which caves were visited.
    const depleted = ((it.GatherableSpawnersSubsystem && it.GatherableSpawnersSubsystem.permanentDepletedGatherables) || [])
      .map(g => g && g.locationRef && g.locationRef.location).filter(l => l && Number.isFinite(l.x) && Number.isFinite(l.y))
      .map(l => [r1(l.x), r1(l.y), r1(Number.isFinite(l.z) ? l.z : 0)])
    // Timer actor of the waves: nextTime is an absolute world time (see web/public/js/wavetimes.js).
    const wt = it.CrWaveTimerActor, corp = it.CrCorporationsOwner || {}
    const mm = it.MegamachinesSubsystem || {}, ant = (it.AntennasData && it.AntennasData.antennas) || {}
    const ents = (it.Mass && it.Mass.entities) || {}, poiStates = gsd.pointOfInterestMarkerActors || {}
    const placeOf = e => { const t = e && e.spawnData && e.spawnData.transform && e.spawnData.transform.translation; return t && Number.isFinite(t.x) && Number.isFinite(t.y) ? { x: r1(t.x), y: r1(t.y) } : {} }
    return {
      gameVersion: o.gameVersion, saveTimestamp: o.timestamp, worldTimeSeconds: o.worldTimeSeconds,
      world: {
        reactor: mm.megamachineDatas,
        radiationLevel: it.RadiationBorders && it.RadiationBorders.level,
        // Each Geo Scanner is an entity of the world: its place comes with its state (the save names it by that entity).
        geoscanners: Object.entries(ant).map(([key, a]) => ({ state: a.state, uncoverSizeMultiplier: a.uncoverSizeMultiplier, chargingDuration: a.chargingDuration, ...placeOf(ents[key]) })),
        abandonedBases: baseList.map(b => ({
          poiId: b.abandonBasePOIId, state: (poiStates[b.abandonBasePOIId] || {}).pointOfInterestState || null, foundables: done(b.foundablesCollectedStatus), chests: done(b.blueprintChestsCollectedStatus),
          story: done(b.storyItemsCollectedStatus), cysts: done(b.infectionCystsDestroyedStatus) })),
        wave: it.EnviroWave, waveTimer: it.EnviroWaveTimer,
        waveTimerActor: wt && typeof wt === 'object' ? { nextTime: wt.nextTime, nextPhase: wt.nextPhase, bPause: wt.bPause === true } : null,
        corporations: (corp.corporations || []).map(c => ({ name: c.name, level: c.level, hidden: c.bHidden,
          reputation: Number.isFinite(c.reputation) ? c.reputation : null,
          rewardsClaimed: Array.isArray(c.levelRewardsClaimed) ? c.levelRewardsClaimed.length : 0,
          upgradedBuildings: Array.isArray(c.upgradedBuildingsClaimed) ? c.upgradedBuildingsClaimed.reduce((n, u) => n + (u && Array.isArray(u.upgradedBuildings) ? u.upgradedBuildings.length : 0), 0) : 0 })),
        startingCorporationMaxedOut: corp.bStartingCorporationMaxedOut === true,
        // Data points of the server (shared by everyone) and the inventory slots unlocked by the corporations.
        dataPoints: Number.isFinite(corp.dataPoints) ? corp.dataPoints : null,
        baseCores: baseCores(it), baseAttack: baseAttack(it),
        highestBaseCoreLevel: it.BaseCoreReplicationHelperSaveData ? Number(it.BaseCoreReplicationHelperSaveData.highestBaseCoreLevelEverBeenSaved) || 0 : null,
        unlockedInventorySlots: Number.isFinite(corp.unlockedInventorySlotsNumber) ? corp.unlockedInventorySlotsNumber : null,
        depletedGatherables: depleted,
        customGameSettings: gsd.customGameSettings,
        playtime: Number.isFinite(gsd.playtimeDuration) ? gsd.playtimeDuration : null,
        savedPoiStates: Object.values(gsd.pointOfInterestMarkerActors || {}).map(p => p.pointOfInterestState),
      },
      players, buildingNames: names, buildings, places, entityIds, indoor, foundables, loot, rails, machines, grids, labels, storages, recipesUnlocked, blueprintsFound,
      // Highest electricity produced and consumed the save keeps (electricitySubsystemCustomState).
      electricityPeak: it.Mass && it.Mass.electricitySubsystemCustomState ? { produced: it.Mass.electricitySubsystemCustomState.highestProducedElectricity, consumed: it.Mass.electricitySubsystemCustomState.highestConsumedElectricity } : null,
    }
  }
  /** 768 × 768 grid of a player of the model, one byte per cell, 0 = hidden. */
  const fogGrid = player => Fog.grid((player && player.fog) || [])

  return { model, fogGrid, VITALS, assetName, isStorage, storageFragment, storageSplit, storageCell, storageContent, itemOfPath }
})()
if (typeof module !== 'undefined' && module.exports) module.exports = SaveModel
