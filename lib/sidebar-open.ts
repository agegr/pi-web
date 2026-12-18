// Whether the session sidebar is open, across the mobile breakpoint. On mobile
// the sidebar is an overlay drawer, closed by default so the chat is visible on
// load; the desktop sidebar keeps the user's own choice, which mobile drawer
// actions never change.

/** The sidebar shown, and the desktop preference it returns to after a phone width. */
export interface SidebarOpenState {
  open: boolean;
  desktopOpen: boolean;
}

/**
 * How long a closing sidebar keeps rendering: its width transition is 200 ms on a
 * desktop and 250 ms on a phone (app/globals.css), and the content must stay
 * drawn until the panel has slid away. A moment after that, `AppShell` marks the
 * container settled and CSS stops rendering the panel's contents altogether.
 */
export const SIDEBAR_SETTLE_MS = 280;

/** The breakpoint resolved or changed: a phone's drawer starts closed, a desktop gets its preference back. */
export function sidebarOpenAtBreakpoint(isMobile: boolean, desktopOpen: boolean): boolean {
  return isMobile ? false : desktopOpen;
}

/** The sidebar button: a desktop toggle is remembered, a mobile drawer's is not. */
export function toggleSidebarOpen(state: SidebarOpenState, isMobile: boolean): SidebarOpenState {
  const next = !state.open;
  return { open: next, desktopOpen: isMobile ? state.desktopOpen : next };
}

/**
 * The query that says whether this tab's sidebar is closed: `sidebar=collapsed`
 * while it is, the parameter gone while it is not. A query per tab, not a store:
 * the address is what a reload reads (`getInitialNavigation()`), so one tab's
 * choice never reaches another's, and nothing has to be restored after the first
 * paint. Null when the query already says it, so a caller replaces nothing.
 */
export function sidebarSearchQuery(search: string, open: boolean): string | null {
  const params = new URLSearchParams(search);
  // `sidebar=open` and any other value read as open (getInitialNavigation() tests
  // for "collapsed"), so only that one value counts here too.
  if (open === (params.get("sidebar") !== "collapsed")) return null;
  if (open) params.delete("sidebar");
  else params.set("sidebar", "collapsed");
  return params.toString();
}
