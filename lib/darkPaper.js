// The paper in the dark: every colour keeps its hue and changes its light.
// The morning mail brings its own inline colours, never quite the same from
// one day to the next, so they are converted by rule and not from a list.

const NAMES = { white: "#ffffff", black: "#000000" };

function toHsl(hex) {
  let h = hex.slice(1);
  if (h.length < 6) h = [...h].map((c) => c + c).join("");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  const alpha = h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), c = max - min, l = (max + min) / 2;
  let hue = 0;
  if (c) hue = max === r ? ((g - b) / c) % 6 : max === g ? (b - r) / c + 2 : (r - g) / c + 4;
  return { h: Math.round(((hue * 60) + 360) % 360), c, l, s: c ? c / (1 - Math.abs(2 * l - 1)) : 0, alpha };
}

function toHex(h, s, l, alpha = 1) {
  const f = (n) => {
    const k = (n + h / 30) % 12;
    const v = l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(v * 255).toString(16).padStart(2, "0");
  };
  const tail = alpha < 1 ? Math.round(alpha * 255).toString(16).padStart(2, "0") : "";
  return `#${f(0)}${f(8)}${f(4)}${tail}`;
}

const clamp = (n, low, high) => Math.min(high, Math.max(low, n));

/** One colour in its role: "ground", "text" or "line". */
export function darkColor(hex, role) {
  const { h, c, l, s, alpha } = toHsl(hex);
  if (alpha < 1) return hex;
  if (role === "ground") {
    // Already dark, or a full colour with white words on it: it stays.
    if (l < 0.5 || c > 0.35) return hex;
    return toHex(h, Math.min(0.42, c * 3.2), clamp(0.115 + (1 - l) * 0.55, 0.115, 0.3));
  }
  if (role === "line") {
    if (c > 0.3) return toHex(h, Math.min(s, 0.75), Math.max(l, 0.55));
    return toHex(h, Math.min(0.12, c), clamp(0.2 + (1 - l) * 0.6, 0.2, 0.42));
  }
  if (l >= 0.75) return hex;
  return toHex(h, c > 0.12 ? Math.min(s, 0.85) : Math.min(s, 0.1), clamp(1 - l * 0.72, 0.7, 0.92));
}

const ROLES = [
  [/^(background(-color|-image)?|--[\w-]*(tint|ground))$/i, "ground"],
  [/^(color|fill|stroke|--[\w-]*color)$/i, "text"],
  [/^(border|outline)(?!.*radius)[\w-]*$/i, "line"],
];

/** "name: value; name: value" with each colour converted. */
export function darkDeclarations(text) {
  return text.replace(/([\w-]+)(\s*:\s*)([^;{}]+)/g, (all, name, colon, value) => {
    const role = ROLES.find(([pattern]) => pattern.test(name))?.[1];
    // A picture inside the value keeps its own colours.
    if (!role || /url\(/.test(value)) return all;
    const next = value
      // The browser rewrites #fff as rgb(255, 255, 255) in the rows it touched.
      .replace(/rgb\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)\s*\)/gi, (rgb, ...parts) =>
        `#${parts.slice(0, 3).map((n) => Math.min(255, Number(n)).toString(16).padStart(2, "0")).join("")}`)
      .replace(/\b(white|black)\b/gi, (word) => NAMES[word.toLowerCase()])
      .replace(/#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b/gi, (hex) => darkColor(hex, role));
    return `${name}${colon}${next}`;
  });
}

/** The mail's HTML with its inline colours in the dark. */
export function darkPaper(html) {
  return String(html || "")
    .replace(/(\sstyle\s*=\s*)("([^"]*)"|'([^']*)')/gi, (all, start, quoted, double, single) =>
      `${start}${quoted[0]}${darkDeclarations(double ?? single)}${quoted[0]}`)
    .replace(/(\sbgcolor\s*=\s*["']?)(#[0-9a-f]{6}|#[0-9a-f]{3})\b/gi, (all, start, hex) => start + darkColor(hex, "ground"));
}
