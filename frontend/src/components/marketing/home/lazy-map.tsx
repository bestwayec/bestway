"use client";

import * as React from "react";
import CenterMap from "@/components/marketing/center-map-dynamic";

type Props = React.ComponentProps<typeof CenterMap>;

/** Mounts the Leaflet map only when it comes near the viewport, keeping its script off the first load. */
export function LazyCenterMap(props: Props) {
  const ref = React.useRef<HTMLDivElement>(null);
  const [visible, setVisible] = React.useState(false);

  React.useEffect(() => {
    const el = ref.current;
    if (!el || visible) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          io.disconnect();
        }
      },
      { rootMargin: "600px 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [visible]);

  return (
    <div ref={ref} className="h-full w-full bg-surface">
      {visible && <CenterMap {...props} />}
    </div>
  );
}
