"use client";

import { BellRing, Check, CreditCard, PackageCheck, Settings2, Volume2, VolumeX } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { PageHeader, SectionTitle } from "@/components/erp";
import { FilterChips } from "@/components/filter-chips";
import { beep, buzz, useWakeLock } from "@/components/restaurante/alert";
import { callTitle } from "@/components/restaurante/calls";
import { layoutArea } from "@/components/restaurante/floor";
import { FloorMap } from "@/components/restaurante/floor-map";
import { useNow, useRestaurantLive, useTableCalls } from "@/components/restaurante/live";
import { agoLabel, isOpen, minutesSince, stageSince, tableState, type TableState } from "@/components/restaurante/orders";
import { LiveGate, OrderLines, StatusPill, tableLabel, tableNames } from "@/components/restaurante/ui";
import { useReveal } from "@/components/reveal";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { mxnCents } from "@/lib/format";
import type { DiningTable, TableCall, TableOrder } from "@/lib/restaurant";
import { useIsOwner } from "@/lib/store";
import { cn } from "@/lib/utils";

const STATE: Record<TableState, { label: string; caption: string; box: string; tone: string }> = {
  llamando: { label: "Llamando", caption: "Llama", box: "bg-warning/15 text-warning ring-warning/45", tone: "text-warning" },
  listo: { label: "Listo para entregar", caption: "Listo", box: "bg-success/10 text-success ring-success/35", tone: "text-success" },
  terminal: { label: "Llevar terminal", caption: "Terminal", box: "bg-ch-web/10 text-ch-web ring-ch-web/35", tone: "text-ch-web" },
  cobrar: { label: "Por cobrar", caption: "Cobrar", box: "bg-destructive/10 text-destructive ring-destructive/30", tone: "text-destructive" },
  cocina: { label: "En cocina", caption: "Cocina", box: "bg-gold/10 text-gold ring-gold/35", tone: "text-gold" },
  libre: { label: "Libre", caption: "", box: "bg-muted/40 text-muted-foreground ring-border", tone: "text-muted-foreground" },
};

const SIN_AREA = "Sin área";
type View = "plano" | "lista";
type Spot = { table: DiningTable; orders: TableOrder[]; call: TableCall | undefined; state: TableState; detail: string };

export default function MesasEnVivoPage() {
  const live = useRestaurantLive();
  const calls = useTableCalls();
  const isOwner = useIsOwner();
  const now = useNow();
  const reveal = useReveal<HTMLDivElement>(80);
  const [view, setView] = useState<View>("plano");
  const [area, setArea] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [sound, setSound] = useState(false);
  useWakeLock(sound);

  const names = tableNames(live.tables);
  const open = live.orders.filter(isOpen);
  const callOf = new Map(calls.calls.map((c) => [c.tableId, c]));
  const active = live.tables.filter((t) => t.active);
  const spots: Spot[] = active.map((t) => {
    const mine = open.filter((o) => o.tableId === t.id);
    const call = callOf.get(t.id);
    const o = mine[mine.length - 1]; // el más antiguo (la lista viene de más reciente a más antiguo)
    const detail = call
      ? `${callTitle(call)} · ${agoLabel(minutesSince(call.createdAt, now))}`
      : o ? `${o.customerName} · ${agoLabel(minutesSince(stageSince(o), now))}` : "—";
    return { table: t, orders: mine, call, state: tableState(mine, !!call), detail };
  });
  const areaOf = (t: DiningTable) => t.area || SIN_AREA;
  const areas = [...new Set(active.map(areaOf))];
  const current = area && areas.includes(area) ? area : areas[0];
  const inArea = spots.filter((s) => areaOf(s.table) === current);
  const pos = layoutArea(inArea.map((s) => s.table));
  const picked = spots.find((s) => s.table.id === selected);

  const tasks = {
    terminal: open.filter((o) => o.status === "por_pagar" && o.cardAtTable),
    listo: open.filter((o) => o.status === "terminado"),
  };
  const taskCount = calls.calls.length + tasks.terminal.length + tasks.listo.length;
  const occupied = spots.filter((s) => s.orders.length > 0).length;

  // Suena y vibra cuando aparece una tarea nueva para el mesero: una llamada, una terminal que llevar o un pedido listo.
  const taskIds = [...calls.calls.map((c) => `llamada:${c.id}`), ...tasks.terminal.map((o) => `terminal:${o.id}`), ...tasks.listo.map((o) => `listo:${o.id}`)];
  const taskKey = taskIds.join(",");
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!live.loaded || !calls.loaded) return;
    const ids = taskKey ? taskKey.split(",") : [];
    const fresh = seen.current ? ids.filter((id) => !seen.current!.has(id)) : [];
    if (sound && fresh.length) {
      const isCall = fresh.some((id) => id.startsWith("llamada:"));
      beep(isCall ? 988 : 880, 180);
      if (isCall) setTimeout(() => beep(1319, 220), 230);
      buzz(isCall ? [250, 120, 250, 120, 250] : [200]);
    }
    seen.current = new Set(ids);
  }, [taskKey, live.loaded, calls.loaded, sound]);

  const toggleSound = () => {
    setSound(!sound);
    if (!sound) {
      beep(); // el mismo toque desbloquea el audio del navegador
      buzz([80]);
    }
  };

  const select = (s: Spot) => {
    setView("plano");
    setArea(areaOf(s.table));
    setSelected(s.table.id);
  };
  const spotOf = (tableId: string) => spots.find((s) => s.table.id === tableId);

  return (
    <>
      <PageHeader
        title="Mesas en vivo"
        description={`${occupied} de ${active.length} ocupadas · ${taskCount} ${taskCount === 1 ? "tarea" : "tareas"} · se actualiza solo`}
        actions={
          <>
            <Button variant={sound ? "default" : "outline"} onClick={toggleSound} aria-pressed={sound}>
              {sound ? <Volume2 /> : <VolumeX />} {sound ? "Sonido y vibración" : "Activar sonido"}
            </Button>
            {isOwner && (
              <Button asChild variant="outline">
                <Link href="/mesas?vista=plano"><Settings2 /> Acomodar mesas</Link>
              </Button>
            )}
          </>
        }
      />
      <LiveGate live={live}>
        {/* Solo entran las dos columnas: mesas y tareas que cambian en vivo son nietos y no se animan. */}
        <div className="rise-stagger grid gap-4 lg:grid-cols-[1fr_22rem]" {...reveal}>
          <div className="grid min-w-0 content-start gap-4">
            <div className="flex flex-wrap items-center gap-2">
              <FilterChips<View> value={view} onChange={setView} options={[{ value: "plano", label: "Plano" }, { value: "lista", label: "Lista" }]} />
              {view === "plano" && areas.length > 1 && (
                <FilterChips
                  value={current}
                  onChange={(a) => { setArea(a); setSelected(null); }}
                  options={areas.map((a) => {
                    const busy = spots.filter((s) => areaOf(s.table) === a && s.state === "llamando").length;
                    return { value: a, label: busy ? `${a} · ${busy} 🔔` : a };
                  })}
                />
              )}
            </div>
            <div className="flex flex-wrap gap-2 text-xs">
              {Object.values(STATE).map((s) => (
                <span key={s.label} className={cn("rounded-full px-2.5 py-1 ring-1", s.box)}>{s.label}</span>
              ))}
            </div>

            {active.length === 0 ? (
              <p className="py-10 text-center text-sm text-muted-foreground">Aún no hay mesas activas. El dueño las crea en Mesas y QR.</p>
            ) : view === "plano" ? (
              <>
                <FloorMap
                  label={`Plano de ${current}`}
                  selected={selected}
                  onSelect={(id) => setSelected(selected === id ? null : id)}
                  items={inArea.map((s) => ({
                    id: s.table.id, name: s.table.name, shape: s.table.shape, ...pos.get(s.table.id)!,
                    tone: STATE[s.state].tone, caption: STATE[s.state].caption, pulse: s.state === "llamando",
                  }))}
                />
                {picked ? (
                  <TableDetail spot={picked} now={now} calls={calls} live={live} onClose={() => setSelected(null)} />
                ) : (
                  <p className="text-center text-xs text-muted-foreground">Toca una mesa para ver sus pedidos y su llamada.</p>
                )}
              </>
            ) : (
              areas.map((a) => {
                const list = spots.filter((s) => areaOf(s.table) === a);
                return (
                  <div key={a} className="grid gap-2">
                    <SectionTitle>{a} · {list.length} {list.length === 1 ? "mesa" : "mesas"}</SectionTitle>
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
                      {list.map((s) => (
                        <button key={s.table.id} type="button" onClick={() => select(s)}
                          className={cn("rounded-2xl p-3 text-left ring-1", STATE[s.state].box, s.state === "llamando" && "animate-pulse")}>
                          <div className="text-lg font-semibold">{s.table.name}</div>
                          <div className="text-xs font-medium">{STATE[s.state].label}</div>
                          <div className="mt-1 truncate text-xs opacity-80">{s.detail}</div>
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })
            )}
          </div>

          <div className="grid content-start gap-3">
            <SectionTitle>Tus tareas</SectionTitle>
            {taskCount === 0 && <Card className="p-4 text-sm text-muted-foreground">Sin tareas por ahora.</Card>}
            {calls.calls.map((c) => (
              <Card key={c.id} className="gap-2 p-4 ring-2 ring-warning/50">
                <div className="flex items-center gap-2 text-sm font-semibold text-warning">
                  <BellRing className="size-4" /> {tableLabel(names.get(c.tableId))} te llama · {agoLabel(minutesSince(c.createdAt, now))}
                </div>
                <div className="font-medium">{callTitle(c)}</div>
                {c.note && <div className="text-sm text-muted-foreground">«{c.note}»</div>}
                <div className="flex gap-2">
                  <Button size="sm" disabled={calls.busy === c.id} onClick={() => void calls.attend(c.id)}><Check /> Atendido</Button>
                  {spotOf(c.tableId) && <Button size="sm" variant="ghost" onClick={() => select(spotOf(c.tableId)!)}>Ver mesa</Button>}
                </div>
              </Card>
            ))}
            {tasks.terminal.map((o) => (
              <Card key={o.id} className="gap-2 p-4">
                <div className="flex items-center gap-2 text-sm font-semibold text-ch-web"><CreditCard className="size-4" /> Llevar terminal · {agoLabel(minutesSince(o.createdAt, now))}</div>
                <div className="font-medium">{tableLabel(names.get(o.tableId))} · {o.customerName}</div>
                <div className="text-sm text-muted-foreground">{o.folio} · cobrar {mxnCents(o.total)} con tarjeta</div>
                <Button size="sm" disabled={live.busy === o.id} onClick={() => void live.move(o.id, "pagado", "Pago cobrado: el pedido pasa a cocina")}>
                  <Check /> Pago cobrado → cocina
                </Button>
                <p className="text-xs text-muted-foreground">Si el pago no pasó, avisa a Caja para cancelar el pedido.</p>
              </Card>
            ))}
            {tasks.listo.map((o) => (
              <Card key={o.id} className="gap-2 p-4">
                <div className="flex items-center gap-2 text-sm font-semibold text-success"><PackageCheck className="size-4" /> Listo para entregar · terminado {agoLabel(minutesSince(stageSince(o), now))}</div>
                <div className="font-medium">{tableLabel(names.get(o.tableId))} · {o.customerName}</div>
                <div className="text-sm text-muted-foreground">{o.folio} · {o.items.map((l) => `${l.qty}× ${l.name}`).join(", ")}</div>
                <Button size="sm" disabled={live.busy === o.id} onClick={() => void live.move(o.id, "entregado", "Pedido entregado")}>
                  Marcar entregado
                </Button>
              </Card>
            ))}
            <p className="text-xs text-muted-foreground">
              {sound ? "La pantalla se queda encendida mientras el sonido esté activo." : "Activa el sonido para enterarte de cada llamada aunque no estés viendo la pantalla."}
            </p>
          </div>
        </div>
      </LiveGate>
    </>
  );
}

/** Lo que pasa en la mesa tocada: su llamada y sus pedidos abiertos, con las acciones del mesero. */
function TableDetail({ spot, now, calls, live, onClose }: {
  spot: Spot;
  now: number;
  calls: ReturnType<typeof useTableCalls>;
  live: ReturnType<typeof useRestaurantLive>;
  onClose: () => void;
}) {
  const { table, call, orders, state } = spot;
  const oldestFirst = [...orders].reverse();
  return (
    <Card className="gap-3 p-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <div className="text-lg font-semibold">{tableLabel(table.name)}</div>
          <div className="text-xs text-muted-foreground">{table.area || SIN_AREA}</div>
        </div>
        <div className="flex items-center gap-2">
          <span className={cn("rounded-full px-2.5 py-1 text-xs ring-1", STATE[state].box)}>{STATE[state].label}</span>
          <Button size="sm" variant="ghost" onClick={onClose}>Cerrar</Button>
        </div>
      </div>
      {call && (
        <div className="grid gap-2 rounded-xl bg-warning/10 p-3 ring-1 ring-warning/40">
          <div className="flex items-center gap-2 text-sm font-semibold text-warning">
            <BellRing className="size-4" /> {callTitle(call)} · {agoLabel(minutesSince(call.createdAt, now))}
          </div>
          {call.note && <div className="text-sm">«{call.note}»</div>}
          <Button size="sm" className="justify-self-start" disabled={calls.busy === call.id} onClick={() => void calls.attend(call.id)}><Check /> Atendido</Button>
        </div>
      )}
      {oldestFirst.length === 0 && !call && <p className="text-sm text-muted-foreground">Sin pedidos abiertos.</p>}
      {oldestFirst.map((o) => (
        <div key={o.id} className="grid gap-2 border-t pt-3">
          <div className="flex items-center justify-between gap-2 text-sm">
            <span className="font-medium">{o.folio} · {o.customerName}</span>
            <StatusPill status={o.status} />
          </div>
          <OrderLines order={o} />
          {o.status === "por_pagar" && o.cardAtTable && (
            <Button size="sm" className="justify-self-start" disabled={live.busy === o.id} onClick={() => void live.move(o.id, "pagado", "Pago cobrado: el pedido pasa a cocina")}>
              <CreditCard /> Cobré con terminal ({mxnCents(o.total)}) → cocina
            </Button>
          )}
          {o.status === "terminado" && (
            <Button size="sm" className="justify-self-start" disabled={live.busy === o.id} onClick={() => void live.move(o.id, "entregado", "Pedido entregado")}>
              <PackageCheck /> Marcar entregado
            </Button>
          )}
        </div>
      ))}
    </Card>
  );
}
