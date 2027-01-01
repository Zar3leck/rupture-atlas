'use strict'
const fs = require('node:fs')
const file = '.sr-session-state'
// A game that was killed or crashed could not close its session. Epic keeps
// such a session listed for about three minutes without news from its server,
// and players then get a "several servers" error. This wait does not depend on
// the setting: after a clean stop the game closes its session and no wait is
// needed, which is why the setting defaults to 0.
const unclean = 180
// The three minutes run from the last sign of life of the game, not from the next start: while it runs, launch.sh touches the marker
// every 15 s (17 December 2026: players could already join while the server still announced a minute of wait).
// Marker: "running", or "stopped <time>", or "stopped <time> <opening>" when
// the server was stopped cleanly before its planned opening. A game killed
// earlier may then still be listed by Epic until that opening, which the next
// start keeps (never more than 180 s ahead, should the clock have moved).
function delay(previous, now, seconds, alive = now) {
  if (previous === 'running') return Math.max(0, Math.max(seconds,unclean) - Math.max(0, now - alive))
  const stopped = /^stopped ([0-9]{1,12})(?: ([0-9]{1,12}))?$/.exec(previous || '')
  if (!stopped) return seconds
  const left = Math.max(0, seconds - Math.max(0, now - Number(stopped[1])))
  return stopped[2] ? Math.max(left, Math.min(unclean, Number(stopped[2]) - now)) : left
}
// What a clean stop records. The planned opening is kept only while still ahead.
function stopped(now, opening) {
  const at = /^[0-9]{1,12}$/.test(String(opening || '')) ? Number(opening) : 0
  return 'stopped '+now+(at > now ? ' '+at : '')
}
function record(state) {
  const temp = fs.mkdtempSync('./.sr-state-')
  fs.writeFileSync(temp+'/state',state,{flag:'wx',mode:0o600})
  fs.renameSync(temp+'/state',file)
  fs.rmdirSync(temp)
}
if (require.main === module) {
  const now = Math.floor(Date.now()/1000)
  switch (process.argv[2]) {
    case 'delay': {
      const stat = fs.lstatSync(file,{throwIfNoEntry:false})
      if (stat && (!stat.isFile() || stat.size > 64)) throw Error('Invalid session marker')
      const previous = stat ? fs.readFileSync(file,'utf8') : ''
      console.log(delay(previous,now,Number(process.env.EOS_DELAY || '0'),stat ? Math.floor(stat.mtimeMs/1000) : now))
      break
    }
    case 'start': record('running'); break
    case 'stop': record(stopped(now,process.argv[3])); break
    default: process.exitCode = 2
  }
}
module.exports = {delay,stopped,unclean}
