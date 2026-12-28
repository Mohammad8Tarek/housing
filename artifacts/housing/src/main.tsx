import { createRoot } from "react-dom/client";
import App from "./App";
import "./index.css";
import { registerServiceWorker } from "./register-service-worker";
import { setBaseUrl } from "@workspace/api-client-react";
import { getApiBaseUrl, installApiFetchInterceptor } from "@/lib/api-origin";
import { reloadForNewBuild } from "@/lib/stale-build";

// Load the Sentry SDK lazily and only when a DSN is configured, so the
// ~200kB browser-tracing + replay bundle never enters the main entry chunk
// (which loads on every page view).
if (import.meta.env.VITE_SENTRY_DSN) {
  void import("@sentry/react").then((Sentry) => {
    Sentry.init({
      dsn: import.meta.env.VITE_SENTRY_DSN,
      integrations: [
        Sentry.browserTracingIntegration(),
        Sentry.replayIntegration(),
      ],
      tracesSampleRate: 1.0,
      replaysSessionSampleRate: 0.1,
      replaysOnErrorSampleRate: 1.0,
    });
  });
}

setBaseUrl(getApiBaseUrl());
installApiFetchInterceptor();

// A tab opened before a deploy asks for page files that no longer exist: reload
// it once. The event is not cancelled on purpose. Cancelling it makes the import
// resolve to undefined, and the page then crashes with an unrelated error that
// ErrorBoundary can't recognise.
window.addEventListener("vite:preloadError", () => {
  reloadForNewBuild();
});

createRoot(document.getElementById("root")!).render(<App />);
registerServiceWorker();
