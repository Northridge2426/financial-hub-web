import { useState } from 'react'
import { supabase } from './supabase.js'

/**
 * Standing notes for each project — what belongs in it and how to allocate,
 * so the same kind of cost is coded the same way every time.
 *
 * Stored in projects.notes (plain text, line breaks kept). Several projects
 * were created with a placeholder note ("Created from the allocation screen
 * on …"); that text is shown as-is and can simply be replaced.
 *
 *   projects  [{ id, name, notes }] — the ones to show
 *   onSaved   called after a save so the caller can re-read the list
 */
export default function ProjectNotes({ projects, onSaved }) {
  const [editing, setEditing] = useState(null)   // project id
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  function edit(p) {
    setErr('')
    setEditing(p.id)
    setDraft(p.notes || '')
  }

  async function save(id) {
    setBusy(true); setErr('')
    const text = draft.trim()
    const { error } = await supabase.from('projects')
      .update({ notes: text || null }).eq('id', id)
    setBusy(false)
    if (error) { setErr(error.message); return }
    setEditing(null)
    onSaved && onSaved()
  }

  return (
    <div className="card">
      <h2>Project notes</h2>
      <p className="hint" style={{ margin: '0 0 8px' }}>
        What goes in each project and how to allocate it: which entity and account, what
        percentage, what to leave out. Shown again above each project's figures below.
      </p>
      {err && <div className="err">{err}</div>}
      {projects.length === 0 && <div className="muted">No projects.</div>}
      <table>
        <tbody>
          {projects.map(p => (
            <tr key={p.id}>
              <td style={{ width: 170, verticalAlign: 'top' }}><b>{p.name}</b></td>
              <td>
                {editing === p.id ? (
                  <>
                    <textarea value={draft} rows={6} autoFocus
                              style={{ width: '100%', fontFamily: 'inherit', fontSize: 13 }}
                              placeholder="e.g. Starlink: tag Cabin and Kris, whole amount each. Fuel for the build: FSK 5xxx, 100%…"
                              onChange={e => setDraft(e.target.value)}
                              onKeyDown={e => {
                                if (e.key === 'Escape') setEditing(null)
                                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) save(p.id)
                              }} />
                    <div className="bar" style={{ margin: '4px 0 0', padding: 0 }}>
                      <button disabled={busy} onClick={() => save(p.id)}>
                        {busy ? 'Saving…' : 'Save'}
                      </button>
                      <button disabled={busy} onClick={() => setEditing(null)}>Cancel</button>
                      <span className="muted" style={{ fontSize: 11 }}>Ctrl+Enter saves · Esc cancels</span>
                    </div>
                  </>
                ) : p.notes ? (
                  <div style={{ whiteSpace: 'pre-wrap', fontSize: 13 }}>{p.notes}</div>
                ) : (
                  <span className="muted">No notes yet.</span>
                )}
              </td>
              <td style={{ width: 70, verticalAlign: 'top', textAlign: 'right' }}>
                {editing !== p.id && (
                  <button onClick={() => edit(p)}>{p.notes ? 'Edit' : 'Add'}</button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
