"use client";

import { useEffect } from "react";
import { AlertTriangle } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

/** Route error boundary: unexpected server errors land here (details stay in server logs). */
export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <Alert variant="destructive">
      <AlertTriangle aria-hidden />
      <AlertTitle>Something went wrong loading this page</AlertTitle>
      <AlertDescription>
        <p>Please try again. If it keeps happening, check the Sync page for failed runs.</p>
        {error.digest && <p className="mt-1 font-mono text-xs">Reference: {error.digest}</p>}
        <Button size="sm" variant="outline" className="mt-3" onClick={reset}>
          Try again
        </Button>
      </AlertDescription>
    </Alert>
  );
}
