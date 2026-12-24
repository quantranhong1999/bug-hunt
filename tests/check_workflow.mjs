// Dry run of skills/bug-hunt/workflow/bug-hunt.js with mocked agents: checks that the script parses,
// that the phases run in order, and that the vote tally in code confirms and rejects as documented.
// Run: node tests/check_workflow.mjs
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const src = readFileSync(fileURLToPath(new URL('../skills/bug-hunt/workflow/bug-hunt.js', import.meta.url)), 'utf8')
assert.match(src, /^export const meta = \{/, 'the script must start with export const meta')
const body = src.replace(/^export const meta = /, 'const meta = ')
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
const run = new AsyncFunction('args', 'agent', 'parallel', 'phase', 'log', body)

const parallel = thunks => Promise.all(thunks.map(t => t().catch(() => null)))
const finding = (title, file, line, severity = 'MEDIUM', category = 'logic') => ({
  title, file, line, quote: 'x', category, severity, trigger: 't', consequence: 'c', evidence: 'e',
  contract: 'k', since: '', fix: 'f', test: 'T', reproduce: { steps: ['s'], expected: 'a', actual: 'b' },
})
const YES = { present: 'YES a:1', ships: 'YES a:1', triggered: 'YES a:1', wrong: 'YES a:1' }

const NOTES = 'dependency sources are in /deps, not in vendor/'

async function dryRun(effort, verdictFor) {
  const labels = [], prompts = []
  const agent = async (prompt, opts) => {
    labels.push(opts.label)
    prompts.push({ label: opts.label, prompt })
    if (opts.label === 'inventory') {
      return { shared: 'demo', skipped: [], components: [{ name: 'a', paths: ['src/a'], brief: 'b' }, { name: 'b', paths: ['src/b'], brief: 'b' }] }
    }
    if (opts.label === 'research:a') {
      // the twin (same file and category, 2 lines away, similar title) is merged into the real bug
      return { findings: [finding('real bug', 'src/a/A.java', 10, 'HIGH'), finding('twin of real bug', 'src/a/A.java', 12),
        // different bugs on one line: never merged
        finding('page count divides by zero for size zero', 'src/a/A.java', 40), finding('page count drops the last partial page', 'src/a/A.java', 40)], leads: [], filesRead: [], notReached: [] }
    }
    if (opts.label === 'research:b') {
      return { findings: [finding('weak bug', 'src/b/B.java', 5), finding('split bug', 'src/b/B.java', 50, 'LOW', 'errors')], leads: ['security: x'], filesRead: [], notReached: ['src/b/old'] }
    }
    if (opts.label.startsWith('sweep:')) return { findings: [], leads: [], filesRead: [], notReached: [] }
    if (opts.label.startsWith('panel:')) {
      const lens = opts.label.split(':')[1].toUpperCase()
      const ids = [...prompt.matchAll(/^#(\d+) \[[^\]]+\] (.*)$/gm)].map(m => ({ index: +m[1], title: m[2] }))
      return { verdicts: ids.map(({ index, title }) => ({ index, ...verdictFor(title, lens) })) }
    }
    throw new Error('unexpected agent ' + opts.label)
  }
  const result = await run({ root: '/repo', taxonomy: '/t.md', effort, paths: ['src'], context: NOTES }, agent, parallel, () => {}, () => {})
  return { result, labels, prompts }
}

const tp = (severity = 'MEDIUM') => ({ ...YES, verdict: 'TRUE_POSITIVE', severity, reasoning: 'r' })
const fp = { present: 'YES', ships: 'YES', triggered: 'NO a:2', wrong: 'YES', verdict: 'FALSE_POSITIVE', severity: 'LOW', reasoning: 'guard a:2' }

// medium: two lenses; a 1-1 split goes to GUARD
{
  const { result, labels } = await dryRun('medium', (title, lens) => {
    if (title === 'real bug') return tp(lens === 'TRIGGER' ? 'HIGH' : 'MEDIUM')
    if (title === 'weak bug') return fp
    if (title === 'split bug') return lens === 'CONSEQUENCE' ? fp : tp('LOW')
    // TRUE_POSITIVE label without four YES does not count
    return { ...tp(), wrong: 'NO' }
  })
  assert.equal(result.mode, 'codebase')
  assert.deepEqual(labels.filter(l => l.startsWith('sweep:')).sort(), ['sweep:parity', 'sweep:past-fixes'])
  assert.ok(labels.includes('panel:guard:1'), 'a split vote gets the GUARD lens')
  assert.deepEqual(result.confirmed.map(f => f.title), ['real bug', 'split bug'])
  assert.equal(result.confirmed[0].severity, 'MEDIUM', 'the lowest TRUE_POSITIVE severity wins')
  assert.deepEqual(result.confirmed[0].alsoFoundBy, ['research:a'], 'the twin was merged')
  assert.equal(result.confirmed[0].twins[0].title, 'twin of real bug', 'the merged twin is kept in full')
  assert.deepEqual(result.rejected.map(f => f.title).sort(), ['page count divides by zero for size zero', 'page count drops the last partial page', 'weak bug'])
  assert.deepEqual(result.leads, ['research:b: security: x'])
  assert.deepEqual(result.notReached, ['research:b: src/b/old'])
}

// low: one voter, no parity sweep, one TRUE_POSITIVE is enough
{
  const { result, labels } = await dryRun('low', title => (title === 'weak bug' ? fp : tp()))
  assert.ok(!labels.includes('sweep:parity'))
  assert.ok(labels.every(l => !l.startsWith('panel:') || l.startsWith('panel:all:')))
  assert.equal(result.confirmed.length, 4)
}

// a missing verdict leaves the candidate unverified, not rejected
{
  const { result } = await dryRun('high', title => (title === 'weak bug' ? { verdict: 'COULD_NOT_READ', present: 'NO', ships: 'NO', triggered: 'NO', wrong: 'NO', severity: 'LOW', reasoning: '' } : tp()))
  assert.deepEqual(result.unverified.map(f => f.title), ['weak bug'])
}

// every agent, voters included, gets the user's project notes and is told not to search the whole disk
for (const effort of ['low', 'medium', 'high']) {
  const { prompts } = await dryRun(effort, title => (title === 'split bug' ? fp : tp()))
  assert.ok(prompts.some(p => p.label.startsWith('panel:')))
  const without = text => prompts.filter(p => !p.prompt.includes(text)).map(p => p.label)
  assert.deepEqual(without(NOTES), [], 'prompts without the project notes')
  assert.deepEqual(without('Never search the whole disk'), [], 'prompts without the search limit')
}

// started without the skill's arguments: refuses
{
  const r = await run({}, async () => { throw new Error('no agent expected') }, parallel, () => {}, () => {})
  assert.equal(r.started, false)
}

console.log('workflow dry run: ok')
