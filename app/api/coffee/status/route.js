import {
  AD_COFFEE_COOKIE, AD_COFFEE_COOKIE_SECONDS, COFFEE_COOKIE, COFFEE_PASS_MS, FREE_LOOK_COOKIE, adCoffeeDue, coffeeConfig, coffeePassEndingAt,
  coffeePassEndsAt, createCoffeePass, freeLookState, readCookie, secondsUntilNextCafeDay
} from "../../../../lib/coffeePass.js";
import { freeLookStartHere, paidConnectionEndsAt, rememberPaidConnection } from "../../../../lib/coffeeConnection.js";
import { passKeyFor, showPassKey } from "../../../../lib/coffeeKey.js";
import { REGULAR_COOKIE, REGULAR_COOKIE_SECONDS, coffeeNote, offerFor, readNote, strongerNote } from "../../../../lib/coffeeRegular.js";
import { CREATOR_COOKIE, withCreator } from "../../../../lib/creatorLinks.js";
import { extractIp } from "../../../../lib/presenceStore.js";
import { getRedis } from "../../../../lib/redis.js";

export const dynamic = "force-dynamic";

// Whether this visitor has a coffee running (in this browser, or paid from the
// same internet connection), with its pass key to open it on
// another device, and how much of today's free look is left (counted from the
// first visit of this browser or connection, so a reload or a private window
// does not reset it), and what to offer: the coffee,
// then from another day also a month, then also a year (see coffeeRegular). Never returns a secret.
// While the café is free (see coffeeConfig) everyone is unlocked, which also
// closes a price window still open in an older tab, and nothing is counted.
export async function GET(request) {
  const config = coffeeConfig();
  const cookies = request.headers.get("cookie");
  const headers = new Headers({ "Cache-Control": "no-store" });
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  let pass = readCookie(cookies, COFFEE_COOKIE);
  let endsAt = config.ready ? coffeePassEndsAt(pass, config.stripeKey) : 0;
  if (config.enabled && !endsAt) {
    let paidHere = 0;
    try { paidHere = await paidConnectionEndsAt(getRedis(), extractIp(request), config.stripeKey); } catch { paidHere = 0; }
    const shared = paidHere ? coffeePassEndingAt(config.stripeKey, paidHere) : null;
    if (shared && coffeePassEndsAt(shared, config.stripeKey)) {
      pass = shared;
      endsAt = paidHere;
      headers.append("Set-Cookie", `${COFFEE_COOKIE}=${pass}; Path=/; Max-Age=${Math.ceil((endsAt - Date.now()) / 1000)}; HttpOnly; SameSite=Lax${secure}`);
    }
  }
  // A visitor from a /c/<name> link: the first 12 hours are free, once.
  if (config.enabled && !endsAt && adCoffeeDue(request.url, cookies)) {
    pass = createCoffeePass(config.stripeKey);
    endsAt = coffeePassEndsAt(pass, config.stripeKey);
    headers.append("Set-Cookie", `${COFFEE_COOKIE}=${pass}; Path=/; Max-Age=${Math.ceil((endsAt - Date.now()) / 1000)}; HttpOnly; SameSite=Lax${secure}`);
    headers.append("Set-Cookie", `${AD_COFFEE_COOKIE}=1; Path=/; Max-Age=${AD_COFFEE_COOKIE_SECONDS}; HttpOnly; SameSite=Lax${secure}`);
  }
  const paid = endsAt > 0;
  const unlocked = paid || !config.enabled;
  const long = endsAt - Date.now() > COFFEE_PASS_MS + 60_000;
  // A month or a year stays open for the reader's connection, visit by visit.
  if (long) {
    try { await rememberPaidConnection(getRedis(), extractIp(request), config.stripeKey, endsAt); } catch {}
  }
  let note = null;
  if (config.ready) {
    const known = readNote(readCookie(cookies, REGULAR_COOKIE));
    note = strongerNote(known, long ? "month" : paid ? coffeeNote(endsAt) : null);
    if (note && note !== known) headers.append("Set-Cookie", `${REGULAR_COOKIE}=${note}; Path=/; Max-Age=${REGULAR_COOKIE_SECONDS}; HttpOnly; SameSite=Lax${secure}`);
  }
  let passKey = null;
  if (paid) {
    try { passKey = await passKeyFor(getRedis(), pass, endsAt, config.stripeKey); } catch { passKey = null; }
  }
  let freeSeconds = 0;
  if (config.enabled && !unlocked) {
    let startedHere = null;
    try { startedHere = await freeLookStartHere(getRedis(), extractIp(request), config.stripeKey); } catch { startedHere = null; }
    const state = freeLookState(readCookie(cookies, FREE_LOOK_COOKIE), config.stripeKey, new Date(), startedHere);
    freeSeconds = state.secondsLeft;
    if (state.cookie) {
      headers.append("Set-Cookie", `${FREE_LOOK_COOKIE}=${state.cookie}; Path=/; Max-Age=${secondsUntilNextCafeDay()}; HttpOnly; SameSite=Lax${secure}`);
    }
  }
  // Sent by a creator: their name goes along with the payment.
  const creator = readCookie(cookies, CREATOR_COOKIE);
  return Response.json({
    enabled: config.enabled,
    unlocked,
    coffeeSeconds: paid ? Math.ceil((endsAt - Date.now()) / 1000) : 0,
    coffeeEndsAt: paid ? endsAt : null,
    passKey: passKey ? showPassKey(passKey) : null,
    paymentLink: config.enabled ? withCreator(config.paymentLink, creator) : null,
    offer: config.enabled ? offerFor(note, { month: config.monthLink, year: config.yearLink }) : null,
    monthLink: config.enabled ? withCreator(config.monthLink, creator) : null,
    yearLink: config.enabled ? withCreator(config.yearLink, creator) : null,
    freeSeconds
  }, { headers });
}
