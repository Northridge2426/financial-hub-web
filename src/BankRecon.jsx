import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase, rpc } from './supabase.js'
import { money } from './format.js'
import TxnEditor from './TxnEditor.jsx'

const num = v => Number(v) || 0
const signed = v => (num(v) < 0 ? '−$' : '$') + money(Math.abs(num(v)))

/**
 * Bank reconciliation — statement lines on one side, ledger lines on the other,
 * matched until nothing is left.
 *
 * Every write here is explicit. `bank_rec_complete` defaults to preview, so the
 * button that runs it shows you what it WOULD do; finalising is a separate,
 * deliberate second click. Nothing reconciles itself while you are reading.
 */
export default function BankRecon() {
  const [statements, setStatements] = useState(null)
  const [sid, setSid] = useState('')
  const [bank, setBank] = useState(null)
  const [glLines, setGlLines] = useState(null)
  const [summary, setSummary] = useState(null)
  const [outstanding, setOutstanding] = useState(null)
  const [pickBank, setPickBank] = useState([])
  const [pickGl, setPickGl] = useState([])
  const [preview, setPreview] = useState(null)
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState('')
  const [hideMatched, setHideMatched] = useState(true)
  const [acct, setAcct] = useState('')
  const [showDone, setShowDone] = useState(false)
  const [coding, setCoding] = useState(null)      // txn_id open for editing
  const [codingRow, setCodingRow] = useState(null)

  const loadStatements = useCallback(async () => {
    const { data, error } = await supabase.from('v_bank_rec_statements')
      .select('statement_id,account,kind,business,period_start,period_end,opening_balance,closing_balance,finalised,bank_items,bank_open,gl_items,gl_open')
      .order('finalised').order('period_end', { ascending: false })
    if (error) setErr(error.message); else setStatements(data || [])
  }, [])

  useEffect(() => { loadStatements() }, [loadStatements])

  const loadSides = useCallback(async () => {
    if (!sid) { setBank(null); setGlLines(null); setSummary(null); setOutstanding(null); return }
    setBank(null); setGlLines(null); setSummary(null); setOutstanding(null); setPreview(null)
    setPickBank([]); setPickGl([]); setErr('')
    try {
      // The totals are fetched on their own: if they fail, the lines still show and
      // matching still works. Bundling them made one permission error blank the page.
      const sumP = rpc('bank_rec_summary', { p_statement: sid })
        .then(sm => setSummary(sm && sm[0] ? sm[0] : false))
        .catch(e => { setSummary(false); setErr('Totals: ' + e.message) })
      // What is still open at the period end, each side — the items that carry over.
      const outP = rpc('bank_rec_outstanding', { p_statement: sid })
        .then(o => setOutstanding(o || []))
        .catch(e => { setOutstanding(false); setErr('Outstanding items: ' + e.message) })
      const [b, g] = await Promise.all([
        rpc('bank_rec_bank', { p_statement: sid }),
        rpc('bank_rec_gl', { p_statement: sid }),
      ])
      setBank(b); setGlLines(g)
      await Promise.all([sumP, outP])
    } catch (e) { setErr(e.message) }
  }, [sid])

  useEffect(() => { loadSides() }, [loadSides])

  const toggle = (setFn, id) =>
    setFn(p => p.includes(id) ? p.filter(x => x !== id) : [...p, id])

  async function act(name, fn) {
    setBusy(name); setErr(''); setMsg('')
    try {
      const res = await fn()
      setMsg(typeof res === 'string' ? res : 'Done.')
      await Promise.all([loadSides(), loadStatements()])
    } catch (e) { setErr(e.message) }
    setBusy('')
  }

  /**
   * Code a bank line without leaving the reconciliation.
   *
   * The alternative — a link into the review queues — loses the period you are
   * halfway through, and the transaction may not be in that queue's current
   * filter anyway. `web_txn_row` returns the row in exactly the shape the queue
   * editor expects, so the same editor opens here.
   */
  async function openCoding(txnId) {
    if (coding === txnId) { setCoding(null); setCodingRow(null); return }
    setCoding(txnId); setCodingRow(null); setErr('')
    try {
      const r = await rpc('web_txn_row', { p_txn: txnId })
      if (!r.length) { setErr('That line has no transaction behind it.'); setCoding(null); return }
      setCodingRow(r[0])
    } catch (e) { setErr(e.message); setCoding(null) }
  }

  async function runPreview() {
    setBusy('preview'); setErr(''); setMsg('')
    try {
      setPreview(await rpc('bank_rec_complete', { p_statement: sid, p_preview: true }))
    } catch (e) { setErr(e.message) }
    setBusy('')
  }

  /**
   * Finalise, then move straight on to the next open period on the same
   * account. Periods are worked oldest first, so the next one is the earliest
   * unfinalised period ending after this one. If there is none, stay on the
   * period just finalised (ticking "show completed" so the selector still
   * offers it) rather than blanking the pane.
   */
  async function finaliseAndAdvance() {
    const cur = st
    const next = forAccount.find(s => !s.finalised && s.statement_id !== sid
      && (s.period_end || '') > ((cur && cur.period_end) || ''))
    setBusy('finalise'); setErr(''); setMsg('')
    try {
      const res = await rpc('bank_rec_finalise', { p_statement: sid, p_note: 'Finalised on the web console' })
      const done = typeof res === 'string' ? res : 'Finalised.'
      await loadStatements()
      if (next) {
        setSid(next.statement_id)          // loadSides runs from the effect
        setMsg(`${done} Now on ${next.period_start} → ${next.period_end}.`)
      } else {
        setShowDone(true)
        await loadSides()
        setMsg(`${done} No later open period on this account.`)
      }
    } catch (e) { setErr(e.message) }
    setBusy('')
  }

  // One row per account, newest work first, with how much is left on it.
  const accountList = useMemo(() => {
    const m = new Map()
    for (const s of statements || []) {
      let a = m.get(s.account)
      if (!a) { a = { account: s.account, kind: s.kind, business: s.business, openPeriods: 0 }; m.set(s.account, a) }
      if (!s.finalised) a.openPeriods += 1
    }
    return [...m.values()].sort((x, y) => (y.openPeriods - x.openPeriods) || x.account.localeCompare(y.account))
  }, [statements])

  // Oldest first. A period is reconciled against the one before it — its
  // opening balance is the previous closing — so working newest-first means
  // finalising a period whose predecessor is still open, and any difference
  // found later has nowhere to go.
  const forAccount = useMemo(
    () => (statements || []).filter(s => s.account === acct)
                            .sort((a, z) => (a.period_end || '').localeCompare(z.period_end || '')),
    [statements, acct])

  const doneCount = forAccount.filter(s => s.finalised).length
  const periods = forAccount.filter(s => showDone || !s.finalised)

  const st = (statements || []).find(s => s.statement_id === sid)
  const selTotalBank = (bank || []).filter(r => pickBank.includes(r.txn_id))
    .reduce((a, r) => a + num(r.amount), 0)
  const selTotalGl = (glLines || []).filter(r => pickGl.includes(r.line_id))
    .reduce((a, r) => a + num(r.amount), 0)
  // `bank_rec_match` requires only that the two sides AGREE, and refuses an
  // empty selection on both. With one side empty that side sums to zero, so a
  // set on the other side that nets to zero is a valid match — a charge and its
  // reversal on the statement with nothing in the ledger, or the reverse. That
  // was always allowed in SQL; requiring both sides here was a UI invention.
  const selBalanced = (pickBank.length > 0 || pickGl.length > 0) &&
    Math.abs(selTotalBank - selTotalGl) < 0.005

  return (
    <div className="page">
      <p className="hint">
        Statement lines on one side, ledger lines on the other. Tick what belongs together and
        match it. Nothing here runs on its own — completing is previewed first and finalised
        separately.
      </p>

      {err && <div className="err">{err}</div>}
      {msg && <div className="note good">{msg}</div>}

      {!statements && <div className="loading">Reading…</div>}

      {/* Account first, then period. One list of every statement across every
          account ran to hundreds of entries in no order anyone could scan, and
          finalised periods — the ones you are least likely to want — sat in the
          middle of it. */}
      {statements && (
        <div className="bar">
          <label htmlFor="brAcct">Account</label>
          <select id="brAcct" value={acct} style={{ minWidth: 260 }}
                  onChange={e => { setAcct(e.target.value); setSid('') }}>
            <option value="">Pick an account…</option>
            {accountList.map(a => (
              <option key={a.account} value={a.account}>
                {a.account}
                {a.openPeriods ? ` · ${a.openPeriods} to do` : ' · all done'}
              </option>
            ))}
          </select>

          {acct && (
            <>
              <label htmlFor="brPeriod">Period</label>
              <select id="brPeriod" value={sid} style={{ minWidth: 300 }}
                      onChange={e => setSid(e.target.value)}>
                <option value="">Pick a period…</option>
                {periods.map(s => (
                  <option key={s.statement_id} value={s.statement_id}>
                    {s.finalised ? '✓ ' : ''}{s.period_start} → {s.period_end}
                    {num(s.bank_open) || num(s.gl_open)
                      ? ` · ${s.bank_open} bank / ${s.gl_open} ledger open` : ' · clear'}
                  </option>
                ))}
              </select>
              {doneCount > 0 && (
                <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                  <input type="checkbox" checked={showDone} style={{ width: 'auto' }}
                         onChange={e => {
                           setShowDone(e.target.checked)
                           // Unticking while a finalised period is open would leave
                           // the pane showing a period the selector no longer offers.
                           if (!e.target.checked && st && st.finalised) setSid('')
                         }} />
                  Show the {doneCount} completed
                </label>
              )}
            </>
          )}

          {sid && (
            <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
              <input type="checkbox" checked={hideMatched} style={{ width: 'auto' }}
                     onChange={e => setHideMatched(e.target.checked)} />
              Hide what's already matched
            </label>
          )}
        </div>
      )}

      {st && (
        <div className="grid" style={{ marginBottom: 14 }}>
          <div className="stat">
            <div className={'n ' + (num(st.bank_open) ? 'warn' : 'pos')}>{st.bank_open}</div>
            <div className="l">bank lines open</div>
          </div>
          <div className="stat">
            <div className={'n ' + (num(st.gl_open) ? 'warn' : 'pos')}>{st.gl_open}</div>
            <div className="l">ledger lines open</div>
          </div>
        </div>
      )}

      {sid && (
        <div className="bar">
          <button disabled={!!busy}
                  onClick={() => act('auto', () => rpc('bank_rec_auto', { p_statement: sid }))}>
            {busy === 'auto' ? 'Matching…' : 'Match the obvious ones'}
          </button>
          <button className="primary" disabled={!selBalanced || !!busy}
                  onClick={() => act('match', () => rpc('bank_rec_match', {
                    p_statement: sid, p_gl: pickGl, p_txn: pickBank,
                    p_note: 'Matched on the web console',
                  }))}>
            {busy === 'match' ? 'Matching…' : `Match ${pickGl.length} ledger ↔ ${pickBank.length} bank`}
          </button>
          {(pickBank.length > 0 || pickGl.length > 0) && (
            <span className={'muted ' + (selBalanced ? 'pos' : '')} style={{ fontSize: 12 }}>
              ledger {signed(selTotalGl)} vs bank {signed(selTotalBank)}
              {!selBalanced && (pickBank.length === 0 || pickGl.length === 0
                ? ' — one side only, so it has to net to zero'
                : ' — not equal')}
            </span>
          )}
          <span style={{ flex: 1 }} />
          {st && st.finalised ? (
            <>
              <span className="pill soft">finalised</span>
              {/* The console can undo this and the web app could not, which is
                  the asymmetry worth closing: it let you lock a period here and
                  then need the artifact to unlock it. */}
              <button disabled={!!busy}
                      title="Unlocks the period so lines can be matched again. Posts nothing and unmatches nothing."
                      onClick={() => {
                        if (!window.confirm(
                          `Reopen ${st.account} ${st.period_start} → ${st.period_end}?\n\n`
                          + 'The period stops being locked. Existing matches stay as they are.')) return
                        act('reopen', () => rpc('bank_rec_reopen', { p_statement: sid }))
                      }}>
                {busy === 'reopen' ? 'Reopening…' : 'Reopen this period'}
              </button>
            </>
          ) : (
            <button disabled={!!busy} onClick={runPreview}>
              {busy === 'preview' ? 'Checking…' : 'Preview completing it'}
            </button>
          )}
        </div>
      )}

      {preview && (
        <div className="note">
          <b>What completing would do</b>
          <table style={{ marginTop: 6 }}>
            <tbody>
              {preview.length === 0 && (
                <tr><td className="muted">Nothing left to do — it already ties.</td></tr>
              )}
              {preview.map((p, i) => (
                <tr key={i}>
                  <td style={{ width: 160 }}><b>{p.action}</b></td>
                  <td>{p.detail}</td>
                  <td className="money" style={{ width: 120 }}>
                    {num(p.amount) ? signed(p.amount) : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="bar" style={{ margin: '8px 0 0' }}>
            <button className="primary" disabled={!!busy}
                    onClick={finaliseAndAdvance}>
              {busy === 'finalise' ? 'Finalising…' : 'Finalise this period'}
            </button>
            <button onClick={() => setPreview(null)}>Cancel</button>
            <span className="muted" style={{ fontSize: 12 }}>
              Finalising locks the period. It can be reopened, but do it deliberately.
            </span>
          </div>
        </div>
      )}

      {sid && (!bank || !glLines) && <div className="loading">Reading both sides…</div>}

      {bank && glLines && <ReconciledBar s={summary} out={outstanding} />}

      {bank && glLines && (
        <div className="twocol">
          <div className="card">
            <h2>From the ledger</h2>
            <RecSummary side="ledger" s={summary} out={outstanding} periodEnd={st && st.period_end}
                        lines={glLines} idOf={r => r.line_id}
                        picked={pickGl} onPick={id => toggle(setPickGl, id)} />
            {!hideMatched && (
              <MatchedTable rows={glLines.filter(r => r.matched)} idOf={r => r.line_id}
                            dateOf={r => r.entry_date} busy={busy}
                            onUnmatch={id => act('unmatch', () => rpc('bank_rec_unmatch', { p_match: id }))} />
            )}
          </div>

          <div className="card">
            <h2>From the statement</h2>
            <RecSummary side="statement" s={summary} out={outstanding} periodEnd={st && st.period_end}
                        lines={bank} idOf={r => r.txn_id}
                        picked={pickBank} onPick={id => toggle(setPickBank, id)}
                        actions={r => (
                          <button style={{ padding: '1px 8px', fontSize: 11 }}
                                  title={r.has_entry
                                    ? 'Open the entry behind this line and correct it, without leaving the reconciliation.'
                                    : 'Nothing is posted against this line yet. Code it here.'}
                                  onClick={() => openCoding(r.txn_id)}>
                            {coding === r.txn_id ? 'close' : r.has_entry ? 'entry' : 'code'}
                          </button>
                        )}
                        expand={r => coding === r.txn_id && (
                          <>
                            {!codingRow && <div className="loading">Reading…</div>}
                            {codingRow && (
                              <TxnEditor txn={codingRow} kind="plain"
                                         onDone={() => { loadSides(); loadStatements() }} />
                            )}
                          </>
                        )} />
            {!hideMatched && (
              <MatchedTable rows={bank.filter(r => r.matched)} idOf={r => r.txn_id}
                            dateOf={r => r.txn_date} busy={busy}
                            onUnmatch={id => act('unmatch', () => rpc('bank_rec_unmatch', { p_match: id }))} />
            )}
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * One side of the reconciliation, as balances:
 *
 *   opening + this period's movement = closing
 *   closing − outstanding items      = reconciled balance
 *
 * Outstanding items are everything dated on or before the period end that has not
 * cleared in this period or an earlier one: unmatched lines, lines carried forward when
 * a period was completed, and lines that are matched in a LATER period (a charge dated
 * the 14th that the bank posts on the 15th). They are listed separately because they
 * carry over — each one clears in a later period. Once they are taken off, the ledger
 * and the statement should stand at the same figure; `ReconciledBar` compares the two.
 *
 * Totals come from `bank_rec_summary` and the list from `bank_rec_outstanding`, not
 * from the rows on screen, so "Hide what's already matched" cannot change them.
 *
 * Statement side also shows whether the statement adds up on its own (opening + its own
 * movement = its closing). Anything else means a bank line is missing or wrongly signed;
 * it is the same test completing refuses on.
 */
const STATE_LABEL = {
  'open': 'open',
  'carried forward': 'carried forward',
  'from an earlier period': 'from an earlier period',
}

function RecSummary({ side, s, out, periodEnd, lines, idOf, picked, onPick, actions, expand }) {
  if (s === false) return <div className="muted" style={{ fontSize: 12, marginBottom: 10 }}>Totals unavailable — see the message above.</div>
  if (!s) return <div className="muted" style={{ fontSize: 12, marginBottom: 10 }}>Working out the totals…</div>
  const st = side === 'statement'
  const v = k => num(s[(st ? 'stmt_' : 'gl_') + k])
  // Lines this period can still act on (open here, or carried in and not yet matched),
  // keyed by id, so the outstanding list carries the tick boxes and buttons itself.
  const live = new Map((lines || []).filter(r => !r.matched).map(r => [idOf(r), r]))
  let items = Array.isArray(out) ? out.filter(o => o.side === side) : null
  if (items) {
    // anything open on screen that the outstanding list does not cover still has to be reachable
    const seen = new Set(items.map(o => o.item_id))
    const extra = [...live.values()].filter(r => !seen.has(idOf(r))).map(r => ({
      side, item_id: idOf(r), item_date: r.entry_date || r.txn_date, ref: r.ref, descr: r.descr,
      amount: r.amount, state: r.carried_in ? 'from an earlier period' : 'open', clears_in: null }))
    items = [...items, ...extra]
  }
  const outTotal = round2((items || []).reduce((a, o) => a + num(o.amount), 0))
  const opening = v('opening'), closing = v('closing')
  const zero = x => Math.abs(x) < 0.005
  const who = st ? 'statement' : 'ledger'
  const row = (label, amount, opts = {}) => (
    <tr className={opts.total ? 'total' : ''}>
      <td className={opts.muted ? 'muted' : ''}>{label}</td>
      <td className={'money ' + (opts.cls || '')} style={{ width: 130 }}>{signed(amount)}</td>
    </tr>
  )
  return (
    <div style={{ marginBottom: 12 }}>
      <table>
        <tbody>
          {row(`Opening per ${who}`, opening)}
          {row('Movement this period', round2(closing - opening))}
          {row(`Closing per ${who}`, closing, { total: true })}
          {st && row(zero(v('variance')) ? 'Statement adds up on its own' : 'Statement does not add up by',
                     v('variance'), { cls: zero(v('variance')) ? 'pos' : 'neg', muted: zero(v('variance')) })}
        </tbody>
      </table>

      <div style={{ fontSize: 12, fontWeight: 600, margin: '10px 0 4px' }}>
        Outstanding at {periodEnd || 'period end'} — carries to the next period
        {items ? ` (${items.length})` : ''}
      </div>
      <table>
        <tbody>
          {out === false && <tr><td className="muted">Unavailable — see the message above.</td></tr>}
          {!items && out !== false && <tr><td className="muted">Reading…</td></tr>}
          {items && items.length === 0 && (
            <tr><td className="muted">None — everything to this date has cleared.</td></tr>
          )}
          {(items || []).map(o => {
            const r = live.get(o.item_id)          // present only if it can be matched here
            const more = r && expand ? expand(r) : null
            return [
              <tr key={o.item_id}>
                <td style={{ width: 28 }}>
                  {r && <input type="checkbox" checked={(picked || []).includes(o.item_id)}
                               onChange={() => onPick && onPick(o.item_id)} />}
                </td>
                <td style={{ width: 92 }}>{o.item_date}</td>
                <td style={{ width: 76 }} className="muted">{o.ref || ''}</td>
                <td>
                  {o.descr}{' '}
                  <span className={'pill ' + (o.state === 'open' ? 'hold' : 'soft')}
                        title={o.state === 'clears later'
                          ? 'Matched in the period ending ' + o.clears_in + ' — not yet on the other side at this date.'
                          : undefined}>
                    {o.state === 'clears later' ? `clears ${o.clears_in}` : (STATE_LABEL[o.state] || o.state)}
                  </span>
                  {r && r.has_entry === false && <span className="pill hold">no entry</span>}
                </td>
                <td className="money" style={{ width: 110 }}>{signed(o.amount)}</td>
                <td style={{ width: 62 }}>{r && actions ? actions(r) : null}</td>
              </tr>,
              more && (
                <tr key={o.item_id + '-x'} className="expand">
                  <td colSpan={6}>{more}</td>
                </tr>
              ),
            ]
          })}
        </tbody>
      </table>

      <table style={{ marginTop: 6 }}>
        <tbody>
          {row('Less outstanding items', -outTotal, { muted: zero(outTotal) })}
          {row(`Reconciled ${who} balance`, round2(closing - outTotal), { total: true })}
        </tbody>
      </table>
    </div>
  )
}

/**
 * The one test that matters once outstanding items are set aside: the ledger's
 * reconciled balance and the statement's must be the same. A difference here is not
 * timing — it is something missing, doubled or mis-dated, or an opening balance that
 * does not match the bank.
 */
function ReconciledBar({ s, out }) {
  if (!s || !Array.isArray(out)) return null
  const tot = side => out.filter(o => o.side === side).reduce((a, o) => a + num(o.amount), 0)
  const gl = round2(num(s.gl_closing) - tot('ledger'))
  const stmt = round2(num(s.stmt_closing) - tot('statement'))
  const diff = round2(gl - stmt)
  const ok = Math.abs(diff) < 0.005
  return (
    <div className={'note ' + (ok ? 'good' : '')} style={{ marginBottom: 12 }}>
      Reconciled balance — ledger <b>{signed(gl)}</b>, statement <b>{signed(stmt)}</b>
      {ok ? ' — they agree.'
          : <> — <span className="neg">difference {signed(diff)}</span>, not explained by outstanding items.</>}
    </div>
  )
}

/**
 * Lines already matched in this period, shown only when "Hide what's already matched"
 * is unticked — the place to break a match. Everything still open lives in the
 * outstanding list above, with its tick box and buttons.
 */
function MatchedTable({ rows, idOf, dateOf, busy, onUnmatch }) {
  return (
    <>
      <div style={{ fontSize: 12, fontWeight: 600, margin: '10px 0 4px' }}>
        Matched this period ({rows.length})
      </div>
      <table>
        <tbody>
          {rows.length === 0 && <tr><td className="muted">Nothing matched yet.</td></tr>}
          {rows.map(r => (
            <tr key={idOf(r)} className="muted">
              <td style={{ width: 92 }}>{dateOf(r)}</td>
              <td style={{ width: 76 }}>{r.ref || ''}</td>
              <td>
                {r.descr}
                {r.carried_in && <span className="pill hold" title="From an earlier period.">carried in</span>}
              </td>
              <td className="money" style={{ width: 110 }}>{signed(r.amount)}</td>
              <td style={{ width: 62 }}>
                {r.match_id && (
                  <button disabled={!!busy} style={{ padding: '1px 8px', fontSize: 11 }}
                          title="Breaks this match and puts both sides back on the outstanding list. Posts nothing."
                          onClick={() => onUnmatch(r.match_id)}>
                    unmatch
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  )
}

const round2 = x => Math.round(x * 100) / 100
