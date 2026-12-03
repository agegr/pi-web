// Keep an explicit right-panel order without losing tabs opened after the last move.
export function orderPanelTabs<T extends { id: string }>(tabs: T[], order: string[]): T[] {
  if (!order.length) return tabs;
  const byId = new Map(tabs.map((tab) => [tab.id, tab]));
  const ordered: T[] = [];
  for (const id of order) {
    const tab = byId.get(id);
    if (tab) {
      ordered.push(tab);
      byId.delete(id);
    }
  }
  return [...ordered, ...byId.values()];
}

export function movePanelTab(ids: string[], source: string, target: string, after: boolean): string[] {
  if (source === target || !ids.includes(source) || !ids.includes(target)) return ids;
  const result = ids.filter((id) => id !== source);
  result.splice(result.indexOf(target) + (after ? 1 : 0), 0, source);
  return result;
}

/**
 * The tab the right panel shows once `closing` tabs leave it, when one of them was shown:
 * `replacement` (a restarted terminal's new tab), else the last tab left in the strip, in the
 * order the strip shows them. Null when none is left, and the panel closes with its last tab.
 */
export function panelTabAfterClosing(
  stripIds: readonly string[],
  closing: readonly string[],
  replacement?: string | null,
): string | null {
  if (replacement) return replacement;
  const gone = new Set(closing);
  for (let index = stripIds.length - 1; index >= 0; index -= 1) {
    if (!gone.has(stripIds[index])) return stripIds[index];
  }
  return null;
}
