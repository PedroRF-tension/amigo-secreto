import { ChevronLeft } from "@gravity-ui/icons";
import Link from "next/link";

/** The way up from a page. The padding is for the thumb, and the margin keeps it out of the layout. */
export function BackLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link
      className="text-muted -my-2.5 flex w-fit max-w-full items-center gap-1 py-2.5 text-sm no-underline"
      href={href}
    >
      <ChevronLeft className="size-4 shrink-0" />
      <span className="min-w-0 break-words">{children}</span>
    </Link>
  );
}
