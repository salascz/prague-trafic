import { t } from "./i18n.js";

// Line colours by GTFS route type (and metro line), used by cards, map and vehicle panel.

const METRO = { A: "#00A562", B: "#F8B322", C: "#E3001B" };

const TYPE_NAMES = { tram: 0, metro: 1, train: 2, bus: 3, ferry: 4, funicular: 7, trolleybus: 11 };

export function typeNumber(type) {
  if (Number.isFinite(type)) return type;
  if (Number.isFinite(Number(type))) return Number(type);
  return TYPE_NAMES[type] ?? 3;
}

/** { bg, fg } for a line badge. */
export function lineColor(type, route) {
  const t = typeNumber(type);
  if (t === 1) {
    const bg = METRO[route] ?? METRO.A;
    return { bg, fg: route === "B" ? "#1a1a1a" : "#fff" };
  }
  const bg = { 0: "#B4232A", 2: "#2457C5", 4: "#0091C7", 7: "#6B7280", 11: "#8A1C7C" }[t] ?? "#0078A8";
  return { bg, fg: "#fff" };
}

const KNOWN_TYPES = new Set([0, 1, 2, 3, 4, 7, 11]);
const typeKey = (type) => (KNOWN_TYPES.has(typeNumber(type)) ? typeNumber(type) : "x");

/** "Tram", "Vlak" … in the current language. */
export const typeLabel = (type) => t(`type.${typeKey(type)}`);
/** The form used after "for the" / "na": "tram", "lanovku" … */
export const typeObject = (type) => t(`typeAcc.${typeKey(type)}`);
