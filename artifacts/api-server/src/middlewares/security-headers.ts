import type { Request, Response, NextFunction } from "express";
import {
  decodeSecureToken,
  verifyRequestSignature,
} from "../lib/security-signer.js";

/**
 * Standard security headers, set on every response of the server (also on
 * 404s, CORS refusals and errors raised before the /api routes). The API
 * returns JSON and loads nothing, so it sends a deny-all Content-Security-Policy;
 * Swagger UI (/api/docs) needs its own assets and keeps a self-scoped policy.
 */
export function standardSecurityHeaders(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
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
  const path = (req.originalUrl || req.url || "").split("?")[0] ?? "";
  const isDocs = path.startsWith("/api/docs") || path.startsWith("/docs");
  res.setHeader(
    "Content-Security-Policy",
    isDocs
      ? "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'"
      : "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  );
  next();
}

/**
 * Enterprise Security Middleware (/api):
 * 1. Sets the standard security headers (again; cheap and keeps this
 *    middleware self-contained)
 * 2. Seamlessly intercepts and decodes tamper-proof 'sec_' tokens in params and query
 * 3. Verifies incoming X-Security-Signature when provided
 */
export function securityHeadersMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  // 1. Standard security headers
  standardSecurityHeaders(req, res, () => {});

  // 2. Verify Request Signature if present
  const signature = req.headers["x-security-signature"] as string | undefined;
  if (signature) {
    const check = verifyRequestSignature(signature, req.method, req.path);
    if (!check.valid) {
      // In audit/non-blocking mode, record or flag warning
      res.setHeader("X-Security-Sig-Status", "warn-skew");
    } else {
      res.setHeader("X-Security-Sig-Status", "verified");
    }
  }

  // 3. IDOR Protection: Intercept & Decode sec_ tokens in req.params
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

  // 4. Decode sec_ tokens in req.query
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
