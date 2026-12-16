#!/usr/bin/env node
// Run the bug-hunt workflow (../workflow/bug-hunt.js) with any command-line agent as the researchers and voters.
// Claude Code runs the same script through its Workflow tool; this driver is for every other agent (Codex, a
// headless `claude -p`, or any command that reads a prompt on stdin and answers on stdout or in a file).
//
// Usage:
//   node hunt.mjs --args args.json --agent codex|claude|"<command>" [--out result.json] [--jobs 4]
//                 [--timeout 30] [--log-dir DIR]
//
// args.json is the workflow's arguments (root, mode, paths, base, changedFiles, effort, known, context, taxonomy).
// --agent presets (each agent works read-only in the repository):
//   codex   codex exec --sandbox read-only --skip-git-repo-check --ephemeral -C {root} -o {out} -
//   claude  claude -p --restricted --strict-mcp-config --permission-mode dontAsk, tools Read Grep Glob and
//           "Bash(node git-ro.mjs:*)" (cwd {root}; the repository's own .claude settings and hooks are ignored; git only
//           through git-ro.mjs, which refuses options that run programs or write files)
// A custom command runs through the shell with the prompt on stdin; {root} and {out} are replaced (quoted). With
// {out} the answer is read from that file, else from stdout. The command itself must keep the agent read-only.
// Each agent's prompt and raw answer are kept in --log-dir (default <out>.agents/). Progress goes to stderr.
import { spawn } from 'node:child_process'
import { closeSync, constants, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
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
    else if (k === '--timeout') o.timeout = Math.max(1, parseFloat(v()) || 30)
    else if (k === '--log-dir') o.logDir = v()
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
const GIT_RO_CMD = 'node ' + GIT_RO
const PRESET_NOTE = {
  claude: '\n\nTools here: read and search files with Read, Grep and Glob. Run git only as `' + GIT_RO_CMD + ' <log|show|blame|diff|grep|ls-files|ls-tree|rev-parse|cat-file|shortlog> [args]`, from the repository root (your working directory), instead of `git -C ...`; plain git and other commands are refused.',
}

function commandFor(agent, root, out, extraDirs = []) {
  if (agent === 'codex') {
    return { file: 'codex', argv: ['exec', '--sandbox', 'read-only', '--skip-git-repo-check', '--ephemeral', '-C', root, '-o', out, '-'], out }
  }
  if (agent === 'claude') {
    // --restricted: ignores the hunted repository's own .claude settings and hooks, and keeps the file tools inside
    // the repository and the extra folders (taxonomy, known lists); --strict-mcp-config: no MCP servers
    const dirs = extraDirs.flatMap(d => ['--add-dir', d])
    return { file: 'claude', argv: ['-p', '--output-format', 'text', '--restricted', '--strict-mcp-config', '--tools', 'Read,Grep,Glob,Bash',
      '--permission-mode', 'dontAsk', '--allowedTools', `Read,Grep,Glob,Bash(${GIT_RO_CMD}:*)`, ...dirs], cwd: root }
  }
  const cmd = agent.replaceAll('{root}', quote(root)).replaceAll('{out}', quote(out))
  return { file: process.env.SHELL || '/bin/sh', argv: ['-c', cmd], cwd: root, out: agent.includes('{out}') ? out : undefined }
}

function runOnce(spec, prompt, timeoutMin) {
  return new Promise(res => {
    const child = spawn(spec.file, spec.argv, { cwd: spec.cwd, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = '', stderr = ''
    const timer = setTimeout(() => { stderr += '\n[timeout]'; child.kill('SIGTERM') }, timeoutMin * 60_000)
    child.stdout.on('data', d => { stdout += d })
    child.stderr.on('data', d => { stderr += d })
    child.on('error', e => { clearTimeout(timer); res({ code: -1, stdout, stderr: stderr + String(e) }) })
    child.on('close', code => {
      clearTimeout(timer)
      const answer = spec.out && existsSync(spec.out) ? readFileSync(spec.out, 'utf8') : stdout
      res({ code, stdout: answer, stderr })
    })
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
}

function writeLog(path, text) {
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NOFOLLOW || 0), 0o600)
  try { writeSync(fd, text) } finally { closeSync(fd) }
}

const schemaNote = schema => '\n\nAnswer with ONE JSON object only (no prose, no code fence) that matches this JSON Schema:\n' + JSON.stringify(schema)

function missingRequired(schema, v) {
  return (schema.required || []).filter(k => !(k in v))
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

export async function hunt({ args, agent: agentName, jobs = 4, timeout = 30, logDir, log: say = m => process.stderr.write(m + '\n') }) {
  const src = readFileSync(WORKFLOW, 'utf8').replace(/^export const meta = /m, 'const meta = ')
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
  const workflow = new AsyncFunction('args', 'agent', 'parallel', 'phase', 'log', 'budget', src)
  const root = resolve(args.root || '.')
  const scratch = mkdtempSync(join(tmpdir(), 'bug-hunt-'))
  // folders outside the repository the agents must read: the taxonomy's and the known lists'
  const extraDirs = [...new Set([args.taxonomy, ...(Array.isArray(args.known) ? args.known : [])].filter(Boolean).map(f => dirname(resolve(f))))].filter(d => d !== root)
  if (logDir) prepareLogDir(logDir)
  const limit = semaphore(jobs)
  let seq = 0
  const stats = { agents: 0, failed: 0 }

  const agent = (prompt, opts = {}) => limit(async () => {
    const n = ++seq
    const label = opts.label || 'agent-' + n
    const file = String(n).padStart(3, '0') + '-' + label.replace(/[^\w.-]+/g, '_')
    const started = Date.now()
    say(`  start ${label}`)
    stats.agents++
    prompt = prompt + (PRESET_NOTE[agentName] || '')
    let full = prompt + (opts.schema ? schemaNote(opts.schema) : '')
    for (let attempt = 1; attempt <= 2; attempt++) {
      const out = join(scratch, file + '-' + attempt + '.txt')
      const r = await runOnce(commandFor(agentName, root, out, extraDirs), full, timeout)
      if (logDir) writeLog(join(logDir, file + (attempt > 1 ? '-retry' : '') + '.md'), '# prompt\n\n' + full + '\n\n# answer (exit ' + r.code + ')\n\n' + r.stdout + (r.stderr ? '\n\n# stderr\n\n' + r.stderr.slice(-4000) : ''))
      if (r.code !== 0) {
        say(`  FAIL  ${label}: exit ${r.code} ${r.stderr.trim().split('\n').slice(-1)[0] || ''}`)
        continue
      }
      if (!opts.schema) { say(`  done  ${label} (${Math.round((Date.now() - started) / 1000)} s)`); return r.stdout.trim() }
      const v = extractJson(r.stdout)
      const missing = v ? missingRequired(opts.schema, v) : ['(no JSON object)']
      if (!missing.length) { say(`  done  ${label} (${Math.round((Date.now() - started) / 1000)} s)`); return v }
      say(`  retry ${label}: answer is not the requested JSON (missing ${missing.join(', ')})`)
      full = prompt + schemaNote(opts.schema) + '\n\nYour previous answer was not a valid JSON object with the required fields (' + missing.join(', ') + '). Answer again with the JSON object only.'
    }
    stats.failed++
    return null
  })
  const parallel = thunks => Promise.all(thunks.map(t => Promise.resolve().then(t).catch(e => { say('  error: ' + (e && e.message || e)); return null })))
  const phase = t => say('== ' + t)
  const budget = { total: null, spent: () => 0, remaining: () => Infinity }
  try {
    const result = await workflow(args, agent, parallel, phase, m => say('  ' + m), budget)
    return { result, stats }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const o = parseArgv(process.argv.slice(2))
  const args = JSON.parse(readFileSync(o.args, 'utf8'))
  const logDir = o.logDir || (o.out ? o.out.replace(/\.json$/, '') + '.agents' : mkdtempSync(join(tmpdir(), 'bug-hunt-agents-')))
  process.stderr.write(`bug-hunt: agent ${o.agent}, ${o.jobs} at a time, agent logs in ${logDir}\n`)
  const t0 = Date.now()
  const { result, stats } = await hunt({ args, agent: o.agent, jobs: o.jobs, timeout: o.timeout, logDir })
  const text = JSON.stringify(result, null, 1)
  if (o.out) writeFileSync(o.out, text + '\n'); else process.stdout.write(text + '\n')
  process.stderr.write(`bug-hunt: ${stats.agents} agents (${stats.failed} without a usable answer), ${Math.round((Date.now() - t0) / 60000)} min` + (o.out ? `, result in ${o.out}` : '') + '\n')
  process.exit(result && (result.started === false || result.error) ? 1 : 0)
}
