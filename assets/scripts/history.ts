// Keep feature state and the site's navigation identity in separate fields.
export const NAVIGATION_STATE_KEY = "__wikiNavigation";
export const HISTORY_BEFORE_CHANGE = "wiki:history-before-change";
export const HISTORY_CHANGE = "wiki:history-change";

export type HistoryChange = { mode: "push" | "replace"; url: string };

export function writeHistory(url: URL, mode: HistoryChange["mode"] = "replace"): void {
  const detail: HistoryChange = { mode, url: url.href };
  window.dispatchEvent(new CustomEvent(HISTORY_BEFORE_CHANGE, { detail }));
  const state = { ...history.state };
  // A pushed entry must receive its own identity, even within the same document.
  if (mode === "push") delete state[NAVIGATION_STATE_KEY];
  history[mode === "push" ? "pushState" : "replaceState"](state, "", url);
  window.dispatchEvent(new CustomEvent(HISTORY_CHANGE, { detail }));
}
