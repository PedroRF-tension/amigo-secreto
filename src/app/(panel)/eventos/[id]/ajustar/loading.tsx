import { Skeleton } from "@heroui/react";
import { HeaderSkeleton, PageSkeleton } from "../../../_components/page-skeleton";

export default function Loading() {
  return (
    <PageSkeleton className="max-w-2xl">
      <HeaderSkeleton />
      <Skeleton className="h-64 rounded-3xl" />
      <Skeleton className="h-40 rounded-3xl" />
    </PageSkeleton>
  );
}
