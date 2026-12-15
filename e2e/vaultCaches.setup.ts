import { removeVaultCaches } from './vaultCaches.ts'

/** Global setup: a run that was killed may have left its test servers' Vite caches; this run starts without them. */
export default function globalSetup(): void {
  removeVaultCaches()
}
