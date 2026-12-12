import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { VERIFIED_USER_HEADER, verifiedUserId } from "../request-auth-core";
import type { Database } from "./database.types";

export async function updateSession(request: NextRequest) {
  const requestHeaders = new Headers(request.headers);
  requestHeaders.delete(VERIFIED_USER_HEADER);
  let responseCookies: Array<{ name: string; value: string; options: CookieOptions }> = [];
  let responseAuthHeaders: Record<string, string> = {};

  const createResponse = () => {
    const next = NextResponse.next({ request: { headers: requestHeaders } });
    responseCookies.forEach(({ name, value, options }) => {
      next.cookies.set(name, value, options);
    });
    Object.entries(responseAuthHeaders).forEach(([key, value]) => {
      next.headers.set(key, value);
    });
    return next;
  };

  let response = createResponse();

  const supabase = createServerClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet, headers) {
          responseCookies = cookiesToSet;
          responseAuthHeaders = headers;
          cookiesToSet.forEach(({ name, value }) => {
            request.cookies.set(name, value);
          });
          requestHeaders.set("cookie", request.cookies.toString());
          response = createResponse();
        },
      },
    },
  );

  const { data, error } = await supabase.auth.getClaims();
  const userId = error ? null : verifiedUserId(data?.claims?.sub);
  if (userId) requestHeaders.set(VERIFIED_USER_HEADER, userId);
  response = createResponse();

  return response;
}
