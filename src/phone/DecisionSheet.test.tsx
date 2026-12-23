// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AnswerResult, DecisionAnswer, PhoneDecision } from './contract.ts'
import { DecisionSheet, type DecisionSheetProps } from './DecisionSheet.tsx'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const proposal1: PhoneDecision = {
  kind: 'proposal',
  id: 'p1',
  agent: 'Claude',
  reason: 'Add a one-line summary under the verdict',
  changes: [{ says: 'Adds text in Verdict', words: 'Glass beats foam' }],
  warnings: [],
  acceptBlocked: null,
}

const question1: PhoneDecision = {
  kind: 'question',
  id: 'q1',
  agent: 'Claude',
  words: 'Which splash should the next board follow?',
  choices: ['The foamy plume', 'The thin glassy fan', 'Neither'],
}

const proposal2: PhoneDecision = {
  kind: 'proposal',
  id: 'p2',
  agent: 'Sol',
  reason: 'Tighten the caption spacing',
  changes: [{ says: 'Moves caption closer to the frame' }],
  warnings: ['One image sits close to the frame edge.'],
  acceptBlocked: null,
}

describe('DecisionSheet', () => {
  let host: HTMLElement
  let root: Root
  const onShow = vi.fn<(id: string) => void>()
  const onAnswer = vi.fn<(id: string, answer: DecisionAnswer) => Promise<AnswerResult>>()
  const onClose = vi.fn<() => void>()

  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    onShow.mockReset()
    onAnswer.mockReset().mockResolvedValue(null)
    onClose.mockReset()
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  function renderSheet(props: Partial<DecisionSheetProps> = {}) {
    const full: DecisionSheetProps = {
      decisions: [proposal1, question1],
      current: 'p1',
      onShow,
      onAnswer,
      onClose,
      ...props,
    }
    act(() => root.render(<DecisionSheet {...full} />))
  }

  const buttonByText = (text: string) =>
    [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === text)
  const buttonByLabel = (label: string) =>
    [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.getAttribute('aria-label') === label)

  async function settleGuard() {
    await act(async () => {
      vi.advanceTimersByTime(450)
    })
  }

  it('stays without its buttons when another proposal takes its place, and leads to that one', async () => {
    renderSheet({ decisions: [proposal1, question1], current: 'p1' })
    await settleGuard()
    const both: PhoneDecision = { ...proposal1, id: 'p9', reason: 'Both ideas', replaces: ['p1', 'p2'] }
    renderSheet({ decisions: [question1, both], current: 'p1' })
    expect(host.querySelector('h2')?.textContent).toBe(proposal1.reason)
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('This was combined into another proposal.')
    expect([buttonByText('Accept'), buttonByText('Reject')]).toEqual([undefined, undefined])
    expect(onShow).not.toHaveBeenCalled()
    act(() => buttonByText('Next')!.click())
    expect(onShow).toHaveBeenCalledWith('p9')
    renderSheet({ decisions: [question1, both], current: 'p9' })
    expect(host.querySelector('.decide-byline')?.textContent).toContain('Combined 2 proposals')
    expect(buttonByText('Accept')).toBeDefined()
  })

  it('shows agent, position, heading, changes, warnings, and navigates with Previous/Next', () => {
    renderSheet({ decisions: [proposal1, proposal2], current: 'p1' })

    const dialog = host.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.textContent).toContain('Claude')
    expect(dialog?.textContent).toContain('1 of 2')
    expect(host.querySelector('h2')?.textContent).toBe(proposal1.reason)
    expect(dialog?.textContent).toContain('Adds text in Verdict')
    expect(buttonByText('Reject')).toBeDefined()
    expect(buttonByText('Accept')).toBeDefined()

    const prev = buttonByLabel('Previous')!
    const next = buttonByLabel('Next')!
    expect(prev.disabled).toBe(true)
    expect(next.disabled).toBe(false)

    act(() => next.click())
    expect(onShow).toHaveBeenCalledWith('p2')

    renderSheet({ decisions: [proposal1, proposal2], current: 'p2' })
    expect(host.textContent).toContain('2 of 2')
    expect(host.textContent).toContain('One image sits close to the frame edge.')
    expect(buttonByLabel('Previous')!.disabled).toBe(false)
    expect(buttonByLabel('Next')!.disabled).toBe(true)
  })

  it('omits Previous/Next when there is only one decision', () => {
    renderSheet({ decisions: [proposal1], current: 'p1' })
    expect(host.querySelector('[role="dialog"]')).not.toBeNull()
    expect(host.querySelector('h2')?.textContent).toBe(proposal1.reason)
    expect(buttonByLabel('Previous')).toBeUndefined()
    expect(buttonByLabel('Next')).toBeUndefined()
  })

  it('shows a few changes first and reveals all 40 behind Show all 40 changes', () => {
    const forty: PhoneDecision = {
      ...proposal1,
      changes: Array.from({ length: 40 }, (_, i) => ({ says: 'Adds text in “Field notes”', words: `Label number ${i + 1}` })),
    }
    renderSheet({ decisions: [forty], current: 'p1' })

    expect(host.textContent).toContain('Label number 1')
    expect(host.textContent).not.toContain('Label number 40')
    const showAll = buttonByText('Show all 40 changes')!
    expect(showAll).toBeDefined()

    act(() => showAll.click())
    const lines = [...host.querySelectorAll('.decide-changes li')].map((li) => li.textContent)
    expect(lines).toHaveLength(40)
    expect(new Set(lines).size).toBe(40)
    expect(lines[39]).toContain('Label number 40')
  })

  it('shows the words a change writes as plain text, and says which ones replace others', () => {
    const words = '<b>Harbour</b> <img src=x onerror=alert(1)>\n\n- at *six*'
    renderSheet({ decisions: [{ ...proposal1, changes: [{ says: 'Changes the words of “Quay”', words, replaces: true }, { says: 'Adds a text', words: 'New' }, { says: 'Styles “Quay” with size 30' }] }] })
    const lines = [...host.querySelectorAll('.decide-changes li')]
    expect(lines.map((li) => li.querySelector('.decide-words-text')?.textContent)).toEqual([words, 'New', undefined])
    expect(lines.map((li) => li.querySelector('.decide-words-label')?.textContent)).toEqual(['Proposed', undefined, undefined])
    expect(host.querySelector('b, img')).toBeNull()
    expect(lines[2]!.textContent).toBe('Styles “Quay” with size 30')
  })

  it('cuts long words, with the rest behind Show more, and starts the next proposal cut again', () => {
    // jsdom lays nothing out: words of more than 100 characters are taller than their box while it is cut.
    const heights = [
      vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) { return (this.textContent ?? '').length > 100 ? 400 : 60 }),
      vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) { return (this.textContent ?? '').length > 100 && !this.classList.contains('is-whole') ? 80 : 60 }),
    ]
    try {
      const long = 'The tide turns at nine. '.repeat(40)
      const of = (id: string): PhoneDecision => ({ ...proposal1, id, changes: [{ says: 'Adds a text', words: 'Short' }, { says: 'Adds a text', words: long }] })
      renderSheet({ decisions: [of('p1'), of('p2')], current: 'p1' })
      const toggles = () => [...host.querySelectorAll<HTMLButtonElement>('.decide-words button')]
      expect(toggles().map((b) => b.hidden)).toEqual([true, false])
      expect(host.textContent).toContain(long)
      act(() => toggles()[1]!.click())
      expect(toggles()[1]!.textContent).toBe('Show less')
      expect(host.querySelectorAll('.decide-words-text.is-whole')).toHaveLength(1)
      renderSheet({ decisions: [of('p1'), of('p2')], current: 'p2' })
      expect(host.querySelectorAll('.decide-words-text.is-whole')).toHaveLength(0)
      act(() => toggles()[1]!.click())
      act(() => toggles()[1]!.click())
      expect(toggles().map((b) => [b.hidden, b.textContent])).toEqual([[true, 'Show more'], [false, 'Show more']])
    } finally {
      for (const h of heights) h.mockRestore()
    }
  })

  it('renders long reasons and both 1-choice and 6-choice questions cleanly', async () => {
    const longReason = 'Long explanation '.repeat(80).trim()
    renderSheet({
      decisions: [{ ...proposal1, reason: longReason }],
      current: 'p1',
    })
    expect(host.querySelector('h2')?.textContent).toBe(longReason)
    expect(buttonByText('Accept')).toBeDefined()

    const oneChoice: PhoneDecision = {
      kind: 'question',
      id: 'q-one',
      agent: 'Claude',
      words: 'Continue with this layout?',
      choices: ['Continue'],
    }
    renderSheet({ decisions: [oneChoice], current: 'q-one' })
    expect(host.querySelectorAll('.decide-choice')).toHaveLength(1)
    await settleGuard()
    await act(async () => buttonByText('Continue')!.click())
    expect(onAnswer).toHaveBeenCalledWith('q-one', { kind: 'choose', choice: 'Continue' })

    const sixChoices: PhoneDecision = {
      kind: 'question',
      id: 'q-six',
      agent: 'Claude',
      words: 'Pick a crop',
      choices: ['Wide', 'Tall', 'Square', 'Tight', 'Loose', 'Original'],
    }
    renderSheet({ decisions: [sixChoices], current: 'q-six' })
    expect(host.querySelectorAll('.decide-choice')).toHaveLength(6)
    await settleGuard()
    await act(async () => buttonByText('Original')!.click())
    expect(onAnswer).toHaveBeenCalledWith('q-six', { kind: 'choose', choice: 'Original' })
  })

  it('handles acceptBlocked by showing the reason, disabling Accept, and keeping Reject working', async () => {
    const blocked: PhoneDecision = {
      ...proposal1,
      acceptBlocked: 'This proposal edits a note. Accept it on your computer.',
    }
    renderSheet({ decisions: [blocked], current: 'p1' })
    expect(host.textContent).toContain('This proposal edits a note. Accept it on your computer.')
    expect(buttonByText('Accept')!.disabled).toBe(true)
    expect(buttonByText('Reject')!.disabled).toBe(false)

    await settleGuard()
    await act(async () => buttonByText('Accept')!.click())
    expect(onAnswer).not.toHaveBeenCalled()

    await act(async () => buttonByText('Reject')!.click())
    expect(onAnswer).toHaveBeenCalledWith('p1', { kind: 'reject' })
  })

  it('ignores taps right after opening and double taps across two decisions for ~400 ms', async () => {
    renderSheet({ decisions: [proposal1, proposal2], current: 'p1' })

    // Opening touch must not trigger Accept.
    await act(async () => buttonByText('Accept')!.click())
    expect(onAnswer).not.toHaveBeenCalled()

    await act(async () => {
      vi.advanceTimersByTime(350)
    })
    await act(async () => buttonByText('Accept')!.click())
    expect(onAnswer).not.toHaveBeenCalled()

    // Past 400 ms, Accept works and advances to p2.
    await act(async () => {
      vi.advanceTimersByTime(100)
    })
    await act(async () => buttonByText('Accept')!.click())
    expect(onAnswer).toHaveBeenCalledTimes(1)
    expect(onAnswer).toHaveBeenCalledWith('p1', { kind: 'accept' })
    expect(onShow).toHaveBeenCalledWith('p2')

    // Parent switches to p2; immediate second tap of a double tap is ignored.
    renderSheet({ decisions: [proposal2], current: 'p2' })
    await act(async () => buttonByText('Accept')!.click())
    expect(onAnswer).toHaveBeenCalledTimes(1)

    await act(async () => {
      vi.advanceTimersByTime(450)
    })
    await act(async () => buttonByText('Accept')!.click())
    expect(onAnswer).toHaveBeenCalledTimes(2)
    expect(onAnswer).toHaveBeenLastCalledWith('p2', { kind: 'accept' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('disables buttons while saving, ignores a second tap, and shows saving on a slow answer', async () => {
    const pending = deferred<string | null>()
    onAnswer.mockReturnValue(pending.promise)
    renderSheet({ decisions: [proposal1, question1], current: 'p1' })
    await settleGuard()

    act(() => buttonByText('Accept')!.click())
    expect(onAnswer).toHaveBeenCalledTimes(1)
    expect(buttonByText('Accept')!.disabled).toBe(true)
    expect(buttonByText('Reject')!.disabled).toBe(true)

    // Second tap does nothing.
    act(() => buttonByText('Accept')!.click())
    expect(onAnswer).toHaveBeenCalledTimes(1)

    // Not advanced or closed before onAnswer resolves.
    expect(onShow).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()

    // Slow answer shows saving status.
    await act(async () => {
      vi.advanceTimersByTime(350)
    })
    expect(host.querySelector('[role="status"]')?.textContent).toMatch(/saving/i)

    await act(async () => {
      pending.resolve(null)
    })
    expect(onShow).toHaveBeenCalledWith('q1')
  })

  it('shows refusal sentence or rejection error with role="alert" and re-enables buttons on same decision', async () => {
    onAnswer.mockResolvedValueOnce('The board changed. Look again before accepting.')
    renderSheet({ decisions: [proposal1, question1], current: 'p1' })
    await settleGuard()

    await act(async () => buttonByText('Accept')!.click())
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('The board changed. Look again before accepting.')
    expect(buttonByText('Accept')!.disabled).toBe(false)
    expect(buttonByText('Reject')!.disabled).toBe(false)
    expect(onShow).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()

    // Rejection also shows an alert and re-enables buttons.
    onAnswer.mockRejectedValueOnce(new Error('Connection lost.'))
    await act(async () => buttonByText('Reject')!.click())
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Connection lost.')
    expect(buttonByText('Reject')!.disabled).toBe(false)
    expect(onShow).not.toHaveBeenCalled()
  })

  it('does not move the user or show an alert when a late answer lands after moving on', async () => {
    const lateSuccess = deferred<string | null>()
    onAnswer.mockReturnValueOnce(lateSuccess.promise)
    renderSheet({ decisions: [proposal1, question1], current: 'p1' })
    await settleGuard()

    act(() => buttonByText('Accept')!.click())
    // User moves on to q1 before p1 settles.
    renderSheet({ decisions: [proposal1, question1], current: 'q1' })
    expect(host.querySelector('h2')?.textContent).toBe(question1.words)

    await act(async () => {
      lateSuccess.resolve(null)
    })
    expect(onShow).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()

    // Also test a late failure after moving on.
    const lateFail = deferred<string | null>()
    onAnswer.mockReturnValueOnce(lateFail.promise)
    await settleGuard()
    act(() => buttonByText('Neither')!.click())
    renderSheet({ decisions: [proposal2, question1], current: 'p2' })

    await act(async () => {
      lateFail.resolve('Already answered.')
    })
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(onShow).not.toHaveBeenCalled()
  })

  it('moves to the next decision (or previous, or closes) when the current decision disappears while idle', () => {
    renderSheet({ decisions: [proposal1, question1, proposal2], current: 'q1' })

    // q1 decided on desktop -> should move to p2 (the one after it).
    renderSheet({ decisions: [proposal1, proposal2], current: 'q1' })
    expect(onShow).toHaveBeenCalledWith('p2')

    // Now on p2 (last); p2 disappears -> should move to p1 (the one before it).
    onShow.mockReset()
    renderSheet({ decisions: [proposal1, proposal2], current: 'p2' })
    renderSheet({ decisions: [proposal1], current: 'p2' })
    expect(onShow).toHaveBeenCalledWith('p1')

    // Last one disappears -> closes.
    renderSheet({ decisions: [proposal1], current: 'p1' })
    renderSheet({ decisions: [], current: 'p1' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('keeps showing the decision if it disappears from the list while its answer is still in flight', async () => {
    const pending = deferred<string | null>()
    onAnswer.mockReturnValueOnce(pending.promise)
    renderSheet({ decisions: [proposal1, question1], current: 'p1' })
    await settleGuard()

    act(() => buttonByText('Accept')!.click())
    // Live update removes p1 before onAnswer resolves.
    renderSheet({ decisions: [question1], current: 'p1' })
    expect(host.querySelector('h2')?.textContent).toBe(proposal1.reason)
    expect(onShow).not.toHaveBeenCalled()

    await act(async () => {
      pending.resolve(null)
    })
    expect(onShow).toHaveBeenCalledWith('q1')
  })

  it('moves to the previous decision when answering the last one in the list', async () => {
    renderSheet({ decisions: [proposal1, question1], current: 'q1' })
    await settleGuard()

    await act(async () => buttonByText('The foamy plume')!.click())
    expect(onAnswer).toHaveBeenCalledWith('q1', { kind: 'choose', choice: 'The foamy plume' })
    expect(onShow).toHaveBeenCalledWith('p1')
  })

  describe('D6: what an answer shows next', () => {
    const p = (id: string): PhoneDecision => ({ ...proposal1, id, reason: id })
    const q = (id: string): PhoneDecision => ({ ...question1, id, words: id })
    /** Every list the sheet is given while `current` is answered, and what it shows then. */
    const cases: Array<{ name: string; lists: PhoneDecision[][]; current: string; next: string | null }> = [
      { name: 'a proposal in the middle', lists: [[p('p1'), p('p2'), p('p3'), q('q1')], [p('p1'), p('p3'), q('q1')]], current: 'p2', next: 'p3' },
      { name: 'the last proposal before the questions', lists: [[p('p1'), p('p2'), q('q1'), q('q2')], [p('p1'), q('q1'), q('q2')]], current: 'p2', next: 'q1' },
      { name: 'a question in the middle', lists: [[p('p1'), q('q1'), q('q2')], [p('p1'), q('q2')]], current: 'q1', next: 'q2' },
      { name: 'the last proposal', lists: [[p('p1'), p('p2'), p('p3')], [p('p1'), p('p2')]], current: 'p3', next: 'p2' },
      { name: 'the last question', lists: [[p('p1'), p('p2'), q('q1')], [p('p1'), p('p2')]], current: 'q1', next: 'p2' },
      { name: 'the first', lists: [[p('p1'), p('p2')], [p('p2')]], current: 'p1', next: 'p2' },
      { name: 'the only one', lists: [[p('p1')], []], current: 'p1', next: null },
      { name: 'a proposal, with another arriving after it left', lists: [[p('p1'), p('p2'), q('q1')], [p('p1'), q('q1')], [p('p1'), p('p3'), q('q1')]], current: 'p2', next: 'p3' },
      { name: 'the last one, with another arriving after it left', lists: [[p('p1'), q('q1')], [p('p1')], [p('p1'), q('q2')]], current: 'q1', next: 'q2' },
      { name: 'the only one, with another arriving after it left', lists: [[p('p1')], [], [p('p2')]], current: 'p1', next: 'p2' },
      { name: 'one whose neighbours were decided on the computer', lists: [[p('p1'), p('p2'), p('p3'), p('p4')], [p('p1'), p('p2'), p('p4')], [p('p1'), p('p4')]], current: 'p3', next: 'p4' },
    ]
    for (const when of ['after', 'before'] as const) {
      it.each(cases)(`$name, with the answer landing ${when} it leaves the list`, async ({ lists, current, next }) => {
        const landing = deferred<string | null>()
        onAnswer.mockReturnValueOnce(landing.promise)
        renderSheet({ decisions: lists[0]!, current })
        await settleGuard()
        act(() => buttonByText(current.startsWith('p') ? 'Reject' : 'Neither')!.click())
        // Landing first, the item is still in the list and nothing has arrived: what follows it there is next.
        if (when === 'after') for (const list of lists.slice(1)) renderSheet({ decisions: list, current })
        await act(async () => landing.resolve(null))
        const there = lists[0]!.map((d) => d.id)
        const at = there.indexOf(current)
        const shown = when === 'after' ? next : (there[at + 1] ?? there[at - 1] ?? null)
        expect(onShow.mock.calls).toEqual(shown === null ? [] : [[shown]])
        expect(onClose).toHaveBeenCalledTimes(shown === null ? 1 : 0)
        // The item leaving after that moves nobody.
        if (when === 'before' && shown !== null) for (const list of lists.slice(1)) if (list.some((d) => d.id === shown)) renderSheet({ decisions: list, current: shown })
        expect(onShow).toHaveBeenCalledTimes(shown === null ? 0 : 1)
      })
    }

    it('never goes back to one that was answered and has not left the list yet', async () => {
      const both = [p('p1'), p('p2')]
      renderSheet({ decisions: both, current: 'p1' })
      await settleGuard()
      await act(async () => buttonByText('Reject')!.click())
      renderSheet({ decisions: both, current: 'p2' })
      await settleGuard()
      await act(async () => buttonByText('Reject')!.click())
      expect(onShow.mock.calls).toEqual([['p2']])
      expect(onClose).toHaveBeenCalledTimes(1)
    })
  })

  describe('an answer refused because the item is gone for good', () => {
    const gone = 'It was already decided.'
    const many: PhoneDecision = { ...question1, id: 'q6', choices: ['Wide', 'Tall', 'Square', 'Tight', 'Loose', 'Original'] }
    const blocked: PhoneDecision = { ...proposal1, id: 'pb', acceptBlocked: 'Accept it on your computer.' }
    const footer = () => [...host.querySelectorAll<HTMLButtonElement>('.decide-foot button')]
    /** Answers `current` of `was`, which leaves the list before or after the refusal lands, or not at all. */
    const refuse = async (was: PhoneDecision[], current: string, press: string, leaves: 'before' | 'after' | 'never') => {
      const landing = deferred<AnswerResult>()
      onAnswer.mockReturnValueOnce(landing.promise)
      renderSheet({ decisions: was, current })
      await settleGuard()
      act(() => buttonByText(press)!.click())
      const now = was.filter((d) => d.id !== current)
      if (leaves === 'before') renderSheet({ decisions: now, current })
      await act(async () => landing.resolve({ gone }))
      if (leaves === 'after') renderSheet({ decisions: now, current })
    }

    for (const leaves of ['before', 'after', 'never'] as const) {
      it.each([
        { name: 'an accepted proposal in the middle', was: [question1, proposal1, proposal2], current: 'p1', press: 'Accept', next: 'p2' },
        { name: 'a rejected proposal at the end', was: [question1, proposal1], current: 'p1', press: 'Reject', next: 'q1' },
        { name: 'a proposal left to the computer', was: [blocked], current: 'pb', press: 'Reject', next: null },
        { name: 'the first question', was: [question1, proposal1], current: 'q1', press: 'Neither', next: 'p1' },
        { name: 'the only question, with many choices', was: [many], current: 'q6', press: 'Loose', next: null },
      ])(`$name keeps the sentence and offers one way on, when it leaves the list: ${leaves}`, async ({ was, current, press, next }) => {
        await refuse(was, current, press, leaves)
        expect(host.querySelector('[role="alert"]')?.textContent).toBe(gone)
        expect([onShow.mock.calls, onClose.mock.calls]).toEqual([[], []])
        expect(host.querySelectorAll('.decide-choice, .decide-accept, .decide-reject, .decide-blocked')).toHaveLength(0)
        expect(footer().map((b) => [b.textContent, b.disabled])).toEqual([[next === null ? 'Close' : 'Next', false]])
        act(() => footer()[0]!.click())
        expect(onShow.mock.calls).toEqual(next === null ? [] : [[next]])
        expect(onClose).toHaveBeenCalledTimes(next === null ? 1 : 0)
      })
    }

    it('follows what waits meanwhile', async () => {
      await refuse([proposal1], 'p1', 'Accept', 'before')
      expect(footer()[0]!.textContent).toBe('Close')
      renderSheet({ decisions: [question1], current: 'p1' })
      expect(footer()[0]!.textContent).toBe('Next')
      renderSheet({ decisions: [], current: 'p1' })
      expect(footer()[0]!.textContent).toBe('Close')
      expect(host.querySelector('[role="alert"]')?.textContent).toBe(gone)
    })

    it('leaves the arrows leading to the ones on either side', async () => {
      await refuse([question1, proposal1, proposal2], 'p1', 'Accept', 'before')
      for (const [label, id] of [['Previous', 'q1'], ['Next', 'p2']] as const) {
        expect(buttonByLabel(label)!.disabled).toBe(false)
        act(() => buttonByLabel(label)!.click())
        expect(onShow).toHaveBeenLastCalledWith(id)
      }
    })

    it('shows the next one with its own buttons', async () => {
      await refuse([proposal1, proposal2], 'p1', 'Accept', 'before')
      renderSheet({ decisions: [proposal2], current: 'p2' })
      expect(host.querySelector('[role="alert"]')).toBeNull()
      expect(footer().map((b) => b.textContent)).toEqual(['Reject', 'Accept'])
    })
  })

  it('keeps the buttons, and an arrow that works, after a refusal worth trying again of one that left the list', async () => {
    const landing = deferred<AnswerResult>()
    onAnswer.mockReturnValueOnce(landing.promise)
    renderSheet({ decisions: [question1, proposal1], current: 'p1' })
    await settleGuard()
    act(() => buttonByText('Accept')!.click())
    renderSheet({ decisions: [question1], current: 'p1' })
    await act(async () => landing.resolve('Can’t reach the computer.'))
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Can’t reach the computer.')
    expect([onShow.mock.calls, onClose.mock.calls]).toEqual([[], []])
    expect([buttonByText('Accept')!.disabled, buttonByText('Reject')!.disabled]).toEqual([false, false])
    expect([buttonByLabel('Previous')!.disabled, buttonByLabel('Next')!.disabled]).toEqual([false, true])
    act(() => buttonByLabel('Previous')!.click())
    expect(onShow).toHaveBeenCalledWith('q1')
  })

  it('shows a folded Details disclosure for consolidated provenance and keeps the counter separate from the truncated byline', () => {
    const consolidated: PhoneDecision = {
      ...proposal1,
      id: 'p-combined',
      agent: 'Central Reviewer',
      replaces: ['w1', 'w2', 'w3'],
      model: 'claude-opus-5-6',
      run: 'run-abcdef123456',
      checks: { state: 'passed', at: 100 },
      contributors: [
        { id: 'w1', agent: 'Luna', model: 'gpt-6.3-astra', run: '111122223333' },
        { id: 'w2', agent: 'June', run: '444455556666' },
      ],
    }
    renderSheet({ decisions: [consolidated, question1], current: 'p-combined' })
    expect(host.querySelector('.decide-byline-main')?.textContent).toBe('Central Reviewer · Combined 3 proposals')
    expect(host.querySelector('.decide-count-wrap .decide-count')?.textContent).toBe('1 of 2')
    const details = host.querySelector<HTMLDetailsElement>('details.decide-details')
    expect(details).not.toBeNull()
    expect(details!.open).toBe(false)
    expect(details!.querySelector('summary')?.textContent).toBe('Details')
    expect(details!.textContent).toContain('Luna · gpt-6.3-astra')
    expect(details!.textContent).toContain('11112222')
    expect(details!.textContent).toContain('June')
    expect(details!.textContent).toContain('44445555')
    expect(details!.textContent).toContain('claude-opus-5-6')
    expect(details!.textContent).toContain('Passed')
    expect(details!.textContent).toContain('run-abcd')

    // Ordinary proposal with no model, checks, or contributors omits Details altogether.
    renderSheet({ decisions: [proposal1], current: 'p1' })
    expect(host.querySelector('details.decide-details')).toBeNull()
  })
})
