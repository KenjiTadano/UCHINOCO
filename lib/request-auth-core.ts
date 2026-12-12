export const VERIFIED_USER_HEADER = "x-uchinoco-verified-user";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function verifiedUserId(value: unknown) {
  return typeof value === "string" && UUID_PATTERN.test(value) ? value : null;
}
