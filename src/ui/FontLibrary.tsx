import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Editor } from '../editor/Editor.ts'
import { fontStack } from '../editor/fonts.ts'
import type { ImportedFonts } from '../editor/importedFonts.ts'
import { FONT_LABELS, isLibraryFont } from '../model/richText.ts'
import type { FontId } from '../model/types.ts'
import type { LibraryFont } from '../model/fontLibrary.ts'
import './fontLibrary.css'

function FontOption({ entry, library, current, choose, label, disabled }: {
  entry: LibraryFont; library: ImportedFonts; current: boolean; choose: () => void; label: string; disabled: boolean
}) {
  const [failed, setFailed] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (library.ready(entry.id) || !button.current) return
    const observer = new IntersectionObserver(([row]) => {
      if (!row?.isIntersecting) return
      observer.disconnect()
      void library.load(entry.id).catch(() => setFailed(true))
    })
    observer.observe(button.current)
    return () => observer.disconnect()
  }, [entry.id, library])
  const ready = library.ready(entry.id)
  return (
    <button ref={button} type="button" className="library-face" disabled={disabled || !ready}
      aria-pressed={current} aria-label={label} title={label} onClick={choose}>
      <span aria-hidden style={{ fontFamily: fontStack(entry.id) }}>Aa</span>
      <span>{label}</span>
      {ready ? current && <span aria-hidden>&#10003;</span> : failed ? 'Unavailable' : '\u2026'}
    </button>
  )
}

const empty: LibraryFont[] = []
const noop = () => () => {}

export function FontLibrary({ editor, id, current, disabled }: {
  editor: Editor; id: string; current: FontId | 'mixed'; disabled: boolean
}) {
  const library = editor.importedFonts
  const entries = useSyncExternalStore(library?.subscribe ?? noop, library?.snapshot ?? (() => empty))
  const value = current === 'mixed' ? 'Mixed' : isLibraryFont(current)
    ? entries.find(entry => entry.id === current)?.name ?? 'Missing font' : FONT_LABELS[current]
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState(false)
  const duplicates = new Set<string>()
  const seen = new Set<string>()
  for (const { name } of entries) {
    if (seen.has(name)) duplicates.add(name)
    seen.add(name)
  }
  const [error, setError] = useState('')
  if (!library) return <div className="inspector-row"><span id={id}>Font</span><span className="inspector-value">{value}</span></div>
  const show = () => {
    setOpen(!open)
    if (!open) {
      setError('')
      void library.refresh().catch(() => setError('Could not load fonts. Reopen the list to retry.'))
    }
  }
  const pick = () => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.ttf,.otf'
    input.multiple = true
    input.onchange = async () => {
      if (!input.files?.length) return
      setPending(true)
      setOpen(true)
      setError('')
      const failed: string[] = []
      let reason = ''
      // Import into the library only. The selection can change while a file loads.
      for (const file of input.files) {
        try { await library.importFile(file) }
        catch (error) {
          failed.push(file.name)
          reason = error instanceof Error && !(error instanceof DOMException) ? error.message : 'Choose a valid TTF or OTF font.'
        }
      }
      if (failed.length) setError(`Could not import ${failed.join(', ')}. ${reason}`)
      setPending(false)
    }
    input.click()
  }
  return (
    <div className="library-fonts">
      <div className="inspector-row">
        <span id={id}>Font</span>
        <button type="button" className="library-current" aria-label="My fonts" title={`My fonts \u00b7 ${value}`} aria-expanded={open} onClick={show}>
          <span className="inspector-value library-name">{value}</span>
          <span aria-hidden>{open ? '\u25b4' : '\u25be'}</span>
        </button>
        <button type="button" disabled={disabled || pending} onClick={pick}>{pending ? 'Importing\u2026' : 'Import fonts'}</button>
      </div>
      {open && error && <div role="alert">{error}</div>}
      {open && !!entries.length && (
        <div className="library-list" role="group" aria-label="Imported fonts">
          {entries.map(entry => (
            <FontOption key={entry.id} entry={entry} library={library} disabled={disabled}
              label={duplicates.has(entry.name) ? `${entry.name} \u00b7 ${entry.id.slice(5, 11)}` : entry.name}
              current={current === entry.id} choose={() => editor.setTextFont(entry.id)} />
          ))}
        </div>
      )}
      {open && !entries.length && !error && !pending && <span>Import a TTF or OTF file to use it here.</span>}
    </div>
  )
}
