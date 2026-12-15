import { removeVaultCaches } from './vaultCaches.ts'

/** Global teardown: the run's test servers' Vite caches go when it ends. */
export default function globalTeardown(): void {
  removeVaultCaches()
}
