'use strict'
// Runs every test of the project, one Node process per file, several at once: node tests/run.cjs
// Optional filter: node tests/run.cjs web   (only files whose path contains "web"; web/api works on every system)
// No dependency, no network, no game, no Docker: synthetic data in temporary folders, ports chosen by the system.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')

const filter = process.argv[2] || ''
const files = ['supervisor', 'web']
  .flatMap(dir => fs.readdirSync(path.join(__dirname, dir)).filter(n => n.endsWith('.test.cjs')).map(n => dir + '/' + n))
  .filter(f => f.includes(filter))
  .sort()
const lanes = Math.max(1, Math.min(6, Math.floor(os.availableParallelism() / 2)))

const runFile = file => new Promise(resolve => {
  const started = Date.now()
  let out = ''
  const run = spawn(process.execPath, [path.join(__dirname, file)], { cwd: __dirname, timeout: 300000 })
  run.stdout.on('data', d => { out += d }); run.stderr.on('data', d => { out += d })
  run.on('error', e => { out += String(e) + '\n' })
  run.on('close', code => resolve({ file, ok: code === 0, out, seconds: ((Date.now() - started) / 1000).toFixed(1) }))
})

;(async () => {
  // The longest ones first, so that none is left alone at the end.
  const long = ['web/api', 'supervisor/control', 'supervisor/prepare', 'web/main'], rank = f => (long.findIndex(l => f.startsWith(l)) + long.length + 1) % (long.length + 1)
  const queue = [...files].sort((a, b) => rank(a) - rank(b))
  let failed = 0
  await Promise.all(Array.from({ length: lanes }, async () => {
    while (queue.length) {
      const r = await runFile(queue.shift())
      if (!r.ok) failed++
      console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.file}  (${r.seconds} s)`)
      if (!r.ok) process.stdout.write(r.out)
    }
  }))
  console.log(`\n${files.length - failed} of ${files.length} test files passed`)
  process.exit(failed || !files.length ? 1 : 0)
})()
