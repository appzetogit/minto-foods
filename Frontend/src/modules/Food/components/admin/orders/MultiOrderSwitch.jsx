import { useCallback, useEffect, useState } from "react"
import { toast } from "sonner"
import { Layers, Loader2, PauseCircle, PlayCircle } from "lucide-react"
import { adminAPI } from "@food/api"

/**
 * Multi-orders kill switch: whether riders already carrying an order can be
 * given another one automatically. Shown big on Dispatch Settings and as a
 * compact chip in the Orders page header so a dispatcher can stop it in one
 * click when things get messy.
 *
 * Reads/writes `multiOrderEnabled` on /food/admin/dispatch/settings (missing =
 * on). The PATCH is super-admin only; others see the server's 403 message.
 */

const dataOf = (res) => res?.data?.data ?? res?.data ?? {}
const errText = (e, f) => e?.response?.data?.message || e?.message || f

export const STOP_MULTI_ORDER_CONFIRM =
  "Stop multi-orders?\n\nRiders will only get a new automatic order when they have none. Orders already being carried are not affected."

/** Load + toggle. `settings` is the whole dispatch settings object. */
export function useMultiOrderSwitch({ initial = null, onChange, selfLoad = true } = {}) {
  const [settings, setSettings] = useState(initial)
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    try {
      setSettings(dataOf(await adminAPI.getDispatchSettings()))
    } catch {
      // Not everyone may read dispatch settings; the chip just stays hidden.
    }
  }, [])

  useEffect(() => {
    if (initial) setSettings(initial)
    else if (selfLoad) load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial])

  const enabled = settings ? settings.multiOrderEnabled !== false : null

  const setEnabled = async (next) => {
    if (!settings) return
    if (!next && !window.confirm(STOP_MULTI_ORDER_CONFIRM)) return
    try {
      setSaving(true)
      const updated = dataOf(
        // Only the switch: the server keeps the current dispatch mode.
        await adminAPI.updateDispatchSettings({ multiOrderEnabled: next }),
      )
      const merged = { ...settings, ...updated, multiOrderEnabled: updated.multiOrderEnabled ?? next }
      setSettings(merged)
      onChange?.(merged)
      toast.success(next ? "Multi-orders resumed" : "Multi-orders stopped")
    } catch (e) {
      toast.error(errText(e, "Could not change multi-orders"))
    } finally {
      setSaving(false)
    }
  }

  return { settings, enabled, saving, setEnabled, reload: load }
}

function ToggleButton({ enabled, saving, onClick, small = false }) {
  const size = small ? "px-2.5 py-1 text-xs" : "px-4 py-2 text-sm"
  return enabled ? (
    <button
      type="button"
      onClick={onClick}
      disabled={saving}
      className={`inline-flex items-center gap-1.5 rounded-lg bg-red-600 font-semibold text-white hover:bg-red-700 disabled:opacity-60 ${size}`}
    >
      {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <PauseCircle className="h-4 w-4" />}
      Stop multi-orders
    </button>
  ) : (
    <button
      type="button"
      onClick={onClick}
      disabled={saving}
      className={`inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 ${size}`}
    >
      {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <PlayCircle className="h-4 w-4" />}
      Resume multi-orders
    </button>
  )
}

/** Big banner + button, for Dispatch Settings. */
export function MultiOrderBanner({ enabled, saving, onToggle }) {
  if (enabled == null) return null
  return (
    <div
      className={`flex flex-col gap-3 rounded-xl border p-4 sm:flex-row sm:items-center sm:justify-between ${
        enabled ? "border-emerald-200 bg-emerald-50" : "border-red-200 bg-red-50"
      }`}
    >
      <div className="flex items-start gap-3">
        <Layers className={`mt-0.5 h-6 w-6 shrink-0 ${enabled ? "text-emerald-600" : "text-red-600"}`} />
        <div>
          <p className={`text-base font-bold ${enabled ? "text-emerald-800" : "text-red-800"}`}>
            Multi-orders: {enabled ? "ON" : "OFF"}
          </p>
          <p className={`text-sm ${enabled ? "text-emerald-700" : "text-red-700"}`}>
            {enabled
              ? "A rider already carrying an order can be given another one on the way."
              : "Stopped. Riders only get a new automatic order when they have none. Orders already being carried are not affected."}
          </p>
        </div>
      </div>
      <ToggleButton enabled={enabled} saving={saving} onClick={() => onToggle(!enabled)} />
    </div>
  )
}

/** Compact chip + button, for page headers (Orders page). Self-loading. */
export default function MultiOrderSwitch({ className = "" }) {
  const { enabled, saving, setEnabled } = useMultiOrderSwitch()
  if (enabled == null) return null
  return (
    <div className={`inline-flex items-center gap-2 ${className}`}>
      <span
        className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-bold ring-1 ${
          enabled ? "bg-emerald-50 text-emerald-700 ring-emerald-200" : "bg-red-50 text-red-700 ring-red-200"
        }`}
        title={enabled ? "Riders can be given a second order on the way" : "Riders only get a new order when they have none"}
      >
        <Layers className="h-3.5 w-3.5" />
        Multi-orders: {enabled ? "ON" : "OFF"}
      </span>
      <ToggleButton small enabled={enabled} saving={saving} onClick={() => setEnabled(!enabled)} />
    </div>
  )
}
