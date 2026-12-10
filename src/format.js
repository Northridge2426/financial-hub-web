/** Shared formatting. Money must never reflow as digits change — see .money in styles.css. */

export const money = n =>
  Number(n || 0).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** Today as YYYY-MM-DD in local time. `toISOString()` would give UTC, which is
 *  tomorrow's date for part of every evening here. */
export const today = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** 2026-09-25 -> "Fri 25 Sep". Parsed as local, not UTC: `new Date('2026-09-25')`
 *  is midnight UTC, which reads as the previous day west of Greenwich. */
export const shortDate = iso => {
  if (!iso) return ''
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString('en-CA', {
    weekday: 'short', day: 'numeric', month: 'short',
  })
}

/** 1 January of the current calendar year — the default "from" for reports.
 *  Every entity's fiscal year is the calendar year. */
export const yearStart = () => `${new Date().getFullYear()}-01-01`

/** Where the hub's ledger begins. 2025 is carried only as closing balances. Fixed. */
export const BOOKS_START = '2026-01-01'

/** 1 January of the oldest year not yet locked — the default "from" for work
 *  queues, so a year that is still being finished stays in view after New Year.
 *  Loaded once at sign-in by App (open_year_start); until then, this year. */
let openYear = null
export const setOpenYearStart = d => { openYear = d || null }
export const openYearStart = () => openYear || yearStart()
