import { Skeleton } from "@heroui/react";

/** What a tap shows until the server answers, in the shape of the page on its way. */
export function PageSkeleton({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <div aria-busy="true" aria-label="Carregando" className={`flex flex-col gap-5 ${className}`} role="status">
      {children}
    </div>
  );
}

export function HeaderSkeleton() {
  return (
    <div className="flex flex-col gap-2">
      <Skeleton className="h-5 w-24 rounded-lg" />
      <Skeleton className="h-9 w-3/4 max-w-sm rounded-lg" />
    </div>
  );
}

/** A Card with divided rows, like every list in the panel. */
export function RowsSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="flex flex-col gap-3">
      {Array.from({ length: rows }, (_, index) => (
        <Skeleton className="h-16 rounded-2xl" key={index} />
      ))}
    </div>
  );
}
