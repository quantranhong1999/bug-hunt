#!/usr/bin/env node
// Read-only git for hunting agents that have no OS sandbox (the driver's `claude` preset allows only this command).
// Usage: node git-ro.mjs <log|show|blame|diff|grep|ls-files|ls-tree|rev-parse|cat-file|shortlog> [args...]
// Runs git in the current directory without a shell. The subcommand comes first, so git's global options (-c,
// --exec-path, --git-dir, ...) cannot be given. Refused: the subcommand options that run a program or write a file
// (--open-files-in-pager / -O, --output, --ext-diff, --textconv, --filters, --show-signature) or read a file outside the
// repository (--no-index, --contents, --orderfile / -O, any argument or option value naming a path outside the
// repository), also abbreviated (git accepts unambiguous prefixes) or bundled with other short
// flags. Helpers that config could name (pager, external diff, gpg, fsmonitor, hooks) are switched off, and git does
// not read the system or global config, nor fetch missing objects, nor refresh the index (GIT_OPTIONAL_LOCKS=0).
// Limit: the repository's own .git/config is still read (git cannot skip it), so a clean/smudge filter it defines
// can run on worktree diffs. A cloned repository never brings its .git/config; for a checkout you do not trust,
// use the codex preset (OS sandbox) instead.
import { spawnSync } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

export const SUBCOMMANDS = ['log', 'show', 'blame', 'diff', 'grep', 'ls-files', 'ls-tree', 'rev-parse', 'cat-file', 'shortlog']
// run a program, write a file, or read a file outside the repository
const REFUSED_LONG = ['--open-files-in-pager', '--output', '--ext-diff', '--textconv', '--filters', '--no-index', '--contents', '--show-signature', '--orderfile']

// Short options whose value may be glued to them (-SOrderStore, -n5): the rest of the cluster is their value.
const VALUE_SHORT = { log: 'SGLnMCBl', show: 'SGLnMCBl', diff: 'SGLMCBl', shortlog: 'nw', grep: 'efABCm', blame: 'LSMC', 'ls-files': 'Xx', 'ls-tree': '', 'rev-parse': '', 'cat-file': '' }
function shortO(sub, arg) {
  for (const ch of arg.slice(1)) {
    if (ch === 'O') return true
    if ((VALUE_SHORT[sub] || '').includes(ch)) return false
  }
  return false
}

// A path argument outside the repository: `git diff` falls back to comparing plain files (implicit --no-index).
function outside(arg, root) {
  if (!arg) return false
  // `..` after a symlink resolves differently for the OS than for path.resolve: refuse it outright (fail closed)
  if (/(^|[\/\\:])\.\.([\/\\]|$)/.test(arg)) return true
  const p = resolve(root, arg)
  if (!existsSync(p)) return false
  let real
  try { real = realpathSync(p) } catch { return true }
  return real !== root && !real.startsWith(root + sep)
}

// Any option that takes a file (--file=, --exclude-from=, -f<file>, -X<file>, --ignore-revs-file=, ...) is covered
// without listing them: the argument itself, the value after `=`, and every tail of a short-option cluster are checked.
function namesOutside(arg, options, root) {
  if (!options || !arg.startsWith('-')) return outside(arg, root)
  if (arg.startsWith('--')) return arg.includes('=') && outside(arg.slice(arg.indexOf('=') + 1), root)
  for (let k = 2; k < arg.length; k++) if (outside(arg.slice(k), root)) return true
  return false
}

export function check(argv, root = realpathSync(process.cwd())) {
  const [sub, ...rest] = argv
  if (!SUBCOMMANDS.includes(sub)) return `git-ro: only ${SUBCOMMANDS.join(', ')} are allowed`
  let options = true
  for (const a of rest) {
    if (options && a === '--') { options = false; continue }
    if (options && a.startsWith('--')) {
      const name = a.split('=')[0]
      if (REFUSED_LONG.some(r => r.startsWith(name) || name.startsWith(r))) return `git-ro: option ${a} is not allowed (it can run a program, write a file or read one outside the repository)`
    } else if (options && /^-[^-]/.test(a) && shortO(sub, a)) {
      return `git-ro: option ${a} is not allowed (-O runs a program or reads a file)`
    }
    if (namesOutside(a, options, root)) return `git-ro: ${a} names a file outside the repository`
  }
  return null
}

const isMain = () => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)) } catch { return false } }
if (process.argv[1] && isMain()) {
  const argv = process.argv.slice(2)
  const err = check(argv)
  if (err) { process.stderr.write(err + '\n'); process.exit(2) }
  const [sub, ...rest] = argv
  const off = ['core.pager=cat', 'diff.external=', 'core.fsmonitor=false', 'core.hooksPath=/dev/null', 'core.attributesFile=/dev/null',
    'gpg.program=false', 'gpg.ssh.program=false', 'gpg.x509.program=false', 'log.showSignature=false', 'core.sshCommand=false']
  const safe = ['--no-pager', ...off.flatMap(c => ['-c', c])]
  const extra = ['log', 'show', 'diff'].includes(sub) ? ['--no-ext-diff', '--no-textconv'] : sub === 'blame' ? ['--no-textconv'] : []
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ATTR_NOSYSTEM: '1', GIT_NO_LAZY_FETCH: '1',
    GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_PAGER: 'cat', PAGER: 'cat', GIT_EXTERNAL_DIFF: '' }
  const r = spawnSync('git', [...safe, sub, ...extra, ...rest], { stdio: 'inherit', env })
  process.exit(r.status === null ? 1 : r.status)
}
