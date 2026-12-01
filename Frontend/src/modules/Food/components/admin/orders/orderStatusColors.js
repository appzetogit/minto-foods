/**
 * The 13 order statuses the admin Orders list colours by, and when an order
 * has sat in one too long. One module so the table pill, the row tint, the
 * colour legend and the order popup all agree.
 *
 * Everything here is pure (no React, no Date.now() unless passed): call
 * orderStatusKey(order) and isOrderOverdue(order, now).
 */

/**
 * Default time limits, in minutes, for how long an order may stay in a status.
 * Used only where the order carries no deadline of its own: the prep due time
 * (restaurant's prep minutes), the rider offer's expiry, the estimated delivery
 * time, and the server's handover/stuck flags win when present.
 * null = never overdue.
 */
export const STATUS_TIME_LIMITS = {
  new_order: 3, // restaurant must accept
  restaurant_accepted: 2, // to start preparing (prep due time used instead when the restaurant gave one)
  preparing: 20, // used only when there is no prep due time
  ready_for_pickup: 10, // also late once the pickup handover deadline passes
  rider_assigned: 2, // rider must accept (offer expiry used when known)
  rider_accepted: 15, // to reach the restaurant
  reached_pickup: 10, // to pick the food up
  picked_up: 30, // until estimated delivery when known
  en_route: 30, // until estimated delivery when known
  reached_drop: 10, // to hand over to the customer
  delivered: null,
  cancelled: null,
  rejected: null,
}

/** Display order, colour and readable text colour for each status. */
export const ORDER_STATUS_STEPS = [
  { key: "new_order", label: "New Order", color: "#3B82F6", text: "#FFFFFF" },
  { key: "restaurant_accepted", label: "Restaurant Accepted", color: "#06B6D4", text: "#083344" },
  { key: "preparing", label: "Preparing", color: "#FACC15", text: "#422006" },
  { key: "ready_for_pickup", label: "Ready for Pickup", color: "#84CC16", text: "#1A2E05" },
  { key: "rider_assigned", label: "Rider Assigned", color: "#9333EA", text: "#FFFFFF" },
  { key: "rider_accepted", label: "Rider Accepted", color: "#EC4899", text: "#FFFFFF" },
  { key: "reached_pickup", label: "Reached Pickup", color: "#92400E", text: "#FFFFFF" },
  { key: "picked_up", label: "Picked Up", color: "#F97316", text: "#FFFFFF" },
  { key: "en_route", label: "En Route", color: "#0F766E", text: "#FFFFFF" },
  { key: "reached_drop", label: "Reached Drop", color: "#1E3A8A", text: "#FFFFFF" },
  { key: "delivered", label: "Delivered", color: "#16A34A", text: "#FFFFFF" },
  { key: "cancelled", label: "Cancelled", color: "#9CA3AF", text: "#1F2937" },
  { key: "rejected", label: "Rejected", color: "#DC2626", text: "#FFFFFF" },
]

const BY_KEY = Object.fromEntries(ORDER_STATUS_STEPS.map((s, i) => [s.key, { ...s, rank: i }]))

export const orderStatusStep = (key) => BY_KEY[key] || null

/** Legend text for a status's limit. */
export const STATUS_LIMIT_TEXT = {
  new_order: "3 min to accept",
  restaurant_accepted: "Until prep due time (else 2 min)",
  preparing: "Until prep due time (else 20 min)",
  ready_for_pickup: "Pickup handover deadline / 10 min",
  rider_assigned: "Offer expiry (else 2 min) to accept",
  rider_accepted: "15 min to reach restaurant",
  reached_pickup: "10 min to pick up",
  picked_up: "Until estimated delivery (else 30 min)",
  en_route: "Until estimated delivery (else 30 min)",
  reached_drop: "10 min to hand over",
  delivered: "No limit",
  cancelled: "No limit",
  rejected: "No limit",
}

const lower = (v) => String(v || "").trim().toLowerCase()

const toMs = (v) => {
  if (!v) return null
  const t = new Date(v).getTime()
  return Number.isFinite(t) ? t : null
}

/** When the order last moved to one of `statuses`, from its history (ms). */
const reachedAtMs = (order, ...statuses) => {
  const history = Array.isArray(order?.statusHistory) ? order.statusHistory : []
  for (let i = history.length - 1; i >= 0; i -= 1) {
    if (statuses.includes(lower(history[i]?.to))) return toMs(history[i]?.at)
  }
  return null
}

/** Display labels the lists produce, for orders without a raw status. */
const LABEL_KEYS = {
  "order placed": "new_order",
  pending: "new_order",
  scheduled: "new_order",
  "pending payment": "new_order",
  "order accepted": "restaurant_accepted",
  accepted: "restaurant_accepted",
  "being prepared": "preparing",
  processing: "preparing",
  "ready for pickup": "ready_for_pickup",
  "rider at restaurant": "reached_pickup",
  "on the way": "en_route",
  "food on the way": "en_route",
  "rider has arrived": "reached_drop",
  delivered: "delivered",
  canceled: "cancelled",
  cancelled: "cancelled",
  "cancelled by user": "cancelled",
  "cancelled by restaurant": "rejected",
  "payment failed": "cancelled",
}

/** The order's raw API status, whatever the list did to `orderStatus`. */
const rawStatus = (order) => lower(order?.backendStatus || order?.rawOrderStatus || order?.orderStatus)

const RANK = (key) => BY_KEY[key]?.rank ?? -1

/** Where the rider is, as a status key, or null (no rider yet). */
const riderKey = (order) => {
  const state = order?.deliveryState || {}
  const phase = lower(state.currentPhase)
  const dstatus = lower(state.status)
  if (phase === "at_drop" || dstatus === "reached_drop") return "reached_drop"
  if (phase === "en_route_to_delivery") return "en_route"
  if (state.pickedUpAt || phase === "picked_up" || dstatus === "picked_up") return "picked_up"
  if (state.reachedPickupAt || phase === "at_pickup" || dstatus === "reached_pickup") return "reached_pickup"
  const dispatch = lower(order?.dispatch?.status || order?.dispatchStatus)
  if (dispatch === "accepted") return "rider_accepted"
  if (dispatch === "assigned") return "rider_assigned"
  return null
}

/**
 * Which of the 13 statuses an order is in.
 *
 * Kitchen and rider move in parallel (a rider is often assigned while the food
 * is still being prepared), so an open order shows whichever is further along;
 * the prep countdown in the row still shows the kitchen.
 */
export function orderStatusKey(order) {
  const raw = rawStatus(order)
  if (raw.startsWith("cancel")) return raw === "cancelled_by_restaurant" ? "rejected" : "cancelled"
  if (raw === "delivered") return "delivered"

  let kitchen = null
  switch (raw) {
    case "pending_payment":
    case "created":
    case "pending":
      kitchen = "new_order"
      break
    case "confirmed":
    case "accepted":
      kitchen = "restaurant_accepted"
      break
    case "preparing":
      kitchen = "preparing"
      break
    case "ready_for_pickup":
    case "ready":
      kitchen = "ready_for_pickup"
      break
    case "reached_pickup":
      kitchen = "reached_pickup"
      break
    case "picked_up":
    case "out_for_delivery":
      kitchen = "picked_up"
      break
    case "reached_drop":
      kitchen = "reached_drop"
      break
    default:
      kitchen = LABEL_KEYS[lower(order?.stageLabel)] || LABEL_KEYS[raw] || null
  }
  if (kitchen === "delivered" || kitchen === "cancelled" || kitchen === "rejected") return kitchen
  if (kitchen === "new_order") return kitchen // no rider before the restaurant accepts
  const rider = riderKey(order)
  if (!kitchen) return rider || "new_order"
  return rider && RANK(rider) > RANK(kitchen) ? rider : kitchen
}

/** The prep due time (ms): the list's prepTiming, else the server's prep block. */
const prepDueMs = (order) =>
  toMs(order?.prepTiming?.dueAt) ?? toMs(order?.prep?.dueAt) ?? null

/** Expiry of the rider offer still waiting for an answer (ms), if any. */
const offerExpiryMs = (order) => {
  const offers = Array.isArray(order?.dispatch?.offeredTo) ? order.dispatch.offeredTo : []
  for (let i = offers.length - 1; i >= 0; i -= 1) {
    const o = offers[i]
    if (o?.expiresAt && (!o.action || lower(o.action) === "pending" || lower(o.action) === "offered")) {
      return toMs(o.expiresAt)
    }
  }
  return toMs(order?.acceptanceDeadlineAt)
}

const etaMs = (order) => toMs(order?.estimatedDeliveryAt) ?? toMs(order?.eta?.at) ?? null

/**
 * When the order's time in its current status runs out (ms), or null when the
 * status has no limit or its start time is unknown.
 */
export function statusDeadline(order, key = orderStatusKey(order)) {
  const limit = STATUS_TIME_LIMITS[key]
  if (limit == null) return null
  const min = (start) => (start == null ? null : start + limit * 60000)
  const state = order?.deliveryState || {}
  switch (key) {
    case "new_order":
      return toMs(order?.acceptanceDeadlineAt) ?? min(reachedAtMs(order, "created") ?? toMs(order?.createdAt))
    case "restaurant_accepted":
      return prepDueMs(order) ?? min(reachedAtMs(order, "confirmed"))
    case "preparing":
      return prepDueMs(order) ?? min(reachedAtMs(order, "preparing", "confirmed"))
    case "ready_for_pickup":
      return min(reachedAtMs(order, "ready_for_pickup"))
    case "rider_assigned":
      return offerExpiryMs(order) ?? min(toMs(order?.dispatch?.assignedAt))
    case "rider_accepted":
      return min(toMs(order?.dispatch?.acceptedAt))
    case "reached_pickup":
      return min(toMs(state.reachedPickupAt) ?? reachedAtMs(order, "reached_pickup"))
    case "picked_up":
    case "en_route":
      return etaMs(order) ?? min(toMs(state.pickedUpAt) ?? reachedAtMs(order, "picked_up"))
    case "reached_drop":
      return min(toMs(state.reachedDropAt) ?? reachedAtMs(order, "reached_drop"))
    default:
      return null
  }
}

/**
 * Whether the order has been in its current status past its limit at `now`.
 * Also true on the server's and list's own late signals: stuck, pickup
 * handover past due, prep past due and not ready, and the stage's own late flag.
 */
export function isOrderOverdue(order, now, key = orderStatusKey(order)) {
  if (STATUS_TIME_LIMITS[key] == null) return false
  if (order?.stuck?.since) return true
  if (order?.stageLate) return true
  const handover = order?.handover
  if (handover?.dueAt && !handover.pickedUpAt && now > (toMs(handover.dueAt) ?? Infinity)) return true
  const prepDue = prepDueMs(order)
  const readyAt = order?.prepTiming?.readyAt || order?.prep?.readyAt || reachedAtMs(order, "ready_for_pickup")
  if (prepDue && !readyAt && RANK(key) < RANK("picked_up") && now > prepDue) return true
  const deadline = statusDeadline(order, key)
  return deadline != null && now > deadline
}

/** Inline style for the status pill. */
export const statusPillStyle = (key) => {
  const step = BY_KEY[key]
  return step ? { backgroundColor: step.color, color: step.text } : undefined
}

/**
 * Inline style for the row: a status-coloured left edge and a faint tint.
 * (A <tr> border shows because Tailwind's preflight collapses table borders.)
 */
export const statusRowStyle = (key) => {
  const step = BY_KEY[key]
  return step ? { borderLeft: `4px solid ${step.color}`, backgroundColor: `${step.color}14` } : undefined
}

/**
 * A number for tel: links -- digits with a leading + kept; a bare 10-digit
 * Indian mobile gets +91. Null when there is nothing dialable.
 */
export function telHref(phone) {
  const raw = String(phone || "").trim()
  if (!raw) return null
  const plus = raw.startsWith("+")
  let digits = raw.replace(/\D/g, "")
  if (!digits || digits.length < 6) return null
  if (plus) return `tel:+${digits}`
  if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1)
  if (digits.length === 10) return `tel:+91${digits}`
  if (digits.length === 12 && digits.startsWith("91")) return `tel:+${digits}`
  return `tel:${digits}`
}
