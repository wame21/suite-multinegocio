"use client";

import { MessageCircle } from "lucide-react";
import Link from "next/link";
import { ChannelBadge, QuoteStatusBadge, StatusBadge } from "@/components/erp";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { onlyDigits } from "@/lib/clabe";
import { CUSTOMER_TYPE_LABEL } from "@/lib/constants";
import { fDate, fRelative, mxn, num } from "@/lib/format";
import { useBusinessName, useErp, useWholesaleEnabled } from "@/lib/store";
import type { Customer, Order } from "@/lib/types";

const DAY = 86_400_000;

export interface Row {
  customer: Customer;
  orders: Order[];
  total: number;
  balance: number;
  last?: string;
  inactive: boolean;
}

export function CustomerSheet({ row, now }: { row: Row; now: number }) {
  const allQuotes = useErp((s) => s.quotes);
  const businessName = useBusinessName();
  const wholesaleOn = useWholesaleEnabled();
  const c = row.customer;
  const quotes = allQuotes.filter((q) => q.customerId === c.id);
  const pieces = row.orders.reduce((a, o) => a + o.items.reduce((b, it) => b + it.qty, 0), 0);
  const dates = row.orders.map((o) => new Date(o.date).getTime()).sort((a, b) => a - b);
  const avgGap = dates.length > 1 ? (dates[dates.length - 1] - dates[0]) / (dates.length - 1) / DAY : 0;
  const favMap = new Map<string, number>();
  for (const o of row.orders) for (const it of o.items) favMap.set(it.name, (favMap.get(it.name) ?? 0) + it.qty);
  const favorite = [...favMap.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
  const waPhone = `52${onlyDigits(c.phone).slice(-10)}`;
  const waText = encodeURIComponent(
    !wholesaleOn || c.type === "menudeo"
      ? `Hola ${c.name.split(" ")[0]}, te saluda ${businessName}. Nos llegó mercancía nueva que te va a gustar.`
      : `Hola ${c.name.split(" ")[0]}, te saluda ${businessName}. Ya tenemos nuevos modelos para tu tienda y precios de mayoreo actualizados. ¿Te mando la cotización?`,
  );

  return (
    <>
      <SheetHeader>
        <SheetTitle className="text-lg">{c.business ?? c.name}</SheetTitle>
        <SheetDescription>
          {c.business && `${c.name} · `}
          {CUSTOMER_TYPE_LABEL[c.type]} · {[c.city, c.state].filter(Boolean).join(", ")} · cliente desde {fDate(c.since)}
        </SheetDescription>
      </SheetHeader>
      <div className="flex flex-col gap-5 px-4 pb-6">
        <div className="flex flex-wrap gap-2 text-sm text-muted-foreground">
          <span>Tel. {c.phone}</span>
          {c.instagram && <span>· {c.instagram}</span>}
          {c.rfc && <span>· RFC {c.rfc}</span>}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild size="sm">
            <a href={`https://wa.me/${waPhone}?text=${waText}`} target="_blank" rel="noreferrer">
              <MessageCircle /> Escribir por WhatsApp
            </a>
          </Button>
          {wholesaleOn && c.type !== "menudeo" && (
            <Button asChild size="sm" variant="outline">
              <Link href="/mayoreo/nueva">Nueva cotización</Link>
            </Button>
          )}
        </div>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Stat label="Comprado" value={mxn(row.total)} />
          <Stat label="Pedidos" value={num(row.orders.length)} />
          <Stat label="Piezas" value={num(pieces)} />
          <Stat label="Compra cada" value={avgGap ? `${Math.round(avgGap)} días` : "—"} />
        </div>

        {row.inactive && row.last && (
          <p className="rounded-lg bg-warning/15 px-3 py-2 text-xs text-warning">
            No compra desde {fRelative(row.last)} ({Math.round((now - new Date(row.last).getTime()) / DAY)} días). Buen momento para ofrecerle un paquete.
          </p>
        )}

        {favorite.length > 0 && (
          <div>
            <div className="mb-1.5 text-sm font-medium">Lo que más compra</div>
            <div className="flex flex-wrap gap-1.5">
              {favorite.map(([name, n]) => (
                <Badge key={name} variant="secondary">
                  {name} · {n} pzs
                </Badge>
              ))}
            </div>
          </div>
        )}

        <div>
          <div className="mb-1.5 text-sm font-medium">Historial de pedidos</div>
          <div className="flex flex-col divide-y rounded-lg border">
            {row.orders.length === 0 && <p className="p-3 text-sm text-muted-foreground">Aún no tiene pedidos.</p>}
            {row.orders.slice(0, 12).map((o) => (
              <Link key={o.id} href={`/pedidos/${o.id}`} className="flex items-center justify-between gap-3 px-3 py-2.5 text-sm hover:bg-muted/50">
                <div>
                  <div className="font-medium">
                    {o.folio} <span className="font-normal text-muted-foreground">· {fDate(o.date)}</span>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    <ChannelBadge channel={o.channel} /> · {o.items.reduce((a, it) => a + it.qty, 0)} pzs
                  </div>
                </div>
                <div className="flex flex-col items-end gap-1">
                  <span className="font-medium tabular">{mxn(o.total)}</span>
                  <StatusBadge status={o.status} />
                </div>
              </Link>
            ))}
          </div>
        </div>

        {quotes.length > 0 && (
          <div>
            <div className="mb-1.5 text-sm font-medium">Cotizaciones</div>
            <div className="flex flex-col divide-y rounded-lg border">
              {quotes.map((q) => (
                <Link key={q.id} href={`/mayoreo/${q.id}`} className="flex items-center justify-between gap-3 px-3 py-2.5 text-sm hover:bg-muted/50">
                  <span>
                    {q.folio} <span className="text-muted-foreground">· {fDate(q.date)}</span>
                  </span>
                  <span className="flex items-center gap-2">
                    <span className="tabular">{mxn(q.total)}</span>
                    <QuoteStatusBadge status={q.status} />
                  </span>
                </Link>
              ))}
            </div>
          </div>
        )}
      </div>
    </>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-muted/60 p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-0.5 font-semibold tabular">{value}</div>
    </div>
  );
}

