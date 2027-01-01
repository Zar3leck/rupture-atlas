'use strict'
// The game port seen from the outside: a word sent to the host comes back when the port is published.
const assert = require('node:assert'), dgram = require('node:dgram')
const {gateway, published, open, RANGE} = require('../../supervisor/port.cjs')
const route = 'Iface\tDestination\tGateway\tFlags\neth0\t00000000\t010011AC\t0003\neth0\t000011AC\t00000000\t0001\n'
assert.equal(gateway(() => route), '172.17.0.1')
assert.equal(gateway(() => 'Iface\tDestination\tGateway\n'), null)
assert.equal(gateway(() => { throw Error('no such file') }), null)
const free = () => new Promise(ok => { const s = dgram.createSocket('udp4'); s.bind(0, '127.0.0.1', () => { const {port} = s.address(); s.close(() => ok(port)) }) })
;(async () => {
  const port = await free()
  assert.equal(await published(port, {host: '127.0.0.1', wait: 600}), true, 'the word came back')
  assert.equal(await published(port, {host: '127.0.0.1', wait: 600}), true, 'the port is free again at once')
  assert.equal(await published(port, {host: '192.0.2.1', wait: 150}), false, 'nothing came back')
  assert.equal(await published(port, {host: null}), null)
  assert.equal(await published(0, {host: '127.0.0.1'}), null)
  const taken = dgram.createSocket('udp4')
  await new Promise(ok => taken.bind(port, ok))
  assert.equal(await published(port, {host: '127.0.0.1', wait: 150}), null, 'in use here: not known')
  taken.close()
  assert.deepEqual([RANGE[0], RANGE[9], RANGE.length], [7777, 7786, 10])
  assert.deepEqual(await open(async p => p === 7779 ? true : p === 7777 ? null : false), [7779])
  console.log('game port: published, not published, unknown')
})()
