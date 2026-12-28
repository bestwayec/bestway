import * as React from "react";
import { cn } from "@/lib/utils";

export interface SurfaceCardProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Enable subtle BestWay Green border-glow and tactile hover lift. */
  interactive?: boolean;
  /** Use subtle secondary background surface instead of primary white/obsidian surface. */
  subtle?: boolean;
}

/**
 * Crisp semantic BestWay card surface with hairline borders and optional green-edge interactive hover.
 */
export function SurfaceCard({
  interactive = false,
  subtle = false,
  className,
  children,
  ...rest
}: SurfaceCardProps) {
  return (
    <div
      className={cn(
        "rounded-card border border-border",
        subtle ? "bg-bg-subtle" : "bg-surface",
        interactive && "bw-card-interactive",
        className,
      )}
      {...rest}
    >
      {children}
    </div>
  );
}
