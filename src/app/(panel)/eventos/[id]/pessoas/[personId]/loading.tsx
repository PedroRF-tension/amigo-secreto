import { Skeleton } from "@heroui/react";
import { HeaderSkeleton, PageSkeleton } from "../../../../_components/page-skeleton";

export default function Loading() {
  return (
    <PageSkeleton className="max-w-2xl">
      <HeaderSkeleton />
      <div className="flex items-center gap-3">
        <Skeleton className="size-9 shrink-0 rounded-full" />
        <Skeleton className="h-4 w-36 rounded-lg" />
      </div>
      <Skeleton className="h-56 rounded-3xl" />
      <div className="flex flex-col gap-3 pt-3">
        <Skeleton className="h-4 w-16 rounded-lg" />
        <Skeleton className="h-10 rounded-xl" />
        <Skeleton className="h-10 w-32 rounded-full" />
      </div>
      <Skeleton className="mt-5 h-10 w-44 rounded-full" />
    </PageSkeleton>
  );
}
