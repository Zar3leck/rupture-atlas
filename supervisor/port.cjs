'use strict'
// Does Docker publish the game port? The container cannot ask Docker: it has no access to it, on purpose. It looks from the outside
// instead: a word sent to the host (the gateway of the bridge network) on that port comes back here only when the port is published.
// Measured on a bridge network, 2 January 2027: 20 ms when published, nothing otherwise. A Docker without its userland proxy, or a
// container on the host network, also gives nothing: so "false" is told as a doubt, never as a certainty.
const dgram = require('node:dgram'), fs = require('node:fs'), crypto = require('node:crypto')

function gateway(read = () => fs.readFileSync('/proc/net/route', 'utf8')) {
  try {
    for (const line of read().split('\n').slice(1)) {
      const [, destination, via] = line.trim().split(/\s+/)
      if (destination === '00000000' && /^[0-9A-F]{8}$/i.test(via) && via !== '00000000') return via.match(/../g).reverse().map(x => parseInt(x, 16)).join('.')
    }
  } catch {}
  return null
}
// The ports of the game that the template, compose.yaml and the documentation open from the start.
const RANGE = Array.from({length: 10}, (_, i) => 7777 + i)
/** true: published. false: nothing came back. null: cannot be known now (port in use here, no gateway). host: for the tests. */
function published(port, {host = gateway(), wait = 1000} = {}) {
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return Promise.resolve(null)
  return new Promise(done => {
    const socket = dgram.createSocket('udp4'), word = crypto.randomBytes(16), timers = []
    let over = false
    const end = value => { if (over) return; over = true; timers.forEach(clearTimeout); try { socket.close() } catch {} done(value) }
    const send = () => { try { socket.send(word, port, host, () => {}) } catch {} }
    socket.on('error', () => end(null))
    socket.on('message', m => { if (m.equals(word)) end(true) })
    socket.bind(port, () => { send(); timers.push(setTimeout(send, wait / 3), setTimeout(() => end(false), wait)) })
  })
}
/** The ports of the range that are published and free. */
const open = async (look = published) => (await Promise.all(RANGE.map(async p => await look(p) === true ? p : 0))).filter(Boolean)
module.exports = {gateway, published, open, RANGE}
