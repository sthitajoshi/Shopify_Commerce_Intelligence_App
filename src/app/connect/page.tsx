import type { Metadata } from "next";
import { AlertTriangle, LineChart, RefreshCw, ShieldCheck } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

export const metadata: Metadata = { title: "Connect your store" };

/**
 * Store connection screen. A plain GET form (works without JavaScript): the browser navigates to
 * /api/auth/shopify, which validates the domain and starts OAuth.
 */
const ERROR_MESSAGES: Record<string, string> = {
  invalid_shop: "Enter a valid store domain, e.g. my-store.myshopify.com.",
  invalid_hmac: "The response from Shopify could not be verified. Please try again.",
  expired_request: "The authorization request expired. Please try again.",
  invalid_state: "Your session changed during authorization. Please start again from this page.",
  access_denied: "Authorization was cancelled in Shopify.",
  access_denied_api: "Shopify denied access to store data. Check the app's protected customer data access.",
  insufficient_scopes: "The app was not granted the permissions it needs (read_products, read_orders).",
  missing_code: "Shopify did not return an authorization code.",
  connect_failed: "We couldn't complete the connection. Please try again.",
};

export default async function ConnectPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { error, shop } = await searchParams;
  const message = typeof error === "string" ? (ERROR_MESSAGES[error] ?? ERROR_MESSAGES.connect_failed) : null;

  return (
    <main className="flex flex-1 items-center justify-center p-6">
      <Card className="w-full max-w-md">
        <CardHeader>
          <div className="mb-2 flex size-10 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <LineChart className="size-5" aria-hidden />
          </div>
          <CardTitle className="text-xl">Commerce Intelligence</CardTitle>
          <CardDescription>
            Connect your Shopify store to analyse sales, refunds and catalog performance. The app requests read-only
            access to products and orders and never reads customer personal data.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {message && (
            <Alert variant="destructive" className="mb-4">
              <AlertTriangle aria-hidden />
              <AlertDescription>{message}</AlertDescription>
            </Alert>
          )}
          <form action="/api/auth/shopify" method="get" className="space-y-3">
            <label htmlFor="shop" className="block text-sm font-medium">
              Store domain
            </label>
            <Input
              id="shop"
              name="shop"
              required
              placeholder="my-store.myshopify.com"
              autoComplete="off"
              defaultValue={typeof shop === "string" ? shop : undefined}
            />
            <Button type="submit" className="w-full" size="lg">
              Connect store
            </Button>
          </form>
          <ul className="mt-6 space-y-1.5 text-xs text-muted-foreground">
            <li className="flex items-center gap-2">
              <ShieldCheck className="size-3.5" aria-hidden /> Tokens encrypted at rest, never sent to the browser
            </li>
            <li className="flex items-center gap-2">
              <RefreshCw className="size-3.5" aria-hidden /> First sync: full catalog plus the last 30 days of orders
            </li>
          </ul>
        </CardContent>
      </Card>
    </main>
  );
}
