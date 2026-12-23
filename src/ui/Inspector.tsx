import { useEffect, useId, useLayoutEffect, useRef } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, ReactElement, ReactNode } from 'react'
import type { BlockKind, Editor, FrameLayoutInfo, RowSizeChoice, SelectionInfo, TextBlockInfo, TextFormatInfo, VideoSelectionInfo } from '../editor/Editor.ts'
import type { ArrangedLayout } from '../editor/frameArrange.ts'
import { FONT_STACKS } from '../editor/fonts.ts'
import { SETTLE_ON_LEAVE } from '../editor/settleOnLeave.ts'
import { formatDuration } from '../editor/videoMedia.ts'
import type { Align } from '../model/layout.ts'
import { FontLibrary } from './FontLibrary.tsx'
import { FONT_IDS, FONT_LABELS, TEXT_PALETTE } from '../model/richText.ts'
import type { Mark, MarkState, TextAlign } from '../model/richText.ts'
import type { FrameDestination } from '../model/frameDestinations.ts'
import { FontSizeField } from './FontSizeField.tsx'
import { LinkRow } from './LinkRow.tsx'
import { NotePanel } from './NotePanel.tsx'
import { IconButton } from './IconButton.tsx'
import { useHeldKeyGuard } from './heldKey.ts'
import { useVideoPlayback } from './VideoControls.tsx'
import {
  AlignCenterIcon,
  AlignLeftIcon,
  AlignRightIcon,
  BackwardIcon,
  BoldIcon,
  BulletListIcon,
  ChecklistIcon,
  CloseIcon,
  CodeBlockIcon,
  DividerIcon,
  InlineCodeIcon,
  NumberedListIcon,
  QuoteIcon,
  ForwardIcon,
  ItalicIcon,
  LockIcon,
  LoopIcon,
  MutedIcon,
  PauseIcon,
  PlayIcon,
  PosterIcon,
  SelectContentsIcon,
  StrikeIcon,
  ToBackIcon,
  ToFrontIcon,
  TrashIcon,
  UnderlineIcon,
  UnlockIcon,
  VolumeIcon,
} from './icons.tsx'

function kindHeading(s: SelectionInfo) {
  if (s.kind === 'multiple') return `${s.count} items`
  if (s.kind === 'text') return s.note?.path != null ? 'Note' : 'Text'
  return { frame: 'Frame', wire: 'Wire', video: 'Video', image: 'Image' }[s.kind]
}
const heading = (s: SelectionInfo) => (s.locked ? `${kindHeading(s)} · Locked` : kindHeading(s))

/** The grip and dock button that move the panel, when it can be moved. */
interface PanelChrome {
  dragHandle?: ReactNode
  dockAction?: ReactNode
  onHeaderDragStart?: (e: ReactMouseEvent<HTMLElement>) => void
}

/** The panel's title, between its grip and its dock button. */
function InspectorHead({ title, dragHandle, dockAction, onHeaderDragStart }: { title: ReactNode } & PanelChrome) {
  if (!dragHandle && !dockAction) return <div className="inspector-title">{title}</div>
  return (
    <div className="inspector-head" onMouseDown={onHeaderDragStart}>
      {dragHandle}
      <div className="inspector-title">{title}</div>
      {dockAction}
    </div>
  )
}

const itemCount = (n: number) => (n === 0 ? 'Nothing yet' : n === 1 ? '1 item' : `${n} items`)

/** Name, contents and "Select with contents" for a single selected frame. */
function FramePanel({ editor, selection }: { editor: Editor; selection: SelectionInfo }) {
  const nameId = useId()
  const nameInput = useRef<HTMLInputElement>(null)
  const name = selection.frameName ?? ''
  const fill = selection.frameFill
  const members = selection.memberCount ?? 0

  // Double-clicking a frame's label on the canvas puts the cursor in this field.
  useEffect(() => {
    editor.setFrameRenamer(() => {
      nameInput.current?.focus()
      nameInput.current?.select()
    })
    return () => editor.setFrameRenamer(null)
  }, [editor])

  // A name being typed is committed when the pointer goes down anywhere else. Waiting for the
  // browser's own blur is too late: by then the canvas has already handled the press (the
  // selection has changed, or a drag has begun) and the editor would refuse the rename. The
  // capture phase on the document runs before any of that. It also covers the panel's own
  // buttons, which deliberately do not take focus.
  useEffect(() => {
    const commitPending = (e: PointerEvent) => {
      const input = nameInput.current
      // Also for Undo: the typed name is committed first and is then the step that Undo takes
      // back, so Redo returns it. (Leaving it pending instead would lose it whenever the undo
      // changes the frame's name and this field is rebuilt.)
      if (input && document.activeElement === input && e.target !== input) input.blur()
    }
    document.addEventListener('pointerdown', commitPending, true)
    return () => document.removeEventListener('pointerdown', commitPending, true)
  }, [])

  const commit = (input: HTMLInputElement) => {
    // The editor normalizes the name (and refuses while it is busy or read-only): show what it really is.
    input.value = editor.renameFrame(input.value) ?? name
  }
  const onKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') e.currentTarget.blur()
    if (e.key === 'Escape') {
      e.currentTarget.value = name
      e.currentTarget.blur()
    }
  }

  return (
    <>
      <div className="inspector-row">
        <label htmlFor={nameId}>Name</label>
        <input
          id={nameId}
          key={name}
          ref={nameInput}
          className="text-input"
          defaultValue={name}
          disabled={selection.locked}
          maxLength={80}
          spellCheck={false}
          onBlur={(e) => commit(e.currentTarget)}
          onKeyDown={onKey}
          {...{ [SETTLE_ON_LEAVE]: '' }}
        />
      </div>
      <div className="inspector-row">
        <span>Contents</span>
        <span className="inspector-value" data-testid="frame-item-count">
          {itemCount(members)}
        </span>
      </div>
      <div className="appearance-field" onKeyDown={(e) => e.stopPropagation()}>
        <label htmlFor={`${nameId}-fill`}>Fill</label>
        <div className="btn-group">
          <select
            id={`${nameId}-fill`}
            aria-label="Frame fill"
            value={fill === undefined ? 'default' : fill === 'transparent' ? 'transparent' : 'color'}
            disabled={selection.locked}
            onChange={(e) => {
              const mode = e.currentTarget.value
              editor.setFrameFill(mode === 'default' ? undefined : mode === 'transparent' ? 'transparent' : '#ffffff')
            }}
          >
            <option value="default">Default</option>
            <option value="transparent">Transparent</option>
            <option value="color">Color</option>
          </select>
          {fill && fill !== 'transparent' && (
            <input type="color" aria-label="Frame fill color" value={fill} disabled={selection.locked} onChange={(e) => editor.setFrameFill(e.currentTarget.value)} />
          )}
        </div>
      </div>
      {selection.frameLayout && <FrameLayoutRows editor={editor} info={selection.frameLayout} locked={selection.locked} />}
      <button
        type="button"
        className="secondary-btn inspector-btn"
        disabled={members === 0 || selection.locked}
        title="Select this frame together with everything it owns, to move or scale them as one"
        onClick={() => editor.selectFrameContents()}
      >
        <SelectContentsIcon />
        <span>Select with contents</span>
      </button>
      <button type="button" className="secondary-btn inspector-btn" title="A new frame of this size, without its contents" onClick={() => editor.duplicateFrameEmpty()}>
        Duplicate empty
      </button>
      {selection.frameWires && selection.frameWires.length > 0 && (
        <>
          <div className="inspector-row">
            <span>Wires</span>
            <span className="inspector-value" data-testid="frame-wire-count">
              {selection.frameWires.length}
            </span>
          </div>
          <ul className="wire-list" aria-label="Frame wires">
            {selection.frameWires.map((w) => (
              <li key={w.id} className="wire-list-row">
                <button type="button" className="secondary-btn wire-select-btn" onClick={() => editor.selectWire(w.id)}>
                  <span className="wire-dir" aria-hidden="true">{w.direction === 'out' ? '→' : '←'}</span>
                  <span className="wire-target">{w.otherFrameName}</span>
                </button>
                <button
                  type="button"
                  className="icon-btn wire-remove-btn"
                  aria-label={`Remove wire ${w.direction === 'out' ? 'to' : 'from'} ${w.otherFrameName}`}
                  title="Remove wire"
                  onClick={() => editor.deleteWire(w.id)}
                >
                  <CloseIcon />
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="inspector-note">
        Something belongs to a frame once you move it into the frame. Moving or resizing the frame itself never picks things up.
      </p>
    </>
  )
}

const FRAME_LAYOUTS: ReadonlyArray<{ layout: ArrangedLayout | null; label: string }> = [
  { layout: null, label: 'Freeform' },
  { layout: 'column', label: 'Column' },
  { layout: 'grid', label: 'Grid' },
  { layout: 'masonry', label: 'Masonry' },
  { layout: 'rows', label: 'Rows' },
]

const ROW_SIZES: ReadonlyArray<{ size: RowSizeChoice; label: string }> = [
  { size: 'small', label: 'Small' },
  { size: 'medium', label: 'Medium' },
  { size: 'large', label: 'Large' },
]

/** A frame's layout (rules Y16 to Y19, E1), in masonry and grid its columns (Z3, E2), in rows its row height (R2). */
function FrameLayoutRows({ editor, info, locked }: { editor: Editor; info: FrameLayoutInfo; locked: boolean }) {
  const id = useId()
  return (
    <>
      <div className="inspector-row">
        <span id={`${id}-layout`}>Layout</span>
        <div className="btn-group frame-layouts" role="group" aria-labelledby={`${id}-layout`}>
          {FRAME_LAYOUTS.map(({ layout, label }) => (
            <button
              key={label}
              type="button"
              className="choice-btn"
              aria-pressed={info.layout === layout}
              disabled={locked}
              onClick={() => editor.chooseLayout(layout)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {(info.layout === 'masonry' || info.layout === 'grid') && (
        <div className="inspector-row">
          <span id={`${id}-columns`}>Columns</span>
          <div className="btn-group" role="group" aria-labelledby={`${id}-columns`}>
            <button type="button" className="choice-btn" aria-label="Fewer columns" disabled={locked || !info.canFewer} onClick={() => editor.changeColumns(-1)}>
              −
            </button>
            <span className="inspector-value" role="status" aria-label="Columns">
              {info.columns}
            </span>
            <button type="button" className="choice-btn" aria-label="More columns" disabled={locked || !info.canMore} onClick={() => editor.changeColumns(1)}>
              +
            </button>
          </div>
        </div>
      )}
      {info.layout === 'rows' && (
        <div className="inspector-row">
          <span id={`${id}-row-size`}>Row height</span>
          <div className="btn-group" role="group" aria-labelledby={`${id}-row-size`}>
            {ROW_SIZES.map(({ size, label }) => (
              <button
                key={size}
                type="button"
                className="choice-btn"
                aria-pressed={info.rowSize === size}
                disabled={locked}
                onClick={() => editor.chooseRowSize(size)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
    </>
  )
}

/** Selected visual wire between two frames. */
function WirePanel({ editor, wire, dragHandle, dockAction, onHeaderDragStart }: { editor: Editor; wire: NonNullable<SelectionInfo['wire']> } & PanelChrome) {
  const arrowId = useId()
  return (
    <aside
      className="floating inspector"
      data-side-panel="inspector"
      aria-label="Selection"
      onMouseDown={(e) => {
        if (!(e.target as HTMLElement).closest('input, label, select, textarea')) e.preventDefault()
      }}
    >
      <InspectorHead title="Wire" dragHandle={dragHandle} dockAction={dockAction} onHeaderDragStart={onHeaderDragStart} />
      <div className="inspector-row">
        <span>From</span>
        <span className="inspector-value wire-endpoint" title={wire.fromFrameName}>{wire.fromFrameName}</span>
      </div>
      <div className="inspector-row">
        <span>To</span>
        <span className="inspector-value wire-endpoint" title={wire.toFrameName}>{wire.toFrameName}</span>
      </div>
      <div className="inspector-row">
        <span id={arrowId}>Arrowhead</span>
        <button
          type="button"
          className="choice-btn paper-btn"
          aria-labelledby={arrowId}
          aria-pressed={wire.arrow}
          onClick={() => editor.setWireArrow(wire.id, !wire.arrow)}
        >
          {wire.arrow ? 'On' : 'Off'}
        </button>
      </div>
      <button type="button" className="secondary-btn inspector-btn" onClick={() => editor.flipWire(wire.id)}>
        Flip direction
      </button>
      <button
        type="button"
        className="danger-btn"
        aria-keyshortcuts="Delete Backspace"
        onClick={() => editor.deleteWire(wire.id)}
      >
        <TrashIcon />
        <span>Delete wire</span>
      </button>
    </aside>
  )
}

/** Crop, Fit and Fill for a single image. Disabled while it is locked, and Fit/Fill when they would change nothing. */
function ImageTools({ editor, selection }: { editor: Editor; selection: SelectionInfo }) {
  const image = selection.image
  return (
    <div className="image-tools" role="group" aria-label="Image tools">
      <button
        type="button"
        className="secondary-btn inspector-btn"
        aria-label="Crop image"
        title="Crop: choose the part of the image to show (double-click the image)"
        disabled={selection.locked}
        onClick={() => editor.startCrop()}
      >
        Crop
      </button>
      <button
        type="button"
        className="secondary-btn inspector-btn"
        aria-label="Fit image"
        title="Fit: show the whole image inside its current box"
        disabled={!image?.canFit}
        onClick={() => editor.fitImage()}
      >
        Fit
      </button>
      <button
        type="button"
        className="secondary-btn inspector-btn"
        aria-label="Fill image"
        title="Fill: cover the current box with the image, cropping what does not fit"
        disabled={!image?.canFill}
        onClick={() => editor.fillImage()}
      >
        Fill
      </button>
    </div>
  )
}

/** Swaps the picture inside the selected image, keeping its place, size, frame and stacking. */
function ReplaceButton({ selection, onReplace }: { selection: SelectionInfo; onReplace: () => void }) {
  return (
    <button
      type="button"
      className="secondary-btn inspector-btn"
      title="Replace the picture, keeping its place and size on the board"
      disabled={selection.locked}
      onClick={onReplace}
    >
      Replace image
    </button>
  )
}

/** Opens and closes the image's details panel (Slice 11): its source, colours, descriptions and similar pictures. */
function DetailsButton({ open, onDetails }: { open: boolean; onDetails: () => void }) {
  return (
    <button type="button" className="secondary-btn inspector-btn details-btn" aria-expanded={open} onClick={onDetails}>
      Image details
    </button>
  )
}

/** While cropping, the inspector shows only how to finish the crop. */
function CropPanel({ editor, dragHandle, dockAction, onHeaderDragStart }: { editor: Editor } & PanelChrome) {
  return (
    <aside className="floating inspector" data-side-panel="inspector" aria-label="Selection">
      <InspectorHead title="Crop image" dragHandle={dragHandle} dockAction={dockAction} onHeaderDragStart={onHeaderDragStart} />
      <p className="inspector-note crop-help" data-testid="crop-help">
        Drag the handles or the box. Enter applies, Esc cancels.
      </p>
      <div className="crop-actions">
        <button type="button" className="secondary-btn inspector-btn" onClick={() => editor.cancelCrop()}>
          Cancel
        </button>
        <button type="button" className="primary-btn inspector-btn" onClick={() => editor.applyCrop()}>
          Done
        </button>
      </div>
    </aside>
  )
}

const MARKS: ReadonlyArray<{ mark: Mark; label: string; shortcut?: string; keys?: string; icon: () => ReactElement }> = [
  { mark: 'bold', label: 'Bold', shortcut: 'Ctrl+B', keys: 'Control+B Meta+B', icon: BoldIcon },
  { mark: 'italic', label: 'Italic', shortcut: 'Ctrl+I', keys: 'Control+I Meta+I', icon: ItalicIcon },
  { mark: 'underline', label: 'Underline', shortcut: 'Ctrl+U', keys: 'Control+U Meta+U', icon: UnderlineIcon },
  { mark: 'strike', label: 'Strikethrough', icon: StrikeIcon },
]
const ALIGNS: ReadonlyArray<{ align: TextAlign; label: string; icon: () => ReactElement }> = [
  { align: 'left', label: 'Align left', icon: AlignLeftIcon },
  { align: 'center', label: 'Align centre', icon: AlignCenterIcon },
  { align: 'right', label: 'Align right', icon: AlignRightIcon },
]
/** `name`: the accessible name, which starts with the visible text. */
const HEADINGS: ReadonlyArray<{ level: 0 | 1 | 2 | 3; text: string; label: string; name: string }> = [
  { level: 0, text: 'Body', label: 'Body', name: 'Body' },
  { level: 1, text: 'H1', label: 'Heading 1', name: 'H1 (Heading 1)' },
  { level: 2, text: 'H2', label: 'Heading 2', name: 'H2 (Heading 2)' },
  { level: 3, text: 'H3', label: 'Heading 3', name: 'H3 (Heading 3)' },
]
const LISTS: ReadonlyArray<{ kind: BlockKind; label: string; icon: () => ReactElement }> = [
  { kind: 'bulletList', label: 'Bulleted list', icon: BulletListIcon },
  { kind: 'orderedList', label: 'Numbered list', icon: NumberedListIcon },
  { kind: 'taskList', label: 'Checklist', icon: ChecklistIcon },
]
const BLOCKS: ReadonlyArray<{ kind: BlockKind; label: string; icon: () => ReactElement }> = [
  { kind: 'blockquote', label: 'Quote', icon: QuoteIcon },
  { kind: 'codeBlock', label: 'Code block', icon: CodeBlockIcon },
]
const pressedOf = (s: MarkState): boolean | 'mixed' => (s === 'mixed' ? 'mixed' : s === 'on')
const CODE_PLAIN = 'Code blocks are plain text'

/**
 * Formatting for the one selected text. Every control is a button, and the panel's buttons
 * never take focus (see Overlays), so clicking one while the text is being edited keeps the
 * edit, its caret and its selected range, and typing carries on in the text. Only the size
 * field takes focus, as before.
 */
function TextPanel({ editor, selection, text, blocks, locked, wordsLocked, frames }: { editor: Editor; selection: SelectionInfo; text: TextFormatInfo; blocks: TextBlockInfo; locked: boolean; wordsLocked: boolean; frames: readonly FrameDestination[] }) {
  const id = useId()
  // Every line concerned is a code block: it holds plain text in Mono, so the marks and fonts do not apply there.
  const inCode = blocks.blocks.codeBlock === 'on'
  const colourName = TEXT_PALETTE.find((p) => p.color === text.color)?.name ?? text.color
  return (
    <>
      <FontLibrary editor={editor} id={`${id}-font`} current={inCode ? 'mono' : text.font} disabled={wordsLocked || inCode} />
      <div className="choice-row" role="group" aria-labelledby={`${id}-font`}>
        {FONT_IDS.map((f) => (
          <button
            key={f}
            type="button"
            style={{ fontFamily: FONT_STACKS[f] }}
            aria-label={FONT_LABELS[f]}
            aria-pressed={!inCode && text.font === f}
            data-tip={inCode ? `${FONT_LABELS[f]}: code blocks are always Mono` : FONT_LABELS[f]}
            data-tip-side="bottom"
            className={inCode ? 'choice-btn font-btn tip-always' : 'choice-btn font-btn'}
            aria-description={inCode ? 'Code blocks are always Mono' : undefined}
            disabled={wordsLocked || inCode}
            onClick={() => editor.setTextFont(f)}
          >
            Aa
          </button>
        ))}
      </div>

      {selection.fontSize !== null && (
        <div className="inspector-row">
          <label htmlFor={`${id}-size`}>Font size</label>
          <FontSizeField editor={editor} id={`${id}-size`} size={selection.fontSize} disabled={selection.locked} />
        </div>
      )}

      <div className="inspector-row">
        <span id={`${id}-heading`}>Heading</span>
        <div className="btn-group" role="group" aria-labelledby={`${id}-heading`}>
          {HEADINGS.map((h) => (
            <button
              key={h.level}
              type="button"
              className="choice-btn heading-btn"
              aria-label={h.name}
              aria-pressed={text.heading === h.level}
              data-tip={text.editing ? `${h.label}: the selected lines` : `${h.label}: every line`}
              data-tip-side="bottom"
              disabled={wordsLocked}
              onClick={() => editor.setHeading(h.level)}
            >
              {h.text}
            </button>
          ))}
        </div>
      </div>

      <div className="inspector-row">
        <span id={`${id}-style`}>Style</span>
        <div className="btn-group" role="group" aria-labelledby={`${id}-style`}>
          {MARKS.map(({ mark, label, shortcut, keys, icon: Icon }) => {
            // In heading lines bold is the heading's own: shown as on, and not changeable there.
            const fixed = mark === 'bold' && text.boldFromHeading && !inCode
            return (
              <IconButton
                key={mark}
                label={label}
                shortcut={shortcut}
                keys={keys}
                pressed={fixed ? true : !inCode && pressedOf(text.marks[mark])}
                disabled={wordsLocked || fixed || inCode}
                // One tip that explains why it is greyed out (shown although the button is disabled).
                tip={inCode ? `${label}: code blocks are plain text` : fixed ? 'Bold: headings are always bold' : undefined}
                className={fixed || inCode ? 'tip-always' : undefined}
                aria-description={inCode ? CODE_PLAIN : fixed ? 'Headings are always bold' : undefined}
                onClick={() => editor.toggleMark(mark)}
              >
                <Icon />
              </IconButton>
            )
          })}
          <IconButton
            label="Inline code"
            pressed={!inCode && pressedOf(blocks.code)}
            disabled={wordsLocked || inCode}
            tip={inCode ? 'Inline code: code blocks are plain text' : undefined}
            className={inCode ? 'tip-always' : undefined}
            aria-description={inCode ? CODE_PLAIN : undefined}
            onClick={() => editor.toggleCode()}
          >
            <InlineCodeIcon />
          </IconButton>
        </div>
      </div>

      {/* One row, the width of the panel: the panel shares its column with the layer list, which gets the height it does not use. */}
      <div className="block-row" role="group" aria-label="Blocks">
        {[...LISTS, ...BLOCKS].map(({ kind, label, icon: Icon }) => (
          <IconButton
            key={kind}
            label={label}
            pressed={pressedOf(blocks.blocks[kind])}
            tip={text.editing ? `${label}: the selected lines` : `${label}: every line`}
            tipSide="bottom"
            disabled={wordsLocked}
            onClick={() => editor.toggleTextBlock(kind)}
          >
            <Icon />
          </IconButton>
        ))}
        <IconButton
          label="Divider"
          // A divider goes in at the caret: a box that is not being edited has none.
          tip={text.editing ? undefined : 'Divider: double-click the text to place one'}
          tipSide="bottom"
          className={text.editing ? undefined : 'tip-always'}
          disabled={wordsLocked || !text.editing || blocks.blocks.codeBlock !== 'off'}
          onClick={() => editor.insertTextDivider()}
        >
          <DividerIcon />
        </IconButton>
      </div>

      {/* With the controls that act on words, above the whole-box ones, so that it is in view on a short window. */}
      {selection.textLinks && <LinkRow editor={editor} links={selection.textLinks.links} canLink={selection.textLinks.canLink} frames={frames} locked={locked} />}

      <div className="inspector-row">
        <span id={`${id}-align`}>Align</span>
        <div className="btn-group" role="group" aria-labelledby={`${id}-align`}>
          {ALIGNS.map(({ align, label, icon: Icon }) => (
            <IconButton key={align} label={label} pressed={text.align === align} disabled={locked} onClick={() => editor.setTextAlign(align)}>
              <Icon />
            </IconButton>
          ))}
        </div>
      </div>

      <div className="inspector-row">
        <span id={`${id}-colour`}>Colour</span>
        <span className="inspector-value">{colourName}</span>
      </div>
      <div className="swatch-row" role="group" aria-labelledby={`${id}-colour`}>
        {TEXT_PALETTE.map((p) => (
          <button
            key={p.color}
            type="button"
            className="swatch"
            style={{ background: p.color }}
            aria-label={p.name}
            aria-pressed={text.color === p.color}
            data-tip={p.name}
            data-tip-side="bottom"
            disabled={locked}
            onClick={() => editor.setTextColor(p.color)}
          />
        ))}
      </div>

      {/* Paper: the box sits on a padded sheet. Turning it on or off leaves the words where they are. */}
      <div className="inspector-row">
        <span id={`${id}-paper`}>Paper</span>
        <button
          type="button"
          className="choice-btn paper-btn"
          aria-labelledby={`${id}-paper`}
          aria-pressed={selection.textPaper === true}
          disabled={locked}
          onClick={() => editor.setTextPaper(selection.textPaper !== true)}
        >
          {selection.textPaper ? 'On' : 'Off'}
        </button>
      </div>

      {!selection.caption.attached && <TextBackground editor={editor} caption={selection.caption} />}

      {/* A fixed height comes from dragging the bottom handle; this takes the box back to growing with its words. */}
      {selection.textHeight === 'fixed' && (
        <button type="button" className="secondary-btn inspector-btn" disabled={locked} onClick={() => editor.setTextAutoHeight()}>
          Auto height
        </button>
      )}
    </>
  )
}

function TextBackground({ editor, caption }: { editor: Editor; caption: SelectionInfo['caption'] }) {
  const label = caption.attached ? 'Caption background' : 'Text background'
  const change = (color?: string) => {
    editor.setCaptionBackground(color)
    if (editor.getState().editingText) editor.focusEditedText()
  }
  return (
    <div
      className="caption-background"
      onKeyDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => {
        if (editor.getState().editingText) e.preventDefault()
      }}
    >
      <label>
        <input
          type="checkbox"
          checked={caption.background !== undefined}
          disabled={!caption.canStyle}
          onChange={(e) => change(e.currentTarget.checked ? '#ffffff' : undefined)}
        />
        {label}
      </label>
      {caption.background && (
        <input
          type="color"
          aria-label={`${label} color`}
          value={caption.background}
          disabled={!caption.canStyle}
          onChange={(e) => change(e.currentTarget.value)}
        />
      )}
    </div>
  )
}

function VideoTrim({ editor, video, duration, locked }: { editor: Editor; video: VideoSelectionInfo; duration: number; locked: boolean }) {
  const fields = useRef<HTMLDivElement>(null)
  const leaveWith = useHeldKeyGuard()
  const { id, trimStartSec: start, trimEndSec: end } = video

  // Settle before a canvas press changes the selection, including presses on controls that keep focus.
  useEffect(() => {
    const settle = (e: PointerEvent) => {
      const input = document.activeElement
      if (input instanceof HTMLInputElement && fields.current?.contains(input) && e.target !== input) input.blur()
    }
    document.addEventListener('pointerdown', settle, true)
    return () => document.removeEventListener('pointerdown', settle, true)
  }, [])

  const setPoint = (edge: 'start' | 'end', seconds: number) => {
    if (editor.getState().selection?.video?.id !== id) return
    editor.setVideoTrim({ start, end, [edge]: seconds })
  }

  const field = (edge: 'start' | 'end', label: string, seconds: number) => {
    const shown = Number(seconds.toFixed(3))
    return (
      <label>
        {label}
        <input
          key={seconds}
          type="number"
          className="number-input"
          data-testid={`video-trim-${edge}`}
          aria-label={`${label} (seconds)`}
          min={0}
          max={duration}
          step={0.05}
          defaultValue={shown}
          disabled={locked}
          {...{ [SETTLE_ON_LEAVE]: '' }}
          onBlur={(e) => {
            const next = e.currentTarget.valueAsNumber
            // Restore the previous value if the editor rejects this range. Accepted edits remount the field.
            e.currentTarget.value = String(shown)
            if (Number.isFinite(next) && next !== shown) setPoint(edge, next)
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || (e.key !== 'Enter' && e.key !== 'Escape')) return
            e.preventDefault()
            e.stopPropagation()
            leaveWith(e.key)
            if (e.key === 'Escape') e.currentTarget.value = String(shown)
            e.currentTarget.blur()
          }}
        />
        s
      </label>
    )
  }

  return (
    <div className="inspector-video-trim" role="group" aria-label="Trim video" ref={fields}>
      {field('start', 'In', start ?? 0)}
      {field('end', 'Out', end ?? duration)}
      <button type="button" className="text-btn" data-testid="video-trim-set-in" disabled={locked} onClick={() => setPoint('start', editor.videoPlayback(id).currentTime)}>
        Set in
      </button>
      <button type="button" className="text-btn" data-testid="video-trim-set-out" disabled={locked} onClick={() => setPoint('end', editor.videoPlayback(id).currentTime)}>
        Set out
      </button>
      {(start !== undefined || end !== undefined) && (
        <button type="button" className="text-btn inspector-video-clear" data-testid="video-trim-clear" disabled={locked} onClick={() => editor.setVideoTrim(null)}>
          Clear trim
        </button>
      )}
    </div>
  )
}

function VideoPanel({ editor, video: v, locked }: { editor: Editor; video: VideoSelectionInfo; locked: boolean }) {
  const { playing } = useVideoPlayback(editor, v.id)
  const size = v.sourceWidth && v.sourceHeight ? `${v.sourceWidth} × ${v.sourceHeight}` : ''
  const info = [size, formatDuration(v.durationSec)].filter(Boolean).join(' · ')
  return (
    <div className="inspector-video-panel">
      {info && <div className="inspector-video-info">{info}</div>}
      <div className="btn-group inspector-video-playback" role="group" aria-label="Playback">
        <button type="button" className="choice-btn" data-testid="inspector-video-play" onClick={() => editor.toggleVideoPlay(v.id)}>
          {playing ? <PauseIcon /> : <PlayIcon />}
          {playing ? 'Pause' : 'Play'}
        </button>
        <button type="button" className="choice-btn" data-testid="inspector-video-mute" aria-pressed={!v.muted} disabled={locked} onClick={() => editor.setVideoMuted(!v.muted)}>
          {v.muted ? <MutedIcon /> : <VolumeIcon />}
          Sound
        </button>
        <button type="button" className="choice-btn" data-testid="inspector-video-loop" aria-pressed={v.loop} disabled={locked} onClick={() => editor.setVideoLoop(!v.loop)}>
          <LoopIcon />
          Loop
        </button>
      </div>
      <button type="button" className="secondary-btn inspector-btn inspector-video-poster" data-testid="video-set-poster" disabled={locked} onClick={() => void editor.captureVideoPoster()}>
        <PosterIcon />
        Set poster from current frame
      </button>
      {v.durationSec !== undefined && v.durationSec > 0 && (
        <VideoTrim editor={editor} video={v} duration={v.durationSec} locked={locked} />
      )}
    </div>
  )
}

const POSITION_ALIGNS: ReadonlyArray<{ op: Align; label: string; short: string }> = [
  { op: 'left', label: 'Align left edges', short: 'Left' },
  { op: 'center-x', label: 'Align horizontal centers', short: 'Center X' },
  { op: 'right', label: 'Align right edges', short: 'Right' },
  { op: 'top', label: 'Align top edges', short: 'Top' },
  { op: 'center-y', label: 'Align vertical centers', short: 'Center Y' },
  { op: 'bottom', label: 'Align bottom edges', short: 'Bottom' },
]

function LayoutPanel({ editor, layout }: { editor: Editor; layout: NonNullable<SelectionInfo['layout']> }) {
  const label = useId()
  return (
    <>
      <div className="layout-group" role="group" aria-labelledby={label}>
        <span id={label}>Align</span>
        <div className="layout-buttons">
          {POSITION_ALIGNS.map(({ op, label, short }) => (
            <button type="button" key={op} className="secondary-btn" aria-label={label} title={label} onClick={() => editor.layoutSelection(op)}>
              {short}
            </button>
          ))}
        </div>
      </div>
      <div className="layout-group" role="group" aria-labelledby={label + '-distribute'}>
        <span id={label + '-distribute'}>Distribute</span>
        <div className="layout-buttons layout-distribute">
          <button type="button" className="secondary-btn" aria-label="Distribute horizontally" title="Equal gaps between three or more items" disabled={!layout.spaceX} onClick={() => editor.layoutSelection('space-x')}>
            Horizontal
          </button>
          <button type="button" className="secondary-btn" aria-label="Distribute vertically" title="Equal gaps between three or more items" disabled={!layout.spaceY} onClick={() => editor.layoutSelection('space-y')}>
            Vertical
          </button>
        </div>
      </div>
    </>
  )
}

export function Inspector({ editor, selection, cropping, onReplace, frames, annotate, canAsk, onDetails, detailsOpen = false, linkedFrom = null, dragHandle, dockAction, onHeaderDragStart }: {
  editor: Editor
  selection: SelectionInfo
  cropping: boolean
  /** Every frame of the board (the link picker lists them; a link's button shows its frame's name). */
  frames: readonly FrameDestination[]
  /** The parent owns the file input, which stays mounted while the file dialog is open. */
  onReplace: () => void
  annotate?: (mode: 'pin' | 'request' | 'area') => void
  canAsk?: boolean
  /** Only on a saved folder board with one image selected. */
  onDetails?: () => void
  detailsOpen?: boolean
  /** Slice 14 (X5): what links to the one selected card, on a saved folder board (see `useVaultLinks`). */
  linkedFrom?: ReactNode
  /** The grip that moves the panel (see `usePanelDrag`). */
  dragHandle?: ReactNode
  /** The button that docks or floats the sidebar. */
  dockAction?: ReactNode
  /** Drag anywhere on the inspector's title bar to float, dock or swap with Layers. */
  onHeaderDragStart?: (e: ReactMouseEvent<HTMLElement>) => void
}) {
  const sizeId = useId()
  const isFrame = selection.kind === 'frame'
  const panel = useRef<HTMLElement>(null)
  // The panel shares its column with the layer list, which keeps its header and two rows: when the
  // panel's controls are taller than the room left, it scrolls inside itself. Only then, because a
  // scrolling panel clips the hover tips that reach past its edges.
  useLayoutEffect(() => {
    const el = panel.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const fit = () => el.classList.toggle('is-scrolling', el.scrollHeight > el.clientHeight + 1)
    fit()
    const watch = new ResizeObserver(fit)
    watch.observe(el)
    for (const child of Array.from(el.children)) watch.observe(child)
    return () => watch.disconnect()
  })
  if (cropping) return <CropPanel editor={editor} dragHandle={dragHandle} dockAction={dockAction} onHeaderDragStart={onHeaderDragStart} />
  if (selection.kind === 'wire' && selection.wire) return <WirePanel editor={editor} wire={selection.wire} dragHandle={dragHandle} dockAction={dockAction} onHeaderDragStart={onHeaderDragStart} />
  return (
    <aside
      ref={panel}
      className="floating inspector"
      data-side-panel="inspector"
      aria-label="Selection"
      // A press on the panel itself (not on a field) must not take focus from a text being
      // edited either: the edit would go on, but typing would no longer reach it.
      onMouseDown={(e) => {
        if (!(e.target as HTMLElement).closest('input, label, select, textarea')) e.preventDefault()
      }}
    >
      <InspectorHead title={heading(selection)} dragHandle={dragHandle} dockAction={dockAction} onHeaderDragStart={onHeaderDragStart} />

      {annotate && (canAsk || (selection.kind === 'image' && !selection.locked)) && (
        <div className="annotation-actions">
          {selection.kind === 'image' && !selection.locked && <button type="button" className="secondary-btn" onClick={() => annotate('pin')}>Annotation</button>}
          {canAsk && <button type="button" className="secondary-btn" onClick={() => annotate('request')}>Ask agent</button>}
          {canAsk && selection.kind === 'image' && <button type="button" className="text-btn" onClick={() => annotate('area')}>Ask about an area</button>}
        </div>
      )}

      {isFrame && <FramePanel editor={editor} selection={selection} />}

      {selection.kind === 'video' && selection.video && (
        <VideoPanel key={selection.video.id} editor={editor} video={selection.video} locked={selection.locked} />
      )}
      {selection.kind === 'image' && selection.animatedImage && (
        <button
          type="button"
          className="secondary-btn inspector-btn"
          data-testid="inspector-gif-play"
          aria-pressed={selection.animatedImage.playing}
          onClick={() => editor.toggleVideoPlay(selection.animatedImage!.id)}
        >
          {selection.animatedImage.playing ? <PauseIcon /> : <PlayIcon />}
          <span>{selection.animatedImage.playing ? `Pause ${selection.animatedImage.label}` : `Play ${selection.animatedImage.label}`}</span>
        </button>
      )}
      {selection.kind === 'image' && <ImageTools editor={editor} selection={selection} />}
      {selection.kind === 'image' && <ReplaceButton selection={selection} onReplace={onReplace} />}
      {selection.kind === 'image' && onDetails && <DetailsButton open={detailsOpen} onDetails={onDetails} />}

      {selection.caption.edit && (
        <button type="button" className="secondary-btn inspector-btn" disabled={!selection.caption.canEdit} onClick={() => editor.editCaption()}>
          {selection.caption.edit === 'add' ? 'Add caption' : 'Edit caption'}
        </button>
      )}
      {selection.caption.attached && (
        <button type="button" className="secondary-btn inspector-btn" disabled={!selection.caption.canDetach} onClick={() => editor.detachCaption()}>
          Detach caption
        </button>
      )}
      {selection.caption.attached && <TextBackground editor={editor} caption={selection.caption} />}
      {selection.caption.canMake && (
        <button type="button" className="secondary-btn inspector-btn" onClick={() => editor.makeCaption()}>
          Make caption
        </button>
      )}

      {selection.kind === 'text' && selection.note && <NotePanel editor={editor} note={selection.note} />}
      {linkedFrom}

      {selection.kind === 'text' && selection.text && selection.textBlocks && (
        <TextPanel
          editor={editor}
          selection={selection}
          text={selection.text}
          blocks={selection.textBlocks}
          locked={selection.locked}
          // Rule 69: a missing note's words are read-only (and a copy's until its file is made).
          wordsLocked={selection.locked || selection.note?.missing === true || selection.note?.pending === true}
          frames={frames}
        />
      )}

      {selection.layout && <LayoutPanel editor={editor} layout={selection.layout} />}

      <div className="inspector-row">
        <span id={`${sizeId}-layer`}>Layer</span>
        <div className="btn-group" role="group" aria-labelledby={`${sizeId}-layer`}>
          <IconButton label="Bring to front" shortcut="Ctrl+]" keys="Control+] Meta+]" disabled={!selection.layer.front} onClick={() => editor.arrange('front')}>
            <ToFrontIcon />
          </IconButton>
          <IconButton label="Bring forward" shortcut="]" keys="]" disabled={!selection.layer.forward} onClick={() => editor.arrange('forward')}>
            <ForwardIcon />
          </IconButton>
          <IconButton label="Send backward" shortcut="[" keys="[" disabled={!selection.layer.backward} onClick={() => editor.arrange('backward')}>
            <BackwardIcon />
          </IconButton>
          <IconButton label="Send to back" shortcut="Ctrl+[" keys="Control+[ Meta+[" disabled={!selection.layer.back} onClick={() => editor.arrange('back')}>
            <ToBackIcon />
          </IconButton>
        </div>
      </div>

      <button
        type="button"
        className="secondary-btn inspector-btn"
        aria-keyshortcuts="Control+D Meta+D"
        title="Duplicate the selection (Ctrl+D)"
        disabled={selection.locked}
        onClick={() => editor.duplicateSelection()}
      >
        Duplicate
      </button>

      <button
        type="button"
        className="secondary-btn inspector-btn"
        aria-keyshortcuts="Control+Shift+L Meta+Shift+L"
        title={selection.locked ? 'Unlock, so that it can be moved and changed again (Ctrl+Shift+L)' : 'Lock against moving and changing by accident (Ctrl+Shift+L)'}
        onClick={() => editor.setSelectionLocked(!selection.locked)}
      >
        {selection.locked ? <UnlockIcon /> : <LockIcon />}
        <span>{selection.locked ? 'Unlock' : 'Lock'}</span>
      </button>
      {selection.locked && (
        <p className="inspector-note" data-testid="locked-note">
          Locked: it cannot be moved or changed. Unlock it here or with its padlock in the layer list.
        </p>
      )}

      <button
        type="button"
        className="danger-btn"
        aria-keyshortcuts="Delete Backspace"
        disabled={selection.locked}
        onClick={() => editor.deleteSelection()}
      >
        <TrashIcon />
        <span>{isFrame ? 'Delete frame' : 'Delete'}</span>
      </button>
      {isFrame && !selection.locked && <p className="inspector-note">Deleting a frame keeps its contents on the board.</p>}
    </aside>
  )
}
