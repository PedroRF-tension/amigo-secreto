import { requireAdmin } from "@/lib/admin/auth";
import { PanelNavbar } from "./_components/panel-navbar";
import { WhatsappBanner } from "./_components/whatsapp-banner";

/** Wide enough for the Event page's two columns on a desktop. Pages narrower than this cap themselves. */
export default async function PanelLayout({ children }: { children: React.ReactNode }) {
  await requireAdmin();
  return (
    <div className="flex min-h-dvh flex-col">
      <PanelNavbar />
      <main className="mx-auto w-full max-w-5xl flex-1 px-4 pt-2 pb-24 sm:px-6 sm:pt-6">
        <WhatsappBanner />
        {children}
      </main>
    </div>
  );
}
