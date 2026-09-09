import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "ui-pressable inline-flex min-h-12 select-none items-center justify-center gap-2 rounded-[var(--radius-control)] px-4 text-[0.9375rem] font-bold leading-none transition-[background-color,border-color,color,opacity,transform] duration-[140ms] ease-[cubic-bezier(0.23,1,0.32,1)] focus-visible:outline-3 focus-visible:outline-focus focus-visible:outline-offset-3 disabled:pointer-events-none disabled:opacity-45 active:scale-[0.98] disabled:active:scale-100 aria-disabled:active:scale-100 motion-reduce:transition-none motion-reduce:active:scale-100",
  {
    variants: {
      variant: {
        primary:
          "border border-primary bg-primary text-primary-foreground hover:border-primary-hover hover:bg-primary-hover",
        secondary:
          "border border-border-strong bg-raised text-foreground hover:bg-surface-hover",
        outline:
          "border border-border-strong bg-transparent text-foreground hover:border-muted hover:bg-raised",
        ghost: "border border-transparent bg-transparent text-muted hover:bg-raised hover:text-foreground",
        danger:
          "border border-danger/45 bg-transparent text-danger-foreground hover:border-danger hover:bg-danger/10",
      },
      size: {
        default: "h-12",
        sm: "h-12 px-3 text-sm",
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
