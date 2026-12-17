import { ChevronDown } from "lucide-react";
import type { ComponentProps } from "react";
import { cn } from "../../lib/utils.ts";

// NativeSelect do shadcn/ui: o <select> do navegador com o visual do tema.
// Mantém teclado, leitor de tela e CSP sem código de posicionamento.
export function NativeSelect({ className, wrapperClassName, ...props }: ComponentProps<"select"> & { wrapperClassName?: string }) {
  return (
    <span className={cn("relative inline-flex min-w-0", wrapperClassName)}>
      <select data-slot="native-select" className={cn(
        "h-8 w-full min-w-0 cursor-pointer appearance-none truncate rounded-md border border-border-strong bg-surface pl-2.5 pr-7 text-[13px] text-foreground",
        "transition-colors hover:border-primary/70 disabled:cursor-default disabled:opacity-50 [&_option]:bg-elevated [&_optgroup]:bg-elevated",
        className,
      )} {...props} />
      <ChevronDown aria-hidden className="pointer-events-none absolute inset-y-0 right-2 my-auto size-4 text-subtle" />
    </span>
  );
}
