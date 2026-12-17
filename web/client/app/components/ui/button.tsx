import { cva } from "class-variance-authority";
import type { VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn } from "../../lib/utils.ts";

// Button do shadcn/ui, com os tokens do tema neon. O estado pressionado ou
// expandido usa a cor de destaque, para o leitor ver qual painel está ativo.
export const buttonVariants = cva(
  "inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium " +
    "transition-colors disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary/85",
        outline: "border border-border-strong text-foreground hover:border-primary hover:text-primary " +
          "aria-expanded:border-accent/70 aria-expanded:text-accent aria-pressed:border-accent/70 aria-pressed:text-accent",
        ghost: "text-muted-foreground hover:bg-muted hover:text-foreground aria-pressed:bg-accent/15 aria-pressed:text-accent",
        destructive: "bg-danger text-background hover:bg-danger/85",
      },
      size: {
        default: "h-9 px-3.5 text-sm",
        sm: "h-8 px-2.5 text-[13px]",
        xs: "h-6 px-2 text-xs [&_svg]:size-3.5",
        icon: "size-8",
        "icon-sm": "size-7 [&_svg]:size-3.5",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

export function Button({ className, variant, size, type = "button", ...props }:
  ComponentProps<"button"> & VariantProps<typeof buttonVariants>) {
  return <button type={type} data-slot="button" className={cn(buttonVariants({ variant, size }), className)} {...props} />;
}
