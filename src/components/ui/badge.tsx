import type * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex min-h-6 items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-bold tracking-wide",
  {
    variants: {
      variant: {
        default: "border-primary/25 bg-primary/10 text-primary-soft-foreground",
        muted: "border-border bg-white/4 text-muted",
        score: "border-score/30 bg-score/10 text-score",
        info: "border-info/30 bg-info/10 text-info-foreground",
        danger: "border-danger/30 bg-danger/10 text-danger-foreground",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

function Badge({ className, variant, ...props }: React.ComponentProps<"span"> & VariantProps<typeof badgeVariants>) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export { Badge, badgeVariants };
