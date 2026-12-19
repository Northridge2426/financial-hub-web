import { useEffect, useMemo, useState } from 'react'
import DateRange from './DateRange.jsx'
import { supabase, rpc } from './supabase.js'
import { money } from './format.js'
import TxnEditor from './TxnEditor.jsx'
import { ROUTES } from './ThisIsA.jsx'

const num = v => Number(v) || 0

/**
 * Queue 9's own label is "Reviewed — reopen one", which reads as "done". A line
 * only reaches THIS page when it carries no entry, so here the honest name is
 * what is actually wrong with it: marked reviewed, nothing booked.
 */
const QUEUE_LABEL = { reviewed: 'Reviewed, nothing booked' }
const QUEUE_TIP = {
  reviewed: 'Marked reviewed, but no journal entry exists for it and nothing records where it is booked. '
    + 'Open it and either code it, put it back in the review queues, or say where it is booked.',
}

/**
 * The actions this page was missing (18 Dec 2026): move a line to the queue that
 * should handle it, or say it is booked somewhere it cannot see. Coding it, and
 * the per-document "This is a…", are in the editor underneath.
 */
function OutstandingActions({ row, onDone }) {
  const [receipts, setReceipts] = useState(null)
  const [to, setTo] = useState('')
  const [where, setWhere] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  useEffect(() => {
    supabase.from('receipts').select('id').eq('transaction_id', row.id)
      .then(({ data }) => setReceipts(data || []))
  }, [row.id])

  const reviewed = ['reviewed', 'in_review', 'needs_info'].includes(row.status)
  const oneDoc = receipts && receipts.length === 1 ? receipts[0].id : null
  const docRoutes = ROUTES.filter(([k, , , needsDoc]) => needsDoc && k !== 'transfer')

  async function run(fn) {
    setBusy(true); setErr('')
    try {
      const res = await fn()
      setTo(''); setWhere('')
      if (onDone) onDone(typeof res === 'string' ? res : '')
    } catch (e) { setErr(e.message) }
    setBusy(false)
  }

  function move() {
    if (!to) return
    if (to === 'reopen')
      return run(() => rpc('web_outstanding_action', { p_txn: row.id, p_action: 'reopen' }))
    return run(() => rpc('web_route_transaction', {
      p_txn: row.id, p_as: to, p_receipt: to === 'transfer' ? null : oneDoc,
    }))
  }

  return (
    <div style={{ marginBottom: 8 }}>
      <div className="bar" style={{ margin: 0 }}>
        <span style={{ fontSize: 12.5, fontWeight: 560 }}>Move to</span>
        <select value={to} onChange={e => setTo(e.target.value)} disabled={busy} style={{ maxWidth: 330 }}>
          <option value="">— pick a queue —</option>
          {reviewed && (
            <option value="reopen">Back to the review queues (unmark reviewed)</option>
          )}
          {!row.is_transfer && (
            <option value="transfer">3 · Transfers and payments</option>
          )}
          {oneDoc && docRoutes.map(([k, text, where]) => (
            <option key={k} value={k} title={where}>{text} — {where}</option>
          ))}
        </select>
        <button disabled={!to || busy} onClick={move}>{busy ? 'Moving…' : 'Move'}</button>
        {receipts && receipts.length > 1 && (
          <span className="muted" style={{ fontSize: 11.5 }}>
            {receipts.length} documents — say what each one is under Source documents below.
          </span>
        )}
      </div>
      <div className="bar" style={{ margin: '6px 0 0' }}>
        <span style={{ fontSize: 12.5, fontWeight: 560 }}>Already booked elsewhere</span>
        <input value={where} onChange={e => setWhere(e.target.value)} disabled={busy}
               placeholder="Where — e.g. CIBC 1020 bank rec adjustment, BRA 5690, 25 Jun"
               style={{ flex: 1, minWidth: 260 }}
               onKeyDown={e => { if (e.key === 'Enter' && where.trim()) run(() =>
                 rpc('web_outstanding_action', { p_txn: row.id, p_action: 'accounted', p_note: where.trim() })) }} />
        <button disabled={!where.trim() || busy}
                title="Takes it off this page without booking anything. The note is kept on the line so it can be found again."
                onClick={() => run(() =>
                  rpc('web_outstanding_action', { p_txn: row.id, p_action: 'accounted', p_note: where.trim() }))}>
          Mark as booked elsewhere
        </button>
      </div>
      {err && <div className="err" style={{ marginTop: 6 }}>{err}</div>}
    </div>
  )
}

/**
 * All outstanding — everything still uncoded, whatever the reason.
 *
 * `why` is the view's own explanation of why a line is still here. It is the
 * most useful column on the page and the reason this list beats filtering the
 * review queue by hand: the answer to "why is this still open?" is already
 * worked out.
 */
export default function AllOutstanding() {
  const [rows, setRows] = useState(null)
  const [queues, setQueues] = useState(new Map())
  const [err, setErr] = useState('')
  const [queue, setQueue] = useState('')
  const [group, setGroup] = useState('')
  const [account, setAccount] = useState('')
  const [why, setWhy] = useState('')
  const [q, setQ] = useState('')
  const [range, setRange] = useState({ from: '', to: '' })
  const [noting, setNoting] = useState(null)      // txn id being annotated
  const [noteText, setNoteText] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [opened, setOpened] = useState(null)      // { id, tab } — the row open in the editor
  const [openTxn, setOpenTxn] = useState(null)    // that row's transaction, as the editor wants it

  /** Open a row in the full editor — documents, coding, "This is a…". */
  async function openRow(id, tab) {
    if (opened && opened.id === id && opened.tab === tab) { setOpened(null); setOpenTxn(null); return }
    setOpened({ id, tab }); setOpenTxn(null)
    const { data, error } = await supabase.from('transactions')
      .select('id,ref,txn_date,amount,account_id,description_raw,direction,gst_amount,is_transfer,journal_hold,journal_hold_reason,status,accounts(name)')
      .eq('id', id).single()
    if (error) { setErr(error.message); return }
    setOpenTxn({ ...data, account: data.accounts?.name })
  }

  /** After an action: refresh, and say what happened even if the row has gone. */
  async function afterAction(text) {
    if (text) setMsg(text)
    await Promise.all([load(), loadQueues()])
  }

  /**
   * Which queue each row is in.
   *
   * v_txn_queue derives membership from the same predicates queue_counts()
   * uses for the badges, rather than guessing from status and flags here — a
   * pill that disagreed with the badge beside it would be worse than no pill.
   * A row can be in two (a vendor group plus Transfers and payments, say), so
   * this is a list per transaction, ordered by the menu.
   */
  const loadQueues = () =>
    supabase.from('v_txn_queue').select('id,k,label,ord')
      .then(({ data, error }) => {
        if (error) return setErr(error.message)
        const m = new Map()
        for (const r of (data || []).sort((a, b) => a.ord - b.ord)) {
          if (!m.has(r.id)) m.set(r.id, [])
          if (!m.get(r.id).some(x => x.k === r.k)) m.get(r.id).push(r)
        }
        // "Reviewed" is the fallback explanation for a row in no queue at all.
        // Queue 8 requires status='reviewed', so without this every one of its
        // 82 rows carried both pills and the specific one was the useful one.
        for (const [id, list] of m)
          if (list.length > 1) m.set(id, list.filter(x => x.k !== 'reviewed'))
        setQueues(m)
      })

  const load = () =>
    supabase.from('v_all_outstanding')
      .select('id,ref,txn_date,account,entity,amount,direction,descr,merchant,status,support_status,provisional,is_transfer,paired,has_statement,docs,docs_with_file,vendor_group,quick_rule,pair_ref,why,open_notes,last_note,last_reply')
      // queue_counts() counts this as `where not paired` — a row whose other
      // half is already matched is not outstanding. Without this the page said
      // 394 against a badge of 215.
      .eq('paired', false)
      .order('txn_date', { ascending: false })
      .then(({ data, error }) => error ? setErr(error.message) : setRows(data || []))

  useEffect(() => { load(); loadQueues() }, [])

  const groups = useMemo(
    () => [...new Set((rows || []).map(r => r.vendor_group).filter(Boolean))].sort(), [rows])
  const accounts = useMemo(
    () => [...new Set((rows || []).map(r => r.account).filter(Boolean))].sort(), [rows])
  const whys = useMemo(
    () => [...new Set((rows || []).map(r => r.why).filter(Boolean))].sort(), [rows])

  // Menu order, not alphabetical — the filter should read like the sidebar.
  const queueOpts = useMemo(() => {
    const seen = new Map()
    for (const list of queues.values())
      for (const q of list) if (!seen.has(q.k)) seen.set(q.k, q)
    return [...seen.values()].sort((a, b) => a.ord - b.ord || a.label.localeCompare(b.label))
  }, [queues])

  const queuesFor = id => queues.get(id) || []

  /**
   * A note is how a line gets worked without coding it here.
   *
   * All Outstanding is deliberately one long list rather than a queue — the
   * question it answers is "what is left", not "what kind of problem is this".
   * Writing a note is the action it needs: the 07:00 task picks the note up,
   * does what it says and writes the answer back underneath.
   */
  async function addNote(id) {
    if (!noteText.trim()) return
    setBusy(true); setErr(''); setMsg('')
    try {
      await rpc('add_transaction_note', { p_txn: id, p_note: noteText.trim() })
      setMsg('Note saved — the morning task will work it and reply underneath.')
      setNoting(null); setNoteText('')
      await load()
    } catch (e) { setErr(e.message) }
    setBusy(false)
  }

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return (rows || []).filter(r =>
      (!group || r.vendor_group === group) &&
      (!account || r.account === account) &&
      (!why || r.why === why) &&
      (!queue || (queue === 'none'
        ? queuesFor(r.id).length === 0
        : queuesFor(r.id).some(q => q.k === queue))) &&
      (!range.from || r.txn_date >= range.from) &&
      (!range.to   || r.txn_date <= range.to) &&
      (!needle || `${r.ref} ${r.descr} ${r.merchant || ''}`.toLowerCase().includes(needle)))
  }, [rows, queues, queue, group, account, why, q, range.from, range.to])

  if (err) return <div className="page"><div className="err">{err}</div></div>
  if (!rows) return <div className="page"><div className="loading">Loading…</div></div>

  const total = shown.reduce((a, r) => a + num(r.amount), 0)
  const withDoc = shown.filter(r => num(r.docs) > 0).length
  const openNotes = shown.filter(r => num(r.open_notes) > 0).length

  return (
    <div className="page">
      <p className="hint">
        Everything still uncoded, whatever the reason — the catch-all behind the numbered queues.
        The <b>why</b> column is the view's own account of what is holding each line up.
        <b> open</b> a line to see its documents, code it, move it to another queue, or say it is
        already booked elsewhere.
      </p>

      <div className="bar">
        <DateRange value={range} onChange={setRange} />
        <select value={group} onChange={e => setGroup(e.target.value)}>
          <option value="">All vendor groups</option>
          {groups.map(g => <option key={g} value={g}>{g}</option>)}
        </select>
        <select value={account} onChange={e => setAccount(e.target.value)} style={{ maxWidth: 230 }}>
          <option value="">All accounts</option>
          {accounts.map(a => <option key={a} value={a}>{a}</option>)}
        </select>
        <select value={queue} onChange={e => setQueue(e.target.value)} style={{ maxWidth: 250 }}>
          <option value="">Any queue</option>
          <option value="none">In no queue</option>
          {queueOpts.map(o => <option key={o.k} value={o.k}>{o.label}</option>)}
        </select>
        <select value={why} onChange={e => setWhy(e.target.value)} style={{ maxWidth: 280 }}>
          <option value="">Any reason</option>
          {whys.map(w => <option key={w} value={w}>{w}</option>)}
        </select>
        <input type="search" placeholder="Ref, description, merchant…" value={q}
               onChange={e => setQ(e.target.value)} style={{ width: 230 }} />
        <span className="muted" style={{ fontSize: 12 }}>{shown.length} of {rows.length}</span>
      </div>

      {msg && <div className="note good" style={{ marginBottom: 10 }}>{msg}</div>}

      <div className="grid" style={{ marginBottom: 14 }}>
        <div className="stat"><div className="n">{shown.length}</div><div className="l">still uncoded</div></div>
        <div className="stat"><div className="n">${money(total)}</div><div className="l">total</div></div>
        <div className="stat"><div className="n">{withDoc}</div><div className="l">have a document</div></div>
        <div className="stat">
          <div className={'n ' + (openNotes ? 'warn' : '')}>{openNotes}</div>
          <div className="l">notes waiting on the morning task</div>
        </div>
      </div>

      <div className="card">
        <table>
          <thead>
            <tr>
              <th style={{ width: 84 }}>Ref</th>
              <th style={{ width: 92 }}>Date</th>
              <th style={{ width: 150 }}>Account</th>
              <th>Description</th>
              <th className="num" style={{ width: 110 }}>Amount</th>
              <th style={{ width: 120 }}>Group</th>
              <th style={{ width: 150 }}>Queue</th>
              <th style={{ width: 230 }}>Why it is still here</th>
              <th style={{ width: 96 }} />
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 && (
              <tr><td colSpan={9} className="muted">Nothing matches those filters.</td></tr>
            )}
            {shown.map(r => [
              <tr key={r.id}>
                <td className="muted">{r.ref}</td>
                <td>{r.txn_date}</td>
                <td style={{ fontSize: 12 }}>
                  {r.account}
                  {r.entity && <span className="pill">{r.entity}</span>}
                </td>
                <td>
                  {r.descr}
                  {r.merchant && (
                    <div className="muted" style={{ fontSize: 11 }}>{r.merchant}</div>
                  )}
                </td>
                <td className={'money ' + (r.direction === 'inflow' ? 'pos' : '')}>
                  ${money(r.amount)}
                </td>
                <td style={{ fontSize: 11 }}>
                  {r.vendor_group && <span className="pill">{r.vendor_group}</span>}
                  {r.quick_rule && <span className="pill soft" title="A rule recognises this.">rule</span>}
                </td>
                <td style={{ fontSize: 11 }}>
                  {queuesFor(r.id).length === 0
                    ? <span className="pill hold" title="In none of the queues — this page is the only place it appears.">no queue</span>
                    : queuesFor(r.id).map(qq => (
                        <span key={qq.k} className={'pill ' + (QUEUE_LABEL[qq.k] ? 'hold' : 'soft')}
                              title={QUEUE_TIP[qq.k] || qq.label}>{QUEUE_LABEL[qq.k] || qq.label}</span>
                      ))}
                </td>
                <td style={{ fontSize: 11.5 }}>
                  {r.why}
                  {num(r.open_notes) > 0 && (
                    <div className="due-soon" style={{ marginTop: 2 }}>
                      <b>note:</b> {r.last_note}
                      {r.last_reply && <div className="muted">↳ {r.last_reply}</div>}
                    </div>
                  )}
                  <div>
                    {r.provisional && <span className="pill hold">provisional</span>}
                    {r.is_transfer && <span className="pill hold">transfer</span>}
                    {r.paired && <span className="pill soft">paired {r.pair_ref || ''}</span>}
                    {num(r.docs) > 0 && (
                      <button className="pill soft" style={{ cursor: 'pointer', border: 0 }}
                              title="Show the documents — each one opens from its own button"
                              onClick={() => openRow(r.id, 'docs')}>
                        {r.docs} doc{num(r.docs) === 1 ? '' : 's'}
                        {num(r.docs_with_file) < num(r.docs) && ' (no file)'} ▸
                      </button>
                    )}
                    {r.has_statement && <span className="pill">stmt</span>}
                  </div>
                </td>
                <td style={{ fontSize: 11, whiteSpace: 'nowrap' }}>
                  <button className={opened?.id === r.id ? 'primary' : ''}
                          style={{ padding: '1px 8px', fontSize: 11, marginRight: 4 }}
                          title="Open it: documents, coding, move it to another queue"
                          onClick={() => openRow(r.id, opened?.id === r.id ? opened.tab : 'entry')}>
                    {opened?.id === r.id ? 'close' : 'open'}
                  </button>
                  <button style={{ padding: '1px 8px', fontSize: 11 }}
                          title="Say what should happen to this line. The 07:00 task works the note and writes the answer back underneath."
                          onClick={() => { setNoting(noting === r.id ? null : r.id); setNoteText('') }}>
                    {noting === r.id ? 'cancel' : num(r.open_notes) > 0 ? 'note +' : 'note'}
                  </button>
                </td>
              </tr>,
              opened?.id === r.id && (
                <tr key={r.id + '-o'} className="expand">
                  <td colSpan={9}>
                    <OutstandingActions row={r} onDone={afterAction} />
                    {openTxn && openTxn.id === r.id
                      ? <TxnEditor key={r.id + opened.tab} txn={openTxn} kind="outstanding"
                                   initialTab={opened.tab} onDone={() => afterAction('')} />
                      : <div className="loading">Opening…</div>}
                  </td>
                </tr>
              ),
              noting === r.id && (
                <tr key={r.id + '-n'} className="expand">
                  <td colSpan={9}>
                    <div className="bar" style={{ margin: 0 }}>
                      <span style={{ fontSize: 12.5 }}>{r.ref} — what should happen to it?</span>
                      <input value={noteText} onChange={e => setNoteText(e.target.value)}
                             placeholder="e.g. Code to PER Restaurant and tag project MT1"
                             style={{ flex: 1, minWidth: 280 }} autoFocus
                             onKeyDown={e => { if (e.key === 'Enter') addNote(r.id) }} />
                      <button className="primary" disabled={!noteText.trim() || busy}
                              onClick={() => addNote(r.id)}>
                        {busy ? 'Saving…' : 'Leave the note'}
                      </button>
                    </div>
                    <p className="hint" style={{ margin: '4px 0 0' }}>
                      The note is an instruction, not a comment — the 07:00 task reads it, does
                      what it says, and writes back underneath. It can be broader than this one
                      line: "code all outstanding to this vendor" works.
                    </p>
                  </td>
                </tr>
              ),
            ])}
          </tbody>
        </table>
      </div>
    </div>
  )
}
