import { useEffect, useState } from "react"
import { Loader2, X, Download, AlertTriangle } from "lucide-react"
import { Link } from "react-router-dom"
import { adminAPI } from "@food/api"

/**
 * One rider's payout statement: how the balance is worked out from every
 * earning (trip pay, tips, cancel pay, incentives, bonuses, adjustments), then
 * the period order by order, so a payout can be traced to the money behind it.
 */

const money = (value) => {
  const n = Number(value) || 0
  return `${n < 0 ? "-" : ""}₹${Math.abs(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}
const day = (d) => (d ? new Date(d).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—")

const PAYOUT_LABEL = {
  paid: "Paid by admin",
  kept_from_cash: "Kept from COD cash",
  withdrawal: "Withdrawal approved",
  withdrawal_pending: "Withdrawal requested (pending)",
}

function downloadCsv(name, rows) {
  const head = ["Order", "Date", "Status", "Restaurant", "Payment", "Trip pay", "Tip at checkout", "Tip after delivery", "Cancel pay", "Total earned", "COD collected"]
  const lines = rows.map((o) => [o.orderId, new Date(o.date).toISOString(), o.status, o.restaurant, o.paymentMethod,
    o.tripPay, o.tipAtCheckout, o.tipAfterDelivery, o.cancelPay, o.total, o.codCollected])
  const csv = [head, ...lines].map((r) => r.map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(",")).join("\n")
  const a = document.createElement("a")
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }))
  a.download = `${name}-statement.csv`
  a.click()
  URL.revokeObjectURL(a.href)
}

export default function RiderStatement({ rider, params, periodLabel, onClose }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState("")

  useEffect(() => {
    let live = true
    adminAPI.getBalanceSheetRiderStatement(rider.entityId, params)
      .then((res) => live && setData(res?.data?.data ?? null))
      .catch((e) => live && setError(e?.response?.data?.message || e?.message || "Could not load the statement"))
    return () => { live = false }
  }, [rider.entityId, params])

  const s = data?.summary || {}
  const acc = data?.account || {}
  const life = acc.lifetime || {}

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-start justify-center overflow-y-auto p-4" onClick={onClose}>
      <div className="bg-white rounded-xl shadow-xl w-full max-w-5xl my-6" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between p-5 border-b border-slate-200">
          <div>
            <h2 className="text-lg font-bold text-slate-900">{rider.name} — payout statement</h2>
            <p className="text-xs text-slate-500">{rider.contact} · {periodLabel}</p>
          </div>
          <button type="button" onClick={onClose} className="p-1 rounded hover:bg-slate-100"><X className="w-5 h-5" /></button>
        </div>

        {!data && !error && <div className="py-16 flex justify-center"><Loader2 className="w-8 h-8 animate-spin text-teal-600" /></div>}
        {error && <p className="p-6 text-sm text-red-600">{error}</p>}

        {data && (
          <div className="p-5 space-y-6">
            {/* The final number and exactly how it is reached. */}
            <div className="grid md:grid-cols-2 gap-4">
              <div className="rounded-xl border border-slate-200 p-4">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-2">How the balance is worked out (all time)</p>
                <Line label={`Trip pay (${life.deliveries ?? 0} deliveries)`} value={life.tripPay} />
                <Line label="Tips from customers" value={life.tips} />
                <Line label="Cancellation pay" value={life.cancelPay} />
                <Line label="Incentives (earning add-ons)" value={life.incentives} />
                <Line label="Bonuses (admin, referral)" value={life.bonus} />
                <Line label="Adjustments" value={life.adjustments} />
                <Line label="Total earned" value={acc.totalEarned} strong border />
                <Line label="Already paid (payouts + withdrawals)" value={-(acc.paidOut || 0)} />
                <Line label="Withdrawal requests pending" value={-(acc.pendingWithdrawals || 0)} />
                <Line label="Owed to rider" value={acc.owedToRider} strong border />
                <Line label={`COD cash still held (collected ${money(life.cashCollected)} − deposited ${money(life.cashDeposited)})`} value={-(acc.cashHeld || 0)} />
                <div className={`mt-2 pt-2 border-t-2 border-slate-300 flex justify-between text-base font-bold ${acc.net < 0 ? "text-red-600" : "text-teal-800"}`}>
                  <span>{acc.net > 0 ? "Final amount to pay rider" : acc.net < 0 ? "Final amount to collect from rider" : "Settled"}</span>
                  <span>{money(Math.abs(acc.net || 0))}</span>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 p-4">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-2">This period</p>
                <Line label={`Trip pay (${s.deliveries ?? 0} deliveries)`} value={s.tripPay} />
                <Line label="Tips at checkout" value={s.tipAtCheckout} />
                <Line label="Tips after delivery" value={s.tipAfterDelivery} />
                <Line label="Cancellation pay" value={s.cancelPay} />
                <Line label="Incentives" value={s.incentives} />
                <Line label="Bonuses" value={s.bonus} />
                <Line label="Adjustments" value={s.adjustments} />
                <Line label="Earned this period" value={s.totalEarned} strong border />
                <Line label="Paid this period" value={s.paid} />
                <Line label="COD cash collected" value={s.codCollected} />
                <Line label="COD cash deposited" value={s.cashDeposited} />
                {data.pendingIncentives.length > 0 && (
                  <div className="mt-3 rounded-lg bg-amber-50 border border-amber-200 p-3 text-xs text-amber-900">
                    <p className="font-semibold flex items-center gap-1"><AlertTriangle className="w-3.5 h-3.5" /> Incentives waiting for approval — not in the balance yet</p>
                    {data.pendingIncentives.map((p) => (
                      <p key={p.id}>{p.title}: {money(p.amount)} (target met {day(p.completedAt)})</p>
                    ))}
                    <Link to="/admin/food/delivery-partners/earning-addon-history" className="underline font-medium">Approve in Earning Addon History</Link>
                  </div>
                )}
              </div>
            </div>

            <Section
              title={`Orders (${data.orders.length})`}
              action={data.orders.length > 0 && (
                <button type="button" onClick={() => downloadCsv(rider.name, data.orders)} className="text-xs px-2.5 py-1 rounded border border-slate-300 hover:bg-slate-100 inline-flex items-center gap-1">
                  <Download className="w-3.5 h-3.5" /> CSV
                </button>
              )}
              empty="No orders in this period."
              head={["Order", "Date", "Restaurant", "Payment", "Trip pay", "Tip (checkout)", "Tip (after)", "Cancel pay", "Earned", "COD collected"]}
              rows={data.orders.map((o) => [
                <span key="o" className="font-medium">{o.orderId}{o.status !== "delivered" && <span className="block text-[11px] text-red-600">{o.status.replace(/_/g, " ")}</span>}</span>,
                day(o.date), o.restaurant, o.paymentMethod,
                money(o.tripPay), money(o.tipAtCheckout), money(o.tipAfterDelivery), money(o.cancelPay),
                <strong key="t">{money(o.total)}</strong>, money(o.codCollected),
              ])}
            />

            <Section
              title="Incentives and bonuses"
              empty="None in this period."
              head={["Date", "Type", "Title", "Reference", "Amount"]}
              rows={data.bonuses.map((b) => [day(b.date), b.type === "incentive" ? "Incentive" : "Bonus", b.title, b.transactionId, money(b.amount)])}
            />

            {data.adjustments.length > 0 && (
              <Section
                title="Adjustments"
                head={["Date", "Description", "Amount"]}
                rows={data.adjustments.map((a) => [day(a.date), a.description, money(a.amount)])}
              />
            )}

            <Section
              title="Payouts and withdrawals"
              empty="Nothing paid in this period."
              head={["Date", "Type", "Reference", "Amount"]}
              rows={data.payouts.map((p) => [day(p.date), PAYOUT_LABEL[p.kind] || p.note, p.reference || "—", money(p.amount)])}
            />

            <Section
              title="COD cash deposited"
              empty="No deposits in this period."
              head={["Date", "Method", "Note", "Amount"]}
              rows={data.deposits.map((d) => [day(d.date), d.method, d.note || "—", money(d.amount)])}
            />
          </div>
        )}
      </div>
    </div>
  )
}

const Line = ({ label, value, strong = false, border = false }) => (
  <div className={`flex justify-between text-sm py-0.5 ${strong ? "font-semibold text-slate-900" : "text-slate-700"} ${border ? "mt-1 pt-1.5 border-t border-slate-200" : ""}`}>
    <span>{label}</span>
    <span>{money(value)}</span>
  </div>
)

function Section({ title, head, rows, empty, action }) {
  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <h3 className="text-sm font-bold text-slate-900">{title}</h3>
        {action}
      </div>
      {rows.length === 0 ? (
        <p className="text-xs text-slate-500">{empty}</p>
      ) : (
        <div className="overflow-x-auto border border-slate-200 rounded-lg max-h-96 overflow-y-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 sticky top-0">
              <tr>{head.map((h) => <th key={h} className="px-3 py-2 text-left font-bold text-slate-600 uppercase tracking-wide text-[10px]">{h}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((r, i) => (
                <tr key={i}>{r.map((c, j) => <td key={j} className="px-3 py-2 text-slate-700 whitespace-nowrap">{c}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
