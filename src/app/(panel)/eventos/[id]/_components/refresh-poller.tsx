"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

const INTERVAL_MS = 5_000;

/**
 * Keeps the whole Event page current while the people list is showing. Client state such as the open
 * tab and the selection survives a refresh. The Votes tab has its own, and only one tab mounts at a time.
 */
export function RefreshPoller() {
  const router = useRouter();

  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, INTERVAL_MS);
    return () => clearInterval(timer);
  }, [router]);

  return null;
}
