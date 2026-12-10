import { useEffect, useMemo, useState } from 'react'
import { rpc } from './supabase.js'
import { money, shortDate } from './format.js'

/**
 * Year end — the Sage-style cycle, in three separate steps:
 *
 *   Start   opens the next year for posting. Nothing dated after the last started
 *           year can reach the ledger (the guard refuses it and says why).
 *   Close   closes every revenue and expense account into each entity's equity
 *           account, posted into the year itself and dated 31 December. Each close is
 *           its own numbered entry (YE2026-01, YE2026-02 …) and posts only what is
 *           still left after the closes before it; nothing earlier is ever replaced.
 *   Lock    closes once more, then refuses any posting, change or removal dated in
 *           the year. Unlock reverses it. Years lock oldest first, unlock newest first.
 *
 * Closing lines are kept out of every income statement (as openings are), so the
 * year's income statement still shows its results. Balances and ledgers include
 * them: after a close the 31 December balance sheet carries the year's earnings in
 * equity, and revenue and expense ledgers end the year at nil.
 */
export default function YearEnd() {
  const [years, setYears] = useState(null)
  const [equity, setEquity] = useState([])
  const [open, setOpen] = useState(null)       // year whose close is shown
  const [preview, setPreview] = useState(null)
  const [closes, setCloses] = useState([])
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState('')

  const load = async () => {
    try {
      const [y, e] = await Promise.all([rpc('fiscal_year_status'), rpc('year_end_equity_accounts')])
      setYears(y); setEquity(e)
      return y
    } catch (e) { setErr(e.message) }
  }
  const loadPreview = async year => {
    setPreview(null)
    try {
      const [p, c] = await Promise.all([rpc('year_end_preview', { p_year: year }),
                                        rpc('year_end_closes', { p_year: year })])
      setPreview(p); setCloses(c)
    }
    catch (e) { setErr(e.message) }
  }

  useEffect(() => {
    load().then(y => {
      // open on the oldest year that is not locked — the one being finished
      const pick = [...(y || [])].reverse().find(r => r.status !== 'locked' && !r.never_unlock)
      if (pick) { setOpen(pick.fiscal_year); loadPreview(pick.fiscal_year) }
    })
  }, [])

  async function act(key, fn, done) {
    setBusy(key); setErr(''); setMsg('')
    try {
      const res = await fn()
      setMsg(typeof res === 'string' ? res : done)
      await load()
      if (open) await loadPreview(open)
      return res
    } catch (e) { setErr(e.message); return null }
    finally { setBusy('') }
  }

  const byBiz = useMemo(() => {
    const m = {}
    for (const r of equity) (m[r.business] ||= { name: r.business_name, rows: [] }).rows.push(r)
    return m
  }, [equity])

  if (err && !years) return <div className="page"><div className="err">{err}</div></div>
  if (!years) return <div className="page"><div className="loading">Reading…</div></div>

  const newest = years[0]?.fiscal_year
  const next = newest + 1

  const looseEnds = y => {
    const out = []
    if (y.outstanding_items > 0)
      out.push(`${y.outstanding_items} transaction${y.outstanding_items === 1 ? '' : 's'} dated in ${y.fiscal_year} still uncoded (★ All outstanding) — once locked, the review queues stop showing them`)
    if (y.open_statements > 0)
      out.push(`${y.open_statements} statement${y.open_statements === 1 ? '' : 's'} ending in ${y.fiscal_year} not yet marked complete in Bank reconciliation`)
    return out
  }

  const start = () => {
    if (!globalThis.confirm(
      `Start ${next}?\n\nEntries dated in ${next} can then be posted. ${newest} stays open — ` +
      `you can keep working in both until you lock ${newest}.`)) return
    act('start', async () => `${await rpc('start_fiscal_year')} is started and open for entries.`)
  }

  const close = y => {
    setOpen(y.fiscal_year)
    act('close' + y.fiscal_year, async () => {
      const rows = await rpc('close_fiscal_year', { p_year: y.fiscal_year })
      return rows.length
        ? `Posted ${rows[0].adj_no}, dated 31 Dec ${y.fiscal_year}: ` +
          rows.map(r => `${r.business} ${money(r.net_closed)}`).join(' · ') + '.'
        : `Nothing left to close in ${y.fiscal_year} — no entry was posted.`
    })
  }

  const lock = y => {
    const loose = looseEnds(y)
    if (!globalThis.confirm(
      `Lock ${y.fiscal_year}?\n\n` +
      `Accounts will be closed out first: whatever is still on revenue and expense in every ` +
      `entity is closed into its equity account by a new closing entry dated 31 Dec ${y.fiscal_year}` +
      (y.closes > 0 ? ` (the ${y.closes} close${y.closes === 1 ? '' : 's'} already posted stay as they are; ` +
                      `if nothing has changed since, no new entry is needed)` : '') + `.\n\n` +
      `Then nothing dated in ${y.fiscal_year} can be posted, changed or removed until you unlock it.` +
      (loose.length ? `\n\nStill open in ${y.fiscal_year}:\n• ` + loose.join('\n• ') : ''))) return
    act('lock' + y.fiscal_year, async () => {
      const rows = await rpc('lock_fiscal_year', { p_year: y.fiscal_year })
      return `${y.fiscal_year} is locked.` + (rows.length
        ? ` First closed out with ${rows[0].adj_no}: ` + rows.map(r => `${r.business} ${money(r.net_closed)}`).join(' · ') + '.'
        : ' It was already fully closed, so no new closing entry was needed.')
    })
  }

  const unlock = y => {
    if (!globalThis.confirm(
      `Unlock ${y.fiscal_year}?\n\nPosting, changing and removing entries dated in ${y.fiscal_year} ` +
      `becomes possible again. Its closing entry stays as it is until you close or lock it again.`)) return
    act('unlock' + y.fiscal_year, () => rpc('unlock_fiscal_year', { p_year: y.fiscal_year }))
  }

  const cancel = y => {
    if (!globalThis.confirm(`Un-start ${y.fiscal_year}? Nothing is dated in it yet, so nothing is lost.`)) return
    act('cancel' + y.fiscal_year, () => rpc('cancel_fiscal_year', { p_year: y.fiscal_year }))
  }

  const setTarget = (biz, gl) =>
    act('eq' + biz, () => rpc('set_year_end_equity_account', { p_business: biz, p_gl: gl }))

  const statusPill = y => {
    if (y.status === 'locked') return <span className="pill bad">Locked</span>
    if (y.status === 'closed') return y.closing_stale
      ? <><span className="pill">Closed</span><span className="pill hold">changed since last close</span></>
      : <span className="pill soft">Closed</span>
    return <span className="pill">Open</span>
  }

  const shownYear = years.find(y => y.fiscal_year === open)

  return (
    <div className="page">
      <p className="hint">
        <b>Start</b> a year to post into it. <b>Close</b> a year to move what is on its revenue and
        expense accounts into each entity's equity account — a numbered entry dated 31 December. Close
        as often as you like: each close posts only what has changed since the last one, as its own
        entry. <b>Lock</b> it when it is finished: anything not yet closed is closed first, then nothing
        dated in the year can be posted, changed or removed until you unlock it. Income statements leave
        the closing entries out, so the year's results still show.
      </p>

      {err && <div className="err">{err}</div>}
      {msg && <div className="note good">{msg}</div>}

      <div className="bar">
        <button className="primary" disabled={!!busy} onClick={start}>
          {busy === 'start' ? 'Starting…' : `Start ${next}`}
        </button>
        <span className="muted" style={{ fontSize: 12 }}>
          Until {next} is started, nothing dated in it can be posted.
        </span>
      </div>

      <div className="card">
        <table>
          <thead>
            <tr>
              <th style={{ width: 70 }}>Year</th>
              <th style={{ width: 200 }}>Status</th>
              <th>Notes</th>
              <th style={{ width: 300 }} />
            </tr>
          </thead>
          <tbody>
            {years.map(y => {
              const loose = y.status === 'locked' ? [] : looseEnds(y)
              return (
                <tr key={y.fiscal_year}>
                  <td><b>{y.fiscal_year}</b></td>
                  <td>{statusPill(y)}</td>
                  <td style={{ fontSize: 12 }}>
                    <div className="muted">
                      {y.note}
                      {y.closes > 0 && <> · {y.closes} closing entr{y.closes === 1 ? 'y' : 'ies'}</>}
                      {y.closing_posted_at && y.status !== 'locked' &&
                        <>, last {shortDate(y.closing_posted_at.slice(0, 10))}</>}
                    </div>
                    {!y.next_started && y.status !== 'locked' &&
                      <div className="muted">Start {y.fiscal_year + 1} before locking {y.fiscal_year}.</div>}
                    {y.never_unlock &&
                      <div className="muted">Carried by its year-end trial balances; it cannot be unlocked.</div>}
                    {loose.map((l, i) => <div key={i} style={{ color: '#92400e' }}>{l}</div>)}
                  </td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    {y.status !== 'locked' && !y.never_unlock && (
                      <button onClick={() => { setOpen(y.fiscal_year); loadPreview(y.fiscal_year) }}
                              disabled={!!busy}>Show close</button>
                    )}{' '}
                    {y.can_close && (
                      <button disabled={!!busy} onClick={() => close(y)}>
                        {busy === 'close' + y.fiscal_year ? 'Closing…'
                          : y.status === 'closed' ? `Close ${y.fiscal_year} again` : `Close ${y.fiscal_year}`}
                      </button>
                    )}{' '}
                    {y.can_lock && (
                      <button className="primary" disabled={!!busy} onClick={() => lock(y)}>
                        {busy === 'lock' + y.fiscal_year ? 'Locking…' : `Lock ${y.fiscal_year}`}
                      </button>
                    )}
                    {y.can_unlock && (
                      <button disabled={!!busy} onClick={() => unlock(y)}>
                        {busy === 'unlock' + y.fiscal_year ? 'Unlocking…' : `Unlock ${y.fiscal_year}`}
                      </button>
                    )}
                    {y.can_cancel && (
                      <button disabled={!!busy} onClick={() => cancel(y)}>Un-start</button>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {shownYear && !shownYear.never_unlock && (
        <div className="card">
          <h2>
            Closing {open} — entries dated 31 December {open}
            {shownYear.status === 'open' && <span className="muted" style={{ fontWeight: 400 }}> · not closed yet; this is what a close would post</span>}
          </h2>
          {!preview ? <div className="loading">Reading…</div> : preview.length === 0
            ? <div className="muted">Nothing to close: no revenue or expense is dated in {open}.</div>
            : (
            <table>
              <thead>
                <tr>
                  <th style={{ width: 60 }}>Entity</th>
                  <th className="num">Revenue</th>
                  <th className="num">Expenses</th>
                  <th className="num">Net income</th>
                  <th style={{ width: 70 }} className="num">Accounts</th>
                  <th>Closes into</th>
                  <th className="num">Closed so far</th>
                  <th className="num">Still to close</th>
                </tr>
              </thead>
              <tbody>
                {preview.map(p => (
                  <tr key={p.business}>
                    <td><span className="pill">{p.business}</span></td>
                    <td className="money">{money(p.revenue)}</td>
                    <td className="money">{money(p.expenses)}</td>
                    <td className="money"><b>{money(p.net_income)}</b></td>
                    <td className="num muted">{p.accounts}</td>
                    <td>
                      {p.equity_number
                        ? <>{p.equity_number} {p.equity_name}</>
                        : <span style={{ color: '#991b1b' }}>{p.problem}</span>}
                    </td>
                    <td className="money">
                      {p.closes > 0 ? money(p.closed_net) : <span className="muted">—</span>}
                    </td>
                    <td className="money">
                      {Number(p.out_by) > 0.004
                        ? <span style={{ color: '#92400e' }}
                                title={Number(p.to_close) === 0
                                  ? `The net is already closed, but ${money(p.out_by)} still sits across individual accounts (summed account by account).`
                                  : undefined}>{money(p.to_close)}</span>
                        : <span className="muted">nil</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {closes.length > 0 && (
            <>
              <h2 style={{ marginTop: 14 }}>Closing entries posted</h2>
              <table>
                <thead>
                  <tr>
                    <th style={{ width: 110 }}>Entry</th>
                    <th style={{ width: 90 }}>Dated</th>
                    <th style={{ width: 60 }}>Entity</th>
                    <th className="num" style={{ width: 70 }}>Lines</th>
                    <th className="num">Closed to equity</th>
                    <th>Into</th>
                    <th>Posted</th>
                  </tr>
                </thead>
                <tbody>
                  {closes.map(c => (
                    <tr key={c.adj_no + c.business}>
                      <td><span className="pill soft">{c.adj_no}</span></td>
                      <td className="muted">{shortDate(c.entry_date)}</td>
                      <td><span className="pill">{c.business}</span></td>
                      <td className="num muted">{c.lines}</td>
                      <td className="money">{money(c.net_closed)}</td>
                      <td className="muted">{c.equity_number}</td>
                      <td className="muted" style={{ fontSize: 12 }}>
                        {shortDate(c.closed_at.slice(0, 10))} · {c.closed_by}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
          <p className="hint" style={{ margin: '8px 0 0' }}>
            Each close is its own entry in the general journal and the ledgers, numbered
            YE{open}-01, YE{open}-02 … and dated 31 December {open}. A later close posts only the
            difference; earlier ones are never changed.
          </p>
        </div>
      )}

      <div className="card">
        <h2>Where each entity's result is closed to</h2>
        <table>
          <tbody>
            {Object.entries(byBiz).map(([code, b]) => {
              const chosen = b.rows.find(r => r.chosen)
              return (
                <tr key={code}>
                  <td style={{ width: 60 }}><span className="pill">{code}</span></td>
                  <td style={{ width: 200 }} className="muted">{b.name}</td>
                  <td>
                    <select value={chosen?.gl_account_id || ''} disabled={busy === 'eq' + code}
                            onChange={e => e.target.value && setTarget(code, e.target.value)}>
                      {!chosen && <option value="">Choose an equity account…</option>}
                      {b.rows.map(r => (
                        <option key={r.gl_account_id} value={r.gl_account_id}>{r.number} {r.name}</option>
                      ))}
                    </select>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        <p className="hint" style={{ margin: '8px 0 0' }}>
          An entity with no equity account at all (House) is not listed; it has no revenue or expense
          of its own to close. Owner contributions and withdrawals are not closed — as in Sage, they stay
          where they are.
        </p>
      </div>
    </div>
  )
}
