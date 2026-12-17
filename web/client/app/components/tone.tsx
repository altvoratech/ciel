import { CircleAlert, CircleCheck, CircleDot, CircleX, Hourglass, TriangleAlert } from "lucide-react";
import { cn } from "../lib/utils.ts";

// Níveis de severidade: cor, peso e ícone mudam juntos, então o estado não
// depende só da cor.
export type Tone = "muted" | "info" | "success" | "warning" | "danger" | "pending";

const FROM_LABEL: Record<string, Tone> = { ok: "success", deny: "danger", warn: "warning", dim: "muted" };
export const toneOf = (label: string): Tone => FROM_LABEL[label] ?? "muted";

export const TONE_TEXT: Record<Tone, string> = {
  muted: "text-muted-foreground",
  info: "text-info",
  success: "text-success",
  warning: "text-warning font-medium",
  danger: "text-danger font-semibold",
  pending: "text-accent font-medium",
};

const ICONS = { muted: CircleDot, info: CircleAlert, success: CircleCheck, warning: TriangleAlert, danger: CircleX, pending: Hourglass };
const ICON_COLOR: Record<Tone, string> = {
  muted: "text-subtle", info: "text-info", success: "text-success", warning: "text-warning", danger: "text-danger", pending: "text-accent",
};

export function ToneIcon({ tone, className }: { tone: Tone; className?: string }) {
  const Icon = ICONS[tone];
  return <Icon aria-hidden className={cn("size-3.5 shrink-0", ICON_COLOR[tone], className)} />;
}
