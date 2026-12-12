import { headers } from "next/headers";
import { VERIFIED_USER_HEADER, verifiedUserId } from "./request-auth-core";

/**
 * Proxy strips any browser-provided value and sets this header only after
 * Supabase verifies the session JWT. Read-only Server Components can reuse
 * that verification instead of making another Auth API round trip.
 * Mutation boundaries continue to call auth.getUser() themselves.
 */
type TrustedAuthFallback = {
  auth: {
    getUser: () => Promise<{ data: { user: { id: string } | null }; error?: unknown }>;
  };
};

export async function getVerifiedRequestUser(fallback?: TrustedAuthFallback) {
  try {
    const id = verifiedUserId((await headers()).get(VERIFIED_USER_HEADER));
    if (id) return { id };
  } catch {
    // Some server-only tests invoke page functions without a Next request
    // scope. The same trusted Supabase check remains available below.
  }

  if (!fallback) return null;
  const { data, error } = await fallback.auth.getUser();
  return !error && data.user ? { id: data.user.id } : null;
}
