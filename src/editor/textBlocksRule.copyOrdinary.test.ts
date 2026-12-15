import { describe, it, vi } from 'vitest'
import { runCopyAnywhereSweep } from './testing/textBlocksRule.testkit.ts'

// The randomised tests here take about two seconds each on an idle machine and several times that
// while other work is running: they are never to fail for being slow.
vi.setConfig({ testTimeout: 60_000 })

describe("Yuriful's own copy pasted anywhere, seeded and randomised: what rules 1 to 7 say the result must be", () => {
  it('for random texts, selections and destinations (a caret in every kind of line, an empty line, an empty text) the lines at the caret are what the rule says (seeded) (ordinary texts)', () =>
    runCopyAnywhereSweep('ordinary'))
})
