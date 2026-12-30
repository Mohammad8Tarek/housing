/**
 * HR Link browser add-on: the part that reads HR.
 *
 * Someone presses "Get employee" in Housing; the page hands the request to the
 * add-on (content.js), which signs in to HR from this browser (or, without an
 * account, uses the person's own sign-in), reads the employee and gives the
 * page the answer. It only reads, only from the HR
 * sites in its manifest, and keeps nothing.
 *
 * Housing puts this file together when the add-on is downloaded
 * (artifacts/housing/src/lib/hr-link-addon.ts): `program` is the link program's
 * own code, so there is one way of reading HR.
 */
/* global chrome, program */

const KEEP_AWAKE_MS = 20_000;

const mayOpen = (address) =>
  chrome.runtime
    .getManifest()
    .host_permissions.includes(`*://${new URL(address).hostname}/*`);

/**
 * The person may be signed in to HR in this same browser, as another user or
 * in another branch. Their sign-in is put aside while the add-on uses its own,
 * and put back afterwards.
 */
async function withOwnSignIn(domain, work) {
  const signOut = async () => {
    for (const c of await chrome.cookies.getAll({ domain }))
      await chrome.cookies.remove({ url: addressOf(c), name: c.name });
  };
  const theirs = await chrome.cookies.getAll({ domain });
  try {
    return await work(signOut);
  } finally {
    await signOut();
    for (const c of theirs) {
      const { hostOnly, session: _session, ...cookie } = c;
      if (hostOnly) delete cookie.domain;
      await chrome.cookies.set({ ...cookie, url: addressOf(c) });
    }
  }
}
const addressOf = (c) =>
  `http${c.secure ? "s" : ""}://${c.domain.replace(/^\./, "")}${c.path}`;

/** `fetch` for the program: here the browser itself keeps HR's cookies. */
const fetchFor = (stopped) => async (url, init) => {
  if (stopped()) throw new Error("the page was closed");
  const res = await fetch(url, {
    ...init,
    credentials: "include",
    // A browser does not show where a redirect leads, so it follows it. It
    // cannot read other sites than the ones in the manifest.
    redirect: "follow",
    cache: "no-store",
  }).catch((err) => {
    console.info(`${url.pathname}: ${err.message}`);
    throw err;
  });
  if (new URL(res.url).hostname !== url.hostname)
    throw new Error("HR sent us to another site");
  return res;
};

function read(request, stopped) {
  const { source } = request;
  if (!mayOpen(source.url)) return { errorCode: "HR_UNREACHABLE" };
  const readAs = (signIn) => {
    class Client extends program.HrClient {
      signIn() {
        return signIn(this, () => super.signIn());
      }
    }
    return program.answerRequest(
      request,
      () => new Client(source, fetchFor(stopped)),
      // For whoever opens the add-on's own console: what happened, no data.
      (text) => console.info(text),
    );
  };
  // Housing gave no account: this person may not have it. They are signed in to
  // HR here themselves, or they are told to; nothing is typed for them.
  if (source.password === undefined)
    return readAs((client) =>
      client.openEmployees(
        "HR_SIGN_IN_FIRST",
        "nobody is signed in to HR in this browser",
      ),
    );
  return withOwnSignIn(new URL(source.url).hostname, (signOut) =>
    readAs(async (_client, signIn) => {
      await signOut();
      return signIn();
    }),
  );
}

/** One at a time: they share the browser's one sign-in to HR. */
let last = Promise.resolve();

chrome.runtime.onConnect.addListener((port) => {
  let closed = false;
  // Chrome puts an add-on to sleep after 30 quiet seconds.
  const awake = setInterval(
    () => port.postMessage({ working: true }),
    KEEP_AWAKE_MS,
  );
  const end = () => {
    closed = true;
    clearInterval(awake);
  };
  port.onDisconnect.addListener(end);
  port.onMessage.addListener(({ request }) => {
    last = last
      .then(() => read(request, () => closed))
      .catch(() => ({ errorCode: "HR_UNEXPECTED" }))
      .then((answer) => {
        if (closed) return;
        port.postMessage({ answer });
        end();
      });
  });
});
