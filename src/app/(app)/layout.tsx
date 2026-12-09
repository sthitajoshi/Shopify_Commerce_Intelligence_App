import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AlertTriangle, LineChart } from "lucide-react";
import { LogoutButton } from "@/components/app/logout-button";
import { MainNav } from "@/components/app/main-nav";
import { SyncIndicator } from "@/components/app/sync-indicator";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { getCurrentSession } from "@/lib/auth/current-session";
import { getStoreProfile } from "@/services/store.service";

/** Authenticated shell. The store is resolved from the signed session cookie only. */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const session = await getCurrentSession();
  if (!session) redirect("/connect");
  const store = await getStoreProfile(session.storeId);
  if (!store || store.status === "UNINSTALLED") redirect("/connect");

  return (
    <div className="flex min-h-full flex-1 flex-col">
      <header className="sticky top-0 z-20 border-b bg-background/95 backdrop-blur">
        <div className="mx-auto flex h-14 w-full max-w-7xl items-center gap-4 px-4 sm:px-6">
          <Link href="/dashboard" className="flex items-center gap-2 font-semibold">
            <LineChart className="size-5 text-primary" aria-hidden />
            <span className="hidden xl:inline">Commerce Intelligence</span>
          </Link>
          <Suspense>
            <MainNav />
          </Suspense>
          <div className="ml-auto flex items-center gap-3">
            <div className="hidden text-right xl:block">
              <p className="text-sm leading-tight font-medium">{store.shopName ?? store.shopDomain}</p>
              <p className="text-xs leading-tight text-muted-foreground">
                {store.currency} · {store.timezone}
              </p>
            </div>
            <SyncIndicator timezone={store.timezone} renderedSyncedAt={store.lastSyncedAt?.toISOString() ?? null} />
            <LogoutButton />
          </div>
        </div>
      </header>
      {store.status === "REAUTH_REQUIRED" && (
        <div className="mx-auto w-full max-w-7xl px-4 pt-4 sm:px-6">
          <Alert variant="destructive">
            <AlertTriangle aria-hidden />
            <AlertTitle>Reconnect your store</AlertTitle>
            <AlertDescription>
              Shopify no longer accepts this app&apos;s access, so data is not being updated.{" "}
              <Link className="font-medium underline" href={`/connect?shop=${encodeURIComponent(store.shopDomain)}`}>
                Reconnect {store.shopDomain}
              </Link>
            </AlertDescription>
          </Alert>
        </div>
      )}
      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6">{children}</main>
    </div>
  );
}
