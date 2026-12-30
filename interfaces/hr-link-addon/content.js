/**
 * HR Link browser add-on: the part inside the Housing page. It tells the page
 * the add-on is here, and carries requests to background.js and answers back.
 * The page's side is artifacts/housing/src/lib/hr-link-addon.ts.
 */
/* global chrome */

const say = (message) =>
  window.postMessage({ from: "hr-link-addon", ...message }, location.origin);

const { version, host_permissions } = chrome.runtime.getManifest();
const hello = () =>
  say({
    hello: { version, sites: host_permissions.map((s) => s.slice(0, -2)) },
  });

window.addEventListener("message", ({ source, data }) => {
  if (source !== window || data?.to !== "hr-link-addon") return;
  if (data.hello) return hello();
  const { id, request } = data;
  let answered = false;
  const answer = (value) => {
    if (!answered) say({ id, answer: value });
    answered = true;
  };
  try {
    const port = chrome.runtime.connect();
    port.onMessage.addListener((m) => {
      if (!m.answer) return;
      answer(m.answer);
      port.disconnect();
    });
    port.onDisconnect.addListener(() => answer({ errorCode: "HR_UNEXPECTED" }));
    port.postMessage({ request });
  } catch {
    // The add-on was updated or removed while this page was open.
    answer({ errorCode: "HR_UNEXPECTED" });
  }
});

hello();
