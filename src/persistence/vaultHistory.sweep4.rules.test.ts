// @vitest-environment node
/// <reference types="node" />
import { describe, it } from 'vitest'
import { runVaultHistorySeeds } from './vaultHistory.testkit.ts'
import { withVault } from './vaultRules.testkit.ts'

describe('rules 20 to 22: history invariant across seeded sequences (seeds 151..200)', () => {
  it(
    'keeps history exact, chained, and matching the file after every step across seeds 151..200',
    () => runVaultHistorySeeds(151, 200, (seed, run) => withVault(`yuriful-hist-s${seed}-`, { device: 'naky' }, run)),
    120_000,
  )
})
