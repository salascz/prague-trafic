// Default journeys and settings, and their storage in localStorage (on this device only).

import { DEFAULT_WALKING } from "./geo.js";
import { validateJourneys } from "./planner.js";

// Stop names must match PID stop names exactly (diacritics included).
// Leg fields:
//   from, to         stop name (or a list of names) where you board and get off
//   routes           optional: only these lines, e.g. ["7"]; default is any line that goes there
//   transferMinutes  optional: fixed walk before this leg, instead of one computed from stop positions
// Journey field:
//   hours            optional: { from: "04:00", to: "12:00" }, when you usually make it (may pass
//                    midnight); settles the direction when the app is opened where you change
// An example: change it in Settings → Journeys.
export const DEFAULT_JOURNEYS = [
  {
    id: "to-work",
    name: "To work",
    hours: { from: "04:00", to: "12:00" },
    legs: [
      { from: "Praha-Radotín", to: "Praha-Smíchov" },
      { from: "Smíchovské nádraží", to: "Anděl" },
    ],
  },
  {
    id: "home",
    name: "Home",
    hours: { from: "12:00", to: "04:00" },
    legs: [
      { from: "Anděl", to: "Smíchovské nádraží" },
      { from: "Praha-Smíchov", to: "Praha-Radotín" },
    ],
  },
];

export const DEFAULT_SETTINGS = {
  language: "auto", // "auto" (device language, else Czech), "cs" or "en"
  apiKey: "",
  useLocation: true,
  walking: { ...DEFAULT_WALKING },
};

const KEYS = { journeys: "pt.journeys", settings: "pt.settings", lastJourney: "pt.lastJourney", trip: "pt.trip" };

function read(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export function loadJourneys() {
  const stored = read(KEYS.journeys, null);
  return stored && validateJourneys(stored).length === 0 ? stored : structuredClone(DEFAULT_JOURNEYS);
}

export function saveJourneys(journeys) {
  const problems = validateJourneys(journeys);
  if (problems.length) return problems;
  localStorage.setItem(KEYS.journeys, JSON.stringify(journeys));
  return [];
}

export function resetJourneys() {
  localStorage.removeItem(KEYS.journeys);
  return structuredClone(DEFAULT_JOURNEYS);
}

export function loadSettings() {
  const stored = read(KEYS.settings, {});
  return {
    ...DEFAULT_SETTINGS,
    ...stored,
    walking: { ...DEFAULT_SETTINGS.walking, ...(stored.walking ?? {}) },
  };
}

export function saveSettings(settings) {
  localStorage.setItem(KEYS.settings, JSON.stringify(settings));
}

export const loadLastJourney = () => localStorage.getItem(KEYS.lastJourney);
export const saveLastJourney = (id) => localStorage.setItem(KEYS.lastJourney, id);

// The trip in progress: { id: journey id, at: when it was last at its start or chosen }.
export const loadTrip = () => read(KEYS.trip, null);
export const saveTrip = (trip) => localStorage.setItem(KEYS.trip, JSON.stringify(trip));

// Positions of stops seen in departure boards, by stop name: [lat, lon].
// Lets the app pick the journey you are nearest to before loading its boards.
export function loadStopCoords() {
  try {
    return JSON.parse(localStorage.getItem("pt.stopCoords")) ?? {};
  } catch {
    return {};
  }
}

export function saveStopCoords(coords) {
  localStorage.setItem("pt.stopCoords", JSON.stringify(coords));
}
