import { useEffect, useState } from "react"
import { Link } from "react-router-dom"
import { toast } from "sonner"
import { Loader2, Save } from "lucide-react"
import { adminAPI } from "@food/api"
import { MultiOrderBanner, useMultiOrderSwitch } from "@food/components/admin/orders/MultiOrderSwitch"

/**
 * Dispatch Settings: how orders get a rider.
 *
 * Automatic: offered to nearby online riders, first to accept wins.
 * Manual: nothing is offered; an admin assigns each order from Assign Rider.
 * A platform-wide default (super admin) and a per-zone override.
 */

const errText = (e, f) => e?.response?.data?.message || e?.message || f
const dataOf = (res) => res?.data?.data ?? res?.data ?? {}

const MANUAL_WARNING = (where) =>
  `New orders ${where} won't be offered to riders. Someone must assign each order from Order Management → Assign Rider, or it won't be delivered.\n\nContinue?`

export default function DispatchSettings() {
  const [data, setData] = useState(null)
  const [form, setForm] = useState({ dispatchMode: "auto", riderAcceptWindowSeconds: 45, manualAcceptWindowSeconds: 120, manualQueueAlertMinutes: 5, maxActiveOrdersPerRider: 1, riderPayCancelAtRestaurant: 10, multiOrderVacantRadiusKm: 4, multiOrderSameCustomerMinutes: 15 })
  const [saving, setSaving] = useState("")

  const load = async () => {
    try {
      const d = dataOf(await adminAPI.getDispatchSettings())
      setData(d)
      setForm({
        dispatchMode: d.dispatchMode || "auto",
        riderAcceptWindowSeconds: d.riderAcceptWindowSeconds || 45,
        manualAcceptWindowSeconds: d.manualAcceptWindowSeconds || 120,
        manualQueueAlertMinutes: d.manualQueueAlertMinutes || 5,
        maxActiveOrdersPerRider: d.maxActiveOrdersPerRider || 1,
        riderPayCancelAtRestaurant: d.riderPayCancelAtRestaurant ?? 10,
        multiOrderVacantRadiusKm: d.multiOrderVacantRadiusKm ?? 4,
        multiOrderSameCustomerMinutes: d.multiOrderSameCustomerMinutes ?? 15,
      })
    } catch (e) {
      toast.error(errText(e, "Could not load dispatch settings"))
    }
  }
  useEffect(() => {
    load()
  }, [])

  // Multi-orders kill switch: saves straight away, on its own.
  const multi = useMultiOrderSwitch({ initial: data, onChange: setData, selfLoad: false })

  const saveGlobal = async () => {
    if (form.dispatchMode === "manual" && data?.dispatchMode !== "manual" && !window.confirm(MANUAL_WARNING("in every zone that follows the default"))) return
    try {
      setSaving("global")
      setData(dataOf(await adminAPI.updateDispatchSettings({
        dispatchMode: form.dispatchMode,
        riderAcceptWindowSeconds: Number(form.riderAcceptWindowSeconds),
        manualAcceptWindowSeconds: Number(form.manualAcceptWindowSeconds),
        manualQueueAlertMinutes: Number(form.manualQueueAlertMinutes),
        maxActiveOrdersPerRider: Number(form.maxActiveOrdersPerRider),
        riderPayCancelAtRestaurant: Number(form.riderPayCancelAtRestaurant),
        multiOrderVacantRadiusKm: Number(form.multiOrderVacantRadiusKm),
        multiOrderSameCustomerMinutes: Math.round(Number(form.multiOrderSameCustomerMinutes)),
      })))
      toast.success("Dispatch settings saved")
    } catch (e) {
      toast.error(errText(e, "Could not save"))
    } finally {
      setSaving("")
    }
  }

  const setZone = async (zone, value) => {
    const mode = value === "default" ? null : value
    const effective = mode || data?.dispatchMode
    if (effective === "manual" && zone.effectiveMode !== "manual" && !window.confirm(MANUAL_WARNING(`in ${zone.name}`))) return
    try {
      setSaving(zone.id)
      await adminAPI.updateZoneDispatchMode(zone.id, mode)
      toast.success(`${zone.name}: ${effective === "manual" ? "manual" : "automatic"} assignment`)
      await load()
    } catch (e) {
      toast.error(errText(e, "Could not change the zone"))
    } finally {
      setSaving("")
    }
  }

  if (!data) {
    return (
      <div className="flex h-[320px] items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-slate-400" />
      </div>
    )
  }

  return (
    <div className="p-3 lg:p-6 bg-slate-50 min-h-screen">
      <div className="max-w-4xl mx-auto space-y-4">
        <div className="bg-white rounded-xl border border-slate-200 p-5">
          <h1 className="text-xl font-bold text-slate-900">Dispatch Settings</h1>
          <p className="text-sm text-slate-500 mt-1">
            <b>Automatic</b>: orders are offered to nearby online riders and the first to accept gets it.{" "}
            <b>Manual</b>: nothing is offered — an admin assigns each order from{" "}
            <Link to="/admin/food/dispatch/assign" className="text-blue-600 underline">Assign Rider</Link>.
          </p>
        </div>

        <MultiOrderBanner enabled={multi.enabled} saving={multi.saving} onToggle={multi.setEnabled} />

        <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
          <h2 className="text-base font-semibold text-slate-900">Platform default</h2>
          <div className="flex flex-wrap gap-2">
            {["auto", "manual"].map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setForm((f) => ({ ...f, dispatchMode: m }))}
                className={`px-4 py-2 rounded-lg text-sm border ${form.dispatchMode === m ? "bg-blue-600 text-white border-blue-600" : "bg-white text-slate-700 border-slate-300"}`}
              >
                {m === "auto" ? "Automatic" : "Manual"}
              </button>
            ))}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-sm text-slate-700">
              Rider must accept an automatic offer within (seconds)
              <input
                type="number"
                min="15"
                max="300"
                value={form.riderAcceptWindowSeconds}
                onChange={(e) => setForm((f) => ({ ...f, riderAcceptWindowSeconds: e.target.value }))}
                className="mt-1 w-full px-3 py-2 text-sm rounded-lg border border-slate-300"
              />
              <span className="block text-xs text-slate-400 mt-1">Each order goes to one rider at a time, nearest first. No answer in this time and it moves to the next rider.</span>
            </label>
            <label className="text-sm text-slate-700">
              Rider must accept an admin assignment within (seconds)
              <input
                type="number"
                min="30"
                max="900"
                value={form.manualAcceptWindowSeconds}
                onChange={(e) => setForm((f) => ({ ...f, manualAcceptWindowSeconds: e.target.value }))}
                className="mt-1 w-full px-3 py-2 text-sm rounded-lg border border-slate-300"
              />
            </label>
            <label className="text-sm text-slate-700">
              Remind admins when an order waits longer than (minutes)
              <input
                type="number"
                min="1"
                max="120"
                value={form.manualQueueAlertMinutes}
                onChange={(e) => setForm((f) => ({ ...f, manualQueueAlertMinutes: e.target.value }))}
                className="mt-1 w-full px-3 py-2 text-sm rounded-lg border border-slate-300"
              />
            </label>
            <label className="text-sm text-slate-700">
              Orders one rider can carry at once
              <input
                type="number"
                min="1"
                max="5"
                value={form.maxActiveOrdersPerRider}
                onChange={(e) => setForm((f) => ({ ...f, maxActiveOrdersPerRider: e.target.value }))}
                className="mt-1 w-full px-3 py-2 text-sm rounded-lg border border-slate-300"
              />
              <span className="block text-xs text-slate-400 mt-1">1 = one trip at a time. Raise it at peak time so a rider on a trip can still be offered or assigned another order (needs the latest rider app).</span>
            </label>
            <label className="text-sm text-slate-700">
              Free-rider radius (km, road distance)
              <input
                type="number"
                min="0.5"
                max="20"
                step="0.5"
                value={form.multiOrderVacantRadiusKm}
                onChange={(e) => setForm((f) => ({ ...f, multiOrderVacantRadiusKm: e.target.value }))}
                className="mt-1 w-full px-3 py-2 text-sm rounded-lg border border-slate-300"
              />
              <span className="block text-xs text-slate-400 mt-1">If a rider with no order is within this road distance of the restaurant, the order goes to them instead of being added to a busy rider.</span>
            </label>
            <label className="text-sm text-slate-700">
              Same-customer window (minutes)
              <input
                type="number"
                min="0"
                max="120"
                step="1"
                value={form.multiOrderSameCustomerMinutes}
                onChange={(e) => setForm((f) => ({ ...f, multiOrderSameCustomerMinutes: e.target.value }))}
                className="mt-1 w-full px-3 py-2 text-sm rounded-lg border border-slate-300"
              />
              <span className="block text-xs text-slate-400 mt-1">Orders from the same customer placed within this many minutes can go to the rider already carrying their first order.</span>
            </label>
            <label className="text-sm text-slate-700">
              Rider pay when an order is cancelled after the rider reached the restaurant (₹)
              <input
                type="number"
                min="0"
                max="500"
                value={form.riderPayCancelAtRestaurant}
                onChange={(e) => setForm((f) => ({ ...f, riderPayCancelAtRestaurant: e.target.value }))}
                className="mt-1 w-full px-3 py-2 text-sm rounded-lg border border-slate-300"
              />
              <span className="block text-xs text-slate-400 mt-1">Paid by the platform. Cancelled before the rider reached the restaurant: nothing. After pickup: the full trip pay, which you can change on the order (₹0 if it was the rider's fault).</span>
            </label>
          </div>
          <div className="flex justify-end">
            <button
              type="button"
              onClick={saveGlobal}
              disabled={saving === "global"}
              className="px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-medium inline-flex items-center gap-2 disabled:opacity-60"
            >
              {saving === "global" ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />} Save
            </button>
          </div>
          <p className="text-xs text-slate-400">Only the super admin can change the platform default. City admins can set their own zones below.</p>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-5">
          <h2 className="text-base font-semibold text-slate-900 mb-3">Per zone</h2>
          {data.zones?.length ? (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-slate-500 border-b border-slate-200">
                  <th className="py-2 pr-3">Zone</th>
                  <th className="py-2 pr-3">City</th>
                  <th className="py-2 pr-3">Mode</th>
                  <th className="py-2">Now</th>
                </tr>
              </thead>
              <tbody>
                {data.zones.map((z) => (
                  <tr key={z.id} className="border-b border-slate-100 last:border-0">
                    <td className="py-2 pr-3 font-medium text-slate-900">{z.name}</td>
                    <td className="py-2 pr-3 text-slate-600">{z.city || "—"}</td>
                    <td className="py-2 pr-3">
                      <select
                        value={z.dispatchMode || "default"}
                        disabled={saving === z.id}
                        onChange={(e) => setZone(z, e.target.value)}
                        className="px-2 py-1.5 text-sm rounded-lg border border-slate-300 bg-white"
                      >
                        <option value="default">Platform default</option>
                        <option value="auto">Automatic</option>
                        <option value="manual">Manual</option>
                      </select>
                    </td>
                    <td className="py-2">
                      <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${z.effectiveMode === "manual" ? "bg-amber-100 text-amber-700" : "bg-emerald-100 text-emerald-700"}`}>
                        {z.effectiveMode === "manual" ? "Manual" : "Automatic"}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="text-sm text-slate-500">No zones.</p>
          )}
        </div>
      </div>
    </div>
  )
}
