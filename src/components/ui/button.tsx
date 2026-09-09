import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex min-h-12 items-center justify-center gap-2 rounded-[var(--radius-control)] px-4 text-[0.9375rem] font-bold leading-none transition-[background-color,border-color,color,opacity,transform] duration-[180ms] focus-visible:outline-3 focus-visible:outline-focus focus-visible:outline-offset-3 disabled:pointer-events-none disabled:opacity-45 enabled:active:translate-y-px",
  {
    variants: {
      variant: {
        primary:
          "border border-primary bg-primary text-primary-foreground shadow-[0_10px_30px_rgb(79_225_176_/_16%)] hover:border-primary-hover hover:bg-primary-hover",
        secondary:
          "border border-border-strong bg-raised text-foreground hover:border-muted hover:bg-surface-hover",
        outline:
          "border border-border-strong bg-transparent text-foreground hover:border-primary/60 hover:bg-primary/8",
        ghost: "border border-transparent bg-transparent text-muted hover:bg-white/6 hover:text-foreground",
        danger:
          "border border-danger/45 bg-danger/12 text-danger-foreground hover:border-danger hover:bg-danger/18",
      },
      size: {
        default: "h-12",
        sm: "min-h-10 h-10 px-3 text-sm",
        lg: "min-h-14 h-14 px-6 text-base",
        icon: "size-12 shrink-0 p-0",
      },
    },
    defaultVariants: {
      variant: "primary",
      size: "default",
    },
  },
);

type ButtonProps = React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
  };

function Button({ className, variant, size, asChild = false, ...props }: ButtonProps) {
  const Comp = asChild ? Slot : "button";
  return <Comp className={cn(buttonVariants({ variant, size }), className)} {...props} />;
}

export { Button, buttonVariants };
