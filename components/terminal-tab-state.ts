import type { TerminalListEntry } from "@/lib/terminal-manager";

export interface TerminalTab {
  id: string;
  cwd: string;
  restored?: boolean;
  /**
   * Taken in from the server's list (a terminal no page was connected to): if it is gone by the
   * time the tab attaches, the tab goes too, instead of showing an ended terminal.
   */
  takenIn?: boolean;
  closing?: "close" | "restart";
}

export const TERMINAL_TABS_KEY = "pi-web:terminal-tabs";

export function newTerminalTab(cwd: string): TerminalTab {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return { id, cwd };
}

export function restoreTerminalTabs(raw: string | null): { tabs: TerminalTab[]; activeId: string | null; open: boolean } {
  try {
    const saved = JSON.parse(raw ?? "null");
    const tabs: TerminalTab[] = [];
    for (const tab of Array.isArray(saved?.tabs) ? saved.tabs : []) {
      if (tab && typeof tab.id === "string" && /^[a-f0-9]{32}$/.test(tab.id)
        && typeof tab.cwd === "string" && tab.cwd.trim()
        && !tabs.some((existing) => existing.id === tab.id || existing.cwd === tab.cwd)) {
        tabs.push({ id: tab.id, cwd: tab.cwd, restored: true });
      }
    }
    return { tabs, activeId: tabs.some((tab) => tab.id === saved.activeId) ? saved.activeId : null, open: saved?.open === true };
  } catch {
    return { tabs: [], activeId: null, open: false };
  }
}

/**
 * The terminals a page takes in from the server's list: each one no page is connected to
 * (`attached: 0`) that is not already one of its tabs, in the list's order, as a restored tab (it
 * reattaches, never starts a shell). A folder has one terminal tab, so a folder that already has
 * one, or has just had one taken in, takes no other.
 */
export function takeInTerminals(tabs: readonly TerminalTab[], list: readonly TerminalListEntry[]): { tabs: TerminalTab[]; added: TerminalTab[] } {
  const next = [...tabs];
  const added: TerminalTab[] = [];
  for (const entry of list) {
    if (entry.attached > 0 || next.some((tab) => tab.id === entry.id || tab.cwd === entry.cwd)) continue;
    const tab: TerminalTab = { id: entry.id, cwd: entry.cwd, restored: true, takenIn: true };
    next.push(tab);
    added.push(tab);
  }
  return { tabs: next, added };
}

export interface TerminalTakeInPlan {
  /** The page's terminal tabs with the taken-in ones added. */
  tabs: TerminalTab[];
  added: TerminalTab[];
  /** Taken in and not shown: the panel button's dot while the panel is shut. */
  waiting: string[];
  /** The tab to select, when it changes. */
  select?: string;
  /** True when the panel opens. */
  panelOpen?: true;
}

/**
 * What a page does with the server's terminal list. `when`: "load" for the two requests after
 * loading, "later" when the browser tab is shown again. A desktop page that has just loaded with
 * its panel shut opens it on the newest taken-in terminal; a phone, a page whose panel is already
 * open, and later answers add the tabs and leave the panel and the selection alone.
 */
export function planTerminalTakeIn(page: {
  tabs: readonly TerminalTab[];
  list: readonly TerminalListEntry[];
  when: "load" | "later";
  panelOpen: boolean;
  mobile: boolean;
}): TerminalTakeInPlan | null {
  const { tabs, added } = takeInTerminals(page.tabs, page.list);
  const newest = added.at(-1);
  if (!newest) return null;
  if (page.when === "load" && !page.panelOpen && !page.mobile) return { tabs, added, waiting: [], select: newest.id, panelOpen: true };
  return { tabs, added, waiting: added.map((tab) => tab.id) };
}
