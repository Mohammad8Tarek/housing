/**
 * api-server/src/app.ts — Express Application
 *
 * Fixes:
 * 1. Correct Initialization: 'app' is defined BEFORE usage.
 * 2. Middleware Ordering: Sanitize and Security middlewares are placed before routes.
 * 3. Error Handling: Global handler for all async errors.
 */

import { setSessionStore } from "./lib/session-store-ref.js";
import "./env.js";
import express, { type Express, type Request } from "express";
import crypto from "crypto";
import cors from "cors";
import compression from "compression";
import session from "express-session";
import connectPgSimple from "connect-pg-simple";
import { setWsSessionStore } from "./lib/websocket.js";
import { restoreHeaderPortalSession } from "./lib/header-session.js";
import { portalPasswordChangeGate } from "./lib/portal-password-gate.js";
import pinoHttp from "pino-http";
import router from "./routes/index.js";
import { logger } from "./lib/logger.js";
import { apiRateLimit } from "./middlewares/rate-limit.js";
import { auditLogMiddleware } from "./middlewares/audit-log.js";
import { sanitizeDates } from "./middlewares/sanitize-date.js";
import {
  securityHeadersMiddleware,
  standardSecurityHeaders,
} from "./middlewares/security-headers.js";
import { pool } from "@workspace/db";
import { buildOriginChecker, parseOriginList } from "./lib/cors-origins.js";
import {
  ANONYMOUS_BODY_LIMIT,
  MACHINE_BODY_LIMIT,
  SIGNED_IN_BODY_LIMIT,
  bodyLimitTier,
  type BodyLimitTier,
} from "./lib/body-limits.js";
// @sentry/node imported dynamically below to prevent crash if not installed
import {
  broadcastSyncAll,
  broadcastSyncEverywhere,
  broadcastToProperty,
  broadcastDataUpdatedAll,
  type WsModule,
  type WsAction,
} from "./lib/websocket.js";
import { setupSwagger } from "./lib/swagger.js";
import { errorHandler, notFoundHandler } from "./middlewares/error-handler.js";
import { hideInternalErrorDetails } from "./middlewares/hide-internal-errors.js";
import { clearReportDatasetCache } from "./lib/report-datasets.js";

// 1. تعريف الـ Express instance أولاً ✅
const app: Express = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(standardSecurityHeaders);
// 500 replies never carry err.message / SQL / stack text to the client.
app.use(hideInternalErrorDetails);

// تمكين ضغط البيانات (Gzip/Brotli) لتسريع استجابة السيرفر وتخفيض حجم البيانات
app.use(
  compression({
    threshold: 1024, // ضغط أي رد أكبر من 1KB
  }),
);

// 2. إعداد الـ Logging
app.use(
  pinoHttp({
    logger: logger as any,
    serializers: {
      req(req) {
        return { id: req.id, method: req.method, url: req.url?.split("?")[0] };
      },
      res(res) {
        return { statusCode: res.statusCode };
      },
    },
    autoLogging: {
      ignore: (req) => {
        return (
          req.url?.includes("/health") || req.url?.includes("/notifications")
        );
      },
    },
    customLogLevel: (req, res) => {
      if (res.statusCode >= 500) return "error";
      if (res.statusCode >= 400) return "warn";
      return "info";
    },
    errorKey: "error",
  }),
);

// 3. إعداد الـ CORS
// Credentialed requests only from the known sites and the Android app (see
// lib/cors-origins.ts); ALLOWED_ORIGINS adds more. Production no longer trusts
// every *.vercel.app project or any page on localhost.
const isAllowedOrigin = buildOriginChecker({
  production: process.env["NODE_ENV"] === "production",
  extraOrigins: parseOriginList(process.env["ALLOWED_ORIGINS"]),
});

app.use(
  cors({
    origin(origin, cb) {
      if (isAllowedOrigin(origin)) return cb(null, true);
      const err = new Error(`CORS: origin "${origin}" is not allowed.`);
      (err as any).status = 403;
      cb(err);
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "X-Requested-With",
      "X-Session-Id",
    ],
  }),
);

// 4.1. Custom JSON replacer لمعالجة Date objects بشكل آمن
app.set("json replacer", (key: string, value: any) => {
  if (value instanceof Date && typeof value.toISOString === "function") {
    return value.toISOString();
  }
  return value;
});

// 5.5. Health Checks and Utilities
app.get("/healthz", (_req, res) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() });
});

app.get("/api/healthz", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ status: "ok" });
  } catch {
    // Railway healthchecks will kill the container if we return 503.
    // If the DB is temporarily unreachable due to internal DNS delays, we want to stay alive.
    res
      .status(200)
      .json({ status: "error", message: "Database temporarily unreachable" });
  }
});

app.get("/api/ping", (_req, res) => {
  res.json({ status: "ok", uptime: process.uptime() });
});

// 6. إعداد الـ Session
const SESSION_TIMEOUT_MS = parseInt(
  process.env["SESSION_TIMEOUT_MS"] ?? String(30 * 60 * 1000),
  10,
);
const isProduction = process.env["NODE_ENV"] === "production";

// Sessions live in PostgreSQL (public.user_sessions, created by the start-up
// migrations) by default in production, so they survive restarts and every
// instance sees them. SESSION_STORE=memory|postgresql still overrides.
const sessionStoreType = (
  process.env["SESSION_STORE"] ?? (isProduction ? "postgresql" : "memory")
)
  .trim()
  .toLowerCase();
let sessionStore: session.Store;

if (["postgresql", "postgres", "pg"].includes(sessionStoreType)) {
  try {
    const PgSessionStore = connectPgSimple(session);
    sessionStore = new PgSessionStore({
      pool,
      tableName: process.env["SESSION_TABLE"] ?? "user_sessions",
      createTableIfMissing: false,
      pruneSessionInterval: 15 * 60,
      ttl: SESSION_TIMEOUT_MS / 1000,
      disableTouch: false,
    }) as unknown as session.Store;
  } catch (err) {
    logger.error(
      { err },
      "[Session] Failed to init PostgreSQL store, falling back to MemoryStore",
    );
    sessionStore = new session.MemoryStore();
  }
} else {
  if (isProduction) {
    logger.warn(
      "[Session] SESSION_STORE=memory in production: sessions are lost on every restart",
    );
  }
  sessionStore = new session.MemoryStore();
}

// Session cookie "Secure" flag. COOKIE_SECURE=true|false wins; otherwise
// production sets it whenever the request came over HTTPS (Railway's proxy
// says so in X-Forwarded-Proto, trusted via "trust proxy"), and a plain-HTTP
// install (docker-compose on a LAN) keeps working.
const cookieSecureEnv = (process.env["COOKIE_SECURE"] ?? "")
  .trim()
  .toLowerCase();
const cookieSecure: boolean | "auto" =
  cookieSecureEnv === "true"
    ? true
    : cookieSecureEnv === "false"
      ? false
      : isProduction
        ? "auto"
        : false;

setSessionStore(sessionStore);

// WebSocket upgrades authenticate against the same store as HTTP requests
setWsSessionStore(sessionStore as any);

// Session signing key. A missing key in production is fatal (never sign cookies
// with a public, source-known constant). In development only, fall back to a
// random per-boot key — dev sessions reset on restart, which is fine and far
// safer than a shared literal.
const sessionSecret = process.env["SESSION_SECRET"];
if (!sessionSecret && isProduction) {
  throw new Error("SESSION_SECRET is required in production");
}
const sessionMiddleware = session({
  name: "sunrise.sid",
  secret: sessionSecret ?? crypto.randomBytes(32).toString("hex"),
  store: sessionStore,
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: {
    path: "/",
    httpOnly: true,
    secure: cookieSecure,
    sameSite: "lax",
    maxAge: SESSION_TIMEOUT_MS,
  },
});

// Native app fallback: a portal session presented by X-Session-Id (or Bearer)
// header is adopted under its own id, so logout revokes it and requests don't
// mint a new session row each time. Admin sessions are cookie-only: a leaked
// admin session id in storage or a log is useless.
const restoreHeaderSession = restoreHeaderPortalSession(sessionStore as any);

app.use((req, res, next) => {
  if (
    req.path === "/api/ping" ||
    req.path === "/api/healthz" ||
    req.path === "/healthz"
  ) {
    return next();
  }
  return sessionMiddleware(req, res, () =>
    restoreHeaderSession(req, res, next),
  );
});

// 6.1. الـ Body Parsers — after the session, so the size limit can depend on
// whether the caller is signed in (see lib/body-limits.ts).
const bodyParsers: Record<
  BodyLimitTier,
  [express.RequestHandler, express.RequestHandler]
> = {
  signedIn: [
    express.json({ limit: SIGNED_IN_BODY_LIMIT }),
    express.urlencoded({ limit: SIGNED_IN_BODY_LIMIT, extended: true }),
  ],
  machine: [
    express.json({ limit: MACHINE_BODY_LIMIT }),
    express.urlencoded({ limit: MACHINE_BODY_LIMIT, extended: true }),
  ],
  anonymous: [
    express.json({ limit: ANONYMOUS_BODY_LIMIT }),
    express.urlencoded({ limit: ANONYMOUS_BODY_LIMIT, extended: true }),
  ],
};
app.use((req, res, next) => {
  const [json, form] = bodyParsers[bodyLimitTier(req)];
  json(req, res, (err?: unknown) => {
    if (err) return next(err);
    form(req, res, next);
  });
});

// 6.2. الـ Date Sanitizer قبل الـ Routes ✅
app.use("/api", sanitizeDates);

// 7. الـ API Routes والـ Middlewares الخاصة بها
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const GLOBAL_SYNC_PATHS = [
  "/users",
  "/properties",
  "/settings",
  "/lookup-values",
  "/lookup_values",
];

function collectSyncPropertyIds(req: Request): number[] {
  const ids = new Set<number>();
  const candidates = [
    (req.query as any)?.propertyId,
    (req.body as any)?.propertyId,
    (req.session as any)?.propertyId,
    (req.session as any)?.portal?.propertyId,
  ];

  for (const value of candidates) {
    const id = Number(value);
    if (Number.isFinite(id) && id > 0) ids.add(id);
  }

  const propertyIds = (req.body as any)?.propertyIds;
  if (Array.isArray(propertyIds)) {
    for (const value of propertyIds) {
      const id = Number(value);
      if (Number.isFinite(id) && id > 0) ids.add(id);
    }
  }

  return [...ids];
}

function detectRouteModule(path: string): WsModule | null {
  if (path.startsWith("/assignments")) return "accommodation";
  if (path.startsWith("/reservations")) return "reservations";
  if (
    path.startsWith("/rooms") ||
    path.startsWith("/buildings") ||
    path.startsWith("/floors")
  )
    return "housing";
  if (path.startsWith("/profiles")) return "profiles";
  if (path.startsWith("/maintenance")) return "maintenance";
  if (path.startsWith("/housekeeping")) return "housekeeping";
  if (path.startsWith("/hostings")) return "accommodation";
  if (path.startsWith("/hosting-requests")) return "hosting-requests";
  if (path.startsWith("/room-inventory")) return "housing";
  if (path.startsWith("/workers")) return "workers";
  if (path.startsWith("/evaluations")) return "evaluations";
  if (path.startsWith("/activities")) return "activities";
  if (path.startsWith("/users")) return "users";
  if (
    path.startsWith("/settings") ||
    path.startsWith("/lookup-values") ||
    path.startsWith("/lookup_values")
  )
    return "settings";
  if (path.startsWith("/properties")) return "properties";
  return null;
}

function detectAction(method: string): WsAction {
  switch (method) {
    case "POST":
      return "created";
    case "PUT":
    case "PATCH":
      return "updated";
    case "DELETE":
      return "deleted";
    default:
      return "sync";
  }
}

app.use("/api", (req, res, next) => {
  if (!MUTATING_METHODS.has(req.method)) return next();

  res.on("finish", () => {
    if (res.statusCode < 200 || res.statusCode >= 400) return;

    const module = detectRouteModule(req.path);
    const action = detectAction(req.method);
    const shouldGlobalSync = GLOBAL_SYNC_PATHS.some((path) =>
      req.path.startsWith(path),
    );
    const propertyIds = collectSyncPropertyIds(req);

    // 1. If property is known and module detected: Send targeted update to that property only!
    if (module && propertyIds.length > 0) {
      for (const propertyId of propertyIds) {
        broadcastToProperty(propertyId, {
          module,
          action,
        });
      }
      return;
    }

    // 2. If global setting/user changed or property is unknown:
    if (shouldGlobalSync || propertyIds.length === 0) {
      if (module) {
        // Send module-targeted invalidation to all clients without nuclear full-refetch
        broadcastDataUpdatedAll(module, action);
      } else {
        broadcastSyncEverywhere();
      }
      return;
    }

    // 3. Fallback: Broadcast property sync
    for (const propertyId of propertyIds) {
      broadcastSyncAll(propertyId);
    }
  });

  next();
});

// منع تخزين الكاش للبيانات الديناميكية الخاصة بالـ API لضمان استرجاع أحدث البيانات دوماً
app.use("/api", (_req, res, next) => {
  res.setHeader(
    "Cache-Control",
    "no-store, no-cache, must-revalidate, proxy-revalidate",
  );
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
  next();
});

// Last activity time of signed-in sessions (saved at most once a minute).
app.use("/api", (req, _res, next) => {
  const s = req.session as any;
  if (s?.userId && Date.now() - Number(s.lastSeenAt ?? 0) > 60_000) {
    s.lastSeenAt = Date.now();
  }
  next();
});

app.use("/api", securityHeadersMiddleware);
// A resident whose portal password must be changed reaches only the
// change-password / session-info / logout endpoints (403 PASSWORD_CHANGE_REQUIRED).
app.use("/api", portalPasswordChangeGate);
app.use("/api", apiRateLimit);
app.use("/api", auditLogMiddleware);

// Setup Swagger UI at /api/docs
setupSwagger(app);

// Any write may change report data: drop the cached report lists once it succeeds.
app.use("/api", (req, res, next) => {
  if (
    req.method !== "GET" &&
    req.method !== "HEAD" &&
    req.method !== "OPTIONS"
  ) {
    res.on("finish", () => {
      if (res.statusCode < 400) clearReportDatasetCache();
    });
  }
  next();
});
app.use("/api", router);

// 8. معالجة المسارات غير الموجودة (404) — bilingual
app.use(notFoundHandler);

// 9. الـ Global Error Handler (يجب أن يكون في النهاية)
// ZodError from validate() → bilingual HTTP 400; other errors → status or 500.
app.use(errorHandler);

export default app;
