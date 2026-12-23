import { AppShell } from "@/components/AppShell";
import { I18nProvider } from "@/hooks/useI18n";
import { loadSessionCatalog } from "@/lib/session-catalog";
import { readSessionUiState } from "@/lib/session-ui-state";
import type { InitialSidebarData } from "@/lib/session-catalog-types";

export const dynamic = "force-dynamic";

export default async function Home() {
  const [catalog, uiState] = await Promise.all([
    loadSessionCatalog({ summary: true }).catch(() => null),
    Promise.resolve().then(() => readSessionUiState()).catch(() => null),
  ]);
  // The first paint only shows the start of the sidebar; the client refreshes
  // the full catalog right after mount. Long first messages make up most of
  // the serialized payload (hundreds of KB), so trim them for this pass.
  const trimmedCatalog = catalog
    ? { ...catalog, sessions: catalog.sessions.map((session) => ({ ...session, firstMessage: session.firstMessage.slice(0, 80) })) }
    : null;
  // Client components only take plain serializable props; round-tripping also
  // drops any server-only fields before the payload crosses the boundary.
  const initialSidebar = trimmedCatalog && uiState
    ? JSON.parse(JSON.stringify({ catalog: trimmedCatalog, uiState })) as InitialSidebarData
    : null;
  return (
    <I18nProvider>
      <AppShell initialSidebar={initialSidebar} />
    </I18nProvider>
  );
}
