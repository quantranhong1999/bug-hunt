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
//   claude  claude -p --permission-mode dontAsk --allowedTools Read Grep Glob "Bash(git log:*)" ...  (cwd {root})
// A custom command runs through the shell with the prompt on stdin; {root} and {out} are replaced (quoted). With
// {out} the answer is read from that file, else from stdout. The command itself must keep the agent read-only.
// Each agent's prompt and raw answer are kept in --log-dir (default <out>.agents/). Progress goes to stderr.
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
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
const GIT_READ = ['log', 'show', 'blame', 'diff', 'grep', 'ls-files', 'ls-tree', 'rev-parse', 'cat-file'].map(c => `Bash(git ${c}:*)`)

function commandFor(agent, root, out) {
  if (agent === 'codex') {
    return { file: 'codex', argv: ['exec', '--sandbox', 'read-only', '--skip-git-repo-check', '--ephemeral', '-C', root, '-o', out, '-'], out }
  }
  if (agent === 'claude') {
    return { file: 'claude', argv: ['-p', '--output-format', 'text', '--permission-mode', 'dontAsk', '--allowedTools', 'Read', 'Grep', 'Glob', ...GIT_READ], cwd: root }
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
  if (logDir) mkdirSync(logDir, { recursive: true })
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
    let full = prompt + (opts.schema ? schemaNote(opts.schema) : '')
    for (let attempt = 1; attempt <= 2; attempt++) {
      const out = join(scratch, file + '-' + attempt + '.txt')
      const r = await runOnce(commandFor(agentName, root, out), full, timeout)
      if (logDir) writeFileSync(join(logDir, file + (attempt > 1 ? '-retry' : '') + '.md'), '# prompt\n\n' + full + '\n\n# answer (exit ' + r.code + ')\n\n' + r.stdout + (r.stderr ? '\n\n# stderr\n\n' + r.stderr.slice(-4000) : ''))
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
  const logDir = o.logDir || (o.out ? o.out.replace(/\.json$/, '') + '.agents' : join(tmpdir(), 'bug-hunt-agents-' + process.pid))
  process.stderr.write(`bug-hunt: agent ${o.agent}, ${o.jobs} at a time, agent logs in ${logDir}\n`)
  const t0 = Date.now()
  const { result, stats } = await hunt({ args, agent: o.agent, jobs: o.jobs, timeout: o.timeout, logDir })
  const text = JSON.stringify(result, null, 1)
  if (o.out) writeFileSync(o.out, text + '\n'); else process.stdout.write(text + '\n')
  process.stderr.write(`bug-hunt: ${stats.agents} agents (${stats.failed} without a usable answer), ${Math.round((Date.now() - t0) / 60000)} min` + (o.out ? `, result in ${o.out}` : '') + '\n')
  process.exit(result && (result.started === false || result.error) ? 1 : 0)
}
