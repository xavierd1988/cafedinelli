// Where a reader comes from: Google Search, another search engine, or elsewhere.
// Gmail, Google News and the other Google sites are not Google Search, and a
// paid click (gclid…) is an ad, not a search result.
export function visitSource(referrer, search = "") {
  let host;
  try { host = new URL(referrer).hostname.toLowerCase(); } catch { return "other"; }
  if (/[?&](gclid|gbraid|wbraid|utm_[a-z]+)=/i.test(search)) return "other";
  if (host === "com.google.android.googlequicksearchbox") return "google"; // the Google app on Android
  if (/^(www\.)?google\.[a-z]{2,3}(\.[a-z]{2})?$/.test(host)) return "google";
  return /(^|\.)(bing\.com|duckduckgo\.com|search\.yahoo\.com|ecosia\.org|search\.brave\.com|startpage\.com|qwant\.com)$/.test(host) ? "search" : "other";
}

export function meterPage(pathname, source) {
  const slug = pathname.match(/^\/why\/([a-z0-9-]+)\/?$/)?.[1];
  if (slug) return slug;
  if (/^\/why\/?$/.test(pathname)) return "list";
  return source === "other" ? null : "site";
}
