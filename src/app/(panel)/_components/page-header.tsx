import { BackLink } from "./back-link";

/**
 * The top of every panel page: the way up, the title in the display face, and one muted line of context.
 * The action, when a page has one, sits level with the title and stays small next to it.
 */
export function PageHeader({
  back,
  title,
  context,
  action,
}: {
  back?: { href: string; label: string };
  title: string;
  context?: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <header className="flex flex-col gap-1">
      {back && <BackLink href={back.href}>{back.label}</BackLink>}
      <div className="flex items-start justify-between gap-3">
        <h1 className="font-display min-w-0 text-[1.75rem] leading-tight font-semibold break-words sm:text-3xl">{title}</h1>
        {action && <div className="shrink-0">{action}</div>}
      </div>
      {context && <div className="text-muted text-sm break-words">{context}</div>}
    </header>
  );
}
