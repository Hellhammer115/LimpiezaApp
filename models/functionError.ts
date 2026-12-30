// MODEL — Edge Function error decoding. supabase.functions.invoke wraps a
// non-2xx response in FunctionsHttpError with the Response in `context`;
// our functions always answer { error: "<Spanish message>" }, which is safe
// to show the user (stock names, status conflicts...).
// A 401 means the server no longer accepts this device's session (it was
// ended elsewhere, or the user was removed) even though the token still
// looks valid locally: drop it so the auth guard sends the user to sign-in.
import { FunctionsHttpError } from "@supabase/supabase-js";

import { supabase } from "@/services/supabase";

export async function functionErrorMessage(
  error: unknown,
  fallback: string
): Promise<string> {
  if (error instanceof FunctionsHttpError) {
    if ((error.context as Response).status === 401) {
      await supabase.auth.signOut({ scope: "local" });
      return "Tu sesión expiró. Inicia sesión de nuevo.";
    }
    try {
      const body = await (error.context as Response).json();
      if (body && typeof body.error === "string" && body.error) return body.error;
    } catch {
      // Non-JSON body: fall through to the generic message.
    }
  }
  return fallback;
}
