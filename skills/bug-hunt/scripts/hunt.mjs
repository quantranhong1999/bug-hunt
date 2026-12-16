#!/usr/bin/env node
// Run the bug-hunt workflow (../workflow/bug-hunt.js) with any command-line agent as the researchers and voters.
// Claude Code runs the same script through its Workflow tool; this driver is for every other agent (Codex, a
// headless `claude -p`, or any command that reads a prompt on stdin and answers on stdout or in a file).
//
// Usage:
//   node hunt.mjs --args args.json --agent codex|claude|"<command>" [--out result.json] [--jobs 4]
//                 [--timeout 30] [--log-dir DIR] [--allow-mcp]
//
// args.json is the workflow's arguments (root, mode, paths, base, changedFiles, effort, known, context, taxonomy).
// --agent presets (each agent works read-only in the repository):
//   codex   codex exec --sandbox read-only --skip-git-repo-check --ephemeral -C {root} -o {out} -, with every
//           enabled MCP server switched off and Codex Apps, hooks and plugins disabled (the sandbox does not cover
//           them); the hunt stops if any stays on, unless --allow-mcp
//   claude  claude -p --restricted --strict-mcp-config --permission-mode dontAsk, tools Read Grep Glob and
//           "Bash(node git-ro.mjs:*)" (cwd {root}; the repository's own .claude settings and hooks are ignored; git only
//           through git-ro.mjs, which refuses options that run programs or write files)
// A custom command runs through the shell with the prompt on stdin; {root} and {out} are replaced (quoted). With
// {out} the answer is read from that file, else from stdout. The command itself must keep the agent read-only.
// Each agent's prompt and raw answer are kept in --log-dir (default <out>.agents/, owner-only). Progress goes to stderr.
// Exit status: 0 done, 1 did not start (or MCP isolation failed), 2 bad arguments, 3 no component researcher
// answered (the code was not reviewed).
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, closeSync, constants, fchmodSync, existsSync, lstatSync, realpathSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const WORKFLOW = join(HERE, '..', 'workflow', 'bug-hunt.js')

function parseArgv(argv) {
  const o = { jobs: 4, timeout: 30 }
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]
    const v = () => { if (i + 1 >= argv.length) usage('missing value for ' + k); return argv[++i] }
    if (k === '--args') o.args = v()
    else if (k === '--agent') o.agent = v()
    else if (k === '--out') o.out = v()
    else if (k === '--jobs') o.jobs = Math.max(1, parseInt(v(), 10) || 1)
    else if (k === '--timeout') o.timeout = Math.max(1, parseFloat(v()) || 30)  // minutes, at least 1
    else if (k === '--log-dir') o.logDir = v()
    else if (k === '--allow-mcp') o.allowMcp = true
    else if (k === '-h' || k === '--help') usage()
    else usage('unknown option ' + k)
  }
  if (!o.args || !o.agent) usage('--args and --agent are required')
  return o
}

function usage(msg) {
  const head = readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').filter(l => l.startsWith('//')).map(l => l.slice(3)).join('\n')
  process.stderr.write((msg ? 'error: ' + msg + '\n\n' : '') + head + '\n')
  process.exit(msg ? 2 : 0)
}

const quote = s => "'" + String(s).replace(/'/g, `'\\''`) + "'"
// `claude -p` has no OS sandbox: plain git with free arguments can run a program (git grep -O) or write a file
// (--output), so its agents get git only through git-ro.mjs, which refuses those options.
const GIT_RO = join(HERE, 'git-ro.mjs')
const presetNote = (agent, gitRoCmd) => agent === 'claude'
  ? '\n\nTools here: read and search files with Read, Grep and Glob. Run git only as `' + gitRoCmd + ' <log|show|blame|diff|grep|ls-files|ls-tree|rev-parse|cat-file|shortlog> [args]`, from the repository root (your working directory), instead of `git -C ...`; plain git and other commands are refused.'
  : ''

// Codex: the read-only sandbox covers shell commands, not MCP tools, so every MCP server of the user's config is off.
// Codex features that act outside the shell sandbox: built-in Apps tools, lifecycle hooks (run as separate
// commands), and plugins (which can add MCP servers and hooks). All off for every worker.
const CODEX_DISABLE = ['apps', 'hooks', 'plugins']
const CODEX_DISABLE_ARGS = CODEX_DISABLE.flatMap(f => ['--disable', f])

export function codexIsolation(root, allowMcp, say = () => {}) {
  const run = c => spawnSync('codex', [...CODEX_DISABLE_ARGS, ...c], { encoding: 'utf8', cwd: root })
  const list = c => {
    const r = run([...c, 'mcp', 'list', '--json'])
    try { const v = JSON.parse(r.stdout); return r.status === 0 && Array.isArray(v) ? v : null } catch { return null }
  }
  const refuse = msg => {
    if (allowMcp) { say('  warning: ' + msg + ' (--allow-mcp)'); return true }
    throw new Error(msg + '. The read-only sandbox does not cover these tools, so the hunt stops; fix it, or pass --allow-mcp to accept it.')
  }
  // the features must really be off (a managed policy can force them on)
  const feats = run(['features', 'list'])
  const on = CODEX_DISABLE.filter(f => !new RegExp('^' + f + '\\s+\\S+\\s+false\\s*$', 'm').test(feats.stdout || ''))
  if (feats.status !== 0 || on.length) refuse('Codex features still on for the hunt: ' + (on.join(', ') || 'unknown'))
  const before = list([])
  if (!before) { refuse('could not list the Codex MCP servers (`codex mcp list --json`)'); return [...CODEX_DISABLE_ARGS] }
  const off = []
  for (const x of before.filter(x => x && x.enabled && x.name && /^[\w.-]+$/.test(x.name))) {
    const flag = ['-c', `mcp_servers.${x.name}.enabled=false`]
    // an override for a server defined elsewhere can make the config invalid: keep only overrides that load
    const after = list([...off, ...flag])
    if (after && after.some(y => y.name === x.name && !y.enabled)) off.push(...flag)
  }
  // the effective configuration, in the hunted repository (project config included), with the overrides
  const still = (list(off) || before).filter(x => x && x.enabled).map(x => x.name)
  if (still.length) refuse('these Codex MCP servers cannot be switched off for the hunt: ' + still.join(', '))
  return [...CODEX_DISABLE_ARGS, ...off]
}

function commandFor(agent, root, out, extraDirs = [], ctx = {}) {
  if (agent === 'codex') {
    return { file: 'codex', argv: ['exec', '--sandbox', 'read-only', '--skip-git-repo-check', '--ephemeral', ...(ctx.codexOff || []), '-C', root, '-o', out, '-'], out }
  }
  if (agent === 'claude') {
    // --restricted: ignores the hunted repository's own .claude settings and hooks, and keeps the file tools inside
    // the repository and the extra folders (taxonomy, known lists); --strict-mcp-config: no MCP servers
    const dirs = extraDirs.flatMap(d => ['--add-dir', d])
    return { file: 'claude', argv: ['-p', '--output-format', 'text', '--restricted', '--strict-mcp-config', '--tools', 'Read,Grep,Glob,Bash',
      '--permission-mode', 'dontAsk', '--allowedTools', `Read,Grep,Glob,Bash(${ctx.gitRoCmd}:*)`, ...dirs], cwd: root }
  }
  const cmd = agent.replaceAll('{root}', quote(root)).replaceAll('{out}', quote(out))
  return { file: process.env.SHELL || '/bin/sh', argv: ['-c', cmd], cwd: root, out: agent.includes('{out}') ? out : undefined }
}

// Agents run in their own process groups: on Ctrl-C or SIGTERM the driver ends them before it exits.
const ACTIVE = new Set()
let CANCELLED = false
export function killAll(sig = 'SIGTERM') {
  CANCELLED = true
  for (const c of ACTIVE) { try { process.kill(-c.pid, sig) } catch { try { c.kill(sig) } catch { /* gone */ } } }
}

// Runs one agent. Its own process group, so a timeout ends the whole tree: SIGTERM, then SIGKILL after 10 s; a
// descendant that keeps the pipes open cannot hold the slot after the agent itself has exited.
function runOnce(spec, prompt, timeoutMin) {
  return new Promise(res => {
    const child = spawn(spec.file, spec.argv, { cwd: spec.cwd, stdio: ['pipe', 'pipe', 'pipe'], detached: true })
    ACTIVE.add(child)
    let stdout = '', stderr = '', settled = false, code = null, timedOut = false
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    const killTree = sig => { try { process.kill(-child.pid, sig) } catch { try { child.kill(sig) } catch { /* gone */ } } }
    const finish = () => {
      if (settled) return
      settled = true
      ACTIVE.delete(child)
      clearTimeout(timer); clearTimeout(hard)
      killTree('SIGKILL')
      for (const st of [child.stdin, child.stdout, child.stderr]) { try { st.destroy() } catch { /* closed */ } }
      if (timedOut) code = -1  // an agent stopped at the deadline did not finish, whatever it printed or exited with
      let answer = stdout
      if (spec.out && existsSync(spec.out)) {
        try { answer = readFileSync(spec.out, 'utf8') } catch (e) { answer = ''; stderr += '\ncannot read the answer file: ' + e.message; if (code === 0) code = -1 }
      }
      res({ code, stdout: answer, stderr })
    }
    let hard
    const timer = setTimeout(() => {
      stderr += '\n[timeout]'
      timedOut = true
      killTree('SIGTERM')
      hard = setTimeout(() => { if (code === null) code = -1; finish() }, 10_000)
    }, timeoutMin * 60_000)
    child.stdout.on('data', d => { stdout += d })
    child.stderr.on('data', d => { stderr += d })
    child.on('error', e => { stderr += String(e); code = -1; finish() })
    child.on('exit', (c, sig) => { code = c === null ? -1 : c; setTimeout(finish, 2_000) })
    child.on('close', () => finish())
    child.stdin.on('error', () => {})
    child.stdin.end(prompt)
  })
}

// The first JSON object in an answer: whole text, a fenced block, or the outermost braces.
export function extractJson(text) {
  const t = String(text || '').trim()
  const tries = [t]
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/)
  if (fence) tries.push(fence[1])
  const a = t.indexOf('{'), b = t.lastIndexOf('}')
  if (a >= 0 && b > a) tries.push(t.slice(a, b + 1))
  for (const s of tries) {
    try { const v = JSON.parse(s); if (v && typeof v === 'object' && !Array.isArray(v)) return v } catch { /* next */ }
  }
  return null
}

// The log folder holds prompts and answers about the code: private, never reached through a link.
export function prepareLogDir(dir) {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 })
  const st = lstatSync(dir)
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('log folder ' + dir + ' is a link or not a folder')
  if (typeof process.getuid === 'function' && st.uid !== process.getuid()) throw new Error('log folder ' + dir + ' belongs to another user')
  if ((st.mode & 0o077) !== 0) chmodSync(dir, 0o700)  // prompts and answers quote the code: owner only
}

function writeLog(path, text) {
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NOFOLLOW || 0), 0o600)
  try { fchmodSync(fd, 0o600); writeSync(fd, text) } finally { closeSync(fd) }
}

const schemaNote = schema => '\n\nAnswer with ONE JSON object only (no prose, no code fence) that matches this JSON Schema:\n' + JSON.stringify(schema)

// A copy with only the properties the schema declares: an agent cannot slip extra fields (an `id`, ...) into results.
export function clean(schema, v) {
  if (schema.type === 'object' && v && typeof v === 'object' && !Array.isArray(v)) {
    const out = {}
    for (const [k, sub] of Object.entries(schema.properties || {})) if (k in v) out[k] = clean(sub, v[k])
    return out
  }
  if (schema.type === 'array' && Array.isArray(v)) return v.map(x => schema.items ? clean(schema.items, x) : x)
  return v
}

// Problems of a value against the JSON Schema subset the workflow uses (type, properties, required, items, enum).
export function validate(schema, v, path = '$') {
  const errs = []
  const t = schema.type
  if (t === 'object') {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return [path + ' is not an object']
    for (const k of schema.required || []) if (!(k in v)) errs.push(path + '.' + k + ' is missing')
    for (const [k, sub] of Object.entries(schema.properties || {})) if (k in v) errs.push(...validate(sub, v[k], path + '.' + k))
  } else if (t === 'array') {
    if (!Array.isArray(v)) return [path + ' is not an array']
    if (schema.items) v.forEach((x, i) => errs.push(...validate(schema.items, x, path + '[' + i + ']')))
  } else if (t === 'string') {
    if (typeof v !== 'string') errs.push(path + ' is not a string')
  } else if (t === 'integer') {
    if (!Number.isInteger(v)) errs.push(path + ' is not an integer')
  }
  if (schema.enum && !schema.enum.includes(v)) errs.push(path + ' is not one of ' + schema.enum.join('/'))
  return errs.slice(0, 10)
}

function semaphore(n) {
  let active = 0
  const queue = []
  const next = () => { if (active < n && queue.length) { active++; queue.shift()() } }
  return fn => new Promise((res, rej) => {
    queue.push(() => fn().then(res, rej).finally(() => { active--; next() }))
    next()
  })
}

export async function hunt({ args, agent: agentName, jobs = 4, timeout = 30, logDir, allowMcp = false, log: say = m => process.stderr.write(m + '\n') }) {
  const src = readFileSync(WORKFLOW, 'utf8').replace(/^export const meta = /m, 'const meta = ')
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
  const workflow = new AsyncFunction('args', 'agent', 'parallel', 'phase', 'log', 'budget', src)
  const root = resolve(args.root || '.')
  const scratch = mkdtempSync(join(tmpdir(), 'bug-hunt-'))
  try {
    // the taxonomy and the known lists live outside the repository: copy them into one private folder, the only extra
    // folder the agents may read, and point the prompts there
    const context = join(scratch, 'context')
    mkdirSync(context, { mode: 0o700 })
    const copy = (f, i) => {
      const to = join(context, String(i) + '-' + basename(f))
      writeFileSync(to, readFileSync(resolve(f)), { mode: 0o600 })
      return to
    }
    args = { ...args }
    if (args.taxonomy) args.taxonomy = copy(args.taxonomy, 0)
    if (Array.isArray(args.known)) args.known = args.known.map((f, i) => copy(f, i + 1))
    const extraDirs = [context]
    // the claude preset's git helper, from a copy whose path has no space (the permission rule is a plain prefix)
    const ctx = {}
    if (agentName === 'claude') {
      const helper = join(context, 'git-ro.mjs')
      writeFileSync(helper, readFileSync(GIT_RO), { mode: 0o600 })
      if (/\s/.test(helper)) throw new Error('the temporary folder path has a space: ' + helper + ' (set TMPDIR)')
      ctx.gitRoCmd = 'node ' + helper
    }
    if (agentName === 'codex') ctx.codexOff = codexIsolation(root, allowMcp, say)
    if (logDir) prepareLogDir(logDir)
    const limit = semaphore(jobs)
    let seq = 0
    const stats = { agents: 0, failed: 0 }

    const agent = (prompt, opts = {}) => limit(async () => {
      if (CANCELLED) { stats.failed++; return null }
      const n = ++seq
      const label = opts.label || 'agent-' + n
      const file = String(n).padStart(3, '0') + '-' + label.replace(/[^\w.-]+/g, '_')
      const started = Date.now()
      say(`  start ${label}`)
      stats.agents++
      prompt = prompt + presetNote(agentName, ctx.gitRoCmd)
      let full = prompt + (opts.schema ? schemaNote(opts.schema) : '')
      for (let attempt = 1; attempt <= 2; attempt++) {
        if (CANCELLED) { stats.failed++; return null }
        const out = join(scratch, file + '-' + attempt + '.txt')
        const r = await runOnce(commandFor(agentName, root, out, extraDirs, ctx), full, timeout)
        if (logDir) writeLog(join(logDir, file + (attempt > 1 ? '-retry' : '') + '.md'), '# prompt\n\n' + full + '\n\n# answer (exit ' + r.code + ')\n\n' + r.stdout + (r.stderr ? '\n\n# stderr\n\n' + r.stderr.slice(-4000) : ''))
        if (r.code !== 0) {
          say(`  FAIL  ${label}: exit ${r.code} ${r.stderr.trim().split('\n').slice(-1)[0] || ''}`)
          continue
        }
        if (!opts.schema) { say(`  done  ${label} (${Math.round((Date.now() - started) / 1000)} s)`); return r.stdout.trim() }
        const v = extractJson(r.stdout)
        const missing = v ? validate(opts.schema, v) : ['no JSON object']
        if (!missing.length) { say(`  done  ${label} (${Math.round((Date.now() - started) / 1000)} s)`); return clean(opts.schema, v) }
        say(`  retry ${label}: answer does not match the schema (${missing.slice(0, 3).join('; ')})`)
        full = prompt + schemaNote(opts.schema) + '\n\nYour previous answer did not match the schema (' + missing.join('; ') + '). Answer again with the JSON object only.'
      }
      stats.failed++
      return null
    })
    const parallel = thunks => Promise.all(thunks.map(t => Promise.resolve().then(t).catch(e => { say('  error: ' + (e && e.message || e)); return null })))
    const phase = t => say('== ' + t)
    const budget = { total: null, spent: () => 0, remaining: () => Infinity }
    const result = await workflow(args, agent, parallel, phase, m => say('  ' + m), budget)
    return { result, stats }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

const isMain = () => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)) } catch { return false } }
if (process.argv[1] && isMain()) {
  const o = parseArgv(process.argv.slice(2))
  const args = JSON.parse(readFileSync(o.args, 'utf8'))
  const logDir = o.logDir || (o.out ? o.out.replace(/\.json$/, '') + '.agents' : mkdtempSync(join(tmpdir(), 'bug-hunt-agents-')))
  process.stderr.write(`bug-hunt: agent ${o.agent}, ${o.jobs} at a time, agent logs in ${logDir}\n`)
  const t0 = Date.now()
  for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
    process.on(sig, () => { process.stderr.write(`bug-hunt: ${sig}, stopping the agents\n`); killAll('SIGTERM'); setTimeout(() => { killAll('SIGKILL'); process.exit(code) }, 3000) })
  }
  const { result, stats } = await hunt({ args, agent: o.agent, jobs: o.jobs, timeout: o.timeout, logDir, allowMcp: !!o.allowMcp })
  if (CANCELLED) {  // a cut-short hunt is not a result: keep any earlier --out file as it is (the signal handler exits)
    process.stderr.write('bug-hunt: cancelled, no result written\n')
  } else {
    const text = JSON.stringify(result, null, 1)
    if (o.out) writeFileSync(o.out, text + '\n'); else process.stdout.write(text + '\n')
    process.stderr.write(`bug-hunt: ${stats.agents} agents (${stats.failed} without a usable answer), ${Math.round((Date.now() - t0) / 60000)} min` + (o.out ? `, result in ${o.out}` : '') + '\n')
    // 1: did not start or no inventory; 3: no research unit gave a usable answer (no coverage, not a clean result)
    const failed = !result || result.started === false || result.error
    const noCoverage = result && !failed && result.researched === 0
    if (noCoverage) process.stderr.write('bug-hunt: no component researcher gave a usable answer: the code was not reviewed\n')
    process.exitCode = failed ? 1 : noCoverage ? 3 : 0  // no process.exit: let a piped stdout drain
  }
}
