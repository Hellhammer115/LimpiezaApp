// MODEL — payments: the client side of the Mercado Pago flow for a
// cotización the admin already sent. The quote-actions Edge Function creates
// the MP order (Checkout Pro via the Orders API) from the quoted total stored
// server-side, and payment
// truth comes exclusively from the mp-webhook Edge Function.
import * as Linking from "expo-linking";
import * as WebBrowser from "expo-web-browser";

import { functionErrorMessage } from "@/models/functionError";
import { supabase } from "@/services/supabase";

/**
 * This app's link to the result screen: limpiezaapp://checkout/result in a
 * build, exp://<host>/--/checkout/result in Expo Go. Mercado Pago returns the
 * buyer there, so it must be the running app's own scheme.
 */
function checkoutReturnUrl(): string {
  return Linking.createURL("checkout/result");
}

/** Starts (or resumes) the payment of a sent cotización. */
export async function payQuote(orderId: string): Promise<{ checkoutUrl: string }> {
  const { data, error } = await supabase.functions.invoke("quote-actions", {
    body: { action: "pay", orderId, returnUrl: checkoutReturnUrl() },
  });
  if (error) {
    throw new Error(
      await functionErrorMessage(error, "No se pudo iniciar el pago. Intenta de nuevo.")
    );
  }
  return data as { checkoutUrl: string };
}

/**
 * Opens Mercado Pago checkout in an in-app browser (Custom Tabs / Safari
 * View Controller). Resolves when the return link fires or the user closes
 * the browser. The result URL is only used for navigation — the order row
 * (updated by the webhook) decides the real outcome.
 */
export async function openMercadoPagoCheckout(checkoutUrl: string) {
  return WebBrowser.openAuthSessionAsync(checkoutUrl, checkoutReturnUrl());
}
