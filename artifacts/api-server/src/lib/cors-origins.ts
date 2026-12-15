/**
 * Which browser origins may call the API with credentials (CORS).
 *
 * Production trusts a fixed list: the two Vercel sites (current and earlier
 * project names), the resident portal's custom domain, the Capacitor Android
 * app (its WebView origin is https://localhost) and anything in
 * ALLOWED_ORIGINS. Any other *.vercel.app project or a page on localhost is
 * not trusted there. Development keeps accepting localhost and *.vercel.app.
 */

export const DEFAULT_ALLOWED_ORIGINS: readonly string[] = [
  // Admin web app (Vercel)
  "https://housing-housing.vercel.app",
  "https://housing-housing-rho.vercel.app",
  // Resident portal (Vercel + custom domain)
  "https://housing-employee-portal.vercel.app",
  "https://housing-profile-portal.vercel.app",
  "https://resident.sunrise-resorts.com",
  // Capacitor native app WebView (androidScheme "https"; iOS scheme)
  "https://localhost",
  "capacitor://localhost",
];

/** Origins from a comma-separated ALLOWED_ORIGINS value (trailing "/" ignored). */
export function parseOriginList(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((s) => s.trim().replace(/\/+$/, ""))
    .filter(Boolean);
}

export function buildOriginChecker(opts: {
  production: boolean;
  extraOrigins?: string[];
}): (origin: string | undefined) => boolean {
  const allowed = new Set<string>([
    ...DEFAULT_ALLOWED_ORIGINS,
    ...(opts.extraOrigins ?? []),
  ]);
  return (origin) => {
    // Same-origin requests, server-to-server calls and native HTTP clients
    // send no Origin header.
    if (!origin) return true;
    if (allowed.has(origin)) return true;
    if (opts.production) return false;
    try {
      const { hostname } = new URL(origin);
      return (
        hostname === "localhost" ||
        hostname === "127.0.0.1" ||
        hostname.endsWith(".vercel.app")
      );
    } catch {
      return false;
    }
  };
}
