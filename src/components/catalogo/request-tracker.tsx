"use client";

import { Check, MessageCircle } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { bigButton, Mark, Screen, Unavailable } from "@/components/comensal/frame";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { mxnCents } from "@/lib/format";
import { fetchRequestStatus, waLink, type PublicRequestStatus, type RequestStatus } from "@/lib/solicitudes";
import { cn } from "@/lib/utils";

const POLL_MS = 30_000;
const FINAL: RequestStatus[] = ["convertida", "rechazada"];
const BADGE: Record<RequestStatus, string> = { pendiente: "Recibida", aceptada: "En revisión", convertida: "Cotización lista", rechazada: "No disponible" };
const STEP: Record<RequestStatus, number> = { pendiente: 0, aceptada: 1, convertida: 2, rechazada: 2 };

function hero(r: PublicRequestStatus): { title: string; text: string } {
  const who = r.customerName.split(" ")[0];
  switch (r.status) {
    case "pendiente": return { title: `¡Recibimos tu solicitud, ${who}!`, text: "La tienda la revisará y te escribirá por WhatsApp. Esta pantalla se actualiza sola." };
    case "aceptada": return { title: "Estamos revisando tu solicitud", text: "La tienda confirma la disponibilidad de cada prenda y prepara tu cotización." };
    case "convertida": return { title: "Tu cotización está lista", text: "La tienda te la comparte por WhatsApp. Abajo ves qué prendas hay disponibles." };
    case "rechazada": return { title: "No pudimos surtir tu solicitud", text: r.rejectReason ?? "La tienda no pudo atenderla por ahora. Escríbele para ver otras opciones." };
  }
}

/** Seguimiento de una solicitud del catálogo: se consulta cada 30 s mientras siga abierta. */
export function RequestTracker({ token, tracking }: { token: string; tracking: string }) {
  const [req, setReq] = useState<PublicRequestStatus | null | undefined>();
  const [failed, setFailed] = useState(false);
  const status = req?.status;
  const missing = req === null;

  useEffect(() => {
    if (status && FINAL.includes(status)) return;
    let live = true;
    const load = () =>
      fetchRequestStatus(tracking).then(
        (r) => live && (setReq(r), setFailed(false)),
        () => live && setFailed(true),
      );
    load();
    // una solicitud inexistente (null) no cambia sola: se deja de preguntar
    const id = missing ? undefined : setInterval(load, POLL_MS);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [tracking, status, missing]);

  if (req === undefined) {
    return failed ? (
      <Unavailable title="No pudimos cargar tu solicitud" text="Revisa tu conexión; lo intentamos de nuevo en unos segundos." />
    ) : (
      <Screen><Skeleton className="mt-16 h-48 w-full rounded-2xl" aria-label="Cargando tu solicitud" /></Screen>
    );
  }
  if (req === null) {
    return (
      <Unavailable
        title="No encontramos esta solicitud"
        text="El enlace no es válido. Pide a la tienda que te lo comparta de nuevo."
        action={<Button asChild variant="outline" className="h-11"><Link href={`/c/${token}`}>Ver el catálogo</Link></Button>}
      />
    );
  }
  return <Tracked token={token} req={req} stale={failed} />;
}

function Tracked({ token, req: r, stale }: { token: string; req: PublicRequestStatus; stale: boolean }) {
  const { title, text } = hero(r);
  const rejected = r.status === "rechazada";
  const open = !FINAL.includes(r.status);
  const step = STEP[r.status];
  const steps = ["Recibida", "En revisión", rejected ? "No disponible" : "Cotización lista"];
  const back = `/c/${token}${r.kind === "mayoreo" ? "?tipo=mayoreo" : ""}`;
  const hi = `Hola, envié la solicitud de ${r.customerName} (${r.pieces} piezas) en ${r.business.name}. Quedo al pendiente.`;

  return (
    <Screen
      top={
        <>
          <Mark name={r.business.name} />
          <div className="min-w-0 grow">
            <div className="truncate font-semibold">{r.business.name}</div>
            <div className="truncate text-xs text-muted-foreground">Solicitud de {r.customerName}</div>
          </div>
          <Badge variant={rejected ? "destructive" : "secondary"}>{BADGE[r.status]}</Badge>
        </>
      }
      foot={
        open && r.business.whatsapp ? (
          <Button asChild className={bigButton + " justify-center"}>
            <a href={waLink(r.business.whatsapp, hi)} target="_blank" rel="noreferrer"><MessageCircle /> Avísanos por WhatsApp</a>
          </Button>
        ) : (
          <Button asChild variant="outline" className={bigButton + " justify-center"}><Link href={back}>Volver al catálogo</Link></Button>
        )
      }
    >
      <Card className="items-center gap-3 p-6 text-center">
        <h1 className="font-display text-2xl font-bold">{title}</h1>
        <p className="text-sm text-muted-foreground" aria-live="polite">{text}</p>
        {r.quote && (
          <div className="flex gap-6">
            <div><div className="text-xs text-muted-foreground">Cotización</div><strong className="font-mono text-2xl">{r.quote.folio}</strong></div>
            <div><div className="text-xs text-muted-foreground">Total</div><strong className="text-2xl tabular-nums">{mxnCents(r.quote.total)}</strong></div>
          </div>
        )}
      </Card>

      <ol className="flex flex-col gap-4" aria-label="Estado de la solicitud">
        {steps.map((label, i) => (
          <li key={label} className={cn("flex items-center gap-3", i > step && "opacity-50")} aria-current={i === step && open ? "step" : undefined}>
            <span className={cn("grid size-8 shrink-0 place-items-center rounded-full border text-sm font-semibold", i < step || (i === step && !open && !rejected) ? "border-success bg-success/20 text-success" : i === step && "border-gold text-gold", i === step && rejected && "border-destructive text-destructive")}>
              {i < step || (i === step && !open && !rejected) ? <Check className="size-4" aria-hidden /> : i + 1}
            </span>
            <span className={cn("font-semibold", i === step && open && "text-gold")}>{label}</span>
          </li>
        ))}
      </ol>

      <Card className="gap-3 p-4">
        {r.items.map((l, i) => (
          <div key={i} className="flex items-start gap-3 text-sm">
            <span className="grow">
              <span className="font-semibold">{l.qty}× {l.name ?? "Prenda"}</span>
              <span className="block text-xs text-muted-foreground">{l.color} · talla {l.size}</span>
            </span>
            {l.available === null ? (
              <span className="shrink-0 tabular-nums">{mxnCents(l.qty * l.unitPrice)}</span>
            ) : (
              <Badge variant={l.available ? "secondary" : "destructive"} className="shrink-0">{l.available ? "Disponible" : "No disponible"}</Badge>
            )}
          </div>
        ))}
      </Card>
      <div className="flex items-center justify-between border-t pt-3">
        <span className="font-semibold">{r.quote ? "Total de la cotización" : "Subtotal estimado"}</span>
        <span className="text-xl font-bold tabular-nums">{mxnCents(r.quote ? r.quote.total : r.subtotal)}</span>
      </div>
      {!r.quote && <p className="text-xs text-muted-foreground">El precio final lo confirma la tienda.</p>}
      {stale && <p className="text-xs text-muted-foreground" role="status">Sin conexión; seguimos intentando.</p>}
    </Screen>
  );
}
