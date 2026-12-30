export interface OAuthExchangeResult {
  destination: string;
  authenticated: boolean;
}

export async function resolveOAuthCallback(
  code: string | null,
  nextPath: string,
  exchangeCode: (code: string) => Promise<{ error: unknown | null }>
): Promise<OAuthExchangeResult> {
  if (!code) {
    return {
      destination: `/login?error=auth_callback_failed&next=${encodeURIComponent(nextPath)}`,
      authenticated: false,
    };
  }

  try {
    const { error } = await exchangeCode(code);
    if (!error) return { destination: nextPath, authenticated: true };
  } catch {
    // Provider and exchange details remain server-side.
  }

  return {
    destination: `/login?error=auth_callback_failed&next=${encodeURIComponent(nextPath)}`,
    authenticated: false,
  };
}
