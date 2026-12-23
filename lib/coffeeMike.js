// Mike asks "How are you?". A reader who had a tough day gets a coffee on the
// house; to anything else he says nothing. "Tuff" counts too.
export const MIKE_GIFT_REPLY = "This one's on the house. Free for you for 12 hours ☕";

export function isToughDay(message) {
  const words = String(message || "").toLowerCase().replace(/[^a-z]+/g, " ");
  return /\b(tough|tuff) ?day\b/.test(words);
}
