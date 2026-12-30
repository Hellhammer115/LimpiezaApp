// Mercado Pago Orders API (Checkout Pro via Orders). Field names and paths
// follow the official SDK (mercadopago@3.7 clients/order): POST /v1/orders,
// GET /v1/orders/{id}, POST /v1/orders/{id}/cancel, POST /v1/orders/{id}/refund.
// Amounts travel as decimal strings ("123.45"); we keep integer cents.

const MP_API = "https://api.mercadopago.com";

export interface MpPayment {
  id?: string;
  status?: string;
  status_detail?: string;
  paid_amount?: string;
}

export interface MpOrder {
  id: string;
  status?: string;
  status_detail?: string;
  external_reference?: string;
  total_amount?: string;
  total_paid_amount?: string;
  checkout_url?: string;
  transactions?: { payments?: MpPayment[] };
}

/** Order statuses where money is moving or already taken: never cancel locally. */
const IN_FLIGHT_STATUSES = ["processing", "action_required", "processed"];

export function mpToken(): string | null {
  return Deno.env.get("MP_ACCESS_TOKEN") ?? null;
}

export function centsToAmount(cents: number): string {
  return (cents / 100).toFixed(2);
}

export function amountToCents(amount: string | undefined): number {
  return Math.round(Number(amount ?? "0") * 100);
}

async function mpFetch(token: string, path: string, init: RequestInit = {}): Promise<Response> {
  return await fetch(`${MP_API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...init.headers,
    },
  });
}

export async function createMpOrder(
  token: string,
  body: Record<string, unknown>,
  idempotencyKey: string
): Promise<MpOrder> {
  const res = await mpFetch(token, "/v1/orders", {
    method: "POST",
    headers: { "X-Idempotency-Key": idempotencyKey },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`MP create order ${res.status}: ${await res.text()}`);
  return await res.json();
}

/** Null when MP doesn't know the order; throws on transport/server errors. */
export async function getMpOrder(token: string, id: string): Promise<MpOrder | null> {
  const res = await mpFetch(token, `/v1/orders/${encodeURIComponent(id)}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`MP get order ${res.status}: ${await res.text()}`);
  return await res.json();
}

/**
 * Releases an unpaid MP order before the quote is cancelled locally. Returns
 * false when a payment is in flight (processing, OXXO ticket pending, or
 * already processed) — the caller must then refuse the cancellation.
 * An order MP refuses to cancel but that has no payment in flight is fine to
 * drop: if it is ever paid, the webhook refunds it.
 */
export async function releaseMpOrder(token: string, id: string): Promise<boolean> {
  const res = await mpFetch(token, `/v1/orders/${encodeURIComponent(id)}/cancel`, {
    method: "POST",
  });
  if (res.ok) return true;
  const order = await getMpOrder(token, id);
  if (!order) return true;
  if (IN_FLIGHT_STATUSES.includes(order.status ?? "")) return false;
  const payments = order.transactions?.payments ?? [];
  return !payments.some((p) => IN_FLIGHT_STATUSES.includes(p.status ?? ""));
}

/** Full refund of a processed MP order (empty body = whole amount). */
export async function refundMpOrder(token: string, id: string): Promise<boolean> {
  const res = await mpFetch(token, `/v1/orders/${encodeURIComponent(id)}/refund`, {
    method: "POST",
    headers: { "X-Idempotency-Key": `refund-${id}` },
  });
  if (!res.ok) console.error("MP refund failed", id, res.status, await res.text());
  return res.ok;
}
