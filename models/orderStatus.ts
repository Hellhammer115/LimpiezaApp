// MODEL — order-status domain rules: display labels, badge styles, state
// predicates and the single money formula shared by every screen that
// renders or edits an order/cotización.
import { lineTotalCents } from "@/models/pricing";
import { hasPendingQuoteUpdate } from "@/models/quoteRevision";
import type {
  DiscountInput,
  FulfillmentStatus,
  Order,
  OrderStatus,
} from "@/models/types";

/** A row is a cotización until the webhook confirms payment. */
export const isQuote = (order: Pick<Order, "paid_at">) => order.paid_at === null;

/** Payment has been resolved one way or the other (webhook already ran). */
export const isPaymentSettled = (status: OrderStatus) => status !== "pending";

/** The order can never change again — stop polling. */
export const isFinal = (status: OrderStatus) =>
  status === "delivered" || status === "cancelled";

/** Customer may start (or resume) a Mercado Pago payment. */
export const canPay = (status: OrderStatus) =>
  status === "quote_sent" || status === "pending";

/** Customer may cancel; admin may reject (both regardless of acceptance, as
 * long as the quote is still unpaid). A `pending` one is refused server-side
 * while its Mercado Pago payment is in flight. */
export const canCancelQuote = (status: OrderStatus) =>
  status === "quote_requested" || status === "quote_sent" || status === "pending";

const FULFILLMENT_NEXT: Partial<Record<OrderStatus, FulfillmentStatus>> = {
  paid: "preparing",
  preparing: "delivering",
  delivering: "delivered",
};

/** The one status an admin may advance a paid order to, or null. */
export const nextFulfillmentStatus = (status: OrderStatus) =>
  FULFILLMENT_NEXT[status] ?? null;

export interface Totals {
  subtotal: number;
  discount: number;
  deliveryFee: number;
  total: number;
}

/**
 * The money rule, identical to apply_quote_edit in the database:
 * total = subtotal − discount + delivery fee, never below zero.
 * An amount discount larger than the subtotal is NOT clamped here — the server
 * rejects it, and the editor caps the input. Used for live totals in the admin
 * editor; the server result is authoritative.
 */
export function computeTotals(input: {
  items: { quantity: number; unit_price_cents: number; dozen_price_cents?: number | null }[];
  discount: DiscountInput;
  deliveryFeeCents: number;
}): Totals {
  const subtotal = input.items.reduce(
    (sum, i) => sum + lineTotalCents(i.quantity, i.unit_price_cents, i.dozen_price_cents),
    0
  );
  const discount =
    input.discount.type === "percent"
      ? Math.round((subtotal * input.discount.value) / 100)
      : input.discount.cents;
  const total = Math.max(subtotal - discount + input.deliveryFeeCents, 0);
  return { subtotal, discount, deliveryFee: input.deliveryFeeCents, total };
}

export const STATUS_LABELS: Record<OrderStatus, string> = {
  quote_requested: "Nueva cotización",
  quote_sent: "Cotización enviada",
  pending: "Pago pendiente",
  paid: "Pagado",
  preparing: "Preparando",
  delivering: "En camino",
  delivered: "Entregado",
  cancelled: "Cancelado",
};

/** [badge background class, badge text class] */
export const STATUS_STYLES: Record<OrderStatus, [string, string]> = {
  quote_requested: ["bg-citrus/20", "text-citrus"],
  quote_sent: ["bg-tide/15", "text-tide"],
  pending: ["bg-citrus/20", "text-citrus"],
  paid: ["bg-primary/15", "text-primary"],
  preparing: ["bg-tide/15", "text-tide"],
  delivering: ["bg-tide/15", "text-tide"],
  delivered: ["bg-primary/15", "text-primary"],
  cancelled: ["bg-coral/15", "text-coral"],
};

export const FULFILLMENT_LABELS: Record<FulfillmentStatus, string> = {
  preparing: "Preparando",
  delivering: "En camino",
  delivered: "Entregado",
};

/** A cancelled, never-paid quote can be removed by its owner or an admin. */
export const canDeleteQuote = (order: Pick<Order, "status" | "paid_at">) =>
  order.status === "cancelled" && order.paid_at === null;

/** Sent by an admin (as opposed to requested by the customer). */
export const isAdminQuote = (order: Pick<Order, "created_by_admin">) =>
  order.created_by_admin !== null;

/** Admin-created, still sent (not cancelled/paid) and no address chosen yet — mirrors the server accept guard. */
export const needsAcceptance = (order: Pick<Order, "status" | "created_by_admin" | "address_id">) =>
  order.status === "quote_sent" && order.created_by_admin !== null && order.address_id === null;

/**
 * The quote's terms are final and only payment remains: an admin-created
 * quote once the customer picks an address/slot, or any other quote as soon
 * as an admin sends it (there is no separate accept step for
 * customer-requested quotes — sending it IS the admin accepting it).
 */
export const isQuoteAccepted = (order: Pick<Order, "status" | "created_by_admin" | "address_id">) =>
  order.status === "quote_sent" && !needsAcceptance(order);

/** Admin may edit only before the quote is accepted — mirrors apply_quote_edit's guard. */
export const isQuoteEditable = (order: Pick<Order, "status" | "created_by_admin" | "address_id">) =>
  order.status === "quote_requested" || needsAcceptance(order);

export interface StatusBadge {
  label: string;
  /** [badge background class, badge text class] */
  style: [string, string];
  /** Needs the customer's attention (the view adds an icon). */
  highlight: boolean;
}

/**
 * The single status tag shown for an order. A sent quote reads "Cotización
 * actualizada" while the customer still has to accept an admin's change,
 * "Cotización enviada" while an admin-created quote awaits the customer's
 * acceptance, and "Cotización aceptada" otherwise.
 */
export function statusBadge(
  order: Pick<
    Order,
    | "status"
    | "paid_at"
    | "created_by_admin"
    | "address_id"
    | "previous_quote"
    | "quote_updated_at"
    | "quote_update_accepted_at"
  >
): StatusBadge {
  if (hasPendingQuoteUpdate(order)) {
    return {
      label: "Cotización actualizada",
      style: ["bg-citrus/20", "text-citrus"],
      highlight: true,
    };
  }
  if (isQuoteAccepted(order)) {
    return {
      label: "Cotización aceptada",
      style: ["bg-primary/15", "text-primary"],
      highlight: false,
    };
  }
  return {
    label: STATUS_LABELS[order.status],
    style: STATUS_STYLES[order.status],
    highlight: false,
  };
}
