/**
 * Google Drive, for opening source documents in a browser tab (10 Dec 2026).
 *
 * The documents live in wwilkes.enter's Google Drive under "Financial Source Documents"
 * (copied from OneDrive; `document_locations` pairs the two paths). Google opens a file
 * by its ID, not its path, so the Hub needs each file's ID. It gets them by asking the
 * Drive API, signed in as wwilkes.enter with ONE permission: read file names and folders
 * (drive.metadata.readonly). It cannot read, change or delete the contents of any file.
 * The document itself then opens at drive.google.com in the browser's own Google session.
 *
 * The access token lives in this tab's sessionStorage and is gone when the browser closes,
 * so the Hub can never quietly reach Google on a later day. There is no client secret:
 * the client ID below is public by design and only works from the Hub's own address.
 */

/** OAuth client ID from Google Cloud console (Web application). Public — not a secret. */
export const GOOGLE_CLIENT_ID = '501489329925-n8cl7pi7ggondk1c2qb3avpmb00bb0eg.apps.googleusercontent.com'

export const GOOGLE_ACCOUNT = 'wwilkes.enter@gmail.com'
const SCOPE = 'https://www.googleapis.com/auth/drive.metadata.readonly'
const ROOT_NAME = 'Financial Source Documents'
const TOKEN_KEY = 'hub.gdriveToken'
const FOLDER = 'application/vnd.google-apps.folder'

export const googleConfigured = () => !!GOOGLE_CLIENT_ID

export const driveUrl = id =>
  `https://drive.google.com/file/d/${id}/view?authuser=${encodeURIComponent(GOOGLE_ACCOUNT)}`

// ---------------------------------------------------------------- sign-in
let gis = null
/** Load Google's sign-in library ahead of the click, so the popup is not blocked. */
export function preloadGoogle() {
  if (window.google?.accounts?.oauth2) return Promise.resolve()
  if (!gis) {
    gis = new Promise((resolve, reject) => {
      const s = document.createElement('script')
      s.src = 'https://accounts.google.com/gsi/client'
      s.async = true
      s.onload = resolve
      s.onerror = () => { gis = null; reject(new Error('Could not load Google sign-in')) }
      document.head.appendChild(s)
    })
  }
  return gis
}

let token = null
let tokenExp = 0
try {
  const t = JSON.parse(sessionStorage.getItem(TOKEN_KEY) || 'null')
  if (t && t.exp > Date.now() + 60_000) { token = t.token; tokenExp = t.exp }
} catch { /* storage unavailable */ }

export const googleConnected = () => !!token && tokenExp > Date.now() + 60_000

export function googleSignOut() {
  token = null; tokenExp = 0
  try { sessionStorage.removeItem(TOKEN_KEY) } catch { /* ignore */ }
}

/** Must be called from a click. Opens Google's own sign-in/consent popup. */
export function googleSignIn() {
  if (!GOOGLE_CLIENT_ID) return Promise.reject(new Error('Google client ID not set yet'))
  if (!window.google?.accounts?.oauth2) {
    preloadGoogle()
    return Promise.reject(new Error('Google sign-in is still loading — click again'))
  }
  return new Promise((resolve, reject) => {
    const client = window.google.accounts.oauth2.initTokenClient({
      client_id: GOOGLE_CLIENT_ID,
      scope: SCOPE,
      login_hint: GOOGLE_ACCOUNT,
      callback: r => {
        if (r.error) return reject(new Error(r.error_description || r.error))
        if (!window.google.accounts.oauth2.hasGrantedAllScopes(r, SCOPE)) {
          return reject(new Error('Google Drive permission was not granted'))
        }
        token = r.access_token
        tokenExp = Date.now() + (Number(r.expires_in) || 3600) * 1000
        try { sessionStorage.setItem(TOKEN_KEY, JSON.stringify({ token, exp: tokenExp })) } catch { /* ignore */ }
        resolve()
      },
      error_callback: e => reject(new Error(e?.type === 'popup_closed' ? 'Google sign-in was closed' : (e?.message || 'Google sign-in failed'))),
    })
    client.requestAccessToken({ prompt: '' })
  })
}

// ---------------------------------------------------------------- Drive API (metadata only)
async function api(path, params = {}) {
  if (!googleConnected()) throw new Error('Not connected to Google Drive')
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v != null && v !== ''))
  const res = await fetch(`https://www.googleapis.com/drive/v3/${path}?${qs}`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  if (res.status === 401) { googleSignOut(); throw new Error('Google sign-in expired — connect again') }
  if (!res.ok) throw new Error(`Google Drive ${res.status}: ${(await res.text()).slice(0, 160)}`)
  return res.json()
}

let rootId = null
async function root() {
  if (rootId) return rootId
  const myDrive = (await api('files/root', { fields: 'id' })).id
  const r = await api('files', {
    q: `name = '${ROOT_NAME}' and mimeType = '${FOLDER}' and '${myDrive}' in parents and trashed = false`,
    fields: 'files(id)', pageSize: 10,
  })
  if (!r.files?.length) throw new Error(`No "${ROOT_NAME}" folder in this Google Drive`)
  rootId = r.files[0].id
  return rootId
}

/**
 * Every file under "Financial Source Documents", as Map(relative path -> file id).
 * One listing of the whole Drive (a few pages), then the tree is rebuilt locally —
 * far fewer calls than walking ~150 folders one by one.
 */
export async function listAllFiles() {
  const top = await root()
  const items = []
  let pageToken
  do {
    const r = await api('files', {
      q: 'trashed = false',
      fields: 'nextPageToken, files(id, name, mimeType, parents)',
      pageSize: 1000, pageToken, spaces: 'drive',
    })
    items.push(...(r.files || []))
    pageToken = r.nextPageToken
  } while (pageToken)

  const kids = new Map()
  for (const f of items) for (const p of f.parents || []) {
    if (!kids.has(p)) kids.set(p, [])
    kids.get(p).push(f)
  }
  const out = new Map()
  const walk = (id, prefix) => {
    for (const f of kids.get(id) || []) {
      const path = prefix ? `${prefix}/${f.name}` : f.name
      if (f.mimeType === FOLDER) walk(f.id, path)
      else if (!out.has(path)) out.set(path, f.id)
    }
  }
  walk(top, '')
  return out
}

const q = s => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'")
const folderCache = new Map()

/** One file's id by its path under "Financial Source Documents" (for a document copied since). */
export async function findFileId(gpath) {
  const parts = String(gpath).split('/')
  let parent = await root()
  for (let i = 0; i < parts.length; i++) {
    const last = i === parts.length - 1
    const key = parent + '/' + parts[i]
    if (!last && folderCache.has(key)) { parent = folderCache.get(key); continue }
    const r = await api('files', {
      q: `name = '${q(parts[i])}' and '${parent}' in parents and trashed = false` +
         (last ? ` and mimeType != '${FOLDER}'` : ` and mimeType = '${FOLDER}'`),
      fields: 'files(id)', pageSize: 2,
    })
    const id = r.files?.[0]?.id
    if (!id) return null   // not uploaded yet, or not there
    if (last) return id
    folderCache.set(key, id)
    parent = id
  }
  return null
}
