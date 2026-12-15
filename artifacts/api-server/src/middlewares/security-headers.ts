import type { Request, Response, NextFunction } from "express";
import { decodeSecureToken } from "../lib/security-signer.js";

/**
 * Enterprise Security Middleware:
 * 1. Attaches anti-tracking, anti-sniffing, and policy extension headers
 * 2. Seamlessly intercepts and decodes tamper-proof 'sec_' tokens in params and query
 *
 * The admin app still sends an X-Security-Signature header. It is not
 * checked: its key ships inside the browser bundle, so it proves nothing
 * about the sender, and nothing ever acted on the result. Authentication is
 * the session cookie / bearer token; the header is simply ignored.
 */
export function securityHeadersMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  // 1. Standard security headers
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  // Force HTTPS for a year (honoured only over TLS, harmless over plain HTTP).
  res.setHeader(
    "Strict-Transport-Security",
    "max-age=31536000; includeSubDomains",
  );
  // Lock down powerful browser features this API never uses.
  res.setHeader(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=(), browsing-topics=()",
  );
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  // The API returns JSON and loads nothing. Swagger UI (/docs) needs to load
  // its own assets, so it keeps a permissive self-scoped policy instead.
  const isDocs = (req.path || "").startsWith("/docs");
  res.setHeader(
    "Content-Security-Policy",
    isDocs
      ? "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'"
      : "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  );

  // 2. IDOR Protection: Intercept & Decode sec_ tokens in req.params
  if (req.params) {
    for (const [key, value] of Object.entries(req.params)) {
      if (typeof value === "string" && value.startsWith("sec_")) {
        const decoded = decodeSecureToken(value);
        if (decoded === null) {
          res.status(400).json({
            error: "Invalid or tampered secure identifier",
            code: "SEC_TOKEN_INVALID",
          });
          return;
        }
        // Substitute with genuine numeric ID so downstream route handlers work without modification
        req.params[key] = String(decoded);
      }
    }
  }

  // 3. Decode sec_ tokens in req.query
  if (req.query) {
    for (const [key, value] of Object.entries(req.query)) {
      if (typeof value === "string" && value.startsWith("sec_")) {
        const decoded = decodeSecureToken(value);
        if (decoded === null) {
          res.status(400).json({
            error: "Invalid or tampered secure identifier",
            code: "SEC_TOKEN_INVALID",
          });
          return;
        }
        req.query[key] = String(decoded);
      }
    }
  }

  next();
}
