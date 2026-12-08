"use client";

import { Bell, BellRing } from "lucide-react";
import { useEffect, useState } from "react";
import { CALL_REASONS } from "@/components/restaurante/calls";
import { useNow } from "@/components/restaurante/live";
import { agoLabel, minutesSince } from "@/components/restaurante/orders";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { callWaiter, fetchTableCall, type CallReason, type PublicTableCall } from "@/lib/restaurant";
import { cn } from "@/lib/utils";
import { bigButton } from "./frame";

const POLL_MS = 8_000;

/**
 * "Llamar al mesero" desde la mesa. El motivo es opcional: sin él la llamada es general.
 * Mientras la llamada siga abierta el botón dice "avisado" y pregunta cada pocos segundos si ya lo atendieron.
 * `wide`: botón ancho (pantalla del pedido); si no, el compacto de la barra del menú.
 */
export function CallWaiter({ token, wide }: { token: string; wide?: boolean }) {
  const [call, setCall] = useState<PublicTableCall | null>(null);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<CallReason | null>(null);
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const waiting = call !== null;
  const now = useNow();

  useEffect(() => {
    let live = true;
    const load = () => fetchTableCall(token).then((c) => live && setCall(c), () => {}); // sin red: se intenta en la siguiente vuelta
    load();
    const id = waiting ? setInterval(load, POLL_MS) : undefined;
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [token, waiting]);

  async function send() {
    setSending(true);
    setError(null);
    try {
      setCall(await callWaiter(token, reason, note));
      setReason(null);
      setNote("");
    } catch (e) {
      setError((e as Error).message);
    }
    setSending(false);
  }

  const label = waiting ? (wide ? "Tu mesero ya fue avisado" : "Avisado") : wide ? "Llamar al mesero" : "Mesero";
  const Icon = waiting ? BellRing : Bell;

  return (
    <>
      <Button
        type="button"
        variant={waiting ? "secondary" : "outline"}
        className={wide ? bigButton + " justify-center gap-2" : "h-11 shrink-0 gap-1.5 px-3"}
        aria-label={wide ? undefined : waiting ? "Tu mesero ya fue avisado" : "Llamar al mesero"}
        onClick={() => { setError(null); setOpen(true); }}
      >
        <Icon className={cn("size-4", waiting && "text-gold")} aria-hidden />
        {label}
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-[440px]">
          {call ? (
            <>
              <DialogHeader>
                <DialogTitle>Tu mesero ya fue avisado</DialogTitle>
                <DialogDescription>
                  Llamaste {agoLabel(minutesSince(call.createdAt, now))}
                  {call.reason ? ` · ${CALL_REASONS[call.reason]}` : ""}. En cuanto te atienda, este aviso se quita solo.
                </DialogDescription>
              </DialogHeader>
              {call.note && <p className="rounded-xl bg-muted/50 px-3 py-2 text-sm">«{call.note}»</p>}
              <DialogFooter>
                <Button type="button" className="h-11" onClick={() => setOpen(false)}>Entendido</Button>
              </DialogFooter>
            </>
          ) : (
            <form onSubmit={(e) => { e.preventDefault(); void send(); }} className="grid gap-4">
              <DialogHeader>
                <DialogTitle>Llamar al mesero</DialogTitle>
                <DialogDescription>Si quieres, dinos para qué. Si no, le avisamos que lo necesitas.</DialogDescription>
              </DialogHeader>
              <div className="grid gap-2" role="group" aria-label="Motivo (opcional)">
                {(Object.entries(CALL_REASONS) as [CallReason, string][]).map(([value, text]) => (
                  <Button
                    key={value}
                    type="button"
                    variant={reason === value ? "default" : "outline"}
                    aria-pressed={reason === value}
                    className="h-12 justify-start rounded-xl px-4 text-base"
                    onClick={() => setReason(reason === value ? null : value)}
                  >
                    {text}
                  </Button>
                ))}
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="llamada-nota">Nota (opcional)</Label>
                <Input id="llamada-nota" className="h-12 text-base" value={note} maxLength={100} placeholder="Ej. traer servilletas" onChange={(e) => setNote(e.target.value)} />
              </div>
              {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
              <Button type="submit" disabled={sending} className={bigButton + " justify-center"}>
                {sending ? "Avisando…" : reason || note.trim() ? "Llamar al mesero" : "Llamar al mesero (general)"}
              </Button>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
