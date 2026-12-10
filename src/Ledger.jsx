import { useEffect, useMemo, useRef, useState } from 'react'
import { supabase, rpc } from './supabase.js'
import { money, today, openYearStart } from './format.js'
import PeriodPicker from './PeriodPicker.jsx'
import ProjectPicker from './ProjectPicker.jsx'
import DocLink from './DocLink.jsx'

const num = v => Number(v) || 0

/**
 * Ledger details — one account, line by line, with a running balance.
 *
 * Bank and card accounts go through `web_account_ledger`, a wrapper added for
 * this app: `account_ledger` is overloaded with `p_account` as both text and
 * uuid, and PostgREST resolves overloads by argument name, so it cannot choose
 * between them. General ledger accounts use `gl_account_ledger`, which is not
 * overloaded and takes a source — the hub's own postings, or Sage's.
 *
 * Project tags are editable on lines posted here. gl_account_ledger carries only
 * the mirror of the first tag (journal_lines.project_id), so the full set comes
 * from `web_line_projects` and each change goes through `set_line_projects`,
 * which rewrites the tags and the mirror together. A line in a finalised period
 * or a closed year is refused by the journal_lines triggers; the refusal is
 * shown and the pill goes back to what is stored. Sage lines are history and
 * stay read-only.
 *
 * The "n docs" pills copy each document's Windows path (see DocLink). The paths
 * come from `web_ledger_docs`, keyed by line id on the GL view and by the
 * transaction ref on the bank view — the same receipts the counts are taken from.
 */

/** One copy-path pill per document; a count pill if the paths aren't in yet. */
function Docs({ list, count }) {
  const n = Number(count) || 0
  if (!list || list.length === 0) {
    return n > 0 ? <span className="pill">{n} doc{n === 1 ? '' : 's'}</span> : null
  }
  return list.map((d, i) => d.path
    ? <DocLink key={d.receipt_id + i} path={d.path}
               label={d.doc_no || (list.length > 1 ? `doc ${i + 1}` : 'doc')}
               title={`${d.filename || d.path} — click to copy the path`} />
    : <span key={d.receipt_id + i} className="pill hold" title="This document has no stored file">
        {d.doc_no || 'doc'} · no file
      </span>)
}
export default function Ledger() {
  const [kind, setKind] = useState('bank')
  const [accounts, setAccounts] = useState([])
  const [glAccounts, setGlAccounts] = useState([])
  const [acct, setAcct] = useState('')
  const [source, setSource] = useState('hub')
  const [from, setFrom] = useState(openYearStart())
  const [to, setTo] = useState(today())
  const [rows, setRows] = useState(null)
  const [err, setErr] = useState('')
  const [projects, setProjects] = useState([])
  const [tags, setTags] = useState({})       // line_id -> [project ids]
  const [tagsReady, setTagsReady] = useState(false)
  const [saving, setSaving] = useState({})   // line_id -> true while a write is out
  const [tagErr, setTagErr] = useState('')
  const queue = useRef({})                   // line_id -> promise, so ticks save in order
  const [docs, setDocs] = useState({})       // line_id or ref -> [{ path, doc_no, … }]

  useEffect(() => {
    supabase.from('accounts').select('id,name').eq('active', true).order('name')
      .then(({ data }) => setAccounts(data || []))
    supabase.from('v_gl_accounts_with_activity')
      .select('id,business,number,name,lines').order('business').order('number')
      .then(({ data }) => setGlAccounts(data || []))
    // all projects, inactive too: an old line may carry a retired tag, and it
    // must still show and be removable
    supabase.from('projects').select('id,name,active').order('name')
      .then(({ data }) => setProjects(data || []))
  }, [])

  // Switching kind invalidates the chosen account.
  useEffect(() => { setAcct(''); setRows(null) }, [kind])

  useEffect(() => {
    if (!acct) { setRows(null); return }
    setRows(null); setErr('')
    const call = kind === 'bank'
      ? rpc('web_account_ledger', { p_account_id: acct, p_from: from, p_to: to })
      : rpc('gl_account_ledger', { p_gl_account: acct, p_from: from, p_to: to, p_source: source })
    call.then(setRows).catch(e => setErr(e.message))
  }, [acct, kind, source, from, to])

  // Full tag set for the lines on screen (posted-here GL lines only).
  useEffect(() => {
    setTags({}); setTagErr(''); setTagsReady(false)
    if (kind !== 'gl' || source !== 'hub' || !rows || rows.length === 0) return
    const ids = rows.map(r => r.line_id).filter(Boolean)
    rpc('web_line_projects', { p_lines: ids })
      .then(d => {
        setTags(Object.fromEntries(d.map(x => [x.line_id, x.project_ids || []])))
        setTagsReady(true)
      })
      .catch(e => setTagErr(e.message))
  }, [rows, kind, source])

  // Document paths for the lines on screen that have any.
  useEffect(() => {
    setDocs({})
    if (!rows || rows.length === 0) return
    if (kind === 'gl' && source !== 'hub') return
    const withDocs = rows.filter(r => Number(r.docs) > 0)
    if (withDocs.length === 0) return
    const args = kind === 'gl'
      ? { p_lines: withDocs.map(r => r.line_id), p_refs: null }
      : { p_lines: null, p_refs: withDocs.map(r => r.ref).filter(Boolean) }
    rpc('web_ledger_docs', args).then(d => {
      const m = {}
      d.forEach(x => { const k = x.line_id || x.ref; (m[k] = m[k] || []).push(x) })
      setDocs(m)
    }).catch(() => {})   // the count pills still show; nothing else depends on this
  }, [rows, kind, source])

  const activeProjects = useMemo(() => projects.filter(p => p.active !== false), [projects])

  // The picker's list for one line: every active project, plus any retired one
  // this line is already tagged with.
  function pickList(on) {
    const extra = projects.filter(p => p.active === false && on.includes(p.id))
    return extra.length ? [...activeProjects, ...extra] : activeProjects
  }

  function retag(lineId, next) {
    const before = tags[lineId] || []
    setTagErr('')
    setTags(t => ({ ...t, [lineId]: next }))
    setSaving(s => ({ ...s, [lineId]: true }))
    const prev = queue.current[lineId] || Promise.resolve()
    const p = prev.catch(() => {})
      .then(() => rpc('set_line_projects', { p_line: lineId, p_projects: next }))
      .catch(e => {
        setTagErr(e.message)
        setTags(t => ({ ...t, [lineId]: before }))
        throw e
      })
      .finally(() => {
        if (queue.current[lineId] === p) {
          delete queue.current[lineId]
          setSaving(s => { const c = { ...s }; delete c[lineId]; return c })
        }
      })
    queue.current[lineId] = p
    p.catch(() => {})   // the error is already on screen; don't also leave it unhandled
  }

  const list = kind === 'bank' ? accounts : glAccounts
  const picked = useMemo(() => list.find(a => a.id === acct), [list, acct])

  return (
    <div className="page">
      <div className="bar">
        <select value={kind} onChange={e => setKind(e.target.value)}>
          <option value="bank">Bank and card accounts</option>
          <option value="gl">General ledger accounts</option>
        </select>

        <select value={acct} onChange={e => setAcct(e.target.value)} style={{ minWidth: 280 }}>
          <option value="">Pick an account…</option>
          {kind === 'bank'
            ? accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)
            : glAccounts.map(a => (
                <option key={a.id} value={a.id}>
                  {a.business} · {a.number} — {a.name} ({a.lines})
                </option>
              ))}
        </select>

        {kind === 'gl' && (
          <select value={source} onChange={e => setSource(e.target.value)}>
            <option value="hub">Posted here</option>
            <option value="sage">Sage</option>
          </select>
        )}

        <PeriodPicker from={from} to={to} onChange={p => { setFrom(p.from); setTo(p.to) }} />
        <label htmlFor="lgFrom">From</label>
        <input id="lgFrom" type="date" value={from} onChange={e => setFrom(e.target.value)} />
        <label htmlFor="lgTo">To</label>
        <input id="lgTo" type="date" value={to} onChange={e => setTo(e.target.value)} />
      </div>

      {err && <div className="err">{err}</div>}
      {tagErr && <div className="err">Project tags not saved — {tagErr}</div>}
      {!acct && <div className="card"><div className="muted">Pick an account.</div></div>}
      {acct && !rows && !err && <div className="loading">Reading…</div>}
      {rows && rows.length === 0 && (
        <div className="card"><div className="muted">Nothing in this period.</div></div>
      )}

      {rows && rows.length > 0 && (
        <>
          <h2 className="rpt-title">
            {kind === 'bank' ? picked?.name : `${picked?.number} ${picked?.name}`}
          </h2>
          <div className="muted" style={{ marginBottom: 12, fontSize: 12 }}>
            {from} to {to} · {rows.length} line{rows.length === 1 ? '' : 's'}
            {kind === 'gl' && <> · {source === 'sage' ? 'as Sage has it' : 'as posted here'}</>}
          </div>

          <div className="card">
            {kind === 'bank' ? (
              <table>
                <thead>
                  <tr>
                    <th style={{ width: 96 }}>Date</th>
                    <th style={{ width: 90 }}>Ref</th>
                    <th>Description</th>
                    <th style={{ width: 150 }}>Merchant</th>
                    <th className="num" style={{ width: 110 }}>In</th>
                    <th className="num" style={{ width: 110 }}>Out</th>
                    <th className="num" style={{ width: 120 }}>Balance</th>
                    <th style={{ width: 120 }} />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={i}>
                      <td>{r.txn_date}</td>
                      <td className="muted">{r.ref}</td>
                      <td>{r.description}</td>
                      <td className="muted" style={{ fontSize: 12 }}>{r.merchant || ''}</td>
                      <td className="money pos">{num(r.inflow) ? money(r.inflow) : ''}</td>
                      <td className="money">{num(r.outflow) ? money(r.outflow) : ''}</td>
                      <td className="money"><b>{money(r.running)}</b></td>
                      <td style={{ fontSize: 11 }}>
                        {r.reviewed && <span className="pill soft">reviewed</span>}
                        {!r.has_entry && <span className="pill hold">no entry</span>}
                        <Docs list={docs[r.ref]} count={r.docs} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th style={{ width: 96 }}>Date</th>
                    <th style={{ width: 90 }}>Ref</th>
                    <th style={{ width: 100 }}>Entry</th>
                    <th>Description</th>
                    <th style={{ width: 160 }}>Project</th>
                    <th className="num" style={{ width: 110 }}>Debit</th>
                    <th className="num" style={{ width: 110 }}>Credit</th>
                    <th className="num" style={{ width: 120 }}>Balance</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(r => (
                    <tr key={r.line_id}>
                      <td>{r.entry_date}</td>
                      <td className="muted">{r.ref || ''}</td>
                      <td className="muted">{r.jno || ''}</td>
                      <td>
                        {r.description}
                        {r.reconciled && <span className="pill soft">reconciled</span>}
                        <Docs list={docs[r.line_id]} count={r.docs} />
                      </td>
                      <td className="muted" style={{ fontSize: 12 }}>
                        {source === 'hub' && r.line_id ? (
                          <ProjectPicker
                            value={tags[r.line_id] || []}
                            projects={pickList(tags[r.line_id] || [])}
                            onChange={next => retag(r.line_id, next)}
                            label="+ project"
                            disabled={!tagsReady}
                          />
                        ) : (r.project || '')}
                        {saving[r.line_id] && <span className="muted"> saving…</span>}
                      </td>
                      <td className="money">{num(r.debit) ? money(r.debit) : ''}</td>
                      <td className="money">{num(r.credit) ? money(r.credit) : ''}</td>
                      <td className="money"><b>{money(r.running)}</b></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}
    </div>
  )
}
