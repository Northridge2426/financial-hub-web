import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase, rpc } from './supabase.js'
import { money, today, shortDate } from './format.js'

/**
 * Home — the page the hub opens on, every time.
 *
 * Five questions, answered at a glance:
 *   1. Is each entity's ledger sound?         web_home_integrity()
 *   2. What should I work on next?            web_home_reminders(), one at a time
 *   3. Which statement do I download next?    v_statement_expectations
 *   4. How far have the bank recs got?        web_home_bank_rec()
 *   5. What is about to fall due?             payments_due(), v_reports_outstanding
 *
 * Each section loads on its own and shows its own error, so one slow or broken
 * query never blanks the page. Everything links through to the page that does
 * the work (onGo, from App).
 */

const num = v => Number(v) || 0
const signed = v => (num(v) < 0 ? '−$' : '$') + money(Math.abs(num(v)))
/** 2026-02-08 -> "8 Feb" — short enough for a period range in a table cell. */
const dm = iso => {
  if (!iso) return ''
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString('en-CA', { day: 'numeric', month: 'short' })
}
const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || one + 's')}`

// A statement this many days past its expected date is treated as an old one
// that is probably not available to download, and is left off the Home page.
const RECENT_DAYS = 31

const daysBetween = (a, b) => {
  if (!a || !b) return null
  const [y1, m1, d1] = a.split('-').map(Number)
  const [y2, m2, d2] = b.split('-').map(Number)
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000)
}

/* ---------- "Skip for now" — remembered for the rest of the day ---------- */
const SKIP_KEY = 'hub.home.skipped'
const readSkips = () => {
  try {
    const s = JSON.parse(localStorage.getItem(SKIP_KEY) || 'null')
    return s && s.day === today() ? s.ids : []
  } catch { return [] }
}
const writeSkips = ids => {
  try { localStorage.setItem(SKIP_KEY, JSON.stringify({ day: today(), ids })) } catch { /* not important */ }
}

/** Load one section; never throw, so the page keeps the sections that worked. */
function useSection(fn, deps) {
  const [state, setState] = useState({ data: null, err: '' })
  const load = useCallback(() => {
    fn().then(data => setState({ data, err: '' }))
        .catch(e => setState({ data: null, err: e.message }))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
  useEffect(() => { load() }, [load])
  return [state, load]
}

const view = async (name, cols, order) => {
  let q = supabase.from(name).select(cols)
  if (order) q = q.order(order)
  const { data, error } = await q
  if (error) throw new Error(`${name}: ${error.message}`)
  return data || []
}

export default function Home({ onGo, counts }) {
  const go = key => onGo && onGo(key)

  const [integ]            = useSection(() => rpc('web_home_integrity'), [])
  const [rem, reloadRem]   = useSection(() => rpc('web_home_reminders'), [])
  const [live]             = useSection(async () => (await rpc('web_reminders')).filter(r => r.kind === 'live'), [])
  const [stmts]            = useSection(() => view('v_statement_expectations',
    'account,kind,business,last_statement,cadence_days,expected_next,days_late,payment_due_date,minimum_payment,status',
    'expected_next'), [])
  const [rec]              = useSection(() => rpc('web_home_bank_rec'), [])
  const [pay]              = useSection(() => rpc('payments_due', { p_days: 14, p_business: null }), [])
  const [reports]          = useSection(() => view('v_reports_outstanding',
    'processor,business_code,cadence,period,days_late,inbox_folder'), [])

  const now = new Date()
  const hour = now.getHours()
  const hello = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'
  const longDate = now.toLocaleDateString('en-CA', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })

  /* ---------- derived figures for the tiles ---------- */
  const ledgers = integ.data || []
  const balanced = ledgers.filter(l => num(l.books_out_by) === 0).length

  const recRows = rec.data || []
  const recTot = recRows.reduce((a, r) => ({ p: a.p + num(r.periods), d: a.d + num(r.done) }), { p: 0, d: 0 })
  const recPct = recTot.p ? Math.round(100 * recTot.d / recTot.p) : 0

  const st = useMemo(() => splitStatements(stmts.data || []), [stmts.data])

  const payRows = (pay.data || []).filter(p => !p.nothing_owing)
  const payWeek = payRows.filter(p => p.status === 'overdue' || num(p.days_to_due) <= 7)

  const remOpen = rem.data || []
  const remHot = remOpen.filter(r => r.blocking || r.attention === 'urgent' || r.attention === 'high').length

  return (
    <div className="page homepage">
      <div className="homehead">
        <h2>{hello}, William</h2>
        <span className="muted">{longDate}</span>
      </div>

      <div className="grid hometiles">
        <Tile n={counts?.allout ?? '—'} tone={num(counts?.allout) ? 'warn' : 'pos'}
              label="uncoded transactions" sub="All outstanding" onClick={() => go('allout')} />
        <Tile n={integ.data ? `${balanced} / ${ledgers.length}` : '—'}
              tone={integ.data && balanced === ledgers.length ? 'pos' : 'neg'}
              label="ledgers in balance" sub="debits equal credits" onClick={() => go('bsheet')} />
        <Tile n={rec.data ? `${recPct}%` : '—'} tone={recPct >= 90 ? 'pos' : 'warn'}
              label="bank rec periods complete" sub={rec.data ? `${recTot.d} of ${recTot.p}` : ''}
              onClick={() => go('bankrecon')} />
        <Tile n={stmts.data ? st.ready.length : '—'} tone={st.ready.length ? 'warn' : 'pos'}
              label="statements ready to upload" sub={st.next ? `next: ${st.next.account}` : ''}
              onClick={() => go('statements')} />
        <Tile n={rem.data ? remOpen.length : '—'} tone={remHot ? 'warn' : ''}
              label="reminders open" sub={rem.data ? `${remHot} high or urgent` : ''}
              onClick={() => go('reminders')} />
        <Tile n={pay.data ? payWeek.length : '—'} tone={payWeek.some(p => p.status === 'overdue') ? 'neg' : payWeek.length ? 'warn' : 'pos'}
              label="payments due in 7 days" sub={pay.data ? `$${money(payWeek.reduce((a, p) => a + num(p.min_due), 0))} minimum` : ''}
              onClick={() => go('paydue')} />
      </div>

      <div className="twocol homecols">
        <ReminderCard state={rem} reload={reloadRem} go={go} />
        <StatementsCard state={stmts} st={st} go={go} />
      </div>

      <IntegrityCard state={integ} live={live} go={go} />

      <BankRecCard state={rec} go={go} />

      <div className="twocol homecols">
        <PaymentsCard state={pay} rows={payRows} go={go} />
        <ReportsCard state={reports} go={go} />
      </div>
    </div>
  )
}

function Tile({ n, label, sub, tone, onClick }) {
  return (
    <button type="button" className="stat hometile" onClick={onClick}>
      <div className={'n ' + (tone || '')}>{n}</div>
      <div className="l">{label}</div>
      {sub && <div className="sub">{sub}</div>}
    </button>
  )
}

function Problem({ state }) {
  if (state.err) return <div className="err">{state.err}</div>
  if (!state.data) return <div className="loading">Reading…</div>
  return null
}

/* ======================================================================
   Reminder — one at a time, with how to clear it
   ====================================================================== */

const WHO = {
  claude:  { label: 'Claude can do this', cls: 'who-claude' },
  william: { label: 'Needs you',          cls: 'who-you' },
  both:    { label: 'You, then Claude',   cls: 'who-both' },
}

function fallbackAdvice(r) {
  if (r.waiting_on === 'claude') {
    return { who: 'claude', text: 'This one is on Claude. Copy the request below into a Claude chat in the Financial project and it will be worked.' }
  }
  if (r.waiting_on === 'either') {
    return { who: 'both', text: 'Read the note, then either do it yourself or copy the request below into a Claude chat in the Financial project.' }
  }
  return { who: 'william', text: 'Read the note below for what is needed. Once you have the answer or the document, Claude can usually finish it.' }
}

function ReminderCard({ state, reload, go }) {
  const [skipped, setSkipped] = useState(readSkips)
  const [showDetail, setShowDetail] = useState(false)
  const [closing, setClosing] = useState(false)
  const [note, setNote] = useState('')
  const [msg, setMsg] = useState('')
  const [copyText, setCopyText] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const all = state.data || []
  const queue = all.filter(r => !skipped.includes(r.id))
  const r = queue[0]

  const reset = () => { setShowDetail(false); setClosing(false); setNote(''); setCopyText(''); setErr('') }

  const skip = () => {
    const next = [...skipped, r.id]
    setSkipped(next); writeSkips(next); reset(); setMsg('')
  }
  const unskip = () => { setSkipped([]); writeSkips([]); reset(); setMsg('') }

  const request = r && [
    `Please help me clear this Financial Hub reminder:`,
    ``,
    `"${r.title}" (reminder ${r.id})`,
    r.recommendation ? `` : null,
    r.recommendation ? `Recommended: ${r.recommendation}` : null,
  ].filter(x => x !== null).join('\n')

  async function copy() {
    setMsg(''); setCopyText('')
    try {
      await navigator.clipboard.writeText(request)
      setMsg('Copied. Paste it into a Claude chat in the Financial project.')
    } catch {
      setCopyText(request)   // clipboard refused: show it to copy by hand
    }
  }

  async function done() {
    setBusy(true); setErr('')
    try {
      await rpc('close_reminder', { p_id: r.id, p_note: note.trim() || null })
      setMsg(`Closed: ${r.title}`)
      reset()
      reload()
    } catch (e) { setErr(e.message) }
    setBusy(false)
  }

  const att = r && (r.blocking ? 'urgent' : (r.attention || 'medium'))
  const advice = r && (r.recommendation
    ? { who: r.next_action_by || (r.waiting_on === 'claude' ? 'claude' : 'william'), text: r.recommendation }
    : fallbackAdvice(r))
  const who = advice && (WHO[advice.who] || WHO.william)

  return (
    <div className={'card remcard' + (r ? ' att-card att-card-' + att : '')}>
      <h2 className="homeh2">
        <span>Next reminder</span>
        {state.data && (
          <span className="muted homecount">
            {queue.length ? `1 of ${queue.length}` : 'none left'}
            {skipped.length > 0 && <> · {skipped.length} skipped today · <button className="linkish" onClick={unskip}>bring back</button></>}
          </span>
        )}
      </h2>

      <Problem state={state} />
      {msg && <div className="note good">{msg}</div>}

      {state.data && !r && (
        <div className="muted">
          {all.length === 0
            ? 'No open reminders. Nothing is waiting on you.'
            : `You have skipped all ${all.length} for today. They come back tomorrow, or use "bring back".`}
        </div>
      )}

      {r && (
        <>
          <div className="remmeta">
            <span className={'att att-' + att}>{r.blocking ? 'Blocking' : att[0].toUpperCase() + att.slice(1)}</span>
            <span className="muted">raised {shortDate(r.raised_on)} · {r.category}</span>
          </div>
          <div className="remtitle">{r.title}</div>

          <div className="remadvice">
            <div className="remadvice-head">
              <span>How to clear it</span>
              <span className={'whobadge ' + who.cls}>{who.label}</span>
            </div>
            <div>{advice.text}</div>
          </div>

          {r.detail && (
            <div className="remdetail">
              <button className="linkish" onClick={() => setShowDetail(v => !v)}>
                {showDetail ? 'Hide the full note' : 'Show the full note'}
              </button>
              {showDetail && <div className="remdetail-body">{r.detail}</div>}
            </div>
          )}

          {copyText && (
            <textarea className="remcopy" readOnly value={copyText}
                      onFocus={e => e.target.select()} rows={5} />
          )}

          {closing ? (
            <div className="bar" style={{ margin: '10px 0 0' }}>
              <input value={note} placeholder="Anything worth recording? (optional)" style={{ flex: 1, minWidth: 200 }}
                     onChange={e => setNote(e.target.value)}
                     onKeyDown={e => { if (e.key === 'Enter') done() }} autoFocus />
              <button className="primary" disabled={busy} onClick={done}>{busy ? 'Closing…' : 'Close it'}</button>
              <button onClick={() => setClosing(false)}>Cancel</button>
            </div>
          ) : (
            <div className="rembtns">
              <button className="primary" onClick={skip}>Skip for now</button>
              {advice.who !== 'william' && <button onClick={copy}>Copy request for Claude</button>}
              <button onClick={() => { setClosing(true); setMsg('') }}>Mark done…</button>
              <span style={{ flex: 1 }} />
              <button className="linkish" onClick={() => go('reminders')}>All reminders</button>
            </div>
          )}
          {err && <div className="err">{err}</div>}
        </>
      )}
    </div>
  )
}

/* ======================================================================
   Statements — the next one to download, recent ones only
   ====================================================================== */

function splitStatements(rows) {
  const t = today()
  const late = r => r.status !== 'current'
  const ready = rows.filter(r => late(r) && num(r.days_late) <= RECENT_DAYS)
                    .sort((a, b) => String(a.expected_next).localeCompare(String(b.expected_next)))
  const older = rows.filter(r => late(r) && num(r.days_late) > RECENT_DAYS)
  const upcoming = rows.filter(r => !late(r))
                       .sort((a, b) => String(a.expected_next).localeCompare(String(b.expected_next)))
  const next = ready[0] || upcoming[0] || null
  return { ready, older, upcoming, next, t }
}

function StatementsCard({ state, st, go }) {
  const { ready, older, upcoming, next, t } = st
  const soon = upcoming.slice(0, Math.max(0, 6 - ready.length))
  const when = r => {
    const d = daysBetween(t, r.expected_next)
    if (d === null) return ''
    if (d < 0) return `${-d} day${d === -1 ? '' : 's'} ago`
    if (d === 0) return 'today'
    return `in ${d} day${d === 1 ? '' : 's'}`
  }

  return (
    <div className="card">
      <h2 className="homeh2">
        <span>Next bank statement</span>
        <button className="linkish" onClick={() => go('statements')}>Statements due</button>
      </h2>
      <Problem state={state} />

      {state.data && next && (
        <div className={'stmtnext ' + (ready.includes(next) ? 'ready' : '')}>
          <div className="stmtnext-acct">
            {next.account}
            {next.business && <span className="pill">{next.business}</span>}
          </div>
          <div className="muted">
            {ready.includes(next)
              ? <>Statement dated about <b>{shortDate(next.expected_next)}</b> ({when(next)}) — should be ready to download now.</>
              : <>Expected about <b>{shortDate(next.expected_next)}</b> ({when(next)}).</>}
          </div>
        </div>
      )}

      {state.data && (ready.length + soon.length) > 1 && (
        <table className="hometable">
          <thead>
            <tr><th>Account</th><th style={{ width: 52 }}>Entity</th><th style={{ width: 110 }}>Statement date</th><th style={{ width: 110 }}></th></tr>
          </thead>
          <tbody>
            {[...ready, ...soon].filter(r => r !== next).map((r, i) => (
              <tr key={i}>
                <td><b>{r.account}</b> <span className="muted">{String(r.kind || '').replace('_', ' ')}</span></td>
                <td>{r.business && <span className="pill">{r.business}</span>}</td>
                <td>{shortDate(r.expected_next)}</td>
                <td>{ready.includes(r)
                  ? <span className="pill hold">ready now</span>
                  : <span className="muted">{when(r)}</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {state.data && !next && <div className="muted">No statements expected.</div>}

      {state.data && (
        <p className="hint" style={{ margin: '8px 0 0' }}>
          {ready.length > 0
            ? `${plural(ready.length, 'statement')} should be available now. `
            : 'Nothing is waiting to be downloaded. '}
          {older.length > 0 && `${plural(older.length, 'older statement')} more than ${RECENT_DAYS} days overdue ${older.length === 1 ? 'is' : 'are'} left off — probably not available.`}
        </p>
      )}
    </div>
  )
}

/* ======================================================================
   Ledger integrity — one row per entity
   ====================================================================== */

function IntegrityCard({ state, live, go }) {
  const rows = state.data || []
  const rp = rows.reduce((a, r) => a + num(r.related_party), 0)
  const rpOk = Math.abs(rp) < 0.005
  const checks = (live.data || []).filter(l => num(l.n) > 0)

  const issues = r => {
    const out = []
    if (num(r.books_out_by) !== 0) out.push({ tone: 'bad', t: 'out of balance' })
    if (num(r.uncoded_n) > 0) out.push({ tone: 'warn', t: plural(num(r.uncoded_n), 'uncoded') })
    if (num(r.provisional_n) > 0) out.push({ tone: 'warn', t: plural(num(r.provisional_n), 'provisional') })
    if (num(r.clearing_n) > 0) out.push({ tone: 'warn', t: plural(num(r.clearing_n), 'clearing balance') })
    return out
  }

  return (
    <div className="card">
      <h2 className="homeh2">
        <span>Ledger integrity</span>
        <span className="muted homecount">each entity's general ledger, as it stands today</span>
      </h2>
      <Problem state={state} />

      {state.data && (
        <table className="hometable integ">
          <thead>
            <tr>
              <th>Ledger</th>
              <th style={{ width: 110 }}>Books</th>
              <th className="num" style={{ width: 90 }}>Uncoded</th>
              <th className="num" style={{ width: 96 }}>Provisionals</th>
              <th style={{ width: 210 }}>Clearing accounts</th>
              <th className="num" style={{ width: 130 }} title="Due to (−) or from (+) William, debit positive">Related party</th>
              <th style={{ width: 96 }}>Last entry</th>
              <th style={{ width: 120 }}>Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(r => {
              const is = issues(r)
              const bad = is.some(x => x.tone === 'bad')
              return (
                <tr key={r.business}>
                  <td>
                    <span className="pill">{r.business}</span> <b>{r.name}</b>
                    <div className="muted fine">
                      {Number(r.lines).toLocaleString('en-CA')} lines
                      {r.locked_through && <> · locked to {shortDate(r.locked_through)}</>}
                    </div>
                  </td>
                  <td>
                    {num(r.books_out_by) === 0
                      ? <span className="pos">✓ balances</span>
                      : <button className="linkish neg" onClick={() => go('bsheet')}>out by {signed(r.books_out_by)}</button>}
                  </td>
                  <td className="num">
                    {num(r.uncoded_n) > 0
                      ? <button className="linkish warnlink" onClick={() => go('allout')}>{r.uncoded_n}</button>
                      : <span className="muted">0</span>}
                  </td>
                  <td className="num">
                    {num(r.provisional_n) > 0
                      ? <button className="linkish warnlink" onClick={() => go('prov')}>{r.provisional_n}</button>
                      : <span className="muted">0</span>}
                  </td>
                  <td title={r.clearing_detail || 'Every clearing account is nil.'}>
                    {num(r.clearing_n) > 0
                      ? <button className="linkish" onClick={() => go('ledgerrec')}>
                          {plural(num(r.clearing_n), 'account')} · ${money(r.clearing_abs)}
                        </button>
                      : <span className="pos">✓ all nil</span>}
                  </td>
                  <td className="money">{r.related_party == null ? <span className="muted">—</span> : signed(r.related_party)}</td>
                  <td>{r.last_entry ? shortDate(r.last_entry) : <span className="muted">—</span>}</td>
                  <td>
                    {is.length === 0
                      ? <span className="pill soft">Clean</span>
                      : <span className={'pill ' + (bad ? 'bad' : 'hold')}>
                          {bad ? 'Out of balance' : plural(is.length, 'item') + ' open'}
                        </span>}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}

      {state.data && (
        <div className="integfoot">
          <div className={rpOk ? 'pos' : 'warnlink'}>
            {rpOk
              ? '✓ Related-party balances agree: what the businesses owe William equals what Personal shows.'
              : <>Related-party balances are out by <b>{signed(rp)}</b> — the businesses' due-to-William accounts and Personal's do not agree. </>}
            {!rpOk && <button className="linkish" onClick={() => go('ledger')}>Ledger details</button>}
          </div>
          <div className="muted fine">
            Clearing accounts should normally sit at nil; a balance is money in transit or something not yet matched.
            Hover a clearing figure to see which accounts.
          </div>
        </div>
      )}

      {live.err && <div className="err">{live.err}</div>}
      {checks.length > 0 && (
        <div className="livechecks">
          <div className="livechecks-head">Cross-ledger checks</div>
          {checks.map(c => (
            <div key={c.id} className="livecheck" title={c.detail}>
              <b className="warnlink">{Number(c.n).toLocaleString('en-CA')}</b>
              <span>{c.title}</span>
              <span className="muted fine">{c.detail}</span>
            </div>
          ))}
          <button className="linkish" onClick={() => go('reminders')}>Open Reminders</button>
        </div>
      )}
    </div>
  )
}

/* ======================================================================
   Bank reconciliation — how far each account has got
   ====================================================================== */

function BankRecCard({ state, go }) {
  const rows = state.data || []
  const t = today()

  const tot = rows.reduce((a, r) => ({
    p: a.p + num(r.periods), d: a.d + num(r.done),
    o: a.o + num(r.open_bank) + num(r.open_gl),
    off: a.off + (num(r.verify_off) > 0 ? 1 : 0),
  }), { p: 0, d: 0, o: 0, off: 0 })
  const upToDate = rows.filter(r => num(r.done) === num(r.periods))
  const behind = rows.filter(r => num(r.done) < num(r.periods))
  // Furthest behind: the oldest "reconciled through" date among accounts with work left.
  const worst = [...behind]
    .sort((a, b) => String(a.reconciled_through || '0000').localeCompare(String(b.reconciled_through || '0000')))
    .slice(0, 3)
  const stale = behind.filter(r => !r.last_finalised_at
    || daysBetween(String(r.last_finalised_at).slice(0, 10), t) > 30)

  const sorted = [...rows].sort((a, b) => {
    const pa = num(a.periods) ? num(a.done) / num(a.periods) : 1
    const pb = num(b.periods) ? num(b.done) / num(b.periods) : 1
    return pa - pb || String(a.account).localeCompare(String(b.account))
  })

  return (
    <div className="card">
      <h2 className="homeh2">
        <span>Bank reconciliation status</span>
        <button className="linkish" onClick={() => go('bankrecon')}>Bank reconciliation</button>
      </h2>
      <Problem state={state} />

      {state.data && (
        <>
          <div className="grid recstats">
            <div className="stat">
              <div className="n">{tot.p ? Math.round(100 * tot.d / tot.p) : 0}%</div>
              <div className="l">{tot.d} of {tot.p} periods complete</div>
              <div className="pbar"><i style={{ width: (tot.p ? 100 * tot.d / tot.p : 0) + '%' }} /></div>
            </div>
            <div className="stat">
              <div className={'n ' + (upToDate.length === rows.length ? 'pos' : '')}>{upToDate.length} / {rows.length}</div>
              <div className="l">accounts fully up to date</div>
            </div>
            <div className="stat">
              <div className={'n ' + (tot.o ? 'warn' : 'pos')}>{tot.o}</div>
              <div className="l">open items in unfinished periods</div>
              <div className="sub">bank and ledger sides together</div>
            </div>
            <div className="stat">
              <div className={'n ' + (tot.off ? 'neg' : 'pos')}>{tot.off}</div>
              <div className="l">accounts whose statement does not tie</div>
              <div className="sub">opening + movement ≠ closing</div>
            </div>
          </div>

          <p className="recsummary">
            {behind.length === 0
              ? 'Every account is reconciled to its latest statement.'
              : <>
                  {plural(behind.length, 'account')} still {behind.length === 1 ? 'has' : 'have'} periods to finish.
                  {worst.length > 0 && <> Furthest behind: {worst.map((r, i) => (
                    <span key={r.account}>{i > 0 && (i === worst.length - 1 ? ' and ' : ', ')}
                      <b>{r.account}</b> ({r.reconciled_through ? `done to ${shortDate(r.reconciled_through)}` : 'not started'})</span>
                  ))}.</>}
                  {stale.length > 0 && <> {plural(stale.length, 'account')} with work left {stale.length === 1 ? 'has' : 'have'} not been touched in over 30 days.</>}
                </>}
          </p>

          <table className="hometable">
            <thead>
              <tr>
                <th>Account</th>
                <th style={{ width: 52 }}>Entity</th>
                <th style={{ width: 170 }}>Periods complete</th>
                <th style={{ width: 110 }}>Done to</th>
                <th style={{ width: 150 }}>Next to finish</th>
                <th className="num" style={{ width: 80 }}>Open</th>
                <th style={{ width: 120 }}>Statement</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map(r => {
                const pct = num(r.periods) ? 100 * num(r.done) / num(r.periods) : 0
                const full = num(r.done) === num(r.periods)
                const open = num(r.open_bank) + num(r.open_gl)
                return (
                  <tr key={r.account} className="clickrow" onClick={() => go('bankrecon')}
                      title={r.last_finalised_at ? `Last finalised ${String(r.last_finalised_at).slice(0, 10)}` : 'Never finalised'}>
                    <td><b>{r.account}</b> <span className="muted">{String(r.kind || '').replace('_', ' ')}</span></td>
                    <td>{r.business && <span className="pill">{r.business}</span>}</td>
                    <td>
                      <span className="pbarwrap">
                        <span className="pbar sm"><i className={full ? 'full' : pct < 50 ? 'low' : ''} style={{ width: pct + '%' }} /></span>
                        <span className="muted fine">{r.done}/{r.periods}</span>
                      </span>
                    </td>
                    <td>{r.reconciled_through ? dm(r.reconciled_through) : <span className="muted">not started</span>}</td>
                    <td>{full
                      ? <span className="pos">✓ up to date</span>
                      : r.next_to ? `${dm(r.next_from)} – ${dm(r.next_to)}` : ''}</td>
                    <td className="num">{open ? <span title={`${r.open_bank} bank · ${r.open_gl} ledger`}>{open}</span> : <span className="muted">0</span>}</td>
                    <td>{num(r.verify_off) > 0
                      ? <span className="pill bad" title={`Difference ${signed(r.verify_difference)}`}>off {signed(r.verify_difference)}</span>
                      : num(r.verify_unparsed) > 0
                        ? <span className="pill">no balances</span>
                        : <span className="pos">✓ ties</span>}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </>
      )}
    </div>
  )
}

/* ======================================================================
   Payments due and processor reports
   ====================================================================== */

function PaymentsCard({ state, rows, go }) {
  const show = rows.slice(0, 8)
  return (
    <div className="card">
      <h2 className="homeh2">
        <span>Payments due — next 14 days</span>
        <button className="linkish" onClick={() => go('paydue')}>Payments due</button>
      </h2>
      <Problem state={state} />
      {state.data && rows.length === 0 && <div className="muted">Nothing due in the next 14 days, and nothing overdue.</div>}
      {show.length > 0 && (
        <table className="hometable">
          <tbody>
            {show.map(p => (
              <tr key={p.position_id + p.due_date}>
                <td><b>{p.name}</b> {p.business && <span className="pill">{p.business}</span>}</td>
                <td style={{ width: 92 }}>{shortDate(p.due_date)}</td>
                <td className="money" style={{ width: 92 }}>${money(p.min_due)}</td>
                <td style={{ width: 96 }}>
                  {p.status === 'overdue'
                    ? <span className="pill bad">overdue</span>
                    : p.status === 'due today'
                      ? <span className="pill hold">today</span>
                      : <span className="muted">{p.days_to_due}d</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {rows.length > show.length && <div className="muted fine" style={{ marginTop: 6 }}>+ {rows.length - show.length} more</div>}
    </div>
  )
}

function ReportsCard({ state, go }) {
  const rows = (state.data || []).filter(r => num(r.days_late) > 0)
    .sort((a, b) => num(b.days_late) - num(a.days_late))
  return (
    <div className="card">
      <h2 className="homeh2">
        <span>Processor reports to drop in</span>
        <button className="linkish" onClick={() => go('reminders')}>Reminders</button>
      </h2>
      <Problem state={state} />
      {state.data && rows.length === 0 && <div className="muted">Every expected processor report is in.</div>}
      {rows.length > 0 && (
        <table className="hometable">
          <tbody>
            {rows.slice(0, 8).map((r, i) => (
              <tr key={i}>
                <td><b>{r.processor}</b> <span className="pill">{r.business_code}</span></td>
                <td style={{ width: 120 }}>{r.period}</td>
                <td style={{ width: 90 }}><span className="pill hold">{r.days_late}d late</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {state.data && (
        <p className="hint" style={{ margin: '8px 0 0' }}>
          A missing report means a whole month of that business is absent from the figures. Drop it in the matching <code>_Inbox</code> folder and the sweep files it.
        </p>
      )}
    </div>
  )
}
