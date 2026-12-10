/**
 * Slice 3c-2 ("managing boards from the list", docs/agent-canvas-slice-3-plan.md):
 * unit tests of `actionRefusal(answer, shown, folder)` (rule B34; "Settled before the tests of
 * 3c-2 were written", point 9).
 *
 * Imports from `src/persistence/listActions.ts` ("Settled while the tests of 3c-2 were written",
 * point 1), not `boardActions.ts`: `boardActions.rules.test.ts` already holds step 3b's server
 * action tests (run in `OTHER_BOARDS_FILES`).
 */
import { describe, expect, it } from 'vitest'
import type { ActionAnswer, CannotWriteAnswer } from './vaultApi.ts'
import { VAULT_HEADER } from './vaultApi.ts'
import { actionRefusal, sendAction } from './listActions.ts'

type Refusal = Exclude<ActionAnswer, { ok: true }>
type BoardAction = 'rename' | 'duplicate' | 'delete' | 'restore'

const ALL_ACTIONS: readonly BoardAction[] = ['rename', 'duplicate', 'delete', 'restore']
const BOARD_ACTIONS: readonly ('rename' | 'duplicate' | 'delete')[] = ['rename', 'duplicate', 'delete']

const FOLDER = 'Morning references'
const SHOWN = (action: BoardAction, file = 'Sleeves.board.jsonl', name = 'Sleeves') => ({ file, name, action })

describe('3c-2 point 9, B34: actionRefusal', () => {
  describe('busy', () => {
    it('point 9, B34: names the file from the answer across all four actions', () => {
      const answer: Refusal = { ok: false, error: 'busy', file: 'Sleeves.board.jsonl' }
      for (const action of ALL_ACTIONS) {
        expect(actionRefusal(answer, SHOWN(action), FOLDER), action).toBe(
          'Sleeves.board.jsonl is open in another program. Close it there, then try again.',
        )
      }
    })

    it('point 9: uses answer.file rather than shown.file when they differ (including a bin entry name on restore)', () => {
      const renamedOnDisk: Refusal = { ok: false, error: 'busy', file: 'Sleeves 2.board.jsonl' }
      expect(actionRefusal(renamedOnDisk, SHOWN('delete', 'Sleeves.board.jsonl', 'Sleeves'), FOLDER)).toBe(
        'Sleeves 2.board.jsonl is open in another program. Close it there, then try again.',
      )

      const binHeld: Refusal = { ok: false, error: 'busy', file: '2026-12-06T22-10-05Z Sleeves.board.jsonl' }
      expect(
        actionRefusal(binHeld, SHOWN('restore', '2026-12-06T22-10-05Z Sleeves.board.jsonl', 'Sleeves'), FOLDER),
      ).toBe('2026-12-06T22-10-05Z Sleeves.board.jsonl is open in another program. Close it there, then try again.')
    })
  })

  describe('cannot-write (permission, full, other)', () => {
    it('point 9, B34: permission appends "Check the folder’s permissions, then try again." for all four actions', () => {
      const boardsDenied: CannotWriteAnswer = {
        ok: false,
        error: 'cannot-write',
        reason: 'permission',
        place: 'Morning references/boards',
        code: 'EACCES',
      }
      for (const action of ALL_ACTIONS) {
        expect(actionRefusal(boardsDenied, SHOWN(action), FOLDER), action).toBe(
          'Yuriful isn’t allowed to write to Morning references/boards. Check the folder’s permissions, then try again.',
        )
      }

      const binDenied: CannotWriteAnswer = {
        ok: false,
        error: 'cannot-write',
        reason: 'permission',
        place: 'Morning references/.yuriful/local/naky/bin',
        code: 'EPERM',
      }
      expect(actionRefusal(binDenied, SHOWN('delete'), FOLDER)).toBe(
        'Yuriful isn’t allowed to write to Morning references/.yuriful/local/naky/bin. Check the folder’s permissions, then try again.',
      )
    })

    it('point 9, B34: full names the folder and appends "Free some space, then try again." for all four actions', () => {
      const full: CannotWriteAnswer = {
        ok: false,
        error: 'cannot-write',
        reason: 'full',
        place: 'Morning references/boards',
        code: 'ENOSPC',
      }
      for (const action of ALL_ACTIONS) {
        expect(actionRefusal(full, SHOWN(action), FOLDER), action).toBe(
          'The disk holding Morning references is full. Free some space, then try again.',
        )
      }
    })

    it('point 9, B34: other returns the cannotWriteSentence alone with the system code for all four actions', () => {
      const other: CannotWriteAnswer = {
        ok: false,
        error: 'cannot-write',
        reason: 'other',
        place: 'Morning references/boards',
        code: 'EIO',
      }
      for (const action of ALL_ACTIONS) {
        expect(actionRefusal(other, SHOWN(action), FOLDER), action).toBe(
          'Yuriful couldn’t write to Morning references/boards (EIO).',
        )
      }
    })
  })

  describe('conflict and deleted', () => {
    it('point 9: conflict (outside true or false) says the board is no longer in the folder for rename, duplicate, and delete, and no longer in Deleted boards for restore', () => {
      for (const outside of [true, false]) {
        const answer: Refusal = { ok: false, error: 'conflict', outside }
        for (const action of BOARD_ACTIONS) {
          expect(actionRefusal(answer, SHOWN(action), FOLDER), `${action} outside=${outside}`).toBe(
            '“Sleeves” is no longer in Morning references.',
          )
        }
        expect(
          actionRefusal(answer, SHOWN('restore', '2026-12-06T22-10-05Z Sleeves.board.jsonl', 'Sleeves'), FOLDER),
          `restore outside=${outside}`,
        ).toBe('“Sleeves” is no longer in Deleted boards.')
      }
    })

    it('point 9: deleted says the board is no longer in the folder for rename, duplicate, and delete, and no longer in Deleted boards for restore', () => {
      const answer: Refusal = { ok: false, error: 'deleted' }
      for (const action of BOARD_ACTIONS) {
        expect(actionRefusal(answer, SHOWN(action), FOLDER), action).toBe(
          '“Sleeves” is no longer in Morning references.',
        )
      }
      expect(
        actionRefusal(answer, SHOWN('restore', '2026-12-06T22-10-05Z Sleeves.board.jsonl', 'Sleeves'), FOLDER),
      ).toBe('“Sleeves” is no longer in Deleted boards.')
    })

    it('point 9: an unreadable row whose link name is its file name uses that name verbatim', () => {
      const shown = SHOWN('delete', 'Broken.board.jsonl', 'Broken.board.jsonl')
      expect(actionRefusal({ ok: false, error: 'conflict', outside: true }, shown, FOLDER)).toBe(
        '“Broken.board.jsonl” is no longer in Morning references.',
      )
      expect(actionRefusal({ ok: false, error: 'deleted' }, shown, FOLDER)).toBe(
        '“Broken.board.jsonl” is no longer in Morning references.',
      )
    })
  })

  describe('newer', () => {
    it('point 9: names shown.file as saved by a newer Yuriful for all four actions', () => {
      const answer: Refusal = { ok: false, error: 'newer', detail: 'Saved by format 99.' }
      for (const action of ALL_ACTIONS) {
        expect(actionRefusal(answer, SHOWN(action, 'Future.board.jsonl', 'Future'), FOLDER), action).toBe(
          'Future.board.jsonl was saved by a newer Yuriful.',
        )
      }
    })
  })

  describe('unstorable and bad-request', () => {
    it('point 9 (as changed by point 2 of "Settled while the tests…"): unstorable shows the answer’s own words for all four actions, and "That couldn’t be done." when it has none', () => {
      const answer: Refusal = { ok: false, error: 'unstorable', detail: 'An image on this board is not in assets.' }
      for (const action of ALL_ACTIONS) {
        expect(actionRefusal(answer, SHOWN(action), FOLDER), action).toBe('An image on this board is not in assets.')
        expect(actionRefusal({ ok: false, error: 'unstorable', detail: '' }, SHOWN(action), FOLDER), `${action}, no words`).toBe('That couldn’t be done.')
      }
    })

    it('point 9: bad-request returns "That couldn’t be done." for all four actions', () => {
      const answer: Refusal = { ok: false, error: 'bad-request', detail: 'This board name cannot be read.' }
      for (const action of ALL_ACTIONS) {
        expect(actionRefusal(answer, SHOWN(action), FOLDER), action).toBe('That couldn’t be done.')
      }
    })
  })

  describe('an answer the list does not know', () => {
    it('point 12 of "Settled while the tests…": a refusal of another kind (another folder, rule 28d) is "That couldn’t be done." for all four actions', () => {
      const answer = { ok: false, error: 'other-vault', folder: 'Elsewhere', detail: 'x' } as unknown as Refusal
      for (const action of ALL_ACTIONS) {
        expect(actionRefusal(answer, SHOWN(action), FOLDER), action).toBe('That couldn’t be done.')
      }
    })
  })

  describe('no answer at all (null)', () => {
    it('point 9, B15: returns "Can’t reach Yuriful. Reload to try again." for all four actions', () => {
      for (const action of ALL_ACTIONS) {
        expect(actionRefusal(null, SHOWN(action), FOLDER), action).toBe('Can’t reach Yuriful. Reload to try again.')
      }
    })
  })

  describe('names holding quotation marks and long names', () => {
    const QUOTED_NAME = 'Album "Deluxe" ‘Live’ & “B-sides”'
    const QUOTED_FILE = 'Album Deluxe Live & B-sides.board.jsonl'

    const LONG_NAME =
      'Record jackets, gig posters and hand-lettered zines from the nineties that still make me want to cut paper and glue it!!'
    const LONG_FILE =
      'Record jackets, gig posters and hand-lettered zines from the nineties that still make me want to cut paper and glue it!!.board.jsonl'

    it('point 9: keeps quotation marks inside a board name verbatim in conflict and deleted sentences', () => {
      for (const action of BOARD_ACTIONS) {
        const shown = SHOWN(action, QUOTED_FILE, QUOTED_NAME)
        expect(actionRefusal({ ok: false, error: 'conflict', outside: true }, shown, FOLDER), `${action} conflict`).toBe(
          '“Album "Deluxe" ‘Live’ & “B-sides”” is no longer in Morning references.',
        )
        expect(actionRefusal({ ok: false, error: 'deleted' }, shown, FOLDER), `${action} deleted`).toBe(
          '“Album "Deluxe" ‘Live’ & “B-sides”” is no longer in Morning references.',
        )
      }

      const restoreShown = SHOWN('restore', `2026-12-06T22-10-05Z ${QUOTED_FILE}`, QUOTED_NAME)
      expect(actionRefusal({ ok: false, error: 'conflict', outside: true }, restoreShown, FOLDER)).toBe(
        '“Album "Deluxe" ‘Live’ & “B-sides”” is no longer in Deleted boards.',
      )
      expect(actionRefusal({ ok: false, error: 'deleted' }, restoreShown, FOLDER)).toBe(
        '“Album "Deluxe" ‘Live’ & “B-sides”” is no longer in Deleted boards.',
      )
    })

    it('point 9: keeps quotation marks in other refusal types without escaping or stripping', () => {
      const shown = SHOWN('rename', QUOTED_FILE, QUOTED_NAME)
      expect(actionRefusal({ ok: false, error: 'busy', file: QUOTED_FILE }, shown, FOLDER)).toBe(
        'Album Deluxe Live & B-sides.board.jsonl is open in another program. Close it there, then try again.',
      )
      expect(actionRefusal({ ok: false, error: 'newer', detail: 'format 99' }, shown, FOLDER)).toBe(
        'Album Deluxe Live & B-sides.board.jsonl was saved by a newer Yuriful.',
      )
      expect(actionRefusal({ ok: false, error: 'unstorable', detail: 'bad' }, shown, FOLDER)).toBe('bad')
      expect(actionRefusal(null, shown, FOLDER)).toBe('Can’t reach Yuriful. Reload to try again.')
    })

    it('point 9: keeps a 120-character board name in full without truncating across all refusal kinds', () => {
      expect(LONG_NAME).toHaveLength(120)

      for (const action of BOARD_ACTIONS) {
        const shown = SHOWN(action, LONG_FILE, LONG_NAME)
        expect(actionRefusal({ ok: false, error: 'conflict', outside: true }, shown, FOLDER), `${action} conflict`).toBe(
          '“Record jackets, gig posters and hand-lettered zines from the nineties that still make me want to cut paper and glue it!!” is no longer in Morning references.',
        )
        expect(actionRefusal({ ok: false, error: 'deleted' }, shown, FOLDER), `${action} deleted`).toBe(
          '“Record jackets, gig posters and hand-lettered zines from the nineties that still make me want to cut paper and glue it!!” is no longer in Morning references.',
        )
      }

      const restoreShown = SHOWN('restore', `2026-12-06T22-10-05Z ${LONG_FILE}`, LONG_NAME)
      expect(actionRefusal({ ok: false, error: 'conflict', outside: true }, restoreShown, FOLDER)).toBe(
        '“Record jackets, gig posters and hand-lettered zines from the nineties that still make me want to cut paper and glue it!!” is no longer in Deleted boards.',
      )
      expect(actionRefusal({ ok: false, error: 'deleted' }, restoreShown, FOLDER)).toBe(
        '“Record jackets, gig posters and hand-lettered zines from the nineties that still make me want to cut paper and glue it!!” is no longer in Deleted boards.',
      )
      expect(actionRefusal({ ok: false, error: 'busy', file: LONG_FILE }, SHOWN('delete', LONG_FILE, LONG_NAME), FOLDER)).toBe(
        'Record jackets, gig posters and hand-lettered zines from the nineties that still make me want to cut paper and glue it!!.board.jsonl is open in another program. Close it there, then try again.',
      )
      expect(actionRefusal({ ok: false, error: 'newer', detail: 'format 99' }, SHOWN('rename', LONG_FILE, LONG_NAME), FOLDER)).toBe(
        'Record jackets, gig posters and hand-lettered zines from the nineties that still make me want to cut paper and glue it!!.board.jsonl was saved by a newer Yuriful.',
      )
    })
  })
})

describe('each action carries the row’s id (K1, K6)', () => {
  it('K6: other-board says the row’s board is a different board now, for rename, duplicate and delete, with the name the row showed', () => {
    const answer = { ok: false, error: 'other-board' } as const satisfies Refusal
    for (const action of BOARD_ACTIONS) {
      expect(actionRefusal(answer, SHOWN(action), FOLDER), action).toBe('“Sleeves” is a different board now. Nothing was changed.')
      expect(actionRefusal(answer, SHOWN(action, 'Broken.board.jsonl', 'Broken.board.jsonl'), FOLDER), `${action}, a file name`).toBe(
        '“Broken.board.jsonl” is a different board now. Nothing was changed.',
      )
      expect(actionRefusal(answer, SHOWN(action, 'Album.board.jsonl', 'Album "Deluxe" ‘Live’'), FOLDER), `${action}, quotes`).toBe(
        '“Album "Deluxe" ‘Live’” is a different board now. Nothing was changed.',
      )
    }
  })

  /** A fetch that records what it was sent and answers `answer`. */
  function recording(answer: unknown = { ok: true, file: 'Sleeves.board.jsonl' }) {
    const sent: Array<{ url: string; init: RequestInit }> = []
    const fetchFn: typeof globalThis.fetch = (input, init) => {
      sent.push({ url: String(input), init: init ?? {} })
      return Promise.resolve(new Response(JSON.stringify(answer), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    }
    return { sent, fetchFn }
  }

  const ids: ReadonlyArray<string | null> = ['board-1-id', null]

  for (const action of ['duplicate', 'delete'] as const) {
    for (const id of ids) {
      it(`K1: ${action} sends { id: ${JSON.stringify(id)} } as JSON, with keepalive`, async () => {
        const { sent, fetchFn } = recording()
        await sendAction({ file: 'Sleeves.board.jsonl', action, id }, 'vault-key', undefined, fetchFn)
        expect(sent).toHaveLength(1)
        expect(sent[0]!.url).toBe(`/api/boards/Sleeves.board.jsonl/${action}`)
        expect(sent[0]!.init).toMatchObject({ method: 'POST', keepalive: true })
        expect(new Headers(sent[0]!.init.headers).get('Content-Type')).toBe('application/json')
        expect(new Headers(sent[0]!.init.headers).get(VAULT_HEADER)).toBe('vault-key')
        expect(JSON.parse(String(sent[0]!.init.body))).toEqual({ id })
      })
    }
  }

  for (const id of ids) {
    it(`K1: rename sends { id: ${JSON.stringify(id)}, title } as JSON, with keepalive`, async () => {
      const { sent, fetchFn } = recording()
      await sendAction({ file: 'Sleeves 2.board.jsonl', action: 'rename', id }, undefined, 'Sleeves “old”', fetchFn)
      expect(sent[0]!.url).toBe('/api/boards/Sleeves%202.board.jsonl/rename')
      expect(sent[0]!.init).toMatchObject({ method: 'POST', keepalive: true })
      expect(new Headers(sent[0]!.init.headers).get('Content-Type')).toBe('application/json')
      expect(JSON.parse(String(sent[0]!.init.body))).toEqual({ id, title: 'Sleeves “old”' })
    })
  }

  it('K7: restore is sent as before, with no body', async () => {
    const { sent, fetchFn } = recording()
    await sendAction({ file: '2026-12-06T22-10-05Z Sleeves.board.jsonl', action: 'restore' }, 'vault-key', undefined, fetchFn)
    expect(sent[0]!.url).toBe('/api/bin/2026-12-06T22-10-05Z%20Sleeves.board.jsonl/restore')
    expect(sent[0]!.init.body).toBeUndefined()
    expect(new Headers(sent[0]!.init.headers).get('Content-Type')).toBeNull()
  })

  it('K6: the other-board answer comes back to the list as it is', async () => {
    const { fetchFn } = recording({ ok: false, error: 'other-board' })
    expect(await sendAction({ file: 'Sleeves.board.jsonl', action: 'delete', id: 'board-1-id' }, undefined, undefined, fetchFn)).toEqual({ ok: false, error: 'other-board' })
  })
})
