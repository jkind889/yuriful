// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DecisionAnswer, PhoneDecision } from './contract.ts'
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
  changes: ['Adds a text in Verdict'],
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
  changes: ['Moves caption closer to the frame'],
  warnings: ['One image sits close to the frame edge.'],
  acceptBlocked: null,
}

describe('DecisionSheet', () => {
  let host: HTMLElement
  let root: Root
  const onShow = vi.fn<(id: string) => void>()
  const onAnswer = vi.fn<(id: string, answer: DecisionAnswer) => Promise<string | null>>()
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

  it('shows agent, position, heading, changes, warnings, and navigates with Previous/Next', () => {
    renderSheet({ decisions: [proposal1, proposal2], current: 'p1' })

    const dialog = host.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.textContent).toContain('Claude')
    expect(dialog?.textContent).toContain('1 of 2')
    expect(host.querySelector('h2')?.textContent).toBe(proposal1.reason)
    expect(dialog?.textContent).toContain('Adds a text in Verdict')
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
      changes: Array.from({ length: 40 }, (_, i) => `Change number ${i + 1}`),
    }
    renderSheet({ decisions: [forty], current: 'p1' })

    expect(host.textContent).toContain('Change number 1')
    expect(host.textContent).not.toContain('Change number 40')
    const showAll = buttonByText('Show all 40 changes')!
    expect(showAll).toBeDefined()

    act(() => showAll.click())
    expect(host.textContent).toContain('Change number 40')
    expect(host.querySelectorAll('.decide-changes li')).toHaveLength(40)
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

  it('keeps showing an alert if the decision was already removed when the refusal landed', async () => {
    const pending = deferred<string | null>()
    onAnswer.mockReturnValueOnce(pending.promise)
    renderSheet({ decisions: [question1, proposal1], current: 'q1' })
    await settleGuard()

    act(() => buttonByText('Neither')!.click())
    // Re-read removed q1 before onAnswer resolved with "already answered".
    renderSheet({ decisions: [proposal1], current: 'q1' })
    await act(async () => {
      pending.resolve('This question was already answered.')
    })

    expect(host.querySelector('[role="alert"]')?.textContent).toBe('This question was already answered.')
    expect(onShow).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })
})
