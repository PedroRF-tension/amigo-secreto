"use client";

import { Toast } from "@heroui/react";
import { useRouter } from "next/navigation";
import { RouterProvider } from "react-aria-components";

/** Makes every HeroUI href (Navbar items, links, buttons) navigate through the Next router. */
export function Providers({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  return (
    <RouterProvider navigate={(href) => router.push(href)}>
      {children}
      <Toast.Provider />
    </RouterProvider>
  );
}
