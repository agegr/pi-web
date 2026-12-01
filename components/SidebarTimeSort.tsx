"use client";

import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { RecentSort } from "@/lib/session-tree";
import { ClockIcon } from "./SidebarIcons";
import { SidebarMenu, type SidebarMenuItem } from "./SidebarMenu";

type Opening = "hover" | "keyboard" | "touch";

/** The clock still toggles the list on click. Hover previews its two orders without taking focus. */
export function SidebarTimeSort({ pressed, sort, sheet, allowHover, onToggle, onSort }: {
  pressed: boolean;
  sort: RecentSort;
  sheet: boolean;
  allowHover: boolean;
  onToggle(): void;
  onSort(sort: RecentSort): void;
}) {
  const { t } = useI18n();
  const button = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<{ via: Opening; opener: HTMLElement; rect: DOMRect } | null>(null);
  const closeTimer = useRef<number | undefined>(undefined);
  const pointerType = useRef("");
  useEffect(() => () => window.clearTimeout(closeTimer.current), []);
  const close = () => { window.clearTimeout(closeTimer.current); setMenu(null); };
  const open = (via: Opening) => {
    const opener = button.current;
    if (!opener) return;
    window.clearTimeout(closeTimer.current);
    setMenu({ via, opener, rect: opener.getBoundingClientRect() });
  };

  const items: SidebarMenuItem[] = [
    { type: "item", id: "activity", label: t("sidebar.sortLastChat"), checked: sort === "activity", onSelect: () => onSort("activity") },
    { type: "item", id: "created", label: t("sidebar.sortCreated"), checked: sort === "created", onSelect: () => onSort("created") },
  ];
  // A tap opens the choices instead of toggling. Give it a way back to the grouped list too.
  if (pressed && menu?.via === "touch") items.push({ type: "separator", id: "views" },
    { type: "item", id: "projects", label: t("sidebar.groupByProject"), onSelect: onToggle });

  return (
    <div style={{ display: "flex" }}
      onPointerEnter={(event) => {
        window.clearTimeout(closeTimer.current);
        if (!menu && allowHover && event.pointerType === "mouse") open("hover");
      }}
      onPointerLeave={() => {
        // The portaled menu is a React child here too. Allow time to cross the 4px gap to it.
        if (menu?.via === "hover") closeTimer.current = window.setTimeout(close, 220);
      }}
    >
      <button ref={button} type="button"
        className={`sidebar-search-toggle sidebar-list-mode-toggle${pressed ? " is-active" : ""}`}
        aria-pressed={pressed} aria-haspopup="menu" aria-expanded={menu !== null}
        aria-label={t("sidebar.listRecent")} title={menu ? undefined : t("sidebar.listRecent")}
        onPointerDown={(event) => { pointerType.current = event.pointerType; }}
        onClick={(event) => {
          if ((event.detail > 0 && pointerType.current === "touch") || window.matchMedia("(hover: none)").matches) open("touch");
          else { close(); onToggle(); }
        }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown") return;
          event.preventDefault();
          open("keyboard");
        }}
      >
        <ClockIcon size={15} />
      </button>
      <SidebarMenu open={menu !== null} anchor={menu ? { kind: "rect", rect: menu.rect, align: "end" } : null}
        sheet={sheet && menu?.via !== "hover"} ariaLabel={t("sidebar.listRecent")} items={items}
        cancelLabel={t("sidebar.cancel")} onClose={close} focusOnOpen={menu?.via !== "hover"}
        returnFocusTo={menu?.via === "hover" ? null : menu?.opener} />
    </div>
  );
}
