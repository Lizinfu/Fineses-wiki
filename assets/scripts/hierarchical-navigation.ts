import {
  HISTORY_BEFORE_CHANGE, HISTORY_CHANGE, NAVIGATION_STATE_KEY,
  type HistoryChange,
} from "./history";

type Entry = { id: string; url: string };
type Identity = { segment: string; id: string };
type Ledger = {
  segment: string;
  entries: Entry[];
  cursor: number;
  length: number;
  pending?: { url: string; source: string; length: number };
};
type BrowserEntry = { key: string; url: string | null; index: number };
type BrowserNavigation = {
  currentEntry: BrowserEntry | null;
  entries(): BrowserEntry[];
  traverseTo(key: string): { committed: Promise<unknown>; finished: Promise<unknown> };
};

const MAX_ENTRIES = 100;

function newId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function identity(): Identity | undefined {
  const value = history.state?.[NAVIGATION_STATE_KEY];
  return value && typeof value.segment === "string" && typeof value.id === "string"
    ? value : undefined;
}

export function initHierarchicalNavigation(): void {
  // Embedded documents share joint session history with their containing page.
  if (window.top !== window || !document.documentElement.dataset.navPage) return;
  const root = document.documentElement;
  const siteRoot = new URL(root.dataset.navRoot ?? "/", location.href);
  const storageKey = `wiki:navigation:v1:${siteRoot.pathname}`;
  const ancestors = new Set<string>();
  try {
    const paths: unknown = JSON.parse(root.dataset.navAncestors ?? "[]");
    if (!Array.isArray(paths)) return;
    for (const path of paths) {
      if (typeof path === "string") ancestors.add(new URL(path, location.href).pathname);
    }
  } catch {
    return;
  }
  let navigating = false;
  let storageAvailable = true;

  const inSite = (url: URL): boolean => url.origin === siteRoot.origin &&
    url.pathname.startsWith(siteRoot.pathname);

  function read(): Ledger | undefined {
    if (!storageAvailable) return;
    try {
      const value = JSON.parse(sessionStorage.getItem(storageKey) ?? "null");
      if (!value || typeof value.segment !== "string" || !Array.isArray(value.entries) ||
          value.entries.length === 0 || value.entries.length > MAX_ENTRIES ||
          !Number.isInteger(value.cursor) || value.cursor < 0 || value.cursor >= value.entries.length ||
          !Number.isInteger(value.length) || value.length < value.entries.length ||
          !value.entries.every((entry: Entry) => entry && typeof entry.id === "string" && typeof entry.url === "string")) return;
      return value as Ledger;
    } catch {
      storageAvailable = false;
      return;
    }
  }

  function save(ledger: Ledger): void {
    if (!storageAvailable) return;
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(ledger));
    } catch {
      storageAvailable = false;
    }
  }

  function mark(ledger: Ledger): void {
    const entry = ledger.entries[ledger.cursor];
    try {
      history.replaceState({
        ...history.state,
        [NAVIGATION_STATE_KEY]: { segment: ledger.segment, id: entry.id },
      }, "");
      save(ledger);
    } catch {
      storageAvailable = false;
    }
  }

  function reset(): Ledger {
    const ledger: Ledger = {
      segment: newId(),
      entries: [{ id: newId(), url: location.href }],
      cursor: 0,
      length: history.length,
    };
    mark(ledger);
    return ledger;
  }

  function current(ledger: Ledger | undefined): ledger is Ledger {
    const active = identity();
    return !!ledger && active?.segment === ledger.segment &&
      active.id === ledger.entries[ledger.cursor].id &&
      ledger.entries[ledger.cursor].url === location.href && ledger.length === history.length;
  }

  function append(ledger: Ledger): Ledger {
    if (ledger.cursor + 1 >= MAX_ENTRIES) return reset();
    ledger.entries = ledger.entries.slice(0, ledger.cursor + 1);
    ledger.entries.push({ id: newId(), url: location.href });
    ledger.cursor++;
    ledger.length = history.length;
    delete ledger.pending;
    mark(ledger);
    return ledger;
  }

  function synchronize(acceptPending = false): Ledger {
    const ledger = read();
    const active = identity();
    if (ledger) {
      const position = active?.segment === ledger.segment
        ? ledger.entries.findIndex((entry) => entry.id === active.id && entry.url === location.href)
        : -1;
      if (position >= 0 && ledger.length === history.length) {
        ledger.cursor = position;
        delete ledger.pending;
        save(ledger);
        return ledger;
      }
      const pending = ledger.pending;
      if (acceptPending && !active && pending?.url === location.href &&
          pending.source === ledger.entries[ledger.cursor].id && pending.length === history.length) {
        return append(ledger);
      }
    }
    return reset();
  }

  function prepare(url: string): void {
    const ledger = synchronize();
    ledger.pending = {
      source: ledger.entries[ledger.cursor].id,
      url,
      length: history.length + 1 - (ledger.entries.length - ledger.cursor - 1),
    };
    save(ledger);
  }

  // Only a verified ordinary link can join two documents into a tracked segment.
  const pending = read()?.pending;
  const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  const source = read();
  const linkedArrival = navigation?.type === "navigate" && source &&
    document.referrer === source.entries[source.cursor].url && pending?.url === location.href;
  synchronize(!!linkedArrival);

  window.addEventListener("pageshow", () => {
    navigating = false;
    synchronize();
  });
  window.addEventListener("popstate", () => {
    navigating = false;
    synchronize();
  });
  // Native fragment entries are not assumed to occupy a known offset. Restoring
  // a marked entry is safe; an unknown fragment starts a new tracked segment.
  window.addEventListener("hashchange", () => synchronize());
  window.addEventListener(HISTORY_BEFORE_CHANGE, (event) => {
    const change = (event as CustomEvent<HistoryChange>).detail;
    if (change.mode === "push") prepare(change.url);
    else synchronize();
  });
  window.addEventListener(HISTORY_CHANGE, (event) => {
    const change = (event as CustomEvent<HistoryChange>).detail;
    if (change.mode === "push") synchronize(true);
    else {
      const ledger = read();
      if (ledger && identity()?.id === ledger.entries[ledger.cursor].id) {
        ledger.entries[ledger.cursor].url = location.href;
        save(ledger);
      } else synchronize();
    }
  });

  document.addEventListener("click", (event) => {
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
    if (!link || event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey ||
        event.shiftKey || event.altKey || link.hasAttribute("download") ||
        (link.target && link.target.toLowerCase() !== "_self") || link.relList.contains("external")) return;
    const url = new URL(link.href, location.href);
    if (!inSite(url) || !["http:", "https:"].includes(url.protocol)) return;
    // In-page anchors and explicit query/hash destinations keep native behavior.
    const ancestor = ancestors.has(url.pathname) && !url.search && !url.hash;
    if (ancestor) {
      if (navigating) {
        event.preventDefault();
        return;
      }
      const browser = (window as unknown as { navigation?: BrowserNavigation }).navigation;
      if (browser?.currentEntry && typeof browser.entries === "function" && typeof browser.traverseTo === "function") {
        const index = browser.currentEntry.index;
        const entry = browser.entries().filter((item) => item.index < index && item.url === url.href)
          .sort((a, b) => b.index - a.index)[0];
        if (entry) {
          event.preventDefault();
          navigating = true;
          const from = location.href;
          try {
            const result = browser.traverseTo(entry.key);
            void result.finished.catch(() => { navigating = false; });
            void result.committed.catch((error: unknown) => {
              navigating = false;
              if (location.href === from && !(error instanceof DOMException && error.name === "AbortError")) {
                location.assign(url.href);
              }
            });
          } catch {
            navigating = false;
            location.assign(url.href);
          }
          return;
        }
      }
      const ledger = read();
      if (current(ledger)) {
        const position = ledger.entries.slice(0, ledger.cursor).map((item) => item.url).lastIndexOf(url.href);
        if (position >= 0) {
          event.preventDefault();
          navigating = true;
          // Do not manufacture parent records or remove the forward branch.
          try {
            history.go(position - ledger.cursor);
          } catch {
            navigating = false;
            location.assign(url.href);
          }
          return;
        }
      }
    }
    if (url.pathname === location.pathname && url.search === location.search) return;
    prepare(url.href);
  });
}
