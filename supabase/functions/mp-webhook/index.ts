// mp-webhook: the single source of truth for payment status.
// Deployed with verify_jwt = false (Mercado Pago calls it server-to-server);
// it authenticates requests by validating the x-signature HMAC and never
// trusts the notification body — it re-fetches the order from MP's Orders API.
// Subscribed in the MP panel to the "Order (Mercado Pago)" topic (type=order).
// Idempotent: repeated notifications cannot double-fulfill an order.
//   processed        → the quote becomes a pedido (paid). Accepted from
//                      `pending` or `quote_sent`: a buyer may retry inside the
//                      same checkout after the first attempt failed.
//   failed/canceled  → back to quote_sent (never cancelled) so the customer
//                      can pay again with a fresh MP order.
// Money that lands on a quote that can't take it (cancelled, already paid by
// another MP order, wrong amount) is refunded and the admins are emailed.
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";

import { listAdminEmails } from "../_shared/adminEmails.ts";
import { escapeHtml, sendEmail } from "../_shared/email.ts";
import { amountToCents, getMpOrder, type MpOrder, refundMpOrder } from "../_shared/mercadopago.ts";

const encoder = new TextEncoder();

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function hmacHex(secret: string, manifest: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(manifest));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function isValidSignature(
  req: Request,
  dataId: string,
  secret: string
): Promise<boolean> {
  const signatureHeader = req.headers.get("x-signature") ?? "";
  const requestId = req.headers.get("x-request-id") ?? "";

  const parts = new Map(
    signatureHeader
      .split(",")
      .map((part) => part.split("=", 2).map((s) => s.trim()))
      .filter((pair): pair is [string, string] => pair.length === 2)
  );
  const ts = parts.get("ts");
  const v1 = parts.get("v1");
  if (!ts || !v1) return false;

  // Manifest format defined by Mercado Pago. Its docs lowercase alphanumeric
  // ids while the official SDK signs the id as received; Orders ids
  // ("ORD01…") are alphanumeric, so both spellings are checked. Each one is
  // still a full HMAC over the secret.
  const ids = [...new Set([dataId.toLowerCase(), dataId])];
  for (const id of ids) {
    const manifest = `id:${id};request-id:${requestId};ts:${ts};`;
    if (timingSafeEqual(await hmacHex(secret, manifest), v1)) return true;
  }
  return false;
}

interface OrderRow {
  id: string;
  status: string;
  total_cents: number;
  paid_at: string | null;
  mp_order_id: string | null;
}

async function loadRow(admin: SupabaseClient, orderId: string): Promise<OrderRow | null> {
  const { data } = await admin
    .from("orders")
    .select("id, status, total_cents, paid_at, mp_order_id")
    .eq("id", orderId)
    .maybeSingle();
  return data;
}

/** Refunds an MP order that paid for something it shouldn't, then tells the admins. */
async function refundAndAlert(
  admin: SupabaseClient,
  mpToken: string,
  mpOrder: MpOrder,
  orderId: string,
  reason: string
) {
  const refunded = await refundMpOrder(mpToken, mpOrder.id);
  console.error("Payment refunded", { orderId, mpOrderId: mpOrder.id, reason, refunded });
  const folio = orderId.slice(0, 8);
  await sendEmail({
    to: await listAdminEmails(admin),
    subject: refunded
      ? `Pago reembolsado automáticamente — cotización #${folio}`
      : `Pago por revisar — cotización #${folio}`,
    html: `<p>Mercado Pago confirmó un pago de <strong>$${escapeHtml(mpOrder.total_paid_amount ?? "?")}</strong> (orden MP ${escapeHtml(mpOrder.id)}) para la cotización #${escapeHtml(folio)}, pero ${escapeHtml(reason)}.</p>
<p>${refunded ? "Se solicitó el reembolso completo automáticamente." : "<strong>El reembolso automático falló</strong>; reembólsalo desde el panel de Mercado Pago."}</p>`,
  });
}

async function handleProcessed(
  admin: SupabaseClient,
  mpToken: string,
  mpOrder: MpOrder,
  row: OrderRow
) {
  if (row.paid_at) {
    // The notification for the payment we already recorded: nothing to do.
    if (row.mp_order_id === mpOrder.id) return;
    await refundAndAlert(admin, mpToken, mpOrder, row.id, "la cotización ya estaba pagada con otra orden");
    return;
  }
  if (row.status !== "pending" && row.status !== "quote_sent") {
    await refundAndAlert(admin, mpToken, mpOrder, row.id, `la cotización está en estado «${row.status}»`);
    return;
  }
  const paidCents = amountToCents(mpOrder.total_paid_amount);
  if (paidCents !== row.total_cents) {
    await refundAndAlert(
      admin,
      mpToken,
      mpOrder,
      row.id,
      `el monto no coincide con el total cotizado (${(row.total_cents / 100).toFixed(2)})`
    );
    return;
  }

  const payments = mpOrder.transactions?.payments ?? [];
  const payment = payments.find((p) => p.status === "processed") ?? payments[0];
  const now = new Date().toISOString();
  // paid_at is what turns a cotización into a pedido — set only here.
  const { data: updated } = await admin
    .from("orders")
    .update({
      status: "paid",
      paid_at: now,
      updated_at: now,
      mp_order_id: mpOrder.id,
      mp_checkout_url: null,
      mp_payment_id: payment?.id ?? mpOrder.id,
    })
    .eq("id", row.id)
    .in("status", ["pending", "quote_sent"]) // guard against a concurrent cancel/notification
    .is("paid_at", null)
    .select("id");
  if (updated && updated.length > 0) {
    await admin.rpc("decrement_stock_for_order", { p_order_id: row.id });
    return;
  }
  // Lost the race (cancelled or paid meanwhile): re-evaluate the fresh row.
  const fresh = await loadRow(admin, row.id);
  if (fresh) await handleProcessed(admin, mpToken, mpOrder, fresh);
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response(null, { status: 405 });

  try {
    const secret = Deno.env.get("MP_WEBHOOK_SECRET");
    const mpToken = Deno.env.get("MP_ACCESS_TOKEN");
    if (!secret || !mpToken) {
      console.error("MP secrets not configured");
      return new Response(null, { status: 503 });
    }

    const url = new URL(req.url);
    const type = url.searchParams.get("type") ?? url.searchParams.get("topic");
    const dataId = url.searchParams.get("data.id") ?? url.searchParams.get("id");

    // Only order notifications are relevant; acknowledge everything else.
    if (type !== "order" || !dataId) {
      return new Response(null, { status: 200 });
    }

    if (!(await isValidSignature(req, dataId, secret))) {
      console.error("Invalid webhook signature");
      return new Response(null, { status: 401 });
    }

    // Never trust the notification body: fetch the order from MP directly.
    let mpOrder: MpOrder | null;
    try {
      mpOrder = await getMpOrder(mpToken, dataId);
    } catch (error) {
      console.error("Failed to fetch MP order", error);
      // 5xx so Mercado Pago retries later.
      return new Response(null, { status: 502 });
    }
    const orderId = mpOrder?.external_reference;
    if (!mpOrder || !orderId) return new Response(null, { status: 200 });

    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    const row = await loadRow(admin, orderId);
    if (!row) return new Response(null, { status: 200 });

    if (mpOrder.status === "processed") {
      await handleProcessed(admin, mpToken, mpOrder, row);
    } else if (mpOrder.status === "failed" || mpOrder.status === "canceled") {
      // Only the MP order this row is waiting on can release it; a stale
      // order's failure must not reset a newer payment attempt.
      await admin
        .from("orders")
        .update({
          status: "quote_sent",
          mp_order_id: null,
          mp_checkout_url: null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", row.id)
        .eq("status", "pending")
        .eq("mp_order_id", mpOrder.id);
    }
    // created / processing / action_required (e.g. an OXXO ticket waiting to
    // be paid): leave the order as pending. refunded: nothing to undo here —
    // refunds of fulfilled orders are handled by the admins.

    return new Response(null, { status: 200 });
  } catch (error) {
    console.error("mp-webhook failed", error);
    return new Response(null, { status: 500 });
  }
});
