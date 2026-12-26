import { timingSafeEqual } from "node:crypto";

const HEADER_NAME = "x-repository-deletion-token";
const MAX_TOKEN_LENGTH = 4096;

export function isRepositoryDeletionAuthorized(
  request: Request,
  configuredToken: string | undefined
): boolean {
  const suppliedToken = request.headers.get(HEADER_NAME);
  if (!configuredToken || configuredToken.length > MAX_TOKEN_LENGTH || !suppliedToken) return false;
  if (suppliedToken.length > MAX_TOKEN_LENGTH) return false;

  const expected = Buffer.from(configuredToken, "utf8");
  const supplied = Buffer.from(suppliedToken, "utf8");
  return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}
