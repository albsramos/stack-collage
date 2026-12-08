// Tells the app when a new version has been downloaded and is waiting to take over.
//
// The service worker never swaps versions under an open page (see vite.config.ts): a new one waits until the app
// is closed. On iPhone a Home Screen app is rarely closed (it resumes from the background), and it only looks for
// a new version when it starts, so an update could wait for days. This looks again whenever the app comes back to
// the foreground, and every half hour while it stays open, and says when one is ready, so the app can offer a
// refresh (`reloadToUpdate` in stale.ts) at a moment that loses nothing.

const CHECK_EVERY_MS = 30 * 60 * 1000;
/** Coming back to the app checks at most this often, so flipping between apps doesn't fetch each time. */
const MIN_GAP_MS = 60 * 1000;

/** Calls `onReady` once a new version is waiting. Returns a function that stops watching. */
export function watchForUpdates(onReady: () => void): () => void {
  if (!('serviceWorker' in navigator)) return () => {};
  let stopped = false;
  let told = false;
  let lastCheck = 0;
  let timer = 0;
  let onVisible: (() => void) | null = null;

  const tell = () => {
    if (stopped || told) return;
    told = true;
    onReady();
  };

  // `ready`, not getRegistration(): on a first visit the worker is still installing when the app starts.
  void navigator.serviceWorker.ready.then((reg) => {
    if (stopped) return;
    // A version that finished downloading on an earlier visit. Without a controller, this page isn't run by a service
    // worker yet (the first visit), so there's no older version to replace.
    const waiting = () => {
      if (reg.waiting && navigator.serviceWorker.controller) tell();
    };
    const follow = (sw: ServiceWorker | null) =>
      sw?.addEventListener('statechange', () => {
        if (sw.state === 'installed') waiting();
      });
    waiting();
    follow(reg.installing); // the check the browser makes at launch may already be downloading one
    reg.addEventListener('updatefound', () => follow(reg.installing));

    const check = () => {
      if (stopped || told || !navigator.onLine) return;
      lastCheck = Date.now();
      reg.update().catch(() => {}); // offline or the server is down: try again next time
    };
    onVisible = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastCheck > MIN_GAP_MS) check();
    };
    document.addEventListener('visibilitychange', onVisible);
    timer = window.setInterval(check, CHECK_EVERY_MS);
    lastCheck = Date.now(); // the browser has just checked, as it does when the app starts
  });

  return () => {
    stopped = true;
    window.clearInterval(timer);
    if (onVisible) document.removeEventListener('visibilitychange', onVisible);
  };
}
