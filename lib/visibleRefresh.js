// Keep long-lived tabs current without doing background network work.
// Each subscriber owns its request and cancels it when its view unmounts.
export function startVisibleRefresh(refresh, {
  window: view = window,
  document: page = document,
  intervalMs = 60000,
  // Waits before trying again after a failure (the last one repeats until it
  // works), and how long one try may take. Without them, the next turn retries.
  retryMs = [],
  attemptMs = 0
} = {}) {
  let stopped = false;
  let active = null;
  let failures = 0;
  let retryTimer = null;

  function run() {
    if (stopped || page.visibilityState === "hidden" || active) return;
    const request = new AbortController();
    active = request;
    if (retryTimer) { view.clearTimeout(retryTimer); retryTimer = null; }
    const limit = attemptMs ? view.setTimeout(() => request.abort(), attemptMs) : null;
    let failed = false;
    Promise.resolve()
      .then(() => {
        if (!request.signal.aborted) return refresh(request.signal);
      })
      .catch(() => { failed = true; /* A later refresh retries; keep the last good data. */ })
      .finally(() => {
        if (limit) view.clearTimeout(limit);
        // Also stop sibling fetches if a grouped refresh rejected early.
        request.abort();
        if (active === request) active = null;
        if (!failed) { failures = 0; return; }
        if (stopped || !retryMs.length) return;
        retryTimer = view.setTimeout(run, retryMs[Math.min(failures, retryMs.length - 1)]);
        failures += 1;
      });
  }

  page.addEventListener("visibilitychange", run);
  view.addEventListener("focus", run);
  view.addEventListener("online", run);
  const timer = view.setInterval(run, intervalMs);
  run();

  return () => {
    stopped = true;
    active?.abort();
    if (retryTimer) view.clearTimeout(retryTimer);
    view.clearInterval(timer);
    page.removeEventListener("visibilitychange", run);
    view.removeEventListener("focus", run);
    view.removeEventListener("online", run);
  };
}

// The edition is what readers came for: when it does not arrive, ask again
// within seconds, not at the next minute.
export const EDITION_REFRESH = { retryMs: [1000, 2000, 4000, 8000, 15000], attemptMs: 12000 };

export async function fetchFreshJson(url, signal) {
  const response = await fetch(url, { cache: "no-store", signal });
  if (!response.ok) throw new Error(`Refresh failed: ${response.status}`);
  return response.json();
}

// Keep usable sources when another endpoint fails, and wait for every request
// before allowing the next refresh to start.
export function fetchFreshSources(urls, signal) {
  return Promise.allSettled(urls.map((url) => fetchFreshJson(url, signal)));
}
