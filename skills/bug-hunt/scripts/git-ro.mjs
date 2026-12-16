#!/usr/bin/env node
// Read-only git for hunting agents that have no OS sandbox (the driver's `claude` preset allows only this command).
// Usage: node git-ro.mjs <log|show|blame|diff|grep|ls-files|ls-tree|rev-parse|cat-file|shortlog> [args...]
// Runs git in the current directory without a shell. The subcommand comes first, so git's global options (-c,
// --exec-path, --git-dir, ...) cannot be given. Refused: the subcommand options that run a program or write a file
// (--open-files-in-pager / -O, --output, --ext-diff, --textconv, --filters), also abbreviated (git accepts unambiguous
// prefixes) or bundled with other short flags.
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const SUBCOMMANDS = ['log', 'show', 'blame', 'diff', 'grep', 'ls-files', 'ls-tree', 'rev-parse', 'cat-file', 'shortlog']
const REFUSED_LONG = ['--open-files-in-pager', '--output', '--ext-diff', '--textconv', '--filters']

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

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2)
  const err = check(argv)
  if (err) { process.stderr.write(err + '\n'); process.exit(2) }
  const [sub, ...rest] = argv
  const safe = ['--no-pager', '-c', 'core.pager=cat', '-c', 'diff.external=', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null']
  const extra = ['log', 'show', 'diff'].includes(sub) ? ['--no-ext-diff', '--no-textconv'] : []
  const r = spawnSync('git', [...safe, sub, ...extra, ...rest], { stdio: 'inherit' })
  process.exit(r.status === null ? 1 : r.status)
}
