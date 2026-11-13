"use client";

import { Bell } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { fRelative, mxn } from "@/lib/format";
import { listOpenRequests, subscribeRequests, type CatalogRequest } from "@/lib/solicitudes";
import { useCanMoveStock, useErp } from "@/lib/store";

/** Campana de solicitudes del catálogo por atender (pendientes y aceptadas). Solo dueño y encargado. */
export function SolicitudesBell() {
  const businessId = useErp((s) => s.profile?.businessId);
  const allowed = useCanMoveStock();
  return allowed && businessId ? <Inbox businessId={businessId} /> : null;
}

function Inbox({ businessId }: { businessId: string }) {
  const [list, setList] = useState<CatalogRequest[]>([]);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let live = true;
    const load = () => void listOpenRequests().then((r) => live && setList(r), () => {});
    load();
    const off = subscribeRequests(businessId, load);
    return () => {
      live = false;
      off();
    };
  }, [businessId]);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="icon" className="relative size-9" aria-label={`Solicitudes del catálogo: ${list.length} por atender`}>
          <Bell />
          {list.length > 0 && (
            <span className="absolute -top-1.5 -right-1.5 grid h-5 min-w-5 place-items-center rounded-full bg-destructive px-1 text-[11px] font-semibold text-white tabular-nums">
              {list.length > 99 ? "99+" : list.length}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 gap-0 p-0">
        <div className="border-b px-4 py-3 text-sm font-semibold">Solicitudes del catálogo</div>
        {list.length === 0 ? (
          <p className="px-4 py-6 text-center text-sm text-muted-foreground">No hay solicitudes por atender.</p>
        ) : (
          <ul className="max-h-96 overflow-y-auto">
            {list.map((r) => (
              <li key={r.id} className="border-b last:border-0">
                <Link href={`/mayoreo/solicitudes/${r.id}`} onClick={() => setOpen(false)} className="flex flex-col gap-0.5 px-4 py-3 text-sm outline-none hover:bg-muted focus-visible:bg-muted">
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium">{r.customerName}</span>
                    <Badge variant={r.status === "pendiente" ? "default" : "secondary"}>{r.status === "pendiente" ? "Pendiente" : "Aceptada"}</Badge>
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {r.pieces} pzs · {mxn(r.subtotal)} · {fRelative(r.createdAt)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}
