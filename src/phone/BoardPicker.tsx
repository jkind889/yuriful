import type { BoardRow } from '../persistence/vaultApi.ts'

export interface BoardPickerProps {
  /** Most recently changed first, or null when Yuriful could not be reached. */
  boards: readonly BoardRow[] | null
  /** The name in the address when no board has it. */
  missing?: string
  href: (file: string) => string
  onRetry: () => void
}

export function BoardPicker(props: BoardPickerProps) {
  void props
  return null
}
