"use client";

import { ArrowLeft, Ban, Check, FileText, MessageCircle, X } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { EmptyState, PageHeader } from "@/components/erp";
import { SalesDocument } from "@/components/sales-document";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { fRelative, mxn, mxnCents } from "@/lib/format";
import {
  acceptRequest, confirmRequest, fetchCatalogToken, getRequest, notifyText, rejectRequest, waLink,
  type CatalogRequest, type RequestStatus,
} from "@/lib/solicitudes";
import { errorMessage, useBusinessName, useCanMoveStock, useErp, useWarehouse } from "@/lib/store";
import type { LineItem } from "@/lib/types";
import { stockOf } from "@/lib/variants";
import { tierById } from "@/lib/wholesale";

const STATUS: Record<RequestStatus, string> = { pendiente: "Pendiente", aceptada: "Aceptada · borrador", convertida: "Convertida", rechazada: "Rechazada" };

export default function SolicitudPage() {
  return useCanMoveStock() ? <Solicitud /> : <EmptyState icon={Ban} title="Solo el dueño y el encargado atienden las solicitudes" />;
}

function Solicitud() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const businessId = useErp((s) => s.profile?.businessId);
  const products = useErp((s) => s.products);
  const quotes = useErp((s) => s.quotes);
  const stock = useErp((s) => s.stock);
  const reload = useErp((s) => s.reload);
  const businessName = useBusinessName();
  const warehouse = useWarehouse();
  const [req, setReq] = useState<CatalogRequest | null | undefined>();
  const [catalogToken, setCatalogToken] = useState<string>();
  const [decisions, setDecisions] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");

  useEffect(() => {
    let live = true;
    getRequest(id).then(
      (r) => live && setReq(r),
      (e) => live && (setReq(null), toast.error(errorMessage(e))),
    );
    return () => {
      live = false;
    };
  }, [id]);

  useEffect(() => {
    if (!businessId) return;
    let live = true;
    fetchCatalogToken(businessId).then((t) => live && setCatalogToken(t), () => {});
    return () => {
      live = false;
    };
  }, [businessId]);

  if (req === undefined) return <Skeleton className="h-64 w-full rounded-xl" aria-label="Cargando la solicitud" />;
  if (req === null) return <EmptyState icon={FileText} title="Solicitud no encontrada" />;

  const lines = req.items.map((it) => {
    const p = products.find((x) => x.id === it.productId);
    const [, color = "", size = ""] = it.variantKey.split("|");
    return { ...it, name: p?.name ?? "Prenda", color, size, listPrice: p?.price ?? it.unitPrice };
  });
  const quote = quotes.find((q) => q.id === req.quoteId);
  const link = catalogToken ? `${window.location.origin}/c/${catalogToken}/solicitud/${req.trackingToken}` : "";
  const decided = lines.every((l) => decisions[l.variantKey] !== undefined);
  const canConfirm = decided && lines.some((l) => decisions[l.variantKey]) && !busy;
  const draftItems: LineItem[] = lines
    .filter((l) => decisions[l.variantKey] !== false)
    .map((l) => ({ productId: l.productId, variantKey: l.variantKey, name: l.name, color: l.color, size: l.size, qty: l.qty, unitPrice: l.unitPrice, unitCost: 0, listPrice: l.listPrice }));
  const tier = req.tierId ? tierById(req.tierId) : undefined;

  const run = async (action: () => Promise<CatalogRequest>, done: string) => {
    setBusy(true);
    try {
      setReq(await action());
      toast.success(done);
    } catch (e) {
      toast.error(errorMessage(e));
    }
    setBusy(false);
  };

  const confirm = async () => {
    setBusy(true);
    try {
      const done = await confirmRequest(req.id, lines.map((l) => ({ variantKey: l.variantKey, available: decisions[l.variantKey] })));
      await reload(["quotes", "customers"]); // la cotización y, si era nuevo, el cliente
      toast.success("Cotización creada");
      router.push(`/mayoreo/${done.quoteId}`);
    } catch (e) {
      toast.error(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader
        title={`Solicitud de ${req.customerName}`}
        description={
          <span className="inline-flex flex-wrap items-center gap-2">
            <Badge variant={req.status === "rechazada" ? "destructive" : "secondary"}>{STATUS[req.status]}</Badge>
            {req.pieces} pzs · {mxn(req.subtotal)} · {fRelative(req.createdAt)}
          </span>
        }
        actions={
          <>
            <Button asChild variant="ghost" className="h-9">
              <Link href="/mayoreo"><ArrowLeft /> Mayoreo</Link>
            </Button>
            <Button asChild variant="outline" className="h-9" disabled={!link}>
              <a
                href={link ? waLink(req.phone, notifyText(req, businessName, link, quote && { folio: quote.folio, total: quote.total })) : undefined}
                target="_blank"
                rel="noreferrer"
                aria-disabled={!link}
              >
                <MessageCircle /> Avisar al cliente
              </a>
            </Button>
            {(req.status === "pendiente" || req.status === "aceptada") && (
              <Button variant="outline" className="h-9" disabled={busy} onClick={() => setRejecting(true)}>
                <X /> Rechazar
              </Button>
            )}
            {req.status === "pendiente" && (
              <Button className="h-9" disabled={busy} onClick={() => void run(() => acceptRequest(req.id), "Solicitud aceptada")}>
                <Check /> Aceptar
              </Button>
            )}
            {req.status === "aceptada" && (
              <Button className="h-9" disabled={!canConfirm} onClick={() => void confirm()}>
                <Check /> Confirmar cotización
              </Button>
            )}
            {req.status === "convertida" && req.quoteId && (
              <Button asChild className="h-9">
                <Link href={`/mayoreo/${req.quoteId}`}><FileText /> Ver cotización {quote?.folio}</Link>
              </Button>
            )}
          </>
        }
      />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <Card className="h-fit gap-2 px-4 py-4 text-sm">
          <div className="font-semibold">Cliente</div>
          <div>{req.customerName}</div>
          <div className="text-muted-foreground">WhatsApp {req.phone}</div>
          {req.city && <div className="text-muted-foreground">{req.city}</div>}
          {req.note && <p className="mt-1 rounded-lg bg-muted px-3 py-2 text-xs">{req.note}</p>}
          {req.status === "rechazada" && req.rejectReason && <p className="text-xs text-destructive">Motivo: {req.rejectReason}</p>}
        </Card>

        <Card className="gap-3 px-4 py-4">
          <div className="text-sm font-semibold">Prendas ({lines.length})</div>
          {lines.map((l) => {
            const on = decisions[l.variantKey];
            return (
              <div key={l.variantKey} className="flex flex-wrap items-center gap-3 border-t pt-3 text-sm first:border-0 first:pt-0">
                <div className="min-w-0 grow">
                  <div className="font-medium">{l.qty}× {l.name}</div>
                  <div className="text-xs text-muted-foreground">
                    {l.color} · talla {l.size} · {mxnCents(l.unitPrice)}
                    {req.status === "aceptada" && warehouse && ` · en ${warehouse.short}: ${stockOf(stock, l.variantKey, warehouse.id)}`}
                  </div>
                </div>
                {req.status === "aceptada" ? (
                  <div className="flex gap-1" role="group" aria-label={`Disponibilidad de ${l.name} ${l.color} ${l.size}`}>
                    <Button size="sm" variant={on === true ? "default" : "outline"} aria-pressed={on === true} onClick={() => setDecisions((d) => ({ ...d, [l.variantKey]: true }))}>Disponible</Button>
                    <Button size="sm" variant={on === false ? "destructive" : "outline"} aria-pressed={on === false} onClick={() => setDecisions((d) => ({ ...d, [l.variantKey]: false }))}>No disponible</Button>
                  </div>
                ) : (
                  l.available !== null && <Badge variant={l.available ? "secondary" : "destructive"}>{l.available ? "Disponible" : "No disponible"}</Badge>
                )}
              </div>
            );
          })}
        </Card>
      </div>

      {req.status === "aceptada" && (
        <div className="mt-6">
          <SalesDocument
            kind="cotizacion"
            folio="Borrador"
            date={req.createdAt}
            customerName={req.customerName}
            items={draftItems}
            discount={0}
            shipping={0}
            total={draftItems.reduce((a, it) => a + it.qty * it.unitPrice, 0)}
            tierName={tier?.name}
            tierDiscount={tier?.discount}
            notes={req.note ?? undefined}
            draft
          />
        </div>
      )}

      <Dialog open={rejecting} onOpenChange={setRejecting}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Rechazar la solicitud de {req.customerName}</DialogTitle>
            <DialogDescription>El motivo lo verá el cliente en su seguimiento. No se envía ningún mensaje solo.</DialogDescription>
          </DialogHeader>
          <Textarea value={reason} maxLength={300} placeholder="Motivo (opcional)" aria-label="Motivo del rechazo" onChange={(e) => setReason(e.target.value)} />
          <DialogFooter>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() => {
                setRejecting(false);
                void run(() => rejectRequest(req.id, reason.trim()), "Solicitud rechazada");
              }}
            >
              Rechazar solicitud
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
