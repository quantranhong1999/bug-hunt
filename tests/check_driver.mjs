// Runs scripts/hunt.mjs with a fake command-line agent (tests/fake_agent.mjs). Run: node tests/check_driver.mjs
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { clean, extractJson, hunt, prepareLogDir, validate } from '../skills/bug-hunt/scripts/hunt.mjs'
import { check } from '../skills/bug-hunt/scripts/git-ro.mjs'

const fake = fileURLToPath(new URL('./fake_agent.mjs', import.meta.url))
const driver = fileURLToPath(new URL('../skills/bug-hunt/scripts/hunt.mjs', import.meta.url))
const tmp = mkdtempSync(join(tmpdir(), 'bug-hunt-test-'))
writeFileSync(join(tmp, 'taxonomy.md'), '# taxonomy\n')
writeFileSync(join(tmp, 'known.md'), '- known bug\n')
const args = { root: tmp, taxonomy: join(tmp, 'taxonomy.md'), known: [join(tmp, 'known.md')], effort: 'medium', paths: ['src'] }
const quiet = () => {}

try {
  assert.deepEqual(extractJson('{"a":1}'), { a: 1 })
  assert.deepEqual(extractJson('text\n```json\n{"a":2}\n```'), { a: 2 })
  assert.deepEqual(extractJson('Sure: {"a":3} done'), { a: 3 })
  assert.equal(extractJson('no json here'), null)
  assert.equal(extractJson('[1,2]'), null)

  // a custom command: prose answers parsed, the non-JSON answer retried, the vote tallied in code
  const logDir = join(tmp, 'agents')
  const { result, stats } = await hunt({ args, agent: `node ${JSON.stringify(fake)}`, jobs: 3, logDir, log: quiet })
  assert.deepEqual(result.confirmed.map(f => f.title), ['real bug'])
  assert.deepEqual(result.rejected.map(f => f.title), ['weak bug'])
  assert.deepEqual(result.lost, [])
  assert.equal(stats.failed, 0)
  assert.ok(readdirSync(logDir).some(n => n.includes('sweep_parity') && n.endsWith('-retry.md')), 'the retry is logged')
  // the agents see private copies of the taxonomy and known lists, not the originals' folders
  const inv = readFileSync(join(logDir, readdirSync(logDir).find(n => n.includes('research_a'))), 'utf8')
  assert.match(inv, /bug-hunt-[^/]+\/context\/0-taxonomy\.md/)
  assert.match(inv, /context\/1-known\.md/)
  assert.ok(!inv.includes(join(tmp, 'taxonomy.md')))

  // {out}: the answer is read from the file the command writes
  const viaFile = await hunt({ args, agent: `node ${JSON.stringify(fake)} > {out}`, jobs: 2, log: quiet })
  assert.deepEqual(viaFile.result.confirmed.map(f => f.title), ['real bug'])

  // an agent that always fails: the run ends with an error, not a crash
  const broken = await hunt({ args, agent: 'exit 7', jobs: 2, log: quiet })
  assert.equal(broken.result.error, 'inventory returned no component')
  assert.ok(broken.stats.failed >= 1)

  // an answer file the driver cannot read: that agent fails, the run goes on
  const unreadable = await hunt({ args, agent: 'mkdir {out}', jobs: 2, log: quiet })
  assert.equal(unreadable.result.error, 'inventory returned no component')

  // no research unit answers: exit status 3 (no coverage), not 0
  const onlyInventory = join(tmp, 'only-inventory.sh')
  writeFileSync(onlyInventory, `p=$(cat); case "$p" in "You plan"*) node ${JSON.stringify(fake)} <<EOF2
$p
EOF2
;; *) exit 9;; esac
`)
  const argsFile0 = join(tmp, 'args0.json')
  writeFileSync(argsFile0, JSON.stringify(args))
  const none = spawnSync(process.execPath, [driver, '--args', argsFile0, '--agent', `sh ${JSON.stringify(onlyInventory)}`, '--out', join(tmp, 'none.json')], { encoding: 'utf8' })
  assert.equal(none.status, 3, none.stderr)
  assert.match(none.stderr, /the code was not reviewed/)

  // a sweep answers but no component researcher does: still no coverage (exit 3)
  const sweepOnly = join(tmp, 'sweep-only.sh')
  writeFileSync(sweepOnly, `p=$(cat); case "$p" in "You plan"*|*"following up past bug fixes"*) node ${JSON.stringify(fake)} <<EOF2\n$p\nEOF2\n;; *) exit 9;; esac\n`)
  const so = spawnSync(process.execPath, [driver, '--args', argsFile0, '--agent', `sh ${JSON.stringify(sweepOnly)}`, '--out', join(tmp, 'so.json')], { encoding: 'utf8' })
  assert.equal(so.status, 3, so.stderr)

  // undeclared fields from an agent are dropped
  const S0 = { type: 'object', properties: { findings: { type: 'array', items: { type: 'object', properties: { line: { type: 'integer' } } } } } }
  assert.deepEqual(clean(S0, { findings: [{ line: 3, id: '../../x' }], extra: 1 }), { findings: [{ line: 3 }] })

  // codex preset: an MCP server that stays on stops the hunt, unless --allow-mcp
  const bin = join(tmp, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'codex'), '#!/bin/sh\ncase "$*" in *"mcp list --json"*) echo \'[{"name":"writer","enabled":true}]\';; *"features list"*) case "$*" in *"--disable apps --disable hooks --disable plugins"*) printf "apps  stable  false\\nhooks  stable  false\\nplugins  stable  false\\n";; *) exit 1;; esac;; *) exit 1;; esac\n')
  chmodSync(join(bin, 'codex'), 0o755)
  const oldPath = process.env.PATH
  process.env.PATH = bin + ':' + oldPath
  try {
    await assert.rejects(hunt({ args, agent: 'codex', jobs: 1, log: quiet }), /cannot be switched off.*writer/)
    const allowed = await hunt({ args, agent: 'codex', jobs: 1, allowMcp: true, log: quiet })
    assert.equal(allowed.result.error, 'inventory returned no component')  // ran (the fake codex exec fails)
  } finally { process.env.PATH = oldPath }

  // the command line: result file, exit code 0
  const argsFile = join(tmp, 'args.json'), out = join(tmp, 'result.json')
  writeFileSync(argsFile, JSON.stringify(args))
  const r = spawnSync(process.execPath, [driver, '--args', argsFile, '--agent', `node ${JSON.stringify(fake)}`, '--out', out], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(JSON.parse(readFileSync(out, 'utf8')).confirmed.length, 1)
  assert.match(r.stderr, /agent logs in .*result\.agents/)
  const bad = spawnSync(process.execPath, [driver, '--agent', 'codex'], { encoding: 'utf8' })
  assert.equal(bad.status, 2)
  // schema check: nested types, not only top-level keys
  const S = { type: 'object', required: ['findings'], properties: { findings: { type: 'array', items: { type: 'object', required: ['line'], properties: { line: { type: 'integer' }, severity: { type: 'string', enum: ['HIGH', 'LOW'] } } } } } }
  assert.deepEqual(validate(S, { findings: [{ line: 3, severity: 'LOW' }] }), [])
  assert.notDeepEqual(validate(S, { findings: {} }), [])
  assert.notDeepEqual(validate(S, { findings: [{ line: '3' }] }), [])
  assert.notDeepEqual(validate(S, { findings: [{ line: 3, severity: 'MAYBE' }] }), [])

  // started through a symlink (a linked skill install): still runs
  const link2 = join(tmp, 'hunt-link.mjs')
  symlinkSync(driver, link2)
  const help = spawnSync(process.execPath, [link2, '--help'], { encoding: 'utf8' })
  assert.match(help.stderr, /Usage:/)

  // timeout: an agent whose child keeps the pipes open does not hold the run
  const t1 = Date.now()
  const stuck = await hunt({ args, agent: '(sleep 600 &); sleep 600', jobs: 1, timeout: 0.05, log: quiet })
  assert.equal(stuck.result.error, 'inventory returned no component')
  assert.ok(Date.now() - t1 < 40_000, 'the stuck agent was killed')

  // timeout: an agent that answers on SIGTERM and exits 0 still failed (it did not finish)
  const graceful = join(tmp, 'graceful.sh')
  writeFileSync(graceful, `cat >/dev/null; trap 'echo "{\\"components\\":[{\\"name\\":\\"a\\",\\"paths\\":[\\"src\\"],\\"brief\\":\\"b\\"}]}"; exit 0' TERM; sleep 600 & wait\n`)
  const late = await hunt({ args, agent: `sh ${JSON.stringify(graceful)}`, jobs: 1, timeout: 0.02, log: quiet })
  assert.equal(late.result.error, 'inventory returned no component')

  // Ctrl-C: agents stopped, no result written, an earlier --out file kept
  const slow = join(tmp, 'slow.sh')
  writeFileSync(slow, `p=$(cat); case "$p" in "You plan"*) node ${JSON.stringify(fake)} <<EOF2\n$p\nEOF2\n;; *) sleep 600;; esac\n`)
  const keep = join(tmp, 'keep.json')
  writeFileSync(keep, '{"earlier": true}\n')
  const cut = spawn(process.execPath, [driver, '--args', argsFile0, '--agent', `sh ${JSON.stringify(slow)}`, '--out', keep], { stdio: ['ignore', 'ignore', 'pipe'] })
  let cutErr = ''
  cut.stderr.on('data', d => { cutErr += d; if (/start research/.test(cutErr) && !cut.sent) { cut.sent = true; cut.kill('SIGINT') } })
  const cutCode = await new Promise(r => cut.on('exit', c => r(c)))
  assert.equal(cutCode, 130, cutErr)
  assert.match(cutErr, /cancelled, no result written/)
  assert.equal(readFileSync(keep, 'utf8'), '{"earlier": true}\n')

  // git-ro: read-only git for the claude preset
  for (const ok of [['log', '--oneline', '-5'], ['grep', '-n', 'foo'], ['grep', '-c', 'x'], ['show', '-p', 'HEAD'], ['diff', 'HEAD~1', '--', 'src/a.txt'], ['log', '--', 'tests'], ['log', 'HEAD~3..HEAD'], ['diff', 'main...topic'], ['log', '-SOrderStore'], ['grep', '-eOrder', 'x']]) {
    assert.equal(check(ok), null, ok.join(' '))
  }
  for (const bad of [['commit', '-m', 'x'], ['grep', '-Osh', 'x'], ['grep', '-iOsh', 'x'], ['grep', '--open-files-in-pager=sh', 'x'],
    ['grep', '--open-f=sh', 'x'], ['log', '--output=/tmp/x'], ['log', '--out=/tmp/x'], ['diff', '--ext-diff'], ['cat-file', '--filters', 'HEAD:a'],
    ['show', '--textconv', 'HEAD'], ['-c', 'core.pager=sh', 'log'], ['diff', '--no-index', '/etc/hosts', 'a'], ['diff', '--no-i', 'a', 'b'],
    ['blame', '--contents', '/etc/hosts', 'a'], ['log', '--show-signature'], ['diff', '/etc/hosts', '/etc/passwd'], ['diff', '--', relative(process.cwd(), '/etc/hosts'), 'a'],
    ['log', '-O/etc/hosts'], ['diff', '--orderfile=/etc/hosts'], ['grep', '--file=/etc/hosts'], ['grep', '-f/etc/hosts'], ['grep', '-if/etc/hosts'],
    ['grep', '-f', '/etc/hosts'], ['ls-files', '--exclude-from=/etc/hosts'], ['ls-files', '-X/etc/hosts'], ['blame', '--ignore-revs-file=/etc/hosts', 'a'],
    ['blame', '-S', '/etc/hosts', 'a'], ['diff', 'x/../../y'], ['grep', '--file=sub/../../z'], ['show', 'HEAD:../x'], ['log', '--', '..']]) {
    assert.notEqual(check(bad), null, bad.join(' '))
  }
  const gitRo = fileURLToPath(new URL('../skills/bug-hunt/scripts/git-ro.mjs', import.meta.url))
  const repo = join(tmp, 'repo')
  mkdirSync(repo)
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: repo })
  writeFileSync(join(repo, 'a.txt'), 'hello\n')
  spawnSync('git', ['add', '-A'], { cwd: repo })
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'first'], { cwd: repo })
  const lg = spawnSync(process.execPath, [gitRo, 'log', '--format=%s'], { cwd: repo, encoding: 'utf8' })
  assert.equal(lg.stdout.trim(), 'first', lg.stderr)
  const refused = spawnSync(process.execPath, [gitRo, 'grep', '-Otouch', 'hello'], { cwd: repo, encoding: 'utf8' })
  assert.equal(refused.status, 2)

  // log folder: never through a link
  const target = join(tmp, 'elsewhere'), link = join(tmp, 'link.agents')
  mkdirSync(target)
  symlinkSync(target, link)
  assert.throws(() => prepareLogDir(link), /link/)

  console.log('driver: ok')
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
