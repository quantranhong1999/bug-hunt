// Runs scripts/hunt.mjs with a fake command-line agent (tests/fake_agent.mjs). Run: node tests/check_driver.mjs
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { extractJson, hunt, prepareLogDir } from '../skills/bug-hunt/scripts/hunt.mjs'
import { check } from '../skills/bug-hunt/scripts/git-ro.mjs'

const fake = fileURLToPath(new URL('./fake_agent.mjs', import.meta.url))
const driver = fileURLToPath(new URL('../skills/bug-hunt/scripts/hunt.mjs', import.meta.url))
const tmp = mkdtempSync(join(tmpdir(), 'bug-hunt-test-'))
const args = { root: tmp, taxonomy: '/t.md', effort: 'medium', paths: ['src'] }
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

  // {out}: the answer is read from the file the command writes
  const viaFile = await hunt({ args, agent: `node ${JSON.stringify(fake)} > {out}`, jobs: 2, log: quiet })
  assert.deepEqual(viaFile.result.confirmed.map(f => f.title), ['real bug'])

  // an agent that always fails: the run ends with an error, not a crash
  const broken = await hunt({ args, agent: 'exit 7', jobs: 2, log: quiet })
  assert.equal(broken.result.error, 'inventory returned no component')
  assert.ok(broken.stats.failed >= 1)

  // the command line: result file, exit code 0
  const argsFile = join(tmp, 'args.json'), out = join(tmp, 'result.json')
  writeFileSync(argsFile, JSON.stringify(args))
  const r = spawnSync(process.execPath, [driver, '--args', argsFile, '--agent', `node ${JSON.stringify(fake)}`, '--out', out], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(JSON.parse(readFileSync(out, 'utf8')).confirmed.length, 1)
  assert.match(r.stderr, /agent logs in .*result\.agents/)
  const bad = spawnSync(process.execPath, [driver, '--agent', 'codex'], { encoding: 'utf8' })
  assert.equal(bad.status, 2)
  // git-ro: read-only git for the claude preset
  for (const ok of [['log', '--oneline', '-5'], ['grep', '-n', 'foo'], ['grep', '-c', 'x'], ['show', '-p', 'HEAD'], ['diff', 'HEAD~1', '--', '-O']]) {
    assert.equal(check(ok), null, ok.join(' '))
  }
  for (const bad of [['commit', '-m', 'x'], ['grep', '-Osh', 'x'], ['grep', '-iOsh', 'x'], ['grep', '--open-files-in-pager=sh', 'x'],
    ['grep', '--open-f=sh', 'x'], ['log', '--output=/tmp/x'], ['log', '--out=/tmp/x'], ['diff', '--ext-diff'], ['cat-file', '--filters', 'HEAD:a'],
    ['show', '--textconv', 'HEAD'], ['-c', 'core.pager=sh', 'log']]) {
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
