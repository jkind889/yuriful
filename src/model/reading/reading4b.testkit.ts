import { boardToMarkdown } from './boardToMarkdown.ts'
import { asGivenOrder, makeDoc, makeFrame } from './reading.testkit.ts'

const NO_IMAGES = new Map<string, string | null>()

/**
 * Extracts the exact escaped title from `boardToMarkdown`'s own `# <title>` line,
 * so tests of views and find never rely on a second escaper of their own.
 */
export function escapedTitleViaBoardToMarkdown(title: string): string {
  const md = boardToMarkdown(makeDoc({ title }), {
    file: 'Probe.board.jsonl',
    imageFiles: NO_IMAGES,
    order: asGivenOrder,
  })
  const line = md.split('\n')[2]
  if (!line || !line.startsWith('# ')) {
    throw new Error(`Unexpected boardToMarkdown title line for ${JSON.stringify(title)}: ${JSON.stringify(line)}`)
  }
  return line.slice(2)
}

/**
 * Extracts the exact escaped frame name from `boardToMarkdown`'s own `## <name>` line,
 * so tests of views and find never rely on a second escaper of their own.
 */
export function escapedFrameViaBoardToMarkdown(name: string): string {
  const md = boardToMarkdown(makeDoc({ title: 'Probe', frames: [makeFrame('probe-f1', { name })] }), {
    file: 'Probe.board.jsonl',
    imageFiles: NO_IMAGES,
    order: asGivenOrder,
  })
  const line = md.split('\n').find((l) => l.startsWith('## '))
  if (!line) {
    throw new Error(`Missing boardToMarkdown frame heading for ${JSON.stringify(name)}`)
  }
  return line.slice(3)
}

/**
 * Finds the index in `haystack` where the contiguous slice `needle` appears bounded by blank lines
 * (or the start/end of the document). Returns -1 if not found.
 */
export function findWholeLineBlock(haystack: readonly string[], needle: readonly string[]): number {
  if (needle.length === 0 || needle.length > haystack.length) return -1
  outer: for (let i = 0; i <= haystack.length - needle.length; i++) {
    const beforeOk = i === 0 || haystack[i - 1] === ''
    const afterIdx = i + needle.length
    const afterOk = afterIdx === haystack.length || haystack[afterIdx] === ''
    if (!beforeOk || !afterOk) continue
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer
    }
    return i
  }
  return -1
}
