"use client";

import { Circle, Download, Pencil, Plus, Power, Printer, RectangleHorizontal, RectangleVertical, RefreshCw, Square, Trash2 } from "lucide-react";
import Link from "next/link";
import { use, useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { EmptyState, PageHeader } from "@/components/erp";
import { FilterChips } from "@/components/filter-chips";
import { freeSpot, layoutArea, placeTable, type Point } from "@/components/restaurante/floor";
import { FloorMap } from "@/components/restaurante/floor-map";
import { downloadQr, QrImage } from "@/components/restaurante/qr";
import { useReveal } from "@/components/reveal";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { deleteTable, listTables, placeTableOnMap, regenerateTableQr, saveTable, type DiningTable, type TableShape } from "@/lib/restaurant";
import { errorMessage } from "@/lib/store";
import { cn } from "@/lib/utils";

const ALL = "todas";
const OFF = "desactivadas";
const SIN_AREA = "Sin área";
type View = "qr" | "plano";
type NewTable = { area: string } & Point;

export default function MesasPage({ searchParams }: PageProps<"/mesas">) {
  const { vista } = use(searchParams);
  const [view, setView] = useState<View>(vista === "plano" ? "plano" : "qr");
  const [tables, setTables] = useState<DiningTable[] | null>(null);
  const [filter, setFilter] = useState(ALL);
  const [editing, setEditing] = useState<DiningTable | "new" | NewTable | null>(null);
  const [regen, setRegen] = useState<DiningTable | null>(null);
  const [removing, setRemoving] = useState<DiningTable | null>(null);
  const revealChips = useReveal<HTMLDivElement>(80);
  const revealGrid = useReveal<HTMLDivElement>(240);

  const load = useCallback(() => listTables().then(setTables).catch((e) => toast.error(errorMessage(e))), []);
  useEffect(() => {
    void load();
  }, [load]);

  const replace = (t: DiningTable) => setTables((list) => (list ?? []).map((x) => (x.id === t.id ? t : x)));
  const run = async (job: () => Promise<DiningTable>, done: string) => {
    try {
      replace(await job());
      toast.success(done);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const remove = async (t: DiningTable) => {
    try {
      await deleteTable(t.id);
      setTables((list) => (list ?? []).filter((x) => x.id !== t.id));
      toast.success("Mesa borrada");
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const areas = [...new Set((tables ?? []).filter((t) => t.active && t.area).map((t) => t.area))];
  const shown = (tables ?? []).filter((t) => (filter === OFF ? !t.active : filter === ALL ? true : t.active && t.area === filter));
  const chips = [
    [ALL, `Todas · ${tables?.length ?? 0}`],
    ...areas.map((a) => [a, `${a} · ${tables!.filter((t) => t.active && t.area === a).length}`]),
    [OFF, `Desactivadas · ${(tables ?? []).filter((t) => !t.active).length}`],
  ];

  return (
    <>
      <PageHeader
        title="Mesas y QR"
        description="Cada mesa tiene su QR. Al escanearlo, el comensal abre tu menú ya ligado a esa mesa."
        actions={
          <>
            <Button asChild variant="outline">
              <Link href="/mesas/hoja"><Printer /> Imprimir todos</Link>
            </Button>
            <Button onClick={() => setEditing("new")}><Plus /> Agregar mesa</Button>
          </>
        }
      />
      <div className="rise-in mb-4 flex flex-wrap items-center gap-2" {...revealChips}>
        <FilterChips<View> value={view} onChange={setView} options={[{ value: "qr", label: "Mesas y QR" }, { value: "plano", label: "Plano del salón" }]} />
        {view === "qr" && <FilterChips value={filter} onChange={setFilter} options={chips.map(([value, label]) => ({ value, label }))} />}
      </div>

      {view === "plano" ? (
        tables === null ? (
          <p className="py-10 text-center text-sm text-muted-foreground">Cargando…</p>
        ) : (
          <FloorEditor tables={tables} onReplace={replace} onReload={() => void load()} onAdd={(spot) => setEditing(spot)} onEdit={setEditing} />
        )
      ) : tables === null ? (
        <p className="py-10 text-center text-sm text-muted-foreground">Cargando…</p>
      ) : shown.length === 0 ? (
        <Card><EmptyState icon={Plus} title="Sin mesas aquí">Agrega una mesa para generar su QR.</EmptyState></Card>
      ) : (
        <div className="rise-stagger grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4" {...revealGrid}>
          {shown.map((t) => (
            <Card key={t.id} className={cn("gap-3 p-4", !t.active && "opacity-60")}>
              <QrImage token={t.qrToken} label={`mesa ${t.name}`} className="w-full rounded-xl" />
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-lg font-semibold">{t.name}</div>
                  <div className="text-xs text-muted-foreground">{t.area || "Sin área"}</div>
                </div>
                <Badge variant={t.active ? "secondary" : "outline"}>{t.active ? "Activa" : "Desactivada"}</Badge>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <Button size="sm" variant="outline" onClick={() => void downloadQr(t.qrToken, t.name)}><Download /> Descargar</Button>
                <Button size="sm" variant="outline" onClick={() => setRegen(t)}><RefreshCw /> Regenerar</Button>
                <Button size="icon" variant="ghost" aria-label={`Editar ${t.name}`} onClick={() => setEditing(t)}><Pencil /></Button>
                <Button size="icon" variant="ghost" aria-label={t.active ? `Desactivar ${t.name}` : `Activar ${t.name}`} onClick={() => void run(() => saveTable({ ...t, active: !t.active }), t.active ? "Mesa desactivada" : "Mesa activada")}>
                  <Power />
                </Button>
                <Button size="icon" variant="ghost" aria-label={`Borrar ${t.name}`} onClick={() => setRemoving(t)}><Trash2 /></Button>
              </div>
            </Card>
          ))}
        </div>
      )}
      {view === "qr" && (
        <p className="mt-4 text-xs text-muted-foreground">
          Regenerar invalida el QR impreso anterior. Desactivar una mesa muestra «Mesa no disponible» a quien la escanee.
        </p>
      )}

      {editing && (
        <TableDialog
          table={editing === "new" || !("id" in editing) ? null : editing}
          spot={editing !== "new" && !("id" in editing) ? editing : null}
          nextSort={Math.max(0, ...(tables ?? []).map((t) => t.sort)) + 1}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); void load(); }}
        />
      )}
      <Dialog open={!!regen} onOpenChange={(o) => !o && setRegen(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>¿Regenerar el QR de la mesa {regen?.name}?</DialogTitle>
            <DialogDescription>El QR impreso anterior dejará de funcionar. Tendrás que imprimir el nuevo.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setRegen(null)}>Cancelar</Button>
            <Button onClick={() => { const t = regen!; setRegen(null); void run(() => regenerateTableQr(t.id), "QR nuevo generado"); }}>Sí, regenerar</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>¿Borrar la mesa {removing?.name}?</DialogTitle>
            <DialogDescription>Su QR impreso dejará de funcionar. Si la mesa ya tiene pedidos no se puede borrar: desactívala.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setRemoving(null)}>Cancelar</Button>
            <Button variant="destructive" onClick={() => { const t = removing!; setRemoving(null); void remove(t); }}>Sí, borrar</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function TableDialog({ table, spot, nextSort, onClose, onSaved }: {
  table: DiningTable | null;
  /** Mesa nueva desde el plano: área y lugar libre donde aparece. */
  spot: NewTable | null;
  nextSort: number;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(table?.name ?? "");
  const [area, setArea] = useState(table?.area ?? spot?.area ?? "");
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (!name.trim()) return toast.error("Escribe el nombre de la mesa");
    setSaving(true);
    try {
      // Desde el plano la mesa nace en el lugar libre que se calculó para su área; si cambian el área, se acomoda sola allá. Una mesa existente que cambia de área también se acomoda sola (x/y null), para no quedar encima de otra.
      const place = spot && area.trim() === spot.area ? { x: spot.x, y: spot.y } : table && area.trim() !== table.area ? { x: null, y: null } : {};
      await saveTable({ id: table?.id, name: name.trim(), area: area.trim(), active: table?.active ?? true, sort: table?.sort ?? nextSort, ...place });
      toast.success(table ? "Mesa actualizada" : "Mesa agregada");
      onSaved();
    } catch (e) {
      toast.error(errorMessage(e));
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{table ? `Editar ${table.name}` : "Agregar mesa"}</DialogTitle>
          <DialogDescription>El nombre es lo que ve el comensal y el personal; el área agrupa las mesas (Terraza, Salón…).</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-1.5"><Label htmlFor="mesa-nombre">Nombre</Label><Input id="mesa-nombre" value={name} maxLength={30} onChange={(e) => setName(e.target.value)} placeholder="Mesa 5" /></div>
          <div className="grid gap-1.5"><Label htmlFor="mesa-area">Área</Label><Input id="mesa-area" value={area} maxLength={30} onChange={(e) => setArea(e.target.value)} placeholder="Terraza" /></div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancelar</Button>
          <Button disabled={saving} onClick={() => void save()}>Guardar</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const SHAPES: { value: TableShape; label: string; icon: typeof Square }[] = [
  { value: "cuadrada", label: "Cuadrada", icon: Square },
  { value: "redonda", label: "Redonda", icon: Circle },
  { value: "horizontal", label: "Larga", icon: RectangleHorizontal },
  { value: "vertical", label: "Larga vertical", icon: RectangleVertical },
];

/** Plano del dueño por área: cada mesa se arrastra a su lugar real y se guarda al soltarla. */
function FloorEditor({ tables, onReplace, onReload, onAdd, onEdit }: {
  tables: DiningTable[];
  onReplace: (t: DiningTable) => void;
  onReload: () => void;
  onAdd: (spot: NewTable) => void;
  onEdit: (t: DiningTable) => void;
}) {
  const [area, setArea] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [fixing, setFixing] = useState(false);
  const active = tables.filter((t) => t.active);
  const areaOf = (t: DiningTable) => t.area || SIN_AREA;
  const areas = [...new Set(active.map(areaOf))];
  const current = area && areas.includes(area) ? area : (areas[0] ?? SIN_AREA);
  const inArea = active.filter((t) => areaOf(t) === current);
  const pos = layoutArea(inArea);
  const unplaced = inArea.filter((t) => t.x === null);
  const sel = inArea.find((t) => t.id === selected);

  const save = async (t: DiningTable, p: Point, shape: TableShape = t.shape) => {
    onReplace({ ...t, ...p, shape }); // se ve en su lugar nuevo sin esperar a la base
    try {
      onReplace(await placeTableOnMap(t.id, { ...p, shape }));
    } catch (e) {
      toast.error(errorMessage(e));
      onReload();
    }
  };

  const fixAll = async () => {
    setFixing(true);
    try {
      for (const t of unplaced) onReplace(await placeTableOnMap(t.id, pos.get(t.id)!));
      toast.success("Mesas fijadas en el plano");
    } catch (e) {
      toast.error(errorMessage(e));
      onReload();
    }
    setFixing(false);
  };

  const add = () => {
    const placed = inArea.map((t) => ({ ...pos.get(t.id)!, shape: t.shape }));
    onAdd({ area: current === SIN_AREA ? "" : current, ...freeSpot(placed) });
  };

  if (active.length === 0) {
    return <Card><EmptyState icon={Plus} title="Sin mesas activas">Agrega una mesa para acomodarla en el plano.</EmptyState></Card>;
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_18rem]">
      <div className="grid min-w-0 content-start gap-3">
        {areas.length > 1 && (
          <FilterChips
            value={current}
            onChange={(a) => { setArea(a); setSelected(null); }}
            options={areas.map((a) => ({ value: a, label: `${a} · ${active.filter((t) => areaOf(t) === a).length}` }))}
          />
        )}
        <FloorMap
          label={`Plano de ${current}`}
          selected={selected}
          onSelect={setSelected}
          onMove={(id, p) => {
            const t = inArea.find((x) => x.id === id);
            if (t) void save(t, p);
          }}
          items={inArea.map((t) => ({
            id: t.id, name: t.name, shape: t.shape, ...pos.get(t.id)!,
            tone: t.id === selected ? "text-primary" : "text-gold", dashed: t.x === null,
          }))}
        />
        <p className="text-xs text-muted-foreground">
          Arrastra cada mesa a su lugar real; se guarda al soltarla. Con el teclado, selecciónala y usa las flechas.
          Las punteadas aún no tienen lugar fijo: se acomodaron solas.
        </p>
      </div>

      <div className="grid content-start gap-3">
        <Card className="gap-3 p-4">
          <div>
            <div className="font-semibold">{current}</div>
            <div className="text-sm text-muted-foreground">
              {inArea.length} {inArea.length === 1 ? "mesa" : "mesas"}{unplaced.length ? ` · ${unplaced.length} sin lugar fijo` : ""}
            </div>
          </div>
          <Button onClick={add}><Plus /> Agregar mesa aquí</Button>
          {unplaced.length > 0 && (
            <Button variant="outline" disabled={fixing} onClick={() => void fixAll()}>
              Fijar {unplaced.length === 1 ? "la punteada" : `las ${unplaced.length} punteadas`} como están
            </Button>
          )}
        </Card>
        {sel ? (
          <Card className="gap-3 p-4">
            <div className="flex items-center justify-between gap-2">
              <div className="text-lg font-semibold">{sel.name}</div>
              <Button size="sm" variant="ghost" onClick={() => onEdit(sel)}><Pencil /> Nombre y área</Button>
            </div>
            <div className="text-xs text-muted-foreground">Forma</div>
            <div className="grid grid-cols-2 gap-2">
              {SHAPES.map(({ value, label, icon: Icon }) => (
                <Button
                  key={value}
                  size="sm"
                  variant={sel.shape === value ? "default" : "outline"}
                  aria-pressed={sel.shape === value}
                  onClick={() => {
                    const p = pos.get(sel.id)!;
                    void save(sel, placeTable(p.x, p.y, value), value);
                  }}
                >
                  <Icon /> {label}
                </Button>
              ))}
            </div>
          </Card>
        ) : (
          <Card className="p-4 text-sm text-muted-foreground">Toca una mesa para cambiar su forma o su nombre.</Card>
        )}
      </div>
    </div>
  );
}
