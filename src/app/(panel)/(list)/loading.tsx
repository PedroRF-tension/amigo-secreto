import { Skeleton } from "@heroui/react";
import { PageSkeleton } from "../_components/page-skeleton";

export default function Loading() {
  return (
    <PageSkeleton>
      <div className="flex items-start justify-between gap-3">
        <Skeleton className="h-9 w-32 rounded-lg" />
        <Skeleton className="h-10 w-36 rounded-full" />
      </div>
      <div className="flex flex-col gap-2">
        <Skeleton className="mx-1 h-4 w-24 rounded-lg" />
        <div className="grid gap-3 sm:grid-cols-2">
          {Array.from({ length: 4 }, (_, index) => (
            <Skeleton className="h-24 rounded-3xl" key={index} />
          ))}
        </div>
      </div>
    </PageSkeleton>
  );
}
