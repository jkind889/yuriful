import type { Vault } from './vault.ts'

/**
 * Who is describing which picture just now. A lease holds back other agents' descriptions and nothing else: anyone
 * may still read, sort or propose the picture. Leases are deliberately transient. A server restart makes
 * unfinished work available.
 */
export interface Lease {
  agent: string
  /** The agent's session. A call from the command line has none, and then its name alone says whose it is. */
  run?: string
  until: number
}

export const LEASE_MS = 15 * 60_000

const leases = new WeakMap<Vault, Map<string, Lease>>()

export function leasesOf(vault: Vault): Map<string, Lease> {
  const own = leases.get(vault) ?? new Map<string, Lease>()
  leases.set(vault, own)
  const now = Date.now()
  for (const [asset, lease] of own) if (lease.until <= now) own.delete(asset)
  return own
}

export const holds = (lease: Lease | undefined, agent: string, run: string | undefined): lease is Lease =>
  lease !== undefined && lease.agent === agent && (lease.run === undefined || run === undefined || lease.run === run)
