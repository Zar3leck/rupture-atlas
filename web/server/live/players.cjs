'use strict'
// Connected players, read when the interface asks for them.
// Checked on build 27247824 (14 December 2026, one player online): GetPlayerName
// gives the nickname (PlayerNamePrivate has no getter), GetUniqueNetIdAsString
// gives the SteamID64 used as the key of that player in the save, GetPawn then
// K2_GetActorLocation and K2_GetActorRotation give position and rotation.
const {WORLD, r1, none, stripEnum} = require('./control.cjs')

const text = v => (typeof v === 'string' && v && v !== 'None') ? v : (v && typeof v.Text === 'string' ? v.Text : null)
const fail = e => ({available: false, error: (e && e.message) || 'The game is not available'})

/** seen({at, list}): called with the positions of the players at each reading. */
function createPlayers({control, now}, {seen = () => {}} = {}) {
  const {call, read, soft} = control
  async function playerArray() {
    const {ReturnValue} = await call('/Script/Engine.Default__GameplayStatics', 'GetGameState', {WorldContextObject: WORLD})
    if (none(ReturnValue)) throw Error('The game state is not ready')
    const a = await read(ReturnValue, 'PlayerArray')
    if (!Array.isArray(a.PlayerArray)) throw Error('The game did not list its players')
    return a.PlayerArray
  }

  async function count() {
    try { return {available: true, count: (await playerArray()).length} } catch (e) { return fail(e) }
  }
  async function list() {
    try {
      const out = []
      for (const state of await playerArray()) {
        let name = await soft(async () => text((await call(state, 'GetPlayerName')).ReturnValue))
        if (!name) name = await soft(async () => text((await read(state, 'PlayerNamePrivate')).PlayerNamePrivate))
        // The identifier links a connected player to the Steam sign-in and to the save.
        // It is for the server side only: the API never sends it to another player.
        const id = await soft(async () => { const v = (await call(state, 'GetUniqueNetIdAsString')).ReturnValue; return /^\d{17}$/.test(v) ? v : null })
        let position = null, rotation = null, profession = null
        const pawn = await soft(async () => (await call(state, 'GetPawn')).ReturnValue)
        if (!none(pawn)) {
          position = await soft(async () => { const l = (await call(pawn, 'K2_GetActorLocation')).ReturnValue; return {x: r1(l.X), y: r1(l.Y), z: r1(l.Z)} })
          rotation = await soft(async () => { const r = (await call(pawn, 'K2_GetActorRotation')).ReturnValue; return {pitch: r.Pitch, yaw: r.Yaw, roll: r.Roll} })
          profession = await soft(async () => stripEnum((await call(pawn, 'GetProfession')).ReturnValue))
        }
        out.push({name: name || null, id, position, rotation, profession, pawn: typeof pawn === 'string' && !none(pawn) ? pawn : null, state})
      }
      seen({at: now(), list: out.map(p => p.position).filter(Boolean)})
      return {available: true, players: out}
    } catch (e) { return fail(e) }
  }
  return {count, list}
}

module.exports = {createPlayers, fail}
