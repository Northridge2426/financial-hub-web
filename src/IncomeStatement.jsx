import { useEffect, useState } from 'react'
import { rpc, supabase } from './supabase.js'
import { today, yearStart } from './format.js'
import { useEntities } from './useEntities.js'
import { useReportGroups } from './useReportGroups.js'
import StatementTable from './StatementTable.jsx'
import PeriodPicker from './PeriodPicker.jsx'
import ProjectPicker from './ProjectPicker.jsx'

const ALL = '__ALL__'

export default function IncomeStatement() {
  const [biz, setBiz] = useState('')
  const [from, setFrom] = useState(yearStart())
  const [to, setTo] = useState(today())
  const [rows, setRows] = useState(null)
  const [err, setErr] = useState('')
  const entities = useEntities()
  const { groups, groupErr } = useReportGroups()
  // The filter is kept as the projects LEFT OUT, so every project — including
  // one added later — starts included, and an empty list means no filter.
  const [projects, setProjects] = useState([])
  const [excluded, setExcluded] = useState([])

  useEffect(() => {
    // inactive projects too: a line in an old period can still carry one
    supabase.from('projects').select('id,name,active').order('name')
      .then(({ data }) => setProjects(data || []))
  }, [])

  useEffect(() => {
    if (!biz) { setRows(null); return }
    setRows(null); setErr('')
    const all = biz === ALL
    const grp = groups.find(g => g.key === biz)
    if (biz.startsWith('grp:') && !grp) return        // groups still loading
    // One function for every scope, so a project filter means the same thing
    // whether the report is one entity, a proprietor group or all of them.
    rpc('income_statement_filtered', {
      p_from: from,
      p_to: to,
      p_codes: all ? null : grp ? grp.codes : [biz],
      p_exclude_projects: excluded.length ? excluded : null,
    })
      .then(d => setRows([...d].sort((a, b) =>
        (a.sort_order - b.sort_order) ||
        String(a.business || '').localeCompare(String(b.business || '')) ||
        String(a.number || '').localeCompare(String(b.number || '')))))
      .catch(e => setErr(e.message))
  }, [biz, from, to, groups, excluded])

  const grp = groups.find(g => g.key === biz)
  const all = biz === ALL
  const multi = all || !!grp
  const title = all ? 'Combined — all entities' : grp ? grp.label : biz
  const revenue = Number((rows || []).find(r => r.name === 'Total revenue')?.amount || 0)

  const kept = projects.filter(p => !excluded.includes(p.id)).map(p => p.id)
  const leftOut = projects.filter(p => excluded.includes(p.id)).map(p => p.name)
  const projSummary = !excluded.length ? 'All projects'
    : !kept.length ? 'No projects'
    : leftOut.length <= 2 ? 'All but ' + leftOut.join(', ')
    : `${kept.length} of ${projects.length} projects`

  return (
    <div className="page">
      <div className="bar">
        <select value={biz} onChange={e => setBiz(e.target.value)}>
          <option value="">Pick an entity…</option>
          <option value={ALL}>Combined — all entities</option>
          {groups.length > 0 && (
            <optgroup label="By proprietor">
              {groups.map(g => <option key={g.key} value={g.key}>{g.label}</option>)}
            </optgroup>
          )}
          {entities.map(b => <option key={b.code} value={b.code}>{b.code} — {b.name}</option>)}
        </select>
        <PeriodPicker from={from} to={to} onChange={p => { setFrom(p.from); setTo(p.to) }} />
        <label htmlFor="isFrom">From</label>
        <input id="isFrom" type="date" value={from} onChange={e => setFrom(e.target.value)} />
        <label htmlFor="isTo">To</label>
        <input id="isTo" type="date" value={to} onChange={e => setTo(e.target.value)} />
        <ProjectPicker projects={projects} value={kept} selectAll className="inbar"
                       summary={projSummary}
                       onChange={sel => setExcluded(projects.filter(p => !sel.includes(p.id)).map(p => p.id))} />
      </div>

      {err && <div className="err">{err}</div>}
      {!biz && <div className="card"><div className="muted">Pick an entity.</div></div>}
      {biz && !rows && !err && <div className="loading">Running…</div>}

      {rows && (
        <>
          <h2 className="rpt-title">
            {title} — income statement
          </h2>
          <div className="muted" style={{ marginBottom: 12, fontSize: 12 }}>
            {from} to {to}
            {leftOut.length > 0 && <> · excluding {leftOut.join(', ')}</>}
          </div>

          {revenue === 0 && (
            <div className="note bad">
              No revenue is booked for {all ? 'any entity' : grp ? 'these entities' : biz} in this period. Deposits are
              sitting in the clearing accounts — Square, Nayax, Stripe and EMT receivable — because
              the settlement reports that turn them into sales have not been entered. Expenses
              below are complete; the result is not.
            </div>
          )}

          <StatementTable rows={rows} sections={['Revenue', 'Expenses', 'Net']}
                          showBiz={multi} from={from} to={to} includeOpening={false}
                          excludeProjects={excluded} />

          {leftOut.length > 0 && (
            <p className="hint">
              Leaving a project out removes every line tagged with it — the whole amount, even
              where the same line is also tagged with a project you kept (the Starlink bill is a
              Cabin cost and a Kris cost, so leaving out either removes it). Lines with no project
              tag are always included.
            </p>
          )}

          {groupErr && (
            <p className="hint">Proprietor groups are unavailable — {groupErr}</p>
          )}

          {grp && (
            <p className="hint">
              {grp.label} is those sets of books added together, account by account — the
              same arithmetic as Combined, limited to {grp.codes.join(', ')}. Each row keeps
              its entity because an account number means a different account in each book;
              only the totals combine. Nothing is eliminated between them.
            </p>
          )}

          {all && (
            <p className="hint">
              Combined is the six sets of books added together, account by account — nothing is
              eliminated. Where one entity has paid another's cost the expense sits once, in the
              entity that bears it, so the total is not overstated; but a sale from one entity to
              another would be counted on both sides. An account number is not unique across the
              entities, which is why each row carries its own.
            </p>
          )}

          <p className="hint">
            Movement only — opening balances are excluded, so this is the year to date rather than
            the account's life.
          </p>
        </>
      )}
    </div>
  )
}
