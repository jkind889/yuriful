import { availableParallelism } from 'node:os'
import { BaseSequencer, type TestSpecification } from 'vitest/node'
import { defineConfig, mergeConfig } from 'vitest/config'
import viteConfig from './vite.config.ts'

// Vitest normally groups by project. That leaves the vault history sweep
// running alone, even though each board order has its own process and temp folders.
class LongestFirst extends BaseSequencer {
  async sort(files: TestSpecification[]) {
    const ordered = await super.sort(files)
    // On a fresh checkout there are no timings yet. Start the long file, command
    // and text sweeps together, leaving Vitest's order intact for the rest.
    const timings = new Map(ordered.map(file => {
      const cached = this.ctx.cache.getTestSpecificationResult(file)
      const estimate = /\/(vaultHistory(?:\.sweep\d+)?\.rules|vaultCommand\.rules|boardActions(?:\.more)?\.rules|textBlocksRule\.[^/]+)\.test\.ts$/.test(file.moduleId) ? Number.MAX_SAFE_INTEGER : 0
      return [file, cached?.duration ?? estimate]
    }))
    return ordered.sort((a, b) => timings.get(b)! - timings.get(a)!)
  }
}

export default mergeConfig(viteConfig, defineConfig({
  test: {
    maxWorkers: Math.min(16, availableParallelism()),
    sequence: { sequencer: LongestFirst },
  },
}))
