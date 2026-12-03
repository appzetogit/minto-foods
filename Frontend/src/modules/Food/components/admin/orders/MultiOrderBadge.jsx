import { Layers } from "lucide-react"

/**
 * "Multi-order ×N": the rider is carrying N (2+) accepted, unfinished orders.
 * Same look on the Orders list, the order details popup, Assign Rider and the
 * live map, so dispatchers recognise it everywhere. Renders nothing below 2.
 *
 * `orderIds` (display numbers) go in the tooltip, or listed under the pill
 * when `showIds` is set.
 */
export default function MultiOrderBadge({ count, orderIds = [], showIds = false, className = "" }) {
  const n = Number(count) || 0
  if (n < 2) return null
  const ids = Array.isArray(orderIds) ? orderIds.filter(Boolean) : []
  return (
    <span className={`inline-flex flex-col gap-0.5 ${className}`}>
      <span
        className="inline-flex w-fit items-center gap-1 rounded-full bg-fuchsia-100 px-2 py-0.5 text-[11px] font-bold text-fuchsia-700 ring-1 ring-fuchsia-300"
        title={ids.length ? `Carrying ${n} orders: ${ids.join(", ")}` : `Carrying ${n} orders`}
      >
        <Layers className="h-3 w-3" />
        Multi-order ×{n}
      </span>
      {showIds && ids.length ? (
        <span className="text-[11px] text-fuchsia-700">{ids.join(" · ")}</span>
      ) : null}
    </span>
  )
}

/** Colour used for multi-order riders on maps (marker ring / label). */
export const MULTI_ORDER_COLOR = "#c026d3"
