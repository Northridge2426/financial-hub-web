import { useCallback, useEffect, useState } from 'react'
import { rpc } from './supabase.js'
import { money } from './format.js'
import DocLink, { docTypeLabel } from './DocLink.jsx'
import ThisIsA from './ThisIsA.jsx'

const num = v => Number(v) || 0

/**
 * Every supporting document for one transaction, and the "This is a …" control
 * that says what each one is.
 *
 * The classifier is how a row leaves a queue it is wrongly in. Saying a payment
 * is a transfer moves it to the transfers queue; saying a document is an AP
 * statement moves it to document matching. Nothing is booked — it only states
 * what the thing is.
 *
 * Only documents attached to THIS transaction can be reclassified. One filed
 * against the journal entry belongs to that entry, not to this row.
 *
 * TAGS (18 Dec 2026). Each document's type is its button: "Invoice", "Receipt",
 * "Statement" — click it to open the file (or copy its path, per the Documents
 * switch). A file kept WITH a document (document_attachments — the email behind
 * an invoice) is a second tag on the same row, not a row of its own, so one
 * document can read Invoice + Email.
 */

/** web_document_rows adds `attached_to`; until it exists, fall back to the old call. */
async function fetchRows(txnId) {
  try {
    return await rpc('web_document_rows', { p_txn: txnId })
  } catch (e) {
    if (!/web_document_rows|function|schema cache/i.test(e.message || '')) throw e
    return rpc('web_transaction_documents', { p_txn: txnId })
  }
}

/** Main documents, each carrying the files kept with it. */
function group(rows) {
  const extras = new Map()
  const main = []
  for (const d of rows || []) {
    if (d.attached_to) {
      if (!extras.has(d.attached_to)) extras.set(d.attached_to, [])
      extras.get(d.attached_to).push(d)
    } else main.push(d)
  }
  // Older function: attachments come back as their own rows with no receipt id
  // and a label "vendor — filename". Leave them as rows rather than guess.
  return main.map(d => ({ ...d, extras: (d.receipt_id && extras.get(d.receipt_id)) || [] }))
}

export function DocTags({ d }) {
  const tip = [d.label, d.reference].filter(Boolean).join(' · ')
  return (
    <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 2 }}>
      {d.has_file
        ? <DocLink path={d.path} label={docTypeLabel(d.kind)} title={tip} />
        : <span className="pill hold"
                title="Recorded from an email — vendor, date and amount only. No file was ever saved.">
            {docTypeLabel(d.kind)} · no file
          </span>}
      {(d.extras || []).map((x, i) => (
        <DocLink key={i} path={x.path} label={docTypeLabel(x.kind)} title={x.label} />
      ))}
    </span>
  )
}

export default function DocumentList({ txnId, onChanged, onCount, readOnly = false }) {
  const [docs, setDocs] = useState(null)
  const [err, setErr] = useState('')

  const load = useCallback(async () => {
    setErr('')
    try {
      const d = group(await fetchRows(txnId))
      setDocs(d)
      if (onCount) onCount(documentsCount(d))
    } catch (e) { setErr(e.message) }
  }, [txnId, onCount])

  useEffect(() => { setDocs(null); load() }, [load])

  if (err && !docs) return <div className="err">{err}</div>
  if (!docs) return <div className="loading">Reading documents…</div>
  if (!docs.length) return <div className="muted">No source document attached.</div>

  return (
    <div>
      {err && <div className="err">{err}</div>}

      <table>
        <tbody>
          {docs.map((d, i) => (
            <tr key={i}>
              <td style={{ width: 190 }}><DocTags d={d} /></td>
              <td>
                {d.label}
                {d.reference && <span className="muted"> · {d.reference}</span>}
                {!d.own_transaction && d.kind !== 'statement' && (
                  <span className="muted" style={{ fontSize: 11 }}> · filed against the journal entry</span>
                )}

                {!readOnly && d.own_transaction && d.receipt_id && (
                  <ThisIsA txnId={txnId} receiptId={d.receipt_id}
                           value={d.reviewer_class}
                           onDone={async () => { await load(); if (onChanged) onChanged() }} />
                )}
              </td>
              <td style={{ width: 96 }} className="muted">{d.doc_date || ''}</td>
              <td className="money" style={{ width: 110 }}>
                {num(d.amount) ? '$' + money(d.amount) : ''}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** For the shut header: "3 documents · 1 with no file". */
export function documentsCount(docs) {
  if (!docs || !docs.length) return ''
  const missing = docs.filter(d => !d.has_file).length
  return `${docs.length} document${docs.length === 1 ? '' : 's'}`
       + (missing ? ` · ${missing} with no file` : '')
}
