// A stand-in command-line agent for tests/check_driver.mjs: reads a bug-hunt prompt on stdin, answers like a model.
import { readFileSync } from 'node:fs'
const p = readFileSync(0, 'utf8')
const f = (title, file, line, severity = 'MEDIUM', category = 'logic') => ({ title, file, line, quote: 'x', category, severity,
  trigger: 't', consequence: 'c', evidence: 'e', contract: 'k', since: '', fix: 'f', test: 'T', reproduce: { steps: ['s'], expected: 'a', actual: 'b' } })
const empty = { findings: [], leads: [], filesRead: [], notReached: [] }
let answer
if (p.startsWith('You plan a correctness bug hunt')) {
  answer = { shared: 'demo', skipped: [], components: [{ name: 'a', paths: ['src/a'], brief: 'b' }] }
} else if (p.includes('Component "a"')) {
  answer = { ...empty, findings: [f('real bug', 'src/a/A.java', 10, 'HIGH'), f('weak bug', 'src/a/A.java', 90)] }
} else if (p.includes('following up past bug fixes')) {
  // prose and a fenced block: the driver must still find the JSON
  answer = 'Here is what I found:\n```json\n' + JSON.stringify(empty) + '\n```\n'
} else if (p.includes('sibling implementations of one contract disagree')) {
  // not JSON the first time: the driver retries once
  answer = p.includes('Your previous answer was not') ? empty : 'I could not find anything.'
} else if (p.includes('You are one voter on a panel')) {
  const ids = [...p.matchAll(/^#(\d+) \[[^\]]+\] (.*)$/gm)].map(m => ({ index: +m[1], title: m[2] }))
  const yes = 'YES a:1'
  answer = { verdicts: ids.map(({ index, title }) => title === 'real bug'
    ? { index, present: yes, ships: yes, triggered: yes, wrong: yes, verdict: 'TRUE_POSITIVE', severity: 'HIGH', reasoning: 'r' }
    : { index, present: yes, ships: yes, triggered: 'NO a:2', wrong: yes, verdict: 'FALSE_POSITIVE', severity: 'LOW', reasoning: 'guard' }) }
} else {
  process.stderr.write('unexpected prompt\n'); process.exit(3)
}
process.stdout.write(typeof answer === 'string' ? answer : JSON.stringify(answer))
