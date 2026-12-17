// The journey editor in Settings: a form over a draft copy of the journeys.
// Text inputs change the draft in place (no re-render, so focus and the
// keyboard stay); buttons that add, move or remove things re-render.

import { icon } from "./icons.js";
import { t } from "./i18n.js";
import { loadStops, searchStops, exactStop, makeId, parseRoutes, reverseJourney } from "./stops.js";

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const clone = (x) => JSON.parse(JSON.stringify(x));
const fmtKm = (m) => (m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(m < 10_000 ? 1 : 0)} km`);

/**
 * @param {HTMLElement} root  where the form goes
 * @param {{ near?: () => ({lat, lon} | null), distance?: (a, b) => number }} opts
 */
export function createEditor(root, { near = () => null, distance = null } = {}) {
  let draft = [];
  let stops = null; // null until loaded; [] if loading failed
  let openField = null; // the stop input showing suggestions

  loadStops()
    .then((list) => {
      stops = list;
      markUnknown();
    })
    .catch(() => {
      stops = [];
    });

  const stopInput = (j, k, side, leg) => {
    const value = leg[side];
    const several = Array.isArray(value) && value.length > 1;
    const text = Array.isArray(value) ? value.join(" / ") : (value ?? "");
    const label = t(side === "from" ? "ed.from" : "ed.to");
    const placeholder = t(side === "from" ? "ed.fromPlaceholder" : "ed.toPlaceholder");
    return `<div class="stop-field je-row"><span class="je-label">${esc(label)}</span>
      <input data-field="${side}" value="${esc(text)}" placeholder="${esc(placeholder)}" aria-label="${esc(t("ed.stopAria", { label, n: k + 1 }))}"
        autocomplete="off" autocapitalize="words" spellcheck="false" enterkeyhint="done"
        ${several ? `disabled title="${esc(t("ed.several"))}"` : ""}>
      <div class="suggest" role="listbox" hidden></div>
      <p class="field-note" hidden></p>
    </div>`;
  };

  // Only journeys with a change need hours: at the first stop the location is enough.
  const hoursInputs = (j) => {
    const time = (field, key) =>
      `<input type="time" data-field="${field}" value="${esc(String(j.hours?.[key] ?? "").padStart(5, "0").replace(/^0+$/, ""))}" aria-label="${esc(t(key === "from" ? "ed.hoursFrom" : "ed.hoursTo"))}">`;
    return `<div class="je-hours">
          <span class="je-label">${esc(t("ed.hours"))}</span>
          ${time("hoursFrom", "from")}<span aria-hidden="true">–</span>${time("hoursTo", "to")}
        </div>`;
  };

  function render() {
    root.innerHTML = `${draft
      .map(
        (j, ji) => `<section class="je" data-j="${ji}">
        <div class="je-head">
          <input class="je-name" data-field="name" value="${esc(j.name)}" placeholder="${esc(t("ed.namePlaceholder"))}" aria-label="${esc(t("ed.nameAria"))}">
          <button type="button" class="icon-btn sm" data-act="up" aria-label="${esc(t("ed.up"))}" ${ji === 0 ? "disabled" : ""}>${icon("chevron-up")}</button>
          <button type="button" class="icon-btn sm" data-act="down" aria-label="${esc(t("ed.down"))}" ${ji === draft.length - 1 ? "disabled" : ""}>${icon("chevron-down")}</button>
          <button type="button" class="icon-btn sm danger" data-act="del-journey" aria-label="${esc(t("ed.delete", { name: j.name }))}" ${draft.length === 1 ? "disabled" : ""}>${icon("trash-2")}</button>
        </div>
        <ol class="je-legs">${j.legs
          .map(
            (leg, k) => `<li class="je-leg" data-k="${k}">
            <span class="je-num" aria-hidden="true">${k + 1}</span>
            <div class="je-fields">
              ${stopInput(ji, k, "from", leg)}
              ${stopInput(ji, k, "to", leg)}
              <label class="je-lines je-row"><span class="je-label">${esc(t("ed.lines"))}</span>
                <input data-field="routes" value="${esc((leg.routes ?? []).join(", "))}" placeholder="${esc(t("ed.linesPlaceholder"))}" autocomplete="off" autocapitalize="characters" spellcheck="false" aria-label="${esc(t("ed.linesAria", { n: k + 1 }))}"></label>
            </div>
            <button type="button" class="icon-btn sm" data-act="del-leg" aria-label="${esc(t("ed.removeLeg", { n: k + 1 }))}" ${j.legs.length === 1 ? "disabled" : ""}>${icon("x")}</button>
          </li>`,
          )
          .join("")}</ol>
        ${j.legs.length > 1 ? hoursInputs(j) : ""}
        <div class="je-actions">
          <button type="button" class="text-btn" data-act="add-leg">${icon("plus")} ${esc(t("ed.addLeg"))}</button>
          <button type="button" class="text-btn" data-act="reverse">${icon("arrow-left-right")} ${esc(t("ed.addBack"))}</button>
        </div>
      </section>`,
      )
      .join("")}
      <button type="button" class="btn add-journey" data-act="add-journey">${icon("plus")} ${esc(t("ed.addJourney"))}</button>`;
    markUnknown();
  }

  const where = (el) => {
    const j = Number(el.closest("[data-j]")?.dataset.j);
    const kEl = el.closest("[data-k]");
    return { j, k: kEl ? Number(kEl.dataset.k) : null };
  };
  const takenIds = () => new Set(draft.map((j) => j.id));

  // Flags stop names that are not PID stops (only once the list has loaded).
  function markUnknown(only = null) {
    if (!stops?.length) return;
    for (const input of only ? [only] : root.querySelectorAll('input[data-field="from"], input[data-field="to"]')) {
      if (input.disabled) continue;
      const note = input.parentElement.querySelector(".field-note");
      const bad = input.value.trim() !== "" && !exactStop(stops, input.value);
      input.classList.toggle("unknown", bad);
      note.hidden = !bad;
      note.textContent = bad ? t("ed.unknown") : "";
    }
  }

  function showSuggestions(input) {
    const box = input.parentElement.querySelector(".suggest");
    if (!stops) {
      box.innerHTML = `<p class="suggest-empty">${esc(t("ed.loadingStops"))}</p>`;
      box.hidden = false;
      return;
    }
    const pos = near();
    const hits = searchStops(stops, input.value, { near: pos });
    if (!input.value.trim() || !hits.length || (hits.length === 1 && hits[0].name === input.value)) {
      box.hidden = true;
      return;
    }
    box.innerHTML = hits
      .map(
        (s) => `<button type="button" role="option" data-pick="${esc(s.name)}">
          <span>${esc(s.name)}</span>
          ${s.train ? `<span class="suggest-tag">${icon("train-front")}</span>` : ""}
          ${pos && distance ? `<span class="suggest-dist">${fmtKm(distance(pos, s))}</span>` : ""}
        </button>`,
      )
      .join("");
    box.hidden = false;
    openField = input;
  }

  function hideSuggestions() {
    root.querySelectorAll(".suggest").forEach((b) => (b.hidden = true));
    openField = null;
  }

  function setField(input) {
    const { j, k } = where(input);
    const field = input.dataset.field;
    if (field === "name") draft[j].name = input.value;
    else if (field === "hoursFrom" || field === "hoursTo") {
      const hours = { from: "", to: "", ...draft[j].hours, [field === "hoursFrom" ? "from" : "to"]: input.value };
      if (hours.from || hours.to) draft[j].hours = hours;
      else delete draft[j].hours;
    } else if (field === "routes") {
      const routes = parseRoutes(input.value);
      if (routes) draft[j].legs[k].routes = routes;
      else delete draft[j].legs[k].routes;
    } else draft[j].legs[k][field] = input.value.trim();
  }

  root.addEventListener("input", (e) => {
    const input = e.target.closest("input[data-field]");
    if (!input) return;
    setField(input);
    if (input.dataset.field === "from" || input.dataset.field === "to") {
      input.classList.remove("unknown");
      input.parentElement.querySelector(".field-note").hidden = true;
      showSuggestions(input);
    }
  });

  root.addEventListener("focusout", (e) => {
    const input = e.target.closest('input[data-field="from"], input[data-field="to"]');
    if (!input) return;
    // Let a tap on a suggestion land first.
    setTimeout(() => {
      if (root.contains(document.activeElement) && document.activeElement.closest(".suggest")) return;
      if (openField === input) hideSuggestions();
      // Fix case and diacritics when the text is a known stop ("andel" -> "Anděl").
      const match = stops?.length ? exactStop(stops, input.value) : null;
      if (match && match.name !== input.value) {
        input.value = match.name;
        setField(input);
      }
      markUnknown(input);
    }, 150);
  });

  root.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target.matches("input")) {
      e.preventDefault(); // Enter would submit the settings form
      const first = e.target.parentElement.querySelector(".suggest:not([hidden]) [data-pick]");
      if (first) first.click();
      else e.target.blur();
    }
    if (e.key === "Escape" && openField) {
      e.preventDefault();
      e.stopPropagation();
      hideSuggestions();
    }
  });

  root.addEventListener("click", (e) => {
    const pick = e.target.closest("[data-pick]");
    if (pick) {
      const input = pick.closest(".stop-field").querySelector("input");
      input.value = pick.dataset.pick;
      setField(input);
      hideSuggestions();
      markUnknown(input);
      // Move on: from -> to of the same leg; otherwise close the keyboard.
      const next = input.dataset.field === "from" ? input.closest(".je-fields").querySelector('input[data-field="to"]') : null;
      if (next && !next.value) next.focus();
      else input.blur();
      return;
    }
    const btn = e.target.closest("[data-act]");
    if (!btn) return;
    const { j, k } = where(btn);
    switch (btn.dataset.act) {
      case "add-journey": {
        draft.push({ id: makeId("journey", takenIds()), name: "", legs: [{ from: "", to: "" }] });
        render();
        root.querySelector(`[data-j="${draft.length - 1}"] .je-name`)?.focus();
        return;
      }
      case "del-journey":
        draft.splice(j, 1);
        break;
      case "up":
        [draft[j - 1], draft[j]] = [draft[j], draft[j - 1]];
        break;
      case "down":
        [draft[j + 1], draft[j]] = [draft[j], draft[j + 1]];
        break;
      case "add-leg": {
        // A new leg usually starts where the last one ended (you change there).
        const last = draft[j].legs.at(-1);
        draft[j].legs.push({ from: Array.isArray(last?.to) ? "" : (last?.to ?? ""), to: "" });
        render();
        root.querySelector(`[data-j="${j}"] [data-k="${draft[j].legs.length - 1}"] input[data-field="${draft[j].legs.at(-1).from ? "to" : "from"}"]`)?.focus();
        return;
      }
      case "del-leg":
        draft[j].legs.splice(k, 1);
        break;
      case "reverse":
        draft.splice(j + 1, 0, reverseJourney(draft[j], takenIds(), t("journey.backSuffix")));
        break;
      default:
        return;
    }
    render();
  });

  return {
    set(journeys) {
      draft = clone(journeys);
      render();
    },
    /** The edited journeys; new journeys get an id from their name. */
    get() {
      const out = clone(draft);
      const taken = new Set();
      for (const j of out) {
        j.name = (j.name ?? "").trim();
        if (!j.id || taken.has(j.id) || /^journey(-\d+)?$/.test(j.id)) j.id = makeId(j.name, taken);
        taken.add(j.id);
      }
      return out;
    },
    /** Draw again, e.g. after the language changed (the draft is kept). */
    rerender: () => render(),
    stopsLoaded: () => Boolean(stops?.length),
    stops: () => stops ?? [],
  };
}
