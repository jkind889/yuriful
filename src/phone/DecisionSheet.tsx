import type { DecisionAnswer, PhoneDecision } from './contract.ts'

export interface DecisionSheetProps {
  decisions: readonly PhoneDecision[]
  /** The id of the one shown. */
  current: string
  onShow: (id: string) => void
  /** Resolves to null once it is saved, or to the sentence that says why it was not. */
  onAnswer: (id: string, answer: DecisionAnswer) => Promise<string | null>
  onClose: () => void
}

export function DecisionSheet(props: DecisionSheetProps) {
  void props
  return null
}
