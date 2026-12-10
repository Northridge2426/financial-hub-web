import { useEffect, useState, useSyncExternalStore } from 'react'
import { rpc } from './supabase.js'

/**
 * A pointer to a source document. Every document button in the Hub is this component
 * (33 places), so the OneDrive / Google Drive switch lives here and nowhere else.
 *
 * WHERE DOCUMENTS ARE (10 Dec 2026). The database stores each document's OneDrive
 * path, relative to the Financial folder (receipts.storage_path, statements.file_path,
 * processor_reports.storage_path, proposed_entries.storage_path). Copies are being
 * made in Google Drive (wwilkes.enter), organised by business; `document_locations`
 * pairs each OneDrive path with its Google Drive path, relative to the
 * "Financial Source Documents" folder. The switch in the top bar picks which path the
 * buttons give you. A document not copied yet (newly filed, or still in _Inbox /
 * _Unmatched) falls back to its OneDrive path and says so.
 *
 * A web page cannot open a local file (`file://` from https is blocked by every
 * browser), so the button copies the Windows path to paste into File Explorer.
 * Opening in a browser tab from Google Drive is the next stage (gdrive_file_id).
 */

/** Matches WINROOT in hub-live.html. Both must change together if the folder moves. */
export const WINROOT = 'C:\\Users\\billy\\OneDrive\\Documents\\! Claude\\Financial\\'
/** The mirrored Google Drive folder for wwilkes.enter on William's PC. */
export const GROOT = 'C:\\Users\\billy\\My Drive\\Financial Source Documents\\'

const toWin = p => String(p).replace(/\//g, '\\')
export const winPath = p => WINROOT + toWin(p)

// ---------------------------------------------------------------- the switch
const KEY = 'hub.docSource'
let source = 'onedrive'
try { if (localStorage.getItem(KEY) === 'gdrive') source = 'gdrive' } catch { /* storage unavailable */ }

let map = null            // Map onedrive_path -> { g: gdrive_path, id: gdrive_file_id }
let mapErr = ''
let loading = null
const listeners = new Set()
const emit = () => { snap = { source, map, mapErr }; listeners.forEach(f => f()) }
let snap = { source, map, mapErr }

function loadMap(force = false) {
  if (loading && !force) return loading
  loading = rpc('web_document_locations')
    .then(rows => {
      map = new Map((rows || []).map(([o, g, id]) => [o, { g, id }]))
      mapErr = ''
      emit()
    })
    .catch(e => { mapErr = e.message; loading = null; emit() })
  return loading
}

export function setDocSource(v) {
  source = v === 'gdrive' ? 'gdrive' : 'onedrive'
  try { localStorage.setItem(KEY, source) } catch { /* ignore */ }
  if (source === 'gdrive') loadMap()
  emit()
}

export function useDocSource() {
  const s = useSyncExternalStore(
    f => { listeners.add(f); return () => listeners.delete(f) },
    () => snap)
  useEffect(() => { if (s.source === 'gdrive' && !s.map) loadMap() }, [s.source, s.map])
  return s
}

/** Where a document is under the current switch: { win, where, fallback }. */
export function resolveDoc(path, s = snap) {
  if (s.source === 'gdrive') {
    const hit = s.map?.get(path)
    if (hit) return { win: GROOT + toWin(hit.g), where: 'gdrive', fallback: false }
    return { win: winPath(path), where: 'onedrive', fallback: true }
  }
  return { win: winPath(path), where: 'onedrive', fallback: false }
}

/** The top-bar switch. */
export function DocSourceToggle() {
  const s = useDocSource()
  const n = s.map ? s.map.size : null
  return (
    <span className="docsrc" title={
      'Which copy of a source document the document buttons give you.\n' +
      'Google Drive: documents not copied yet fall back to OneDrive (marked OD).'}>
      <span className="docsrc-lbl">Documents</span>
      <button className={s.source === 'onedrive' ? 'on' : ''} onClick={() => setDocSource('onedrive')}>OneDrive</button>
      <button className={s.source === 'gdrive' ? 'on g' : ''} onClick={() => setDocSource('gdrive')}>Google Drive</button>
      {s.source === 'gdrive' && (
        s.mapErr ? <span className="pill bad" title={s.mapErr}>map unavailable</span>
        : n == null ? <span className="docsrc-n">loading…</span>
        : <span className="docsrc-n">{n.toLocaleString()} copied</span>
      )}
    </span>
  )
}

// ---------------------------------------------------------------- the button
export default function DocLink({ path, label = 'doc', title }) {
  const s = useDocSource()
  const [copied, setCopied] = useState(false)
  if (!path) return null

  const { win, where, fallback } = resolveDoc(path, s)
  const tip = (title ? title + '\n' : '') + win +
    (fallback ? '\n\nNot in Google Drive yet — this is the OneDrive path.' : '') +
    '\n\nClick to copy the path; paste it into File Explorer.'

  async function copy(e) {
    e.stopPropagation()
    try {
      await navigator.clipboard.writeText(win)
      setCopied(true)
      setTimeout(() => setCopied(false), 1600)
    } catch {
      // Blocked in some contexts. Select the text instead so it can still be taken.
      const r = document.createRange()
      r.selectNodeContents(e.currentTarget.parentNode.querySelector('.pathtxt'))
      const sel = window.getSelection()
      sel.removeAllRanges(); sel.addRange(r)
    }
  }

  return (
    <span className={'doclink' + (where === 'gdrive' ? ' g' : '') + (fallback ? ' fb' : '')}>
      <button onClick={copy} title={tip}>
        {copied ? '✓ copied' : label}{fallback && !copied ? <sup> OD</sup> : null}
      </button>
      <span className="pathtxt" hidden>{win}</span>
    </span>
  )
}
