// The short guide shown once per device, right after a reader has opened the
// café (paid, typed a pass key, or got Mike's coffee). Never on arrival.
const KEY = "cafe-guide"; // "due" once opened here, "done" once seen or skipped

function store() {
  try { return window.localStorage; } catch { return null; }
}

// Called when the café opens because of something the reader just did.
export function guideIsDue() {
  try {
    const storage = store();
    if (storage && storage.getItem(KEY) !== "done") storage.setItem(KEY, "due");
  } catch { /* Without storage there is no guide, rather than one at each visit. */ }
}

export function shouldGuide() {
  try { return store()?.getItem(KEY) === "due"; } catch { return false; }
}

export function guideIsDone() {
  try { store()?.setItem(KEY, "done"); } catch { /* see above */ }
}

// Where the words go: below the lit place when they fit there, else above it,
// else beside it (a phone held sideways), else at the bottom of the screen.
// All in screen pixels; arrow is the middle of the arrow, along the bubble's side.
export const GAP = 46; // the arrow's room
export const EDGE = 12;
export function placeBubble({ spot, bubble, screen, gap = GAP, edge = EDGE }) {
  const width = Math.min(bubble.width, screen.width - 2 * edge);
  const middle = spot.x + spot.width / 2;
  const left = Math.max(edge, Math.min(middle - width / 2, screen.width - edge - width));
  const below = spot.y + spot.height + gap;
  const above = spot.y - gap - bubble.height;
  let side = "none";
  let top = Math.max(edge, screen.height - edge - bubble.height);
  if (below + bubble.height <= screen.height - edge) { side = "below"; top = below; }
  else if (above >= edge) { side = "above"; top = above; }
  else {
    const roomRight = screen.width - edge - (spot.x + spot.width + gap);
    const roomLeft = spot.x - gap - edge;
    const room = Math.max(roomRight, roomLeft);
    if (room >= 260 && bubble.height <= screen.height - 2 * edge) {
      const beside = Math.min(bubble.width, room);
      const center = spot.y + spot.height / 2;
      top = Math.max(edge, Math.min(center - bubble.height / 2, screen.height - edge - bubble.height));
      return {
        side: roomRight >= roomLeft ? "right" : "left",
        top: Math.round(top),
        left: Math.round(roomRight >= roomLeft ? spot.x + spot.width + gap : spot.x - gap - beside),
        width: Math.round(beside),
        arrow: Math.round(Math.max(top + 30, Math.min(center, top + bubble.height - 30)))
      };
    }
  }
  // The arrow leaves the bubble under the lit place, clear of its round corners.
  const arrow = Math.max(left + 30, Math.min(middle, left + width - 30));
  return { side, top: Math.round(top), left: Math.round(left), width: Math.round(width), arrow: Math.round(arrow) };
}
