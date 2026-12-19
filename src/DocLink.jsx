import { useEffect, useState, useSyncExternalStore } from 'react'
import { rpc } from './supabase.js'
import {
  driveUrl, findFileId, googleConfigured, googleConnected, googleSignIn,
  listAllFiles, preloadGoogle,
} from './googleDrive.js'

/**
 * A pointer to a source document. Every document button in the Hub is this component
 * (33 places), so the document switch lives here and nowhere else.
 *
 * WHERE DOCUMENTS ARE (10 Dec 2026). The database stores each document's OneDrive path,
 * relative to the Financial folder. Copies are in Google Drive (wwilkes.enter) under
 * "Financial Source Documents", organised by business; `document_locations` pairs the two
 * paths and, once known, the Google file ID. The switch in the top bar has three positions:
 *
 *   OneDrive        copy the OneDrive path (paste into File Explorer)
 *   Google · PC     copy the path of the Google Drive copy on this PC
 *   Google · web    open the document in a new tab at drive.google.com
 *
 * Each falls back one step when it has to, and says so on the button: no Google copy yet →
 * OneDrive path (OD); no file ID yet → the Google path on the PC (PC). A web page cannot
 * open a local file — `file://` from https is blocked by every browser — which is why the
 * two path positions copy rather than open.
 */

/** Matches WINROOT in hub-live.html. Both must change together if the folder moves. */
export const WINROOT = 'C:\\Users\\billy\\OneDrive\\Documents\\! Claude\\Financial\\'
/** The mirrored Google Drive folder for wwilkes.enter on William's PC. */
export const GROOT = 'C:\\Users\\billy\\My Drive\\Financial Source Documents\\'

const toWin = p => String(p).replace(/\//g, '\\')
export const winPath = p => WINROOT + toWin(p)

// ---------------------------------------------------------------- shared state
const KEY = 'hub.docSource'
const MODES = ['onedrive', 'glocal', 'gcloud']
let source = 'onedrive'
try {
  const v = localStorage.getItem(KEY)
  source = v === 'gdrive' ? 'glocal' : MODES.includes(v) ? v : 'onedrive'
} catch { /* storage unavailable */ }

let map = null            // Map onedrive_path -> { g: gdrive_path, id: gdrive_file_id }
let mapErr = ''
let loading = null
let gstate = { connected: googleConnected(), busy: '', msg: '', err: '' }
const listeners = new Set()
let snap
const emit = () => { snap = { source, map, mapErr, g: gstate }; listeners.forEach(f => f()) }
emit()
const setG = patch => { gstate = { ...gstate, ...patch }; emit() }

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
  source = MODES.includes(v) ? v : 'onedrive'
  try { localStorage.setItem(KEY, source) } catch { /* ignore */ }
  if (source !== 'onedrive') loadMap()
  if (source === 'gcloud') preloadGoogle().catch(() => {})
  emit()
}

export function useDocSource() {
  const s = useSyncExternalStore(
    f => { listeners.add(f); return () => listeners.delete(f) },
    () => snap)
  useEffect(() => {
    if (s.source !== 'onedrive' && !s.map) loadMap()
    if (s.source === 'gcloud') preloadGoogle().catch(() => {})
  }, [s.source, s.map])
  return s
}

/** Where a document is under the current switch. */
export function resolveDoc(path, s = snap) {
  const hit = s.map?.get(path)
  if (s.source === 'onedrive' || !hit) {
    return { win: winPath(path), where: 'onedrive', fallback: s.source !== 'onedrive', hit }
  }
  const win = GROOT + toWin(hit.g)
  if (s.source === 'gcloud') {
    return hit.id
      ? { win, url: driveUrl(hit.id), where: 'gcloud', fallback: false, hit }
      : { win, where: 'glocal', fallback: true, hit }
  }
  return { win, where: 'glocal', fallback: false, hit }
}

// ---------------------------------------------------------------- Google actions
async function connect() {
  setG({ busy: 'Connecting…', err: '', msg: '' })
  try { await googleSignIn(); setG({ connected: true, busy: '' }) }
  catch (e) { setG({ connected: googleConnected(), busy: '', err: e.message }) }
}

/** Ask Google for every file's ID under "Financial Source Documents" and store them. */
async function linkIds() {
  setG({ busy: 'Listing Google Drive…', err: '', msg: '' })
  try {
    const files = await listAllFiles()
    const pairs = [...files.entries()]
    const n = await rpc('web_set_gdrive_ids', { p_pairs: pairs, p_replace: false })
    await loadMap(true)
    const missing = [...(map?.values() || [])].filter(v => !v.id).length
    setG({ busy: '', msg: `${Number(n).toLocaleString()} newly linked` +
      (missing ? ` · ${missing} not in Google yet (still uploading?)` : '') })
  } catch (e) {
    setG({ busy: '', connected: googleConnected(), err: e.message })
  }
}

/** The top-bar switch. */
export function DocSourceToggle() {
  const s = useDocSource()
  const total = s.map ? s.map.size : null
  const withId = s.map ? [...s.map.values()].filter(v => v.id).length : null
  const btn = (mode, label, cls = '') => (
    <button className={s.source === mode ? 'on ' + cls : ''} onClick={() => setDocSource(mode)}>{label}</button>
  )
  return (
    <span className="docsrc" title={
      'Which copy a document button gives you.\n' +
      'OneDrive / Google · PC: copies the path to paste into File Explorer.\n' +
      'Google · web: opens the document in a new tab.\n' +
      'A document not available that way falls back one step (marked OD or PC).'}>
      <span className="docsrc-lbl">Documents</span>
      <span className="seg">
        {btn('onedrive', 'OneDrive')}
        {btn('glocal', 'Google · PC', 'g')}
        {btn('gcloud', 'Google · web', 'g')}
      </span>
      {s.source !== 'onedrive' && (
        s.mapErr ? <span className="pill bad" title={s.mapErr}>map unavailable</span>
        : total == null ? <span className="docsrc-n">loading…</span>
        : s.source === 'glocal' ? <span className="docsrc-n">{total.toLocaleString()} in Google</span>
        : <span className="docsrc-n">{withId.toLocaleString()} of {total.toLocaleString()} linked</span>
      )}
      {s.source === 'gcloud' && (
        !googleConfigured() ? <span className="pill bad" title="Set GOOGLE_CLIENT_ID in src/googleDrive.js">Google not set up</span>
        : s.g.busy ? <span className="docsrc-n">{s.g.busy}</span>
        : !s.g.connected || !googleConnected()
          ? <button className="docsrc-act" onClick={connect}
              title="Sign in to Google as wwilkes.enter — permission to see file names only">Connect Google</button>
          : (withId != null && withId < total)
            ? <button className="docsrc-act" onClick={linkIds}
                title="Ask Google Drive for the ID of every copied document, so it can open in a tab">Link documents</button>
            : null
      )}
      {s.source === 'gcloud' && s.g.err && <span className="pill bad" title={s.g.err}>{s.g.err.slice(0, 40)}</span>}
      {s.source === 'gcloud' && s.g.msg && !s.g.err && <span className="docsrc-n">{s.g.msg}</span>}
    </span>
  )
}

// ---------------------------------------------------------------- document types
/**
 * What each document is, as a tag (18 Dec 2026). `receipts.doc_type` and
 * `document_attachments.role` share one vocabulary here, so an invoice reads
 * "Invoice" and the email kept with it reads "Email" wherever they appear.
 */
const DOC_TYPES = {
  invoice: 'Invoice',
  receipt: 'Receipt',
  email: 'Email',
  statement: 'Statement',
  stmt: 'Statement',
  transfer_confirmation: 'Transfer confirmation',
  remittance: 'Remittance',
  other: 'Document',
  document: 'Document',
}
export const docTypeLabel = k =>
  DOC_TYPES[k] || (k ? String(k).replace(/_/g, ' ').replace(/^./, c => c.toUpperCase()) : 'Document')

// ---------------------------------------------------------------- the button
export default function DocLink({ path, label = 'doc', title }) {
  const s = useDocSource()
  const [state, setState] = useState('')     // '' | 'copied' | 'opening' | message
  if (!path) return null

  const r = resolveDoc(path, s)
  const mark = r.fallback ? (r.where === 'onedrive' ? 'OD' : 'PC') : ''
  const tip = (title ? title + '\n' : '') +
    (r.url ? 'Opens in a new tab (Google Drive).\n' + r.win : r.win) +
    (mark === 'OD' ? '\n\nNot in Google Drive yet — this is the OneDrive path.' : '') +
    (mark === 'PC' && s.source === 'gcloud' ? '\n\nNot linked to Google yet — this is the Google Drive path on the PC.' : '') +
    (r.url ? '' : '\n\nClick to copy the path; paste it into File Explorer.')

  async function copy(e) {
    try {
      await navigator.clipboard.writeText(r.win)
      setState('copied')
      setTimeout(() => setState(''), 1600)
    } catch {
      // Blocked in some contexts. Select the text instead so it can still be taken.
      const rg = document.createRange()
      rg.selectNodeContents(e.currentTarget.parentNode.querySelector('.pathtxt'))
      const sel = window.getSelection()
      sel.removeAllRanges(); sel.addRange(rg)
    }
  }

  async function click(e) {
    e.stopPropagation()
    if (r.url) { window.open(r.url, '_blank', 'noopener'); return }

    // Google · web, copied but no ID yet: look it up now if signed in, then open.
    if (s.source === 'gcloud' && r.hit && googleConnected()) {
      const w = window.open('about:blank', '_blank')   // open now, inside the click, or it is blocked
      setState('opening')
      try {
        const id = await findFileId(r.hit.g)
        if (!id) throw new Error('not in Google Drive yet')
        await rpc('web_set_gdrive_ids', { p_pairs: [[r.hit.g, id]], p_replace: false })
        r.hit.id = id; emit()
        if (w) { w.opener = null; w.location.href = driveUrl(id) } else window.open(driveUrl(id), '_blank', 'noopener')
        setState('')
        return
      } catch (err) {
        if (w) w.close()
        setState('')
        // fall through to copying the PC path
      }
    }
    copy(e)
  }

  const cls = 'doclink' + (r.where === 'onedrive' ? '' : r.where === 'gcloud' ? ' g web' : ' g') + (r.fallback ? ' fb' : '')
  return (
    <span className={cls}>
      <button onClick={click} title={tip}>
        {state === 'copied' ? '✓ copied' : state === 'opening' ? '…'
          : label === 'copy path' && r.url ? 'open' : label}
        {mark && !state ? <sup> {mark}</sup> : null}
        {r.url && !state ? <span className="ext"> ↗</span> : null}
      </button>
      <span className="pathtxt" hidden>{r.win}</span>
    </span>
  )
}
