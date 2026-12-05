"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { BarChart3, Boxes, RefreshCw, ShieldCheck } from "lucide-react";
import { cn } from "@/lib/utils";

const LINKS = [
  { href: "/dashboard", label: "Dashboard", icon: BarChart3, keepRange: true },
  { href: "/products", label: "Products", icon: Boxes, keepRange: true },
  { href: "/reconciliation", label: "Reconciliation", icon: ShieldCheck, keepRange: true },
  { href: "/sync", label: "Sync", icon: RefreshCw, keepRange: false },
] as const;

/** Primary navigation. The selected date range travels between analytics pages. */
export function MainNav() {
  const pathname = usePathname();
  const params = useSearchParams();
  const range = new URLSearchParams();
  for (const key of ["from", "to"]) {
    const v = params.get(key);
    if (v) range.set(key, v);
  }
  const suffix = range.size > 0 ? `?${range.toString()}` : "";

  return (
    <nav aria-label="Main" className="flex items-center gap-1 overflow-x-auto [scrollbar-width:none]">
      {LINKS.map(({ href, label, icon: Icon, keepRange }) => {
        const active = pathname === href;
        return (
          <Link
            key={href}
            href={keepRange ? `${href}${suffix}` : href}
            aria-current={active ? "page" : undefined}
            aria-label={label}
            className={cn(
              "flex items-center gap-2 rounded-md px-2 py-1.5 sm:px-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
              active && "bg-muted text-foreground",
            )}
          >
            <Icon className="size-4" aria-hidden />
            <span className="hidden sm:inline">{label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
