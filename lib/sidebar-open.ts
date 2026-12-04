// Whether the session sidebar is open, across the mobile breakpoint. On mobile
// the sidebar is an overlay drawer, closed by default so the chat is visible on
// load; the desktop sidebar keeps the user's own choice, which mobile drawer
// actions never change.

/** The sidebar shown, and the desktop preference it returns to after a phone width. */
export interface SidebarOpenState {
  open: boolean;
  desktopOpen: boolean;
}

/** The breakpoint resolved or changed: a phone's drawer starts closed, a desktop gets its preference back. */
export function sidebarOpenAtBreakpoint(isMobile: boolean, desktopOpen: boolean): boolean {
  return isMobile ? false : desktopOpen;
}

/** The sidebar button: a desktop toggle is remembered, a mobile drawer's is not. */
export function toggleSidebarOpen(state: SidebarOpenState, isMobile: boolean): SidebarOpenState {
  const next = !state.open;
  return { open: next, desktopOpen: isMobile ? state.desktopOpen : next };
}
