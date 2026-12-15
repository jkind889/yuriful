/**
 * What a short label code is (rules L1 and L2 of the Slice 6 plan). Kept apart from `itemCodes.ts`,
 * which re-exports both, so that the loader (`doc.ts`) can check codes without importing the save
 * rules that themselves import it.
 */

/** L1: 25 characters, none that looks like another (no 0/O, 1/I/L, 2/Z, 5/S, 8/B). */
export const CODE_ALPHABET = 'ACDEFGHJKMNPQRTUVWXY34679'

const VALID = new RegExp(`^[${CODE_ALPHABET}]{2,3}$`)

/** L1, L2: two or three characters of the alphabet, upper case. */
export const isValidItemCode = (v: unknown): v is string => typeof v === 'string' && VALID.test(v)
