// Aggregate every suite in this repository: run the file checks, the Host suite and the
// client harness in one process, print a per-suite table and exit non-zero on any failure.
import { main as checkFiles } from './check-files.mjs'
import { main as testHost } from './test-host.mjs'
import { main as testClient } from './test-client.mjs'

const suites = [
  ['check-files.mjs', checkFiles],
  ['test-host.mjs', testHost],
  ['test-client.mjs', testClient],
]

const rows = []
let totalPass = 0
let totalFail = 0
for (const [name, run] of suites) {
  let result = { pass: 0, fail: 1 }
  try {
    result = await run({ quiet: true })
  } catch (error) {
    result = { pass: 0, fail: 1, error: error?.stack ?? String(error) }
  }
  totalPass += result.pass
  totalFail += result.fail
  rows.push({ name, ...result })
  if (result.error !== undefined) console.error(`\n${name} threw:\n${result.error}`)
}

const width = Math.max(...rows.map((row) => row.name.length))
const label = (row) => `${row.name.padEnd(width)}  checks ${String(row.pass + row.fail).padStart(3)}  pass ${String(row.pass).padStart(3)}  fail ${String(row.fail).padStart(2)}  ${row.fail === 0 ? 'PASS' : 'FAIL'}`
for (const row of rows) console.log(label(row))
console.log(`${'TOTAL'.padEnd(width)}  checks ${String(totalPass + totalFail).padStart(3)}  pass ${String(totalPass).padStart(3)}  fail ${String(totalFail).padStart(2)}  ${totalFail === 0 ? 'PASS' : 'FAIL'}`)

process.exitCode = totalFail === 0 ? 0 : 1
