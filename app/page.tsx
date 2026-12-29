import { Suspense } from "react";
import { AppShell } from "@/components/AppShell";
import { I18nProvider } from "@/hooks/useI18n";
import { EARLY_READS_SCRIPT } from "@/lib/early-reads-script";

export default function Home() {
  return (
    <>
      <script dangerouslySetInnerHTML={{ __html: EARLY_READS_SCRIPT }} />
      <Suspense>
        <I18nProvider waitForLocale>
          <AppShell />
        </I18nProvider>
      </Suspense>
    </>
  );
}
