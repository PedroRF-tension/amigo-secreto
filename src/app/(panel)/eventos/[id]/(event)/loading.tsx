import { Skeleton } from "@heroui/react";
import { HeaderSkeleton, PageSkeleton, RowsSkeleton } from "../../../_components/page-skeleton";

export default function Loading() {
  return (
    <PageSkeleton className="lg:grid lg:grid-cols-[minmax(0,23rem)_minmax(0,1fr)] lg:items-start lg:gap-10">
      <div className="flex flex-col gap-5">
        <HeaderSkeleton />
        <Skeleton className="h-72 rounded-2xl" />
      </div>
      <div className="flex flex-col gap-4">
        <Skeleton className="h-10 rounded-2xl" />
        <RowsSkeleton />
      </div>
    </PageSkeleton>
  );
}
