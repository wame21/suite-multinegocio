"use client";

import dynamic from "next/dynamic";
import type { ComponentProps } from "react";

// Recharts pesa mucho: se descarga aparte (solo en el navegador). El contenedor reserva el mismo alto
// que tendrá la gráfica para que nada brinque; el +32 es la leyenda con su separación.
const ChannelBarsInner = dynamic(() => import("./charts").then((m) => m.ChannelStackedBars), { ssr: false });
const FinanceBarsInner = dynamic(() => import("./charts").then((m) => m.FinanceBars), { ssr: false });
const SimpleBarsInner = dynamic(() => import("./charts").then((m) => m.SimpleBars), { ssr: false });

type Charts = typeof import("./charts");

export function ChannelStackedBars(props: ComponentProps<Charts["ChannelStackedBars"]>) {
  return (
    <div style={{ minHeight: 260 + 32 }}>
      <ChannelBarsInner {...props} />
    </div>
  );
}

export function FinanceBars(props: ComponentProps<Charts["FinanceBars"]>) {
  return (
    <div style={{ minHeight: (props.height ?? 280) + 32 }}>
      <FinanceBarsInner {...props} />
    </div>
  );
}

export function SimpleBars(props: ComponentProps<Charts["SimpleBars"]>) {
  return (
    <div style={{ minHeight: props.height ?? 220 }}>
      <SimpleBarsInner {...props} />
    </div>
  );
}
