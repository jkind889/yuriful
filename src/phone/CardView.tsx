import type { PhoneCard, PhonePicture } from './contract.ts'

export interface CardViewProps {
  /** The cards of one frame, or the loose cards, in reading order. */
  cards: readonly PhoneCard[]
  /** The id of the card that is open. */
  current: string
  /** The folder's key, sent with the request for picture details. */
  vault?: string
  pictureUrl: (card: PhonePicture) => string | null
  onChange: (id: string) => void
  onClose: () => void
}

export function CardView(props: CardViewProps) {
  void props
  return null
}
