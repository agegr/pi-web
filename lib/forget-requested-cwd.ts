import { withoutCwdParameter } from "./initial-navigation";
import { clearTabOpenNewSession } from "./tab-session";

/** The part of Next's router this needs. */
interface AddressRouter {
  replace(href: string, options?: { scroll?: boolean }): void;
}

/**
 * Forget a folder this tab was asked to open, so a reload does not ask again:
 * this tab's remembered composer for it (`withTabOpen()` restores that from an
 * address with no `?cwd=`) and the address's own `cwd` (#1879).
 */
export function forgetRequestedCwd(
  cwd: string,
  router: AddressRouter,
  location: Pick<Location, "pathname" | "search"> = window.location,
): void {
  clearTabOpenNewSession(cwd);
  const search = location.search.replace(/^\?/, "");
  const next = withoutCwdParameter(search);
  if (next !== search) router.replace(`${location.pathname}${next ? `?${next}` : ""}`, { scroll: false });
}
