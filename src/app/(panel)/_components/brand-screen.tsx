import { Gift } from "@gravity-ui/icons";

/**
 * A whole screen outside the panel's shell: the navbar's festive tile, larger, one headline, one quiet line
 * and what to do next. The key form, a missing page and a failure all stand on this. Sits a little above the
 * true centre, where the eye expects it, and stays clear of the keyboard on a phone.
 */
export function BrandScreen({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center px-6 py-10">
      <div className="flex w-full max-w-sm flex-col items-center gap-7 pb-[8dvh]">
        <div className="flex flex-col items-center gap-4 text-center">
          <span className="bg-festive-soft text-festive flex size-14 items-center justify-center rounded-2xl">
            <Gift className="size-7" />
          </span>
          <div className="flex flex-col gap-1.5">
            <h1 className="font-display text-[1.75rem] leading-tight font-semibold text-balance sm:text-3xl">{title}</h1>
            <p className="text-muted text-sm text-balance">{description}</p>
          </div>
        </div>
        {children}
      </div>
    </main>
  );
}
