import { useState, useEffect, useCallback, useMemo, useRef } from "react"
import {
  Loader2, Search, IndianRupee, AlertTriangle, CheckCircle2, Info, History, Landmark,
} from "lucide-react"
import { toast } from "sonner"
import { adminAPI } from "@food/api"
import ManualEntries from "@food/components/admin/balance-sheet/ManualEntries"
import RiderStatement from "@food/components/admin/balance-sheet/RiderStatement"
import { Link } from "react-router-dom"

/**
 * What the platform owes each restaurant and rider for a period, and paying it.
 *
 * Distinct from the Withdrawals screens, which are requests coming in. This is
 * the other direction: pick a week, see what is outstanding, pay it, and have
 * the ledger record that it was paid so the same money is never paid twice.
 */

const money = (value) => {
  const n = Number(value) || 0
  return `${n < 0 ? "-" : ""}₹${Math.abs(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

// The calendar date as the admin sees it. toISOString() is UTC, and in India
// local midnight on Monday is still Sunday in UTC, so every week came out
// starting on the Sunday before.
const iso = (date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`

// Day boundaries in India time. Orders are placed in IST, so a "Z" range was
// moving 5½ hours of Monday morning into the previous week.
const IST = "+05:30"
const rangeParams = (period) => ({
  from: `${period.from}T00:00:00.000${IST}`,
  to: `${period.to}T23:59:59.999${IST}`,
})

/** Orders Monday to Sunday are paid on the following Monday. */
const payoutDateFor = (period) => {
  const day = new Date(`${period.to}T00:00:00`)
  day.setDate(day.getDate() + 1)
  return day.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric" })
}

/** Monday-to-Sunday containing `ref`, since payouts are described as weekly. */
const weekOf = (ref = new Date()) => {
  const start = new Date(ref)
  const weekday = (start.getDay() + 6) % 7 // Monday = 0
  start.setDate(start.getDate() - weekday)
  start.setHours(0, 0, 0, 0)
  const end = new Date(start)
  end.setDate(end.getDate() + 6)
  end.setHours(23, 59, 59, 999)
  return { from: iso(start), to: iso(end) }
}

const shiftWeeks = (period, weeks) => {
  const ref = new Date(`${period.from}T00:00:00`)
  ref.setDate(ref.getDate() + weeks * 7)
  return weekOf(ref)
}

export default function BalanceSheet() {
  const [tab, setTab] = useState("restaurants")
  const [period, setPeriod] = useState(() => weekOf())
  const [data, setData] = useState({ rows: [], totals: {} })
  const [loading, setLoading] = useState(true)
  const [payingId, setPayingId] = useState(null)
  const [search, setSearch] = useState("")
  const [history, setHistory] = useState([])
  const [showHistory, setShowHistory] = useState(false)
  const [statementFor, setStatementFor] = useState(null)
  const statementParams = useMemo(() => rangeParams(period), [period])

  // A failed load used to look exactly like an empty week ("Nothing
  // outstanding"), so an error read as riders having earned nothing.
  const [loadError, setLoadError] = useState("")
  // Only the latest request may fill the table: switching tab or week while an
  // earlier request is still out must not show the earlier answer.
  const requestSeq = useRef(0)

  const load = useCallback(async () => {
    const seq = ++requestSeq.current
    setLoading(true)
    setLoadError("")
    try {
      // The API takes a datetime range; the pickers are dates, so the end is
      // pushed to the last moment of that day or the final day pays nothing.
      const params = rangeParams(period)
      const res =
        tab === "restaurants"
          ? await adminAPI.getBalanceSheetRestaurants(params)
          : await adminAPI.getBalanceSheetRiders(params)
      if (seq !== requestSeq.current) return
      const payload = res?.data?.data ?? {}
      setData({ rows: payload.rows || [], totals: payload.totals || {} })
    } catch (error) {
      if (seq !== requestSeq.current) return
      setData({ rows: [], totals: {} })
      setLoadError(error?.response?.data?.message || error?.message || "Could not load the balance sheet")
    } finally {
      if (seq === requestSeq.current) setLoading(false)
    }
  }, [tab, period])

  useEffect(() => {
    load()
  }, [load])

  const loadHistory = async () => {
    try {
      const res = await adminAPI.getBalanceSheetHistory({
        entityType: tab === "restaurants" ? "restaurant" : "rider",
        limit: 25,
      })
      setHistory(res?.data?.data?.settlements || [])
      setShowHistory(true)
    } catch (error) {
      // The interceptor reports it; the panel just stays closed.
    }
  }

  const rows = useMemo(() => {
    const query = search.trim().toLowerCase()
    if (!query) return data.rows
    return data.rows.filter(
      (r) =>
        String(r.name || "").toLowerCase().includes(query) ||
        String(r.contact || "").toLowerCase().includes(query),
    )
  }, [data.rows, search])

  const payout = async (row) => {
    // Defaults to the full balance; an admin who paid less overrides it and
    // the rest stays outstanding rather than being written off silently.
    const entered = window.prompt(
      `Amount paid to ${row.name} for ${period.from} to ${period.to}:`,
      String(Math.abs(row.payable)),
    )
    if (entered === null) return

    const amount = Number(entered)
    if (!Number.isFinite(amount) || amount <= 0) {
      toast.error("Enter an amount greater than zero")
      return
    }

    const reference = window.prompt("Bank/UPI reference for this payout (optional):", "") || ""

    setPayingId(row.entityId)
    try {
      const res = await adminAPI.payoutBalance(row.entityType, row.entityId, {
        ...rangeParams(period),
        amount,
        reference,
      })
      const data = res?.data?.data ?? {}
      // Say what actually settled, not what was typed: a part payment closes
      // whole orders, so the two can differ and the admin needs to see which.
      if (data.partial) {
        toast.success(
          `Recorded ${money(data.amount)} for ${row.name} — ${money(data.remaining)} still outstanding`,
        )
      } else {
        toast.success(`Paid ${row.name} — ${money(data.amount)}`)
      }
      await load()
    } catch (error) {
      // Interceptor surfaces the reason; the row stays as it was.
    } finally {
      setPayingId(null)
    }
  }

  // Riders settle against their running account: the server works out what
  // to record (earnings kept from the COD cash, money paid, cash received) and
  // this shows that plan before anything is saved.
  const settleRider = async (row) => {
    const paying = row.payable > 0
    const suggested = paying ? row.payable : row.settleAmount ?? Math.abs(row.payable)
    const overpaidNote = row.overpaid > 0
      ? ` Of that, ${money(row.overpaid)} is an overpayment, which comes off their next earnings instead.`
      : ""
    const entered = window.prompt(
      paying
        ? `Amount you paid ${row.name} (bank/UPI). Balance owed to them: ${money(row.payable)}`
        : `Cash received from ${row.name}. They owe ${money(Math.abs(row.payable))}.${overpaidNote}\nEnter 0 if no cash changed hands and you only want to set their earnings against their cash.`,
      String(suggested),
    )
    if (entered === null) return
    const amount = Number(entered)
    if (!Number.isFinite(amount) || amount < 0) {
      toast.error("Enter an amount of zero or more")
      return
    }

    setPayingId(row.entityId)
    try {
      const previewRes = await adminAPI.payoutBalance("rider", row.entityId, { ...rangeParams(period), amount, dryRun: true })
      const preview = previewRes?.data?.data ?? {}
      const lines = [
        preview.offset > 0 && `• ${money(preview.offset)} of earnings kept out of the COD cash they hold`,
        preview.payRider > 0 && `• ${money(preview.payRider)} paid to the rider`,
        preview.collect > 0 && `• ${money(preview.collect)} cash received from the rider`,
        `\nBalance after: ${money(preview.after?.net ?? 0)} (owed to rider ${money(preview.after?.owedToRider ?? 0)}, cash held ${money(preview.after?.cashHeld ?? 0)})`,
      ].filter(Boolean)
      if (!window.confirm(`Record this for ${row.name}?\n\n${lines.join("\n")}`)) return

      const reference = amount > 0 ? window.prompt("Bank/UPI/receipt reference (optional):", "") || "" : ""
      const res = await adminAPI.payoutBalance("rider", row.entityId, { ...rangeParams(period), amount, reference })
      const done = res?.data?.data ?? {}
      toast.success(`${row.name} settled. Balance now ${money(done.account?.net ?? 0)}`)
      await load()
    } catch (error) {
      // The interceptor shows the server's reason; nothing was recorded.
    } finally {
      setPayingId(null)
    }
  }

  const isRestaurants = tab === "restaurants"
  const totals = data.totals || {}

  return (
    <div className="p-4 lg:p-6 bg-slate-50 min-h-screen">
      <div className="max-w-7xl mx-auto space-y-6">
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6">
          <div className="flex items-center gap-3 mb-2">
            <div className="w-10 h-10 rounded-lg bg-gradient-to-br from-teal-500 to-teal-700 flex items-center justify-center">
              <Landmark className="w-5 h-5 text-white" />
            </div>
            <h1 className="text-2xl font-bold text-slate-900">Balance Sheet</h1>
          </div>
          <p className="text-sm text-slate-600">
            What is still owed for a period, and paying it out. Separate from Withdrawals,
            which are requests coming the other way.
          </p>

          <div className="mt-5 pt-5 border-t border-slate-200 flex flex-wrap items-end gap-3">
            <div className="flex rounded-lg border border-slate-300 overflow-hidden">
              {[
                { id: "restaurants", label: "Restaurants" },
                { id: "riders", label: "Delivery Partners" },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  className={`px-4 py-2 text-sm font-medium transition-colors ${tab === t.id ? "bg-teal-700 text-white" : "bg-white text-slate-700 hover:bg-slate-100"}`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-1">
                From
              </label>
              <input
                type="date"
                value={period.from}
                onChange={(e) => setPeriod({ ...period, from: e.target.value })}
                className="text-sm rounded-lg border border-slate-300 px-3 py-2 bg-white"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-1">
                To
              </label>
              <input
                type="date"
                value={period.to}
                onChange={(e) => setPeriod({ ...period, to: e.target.value })}
                className="text-sm rounded-lg border border-slate-300 px-3 py-2 bg-white"
              />
            </div>

            <div className="flex gap-1.5">
              <button type="button" onClick={() => setPeriod(shiftWeeks(period, -1))} className="px-3 py-2 text-sm rounded-lg border border-slate-300 bg-white hover:bg-slate-100">
                ← Prev week
              </button>
              <button type="button" onClick={() => setPeriod(weekOf())} className="px-3 py-2 text-sm rounded-lg border border-slate-300 bg-white hover:bg-slate-100">
                This week
              </button>
              <button type="button" onClick={() => setPeriod(shiftWeeks(period, 1))} className="px-3 py-2 text-sm rounded-lg border border-slate-300 bg-white hover:bg-slate-100">
                Next week →
              </button>
            </div>

            <p className="text-xs text-slate-500 self-center">
              Payout date: <span className="font-semibold text-slate-700">{payoutDateFor(period)}</span>
            </p>

            <button type="button" onClick={loadHistory} className="ml-auto px-3 py-2 text-sm rounded-lg border border-slate-300 bg-white hover:bg-slate-100 flex items-center gap-1.5">
              <History className="w-4 h-4" /> Past payouts
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <Stat label={isRestaurants ? "Restaurants owed" : "Riders"} value={totals.entities ?? 0} />
          <Stat label={isRestaurants ? "Orders" : "Deliveries"} value={(isRestaurants ? totals.orders : totals.deliveries) ?? 0} />
          {!isRestaurants && (
            <>
              <Stat label="Riders earned this period" value={money(totals.periodTotal ?? 0)} />
              <Stat label="Trip pay" value={money(totals.tripPay ?? 0)} />
              <Stat label="Tips from customers" value={money(totals.tips ?? 0)} />
              <Stat label="Incentives + bonuses" value={money((totals.incentives ?? 0) + (totals.otherBonus ?? 0))} />
              <Stat label="Cancel pay + adjustments" value={money((totals.cancelPay ?? 0) + (totals.adjustments ?? 0))} />
            </>
          )}
          <Stat
            label={isRestaurants ? "Commission kept" : "Cash held by riders now"}
            value={money(isRestaurants ? totals.commission : totals.cashInHand)}
          />
          {isRestaurants ? (
            <Stat label="Total payable" value={money(totals.payable)} emphasis />
          ) : (
            <>
              <Stat label="To pay riders" value={money(totals.toPay ?? 0)} emphasis />
              <Stat label="To collect from riders" value={money(totals.toCollect ?? 0)} />
            </>
          )}
        </div>

        {!isRestaurants && totals.pendingIncentives > 0 && (
          <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-3">
            <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
            <p className="text-sm text-red-900">
              <strong>{totals.pendingIncentiveCount} incentive{totals.pendingIncentiveCount === 1 ? "" : "s"} worth {money(totals.pendingIncentives)}</strong>{" "}
              met their target but are not approved yet, so they are <strong>not in the balances below</strong>.
              Approve or reject them before paying:{" "}
              <Link to="/admin/food/delivery-partners/earning-addon-history" className="underline font-semibold">Earning Addon History</Link>.
            </p>
          </div>
        )}

        {!isRestaurants && (
          <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3">
            <Info className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <p className="text-sm text-amber-900">
              The period columns break down what each rider earned in the selected dates: trip pay, customer tips,
              cancellation pay, incentives, bonuses and adjustments. <strong>Final payable</strong> is the rider's
              account right now (same as the rider app): everything ever earned − everything already paid −
              pending withdrawal requests − <strong>COD cash they are still holding</strong>. Positive = pay the
              rider, negative = collect cash. Click <strong>Statement</strong> for the full order-wise breakdown.
            </p>
          </div>
        )}

        <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6">
          <div className="mb-4 relative max-w-sm">
            <input
              type="text"
              placeholder="Search by name or phone"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-10 pr-4 py-2.5 w-full text-sm rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-slate-400"
            />
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
          </div>

          {loading ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="w-8 h-8 animate-spin text-teal-600" />
            </div>
          ) : loadError ? (
            <div className="py-12 text-center">
              <p className="text-sm font-semibold text-red-600 mb-2">Couldn't load this period: {loadError}</p>
              <button type="button" onClick={load} className="px-4 py-2 text-sm rounded-lg bg-teal-600 text-white hover:bg-teal-700">
                Try again
              </button>
            </div>
          ) : rows.length === 0 ? (
            <div className="py-12 text-center">
              <CheckCircle2 className="w-8 h-8 text-emerald-500 mx-auto mb-2" />
              <p className="text-sm text-slate-600">Nothing outstanding for this period.</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-slate-50 border-b border-slate-200">
                  <tr>
                    <Th>{isRestaurants ? "Restaurant" : "Delivery Partner"}</Th>
                    <Th align="right">{isRestaurants ? "Orders" : "Deliveries"}</Th>
                    {isRestaurants ? (
                      <>
                        <Th align="right">Gross Sales</Th>
                        <Th align="right">Commission</Th>
                      </>
                    ) : (
                      <>
                        <Th align="right">Trip pay</Th>
                        <Th align="right">Tips</Th>
                        <Th align="right">Cancel pay</Th>
                        <Th align="right">Incentives</Th>
                        <Th align="right">Bonus / adj.</Th>
                        <Th align="right">Earned (period)</Th>
                        <Th align="right">COD cash (period)</Th>
                        <Th align="right">Paid (period)</Th>
                        <Th align="right">Owed to rider now</Th>
                        <Th align="right">Cash held now</Th>
                      </>
                    )}
                    <Th align="right">{isRestaurants ? "Payable" : "Final payable"}</Th>
                    <Th align="center">Action</Th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {rows.map((row) => (
                    <tr key={row.entityId} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <p className="text-sm font-medium text-slate-900">{row.name}</p>
                        <p className="text-xs text-slate-500">{row.contact}</p>
                        {!row.hasBankDetails && (
                          <span className="inline-flex items-center gap-1 mt-1 text-[11px] font-semibold text-amber-700">
                            <AlertTriangle className="w-3 h-3" /> No payout details on file
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right text-sm text-slate-700">
                        {isRestaurants ? row.orders : row.deliveries}
                      </td>
                      {isRestaurants ? (
                        <>
                          <td className="px-4 py-3 text-right text-sm text-slate-700">{money(row.grossSales)}</td>
                          <td className="px-4 py-3 text-right text-sm text-slate-700">{money(row.commission)}</td>
                        </>
                      ) : (
                        <>
                          <td className="px-4 py-3 text-right text-sm text-slate-700">{money(row.tripPay)}</td>
                          <td className="px-4 py-3 text-right text-sm text-slate-700">{money(row.tips)}</td>
                          <td className="px-4 py-3 text-right text-sm text-slate-700">{money(row.cancelPay)}</td>
                          <td className="px-4 py-3 text-right text-sm text-slate-700">
                            {money(row.incentives)}
                            {row.pendingIncentives > 0 && (
                              <span className="block text-[11px] text-red-600">+{money(row.pendingIncentives)} awaiting approval</span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-right text-sm text-slate-700">{money((row.otherBonus ?? 0) + (row.adjustments ?? 0))}</td>
                          <td className="px-4 py-3 text-right text-sm text-slate-900 font-semibold">{money(row.periodTotal)}</td>
                          <td className="px-4 py-3 text-right text-sm text-slate-700">{money(row.cashCollected)}</td>
                          <td className="px-4 py-3 text-right text-sm text-emerald-700">{money(row.paidThisWeek)}</td>
                          <td className="px-4 py-3 text-right text-sm text-slate-700">
                            {money(row.owedToRider)}
                            {row.pendingWithdrawals > 0 && (
                              <span className="block text-[11px] text-amber-700">+{money(row.pendingWithdrawals)} requested</span>
                            )}
                            {row.overpaid > 0 && (
                              <span className="block text-[11px] text-red-600">overpaid {money(row.overpaid)}</span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-right text-sm text-slate-700">{money(row.cashInHand)}</td>
                        </>
                      )}
                      <td className={`px-4 py-3 text-right text-sm font-bold ${row.payable < 0 ? "text-red-600" : "text-slate-900"}`}>
                        {money(row.payable)}
                        {!isRestaurants && row.payable !== 0 && (
                          <span className="block text-[11px] font-medium text-slate-500">
                            {row.payable > 0 ? "pay rider" : "collect from rider"}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-center whitespace-nowrap">
                        {!isRestaurants && (
                          <button
                            type="button"
                            onClick={() => setStatementFor(row)}
                            className="mr-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-100"
                          >
                            Statement
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={payingId === row.entityId || (!isRestaurants && row.payable === 0 && !(row.owedToRider > 0 && row.cashInHand > 0))}
                          onClick={() => (isRestaurants ? payout(row) : settleRider(row))}
                          className="px-3 py-1.5 text-xs font-medium rounded-lg bg-teal-700 text-white hover:bg-teal-800 disabled:opacity-60 inline-flex items-center gap-1"
                        >
                          {payingId === row.entityId ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <IndianRupee className="w-3.5 h-3.5" />
                          )}
                          {isRestaurants ? "Mark paid" : row.payable > 0 ? "Pay rider" : row.payable < 0 ? "Collect cash" : "Settled"}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {showHistory && (
          <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-bold text-slate-900">Past payouts</h2>
              <button type="button" onClick={() => setShowHistory(false)} className="text-sm text-slate-500 hover:text-slate-700">
                Hide
              </button>
            </div>
            {history.length === 0 ? (
              <p className="text-sm text-slate-500 py-4">No payouts recorded yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead className="bg-slate-50 border-b border-slate-200">
                    <tr>
                      <Th>Paid to</Th>
                      <Th>Period</Th>
                      <Th align="right">Amount</Th>
                      <Th align="right">Orders closed</Th>
                      <Th>Reference</Th>
                      <Th>Paid at</Th>
                      <Th>Recorded by</Th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {history.map((h) => (
                      <tr key={h.id}>
                        <td className="px-4 py-3 text-sm text-slate-900">
                          <span className="font-medium">{h.entityName || "Unknown"}</span>
                          <span className="block text-xs text-slate-500">{h.entityType === "rider" ? "Rider" : "Restaurant"}</span>
                        </td>
                        <td className="px-4 py-3 text-sm text-slate-700">
                          {h.periodStart ? new Date(h.periodStart).toLocaleDateString() : "—"} –{" "}
                          {h.periodEnd ? new Date(h.periodEnd).toLocaleDateString() : "—"}
                        </td>
                        <td className="px-4 py-3 text-right text-sm font-semibold text-slate-900">{money(h.amount)}</td>
                        <td className="px-4 py-3 text-right text-sm text-slate-700">{h.transactionsSettled ?? "—"}</td>
                        <td className="px-4 py-3 text-sm text-slate-600">
                          {h.payoutRef || "—"}
                          {h.kind === "cash_offset" && <span className="block text-[11px] text-slate-500">Earnings kept from COD cash</span>}
                          {h.kind === "paid_to_rider" && <span className="block text-[11px] text-emerald-700">Paid to rider</span>}
                        </td>
                        <td className="px-4 py-3 text-sm text-slate-600">
                          {h.processedAt ? new Date(h.processedAt).toLocaleString() : "—"}
                        </td>
                        <td className="px-4 py-3 text-sm text-slate-600">{h.processedByName || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* Beside the derived figures, never inside them: a payout total that
            quietly contains a hand-typed expense cannot be traced to orders. */}
        <ManualEntries className="mt-6" from={period.from} to={period.to} />

        {statementFor && (
          <RiderStatement
            rider={statementFor}
            params={statementParams}
            periodLabel={`${period.from} to ${period.to}`}
            onClose={() => setStatementFor(null)}
          />
        )}
      </div>
    </div>
  )
}

// Tailwind extracts class names statically, so `text-${align}` compiles to
// nothing. The three alignments are spelled out instead.
const ALIGN = { left: "text-left", right: "text-right", center: "text-center" }

const Th = ({ children, align = "left" }) => (
  <th className={`px-4 py-3 ${ALIGN[align] || ALIGN.left} text-[10px] font-bold text-slate-700 uppercase tracking-wider`}>
    {children}
  </th>
)

const Stat = ({ label, value, emphasis = false }) => (
  <div className={`rounded-xl border p-4 ${emphasis ? "border-teal-200 bg-teal-50" : "border-slate-200 bg-white"}`}>
    <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{label}</p>
    <p className={`mt-1 text-xl font-bold ${emphasis ? "text-teal-800" : "text-slate-900"}`}>{value}</p>
  </div>
)
