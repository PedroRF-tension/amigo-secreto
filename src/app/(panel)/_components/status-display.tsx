import {
  Check,
  CheckDouble,
  CircleCheckFill,
  CircleDashed,
  CircleMinus,
  Clock,
  Eye,
  TriangleExclamationFill,
} from "@gravity-ui/icons";
import type { PersonStatus, StatusColor } from "@/domain/delivery/derive";

export type Tone = "neutral" | "accent" | "success" | "warning" | "danger";

export const TONE_CLASS: Record<Tone, string> = {
  neutral: "bg-default text-muted",
  accent: "bg-accent-soft text-accent-soft-foreground",
  success: "bg-success-soft text-success-soft-foreground",
  warning: "bg-warning-soft text-warning-soft-foreground",
  danger: "bg-danger-soft text-danger-soft-foreground",
};

/**
 * One glyph per status, borrowing WhatsApp's own ticks so the admin reads them without a legend. It goes
 * by the domain's label because that's the one thing `PersonStatus` promises. A label this map doesn't
 * know still shows, with a neutral dot.
 */
const GLYPHS: Record<string, React.ComponentType<{ className?: string }>> = {
  "Não enviado": CircleDashed,
  "Na fila": Clock,
  Enviado: Check,
  Entregue: CheckDouble,
  Lido: CheckDouble,
  Abriu: Eye,
  Respondeu: CircleCheckFill,
  Incluída: CircleCheckFill,
  Falhou: TriangleExclamationFill,
  "Não participa": CircleMinus,
  "Fora do sorteio": CircleMinus,
  Excluída: CircleMinus,
};

/** The color is the domain's call (`derive.ts`), so the panel can't disagree with it about what a status means. */
const COLOR_TONE: Record<StatusColor, Tone> = { default: "neutral", success: "success", warning: "warning", danger: "danger" };

/** The leading mark on a person's row. Decorative: the label next to it says the same in words. */
export function StatusGlyph({ status }: { status: Pick<PersonStatus, "label" | "color"> }) {
  const Icon = GLYPHS[status.label] ?? CircleDashed;
  return (
    <span
      aria-hidden
      className={`status-glyph flex size-9 shrink-0 items-center justify-center rounded-full ${TONE_CLASS[COLOR_TONE[status.color]]}`}
    >
      <Icon className="size-4" />
    </span>
  );
}

/** "Falhou · Não foi possível entregar", in danger only when something actually went wrong. */
export function StatusText({
  status,
  className = "",
}: {
  status: Pick<PersonStatus, "label" | "detail"> & { color?: StatusColor };
  className?: string;
}) {
  return (
    <span className={`text-sm break-words ${status.color === "danger" ? "text-danger" : "text-muted"} ${className}`}>
      {[status.label, status.detail].filter(Boolean).join(" · ")}
    </span>
  );
}
