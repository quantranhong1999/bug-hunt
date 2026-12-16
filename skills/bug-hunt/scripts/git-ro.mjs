#!/usr/bin/env node
// Read-only git for hunting agents that have no OS sandbox (the driver's `claude` preset allows only this command).
// Usage: node git-ro.mjs <log|show|blame|diff|grep|ls-files|ls-tree|rev-parse|cat-file|shortlog> [args...]
// Runs git in the current directory without a shell. The subcommand comes first, so git's global options (-c,
// --exec-path, --git-dir, ...) cannot be given. Refused: the subcommand options that run a program or write a file
// (--open-files-in-pager / -O, --output, --ext-diff, --textconv, --filters, --show-signature) or read a file outside the
// repository (--no-index, --contents), also abbreviated (git accepts unambiguous prefixes) or bundled with other short
// flags. Helpers that config could name (pager, external diff, gpg, fsmonitor, hooks) are switched off, and git does
// not read the system or global config, nor fetch missing objects.
import { spawnSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const SUBCOMMANDS = ['log', 'show', 'blame', 'diff', 'grep', 'ls-files', 'ls-tree', 'rev-parse', 'cat-file', 'shortlog']
// run a program, write a file, or read a file outside the repository
const REFUSED_LONG = ['--open-files-in-pager', '--output', '--ext-diff', '--textconv', '--filters', '--no-index', '--contents', '--show-signature']

export function check(argv) {
  const [sub, ...rest] = argv
  if (!SUBCOMMANDS.includes(sub)) return `git-ro: only ${SUBCOMMANDS.join(', ')} are allowed`
  for (const a of rest) {
    if (a === '--') break
    if (a.startsWith('--')) {
      const name = a.split('=')[0]
      if (REFUSED_LONG.some(r => r.startsWith(name) || name.startsWith(r))) return `git-ro: option ${a} is not allowed (it can run a program or write a file)`
    } else if (sub === 'grep' && /^-[^-]*O/.test(a)) {
      return `git-ro: option ${a} is not allowed (-O runs a program)`
    }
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
    GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat', PAGER: 'cat', GIT_EXTERNAL_DIFF: '' }
  const r = spawnSync('git', [...safe, sub, ...extra, ...rest], { stdio: 'inherit', env })
  process.exit(r.status === null ? 1 : r.status)
}
