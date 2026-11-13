"use client";

import { ArrowLeftRight, ImagePlus, Loader2, PackagePlus, SlidersHorizontal, Trash2 } from "lucide-react";
import { type ChangeEvent, useRef, useState } from "react";
import { toast } from "sonner";
import { ColorSwatch } from "@/components/erp";
import { VariantQtyGrid } from "@/components/product-picker";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { removeProductPhoto, uploadProductPhoto } from "@/lib/catalogo";
import { fDateTime, mxn, pct } from "@/lib/format";
import { errorMessage, useActiveBranches, useBranchName, useCanMoveStock, useErp, useIsOwner, useWarehouse } from "@/lib/store";
import type { BranchId, Product } from "@/lib/types";
import { MOVE_LABEL } from "./move-label";
import { cn } from "@/lib/utils";
import { stockOf, variantKey, type QtyMap } from "@/lib/variants";

/* ------------------------------------------------------------------ */
/* Detalle de producto                                                  */
/* ------------------------------------------------------------------ */
export function ProductSheet({ product }: { product: Product }) {
  const stock = useErp((s) => s.stock);
  const movements = useErp((s) => s.movements);
  const updateProduct = useErp((s) => s.updateProduct);
  const owner = useIsOwner();
  const canMoveStock = useCanMoveStock();
  const branches = useActiveBranches();
  const branchName = useBranchName();
  const [view, setView] = useState<BranchId | "all">("all");
  const [price, setPrice] = useState(product.price);
  const [cost, setCost] = useState(product.cost);
  const history = movements.filter((m) => m.productId === product.id).slice(0, 12);

  return (
    <>
      <SheetHeader>
        <SheetTitle className="text-lg">{product.name}</SheetTitle>
        <SheetDescription>
          {product.sku} · {product.brand} · {product.category}
        </SheetDescription>
      </SheetHeader>
      <div className="flex flex-col gap-5 px-4 pb-6">
        {canMoveStock && (
          <div className="flex flex-wrap gap-2">
            <StockMoveDialog product={product} kind="entrada" />
            <StockMoveDialog product={product} kind="traspaso" />
            <StockMoveDialog product={product} kind="ajuste" />
          </div>
        )}

        {canMoveStock && <PhotoCard product={product} />}

        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-medium">Existencias por talla</span>
            <Tabs value={view} onValueChange={(v) => setView(v as BranchId | "all")}>
              <TabsList className="h-8">
                <TabsTrigger value="all" className="text-xs">
                  Total
                </TabsTrigger>
                {branches.map((b) => (
                  <TabsTrigger key={b.id} value={b.id} className="text-xs">
                    {b.short}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          </div>
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-muted/50 text-xs text-muted-foreground">
                  <th className="px-3 py-2 text-left font-medium">Color</th>
                  {product.sizes.map((s) => (
                    <th key={s} className="px-2 py-2 text-center font-medium">
                      {s}
                    </th>
                  ))}
                  <th className="px-3 py-2 text-right font-medium">Total</th>
                </tr>
              </thead>
              <tbody>
                {product.colors.map((c) => {
                  const counts = product.sizes.map((s) => stockOf(stock, variantKey(product.id, c.name, s), view === "all" ? undefined : view));
                  return (
                    <tr key={c.name} className="border-t">
                      <td className="px-3 py-2">
                        <span className="inline-flex items-center gap-2 whitespace-nowrap">
                          <ColorSwatch hex={c.hex} /> {c.name}
                        </span>
                      </td>
                      {counts.map((n, i) => (
                        <td key={i} className="px-2 py-2 text-center tabular">
                          <span
                            className={cn(
                              "inline-grid min-w-8 place-items-center rounded-md px-1.5 py-0.5",
                              n === 0 ? "bg-destructive/10 text-destructive" : n <= product.minStock ? "bg-warning/15 text-warning" : "",
                            )}
                          >
                            {n}
                          </span>
                        </td>
                      ))}
                      <td className="px-3 py-2 text-right font-semibold tabular">{counts.reduce((a, b) => a + b, 0)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted-foreground">
            Mínimo por talla: {product.minStock} pzs. En rojo: agotado · en ámbar: por debajo del mínimo.
          </p>
        </div>

        {owner && (
          <div className="grid gap-3 rounded-xl border p-4">
            <div className="flex items-center gap-2 text-sm font-medium">
              <SlidersHorizontal className="size-4" /> Precio y costo
            </div>
            <div className="grid grid-cols-3 items-end gap-3">
              <div className="grid gap-1.5">
                <Label className="text-xs">Costo</Label>
                <Input type="number" value={cost} onChange={(e) => setCost(Number(e.target.value) || 0)} />
              </div>
              <div className="grid gap-1.5">
                <Label className="text-xs">Precio de lista</Label>
                <Input type="number" value={price} onChange={(e) => setPrice(Number(e.target.value) || 0)} />
              </div>
              <Button
                variant="outline"
                onClick={() => {
                  updateProduct(product.id, { price, cost })
                    .then(() => toast.success("Precio actualizado"))
                    .catch((e) => toast.error(errorMessage(e)));
                }}
              >
                Guardar
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              Margen: <b className="text-foreground">{pct(price ? (price - cost) / price : 0)}</b> · Utilidad por pieza {mxn(price - cost)}
            </p>
          </div>
        )}

        <div className="flex flex-col gap-2">
          <span className="text-sm font-medium">Últimos movimientos</span>
          <div className="flex flex-col divide-y rounded-lg border">
            {history.length === 0 && <p className="p-3 text-sm text-muted-foreground">Sin movimientos recientes.</p>}
            {history.map((m) => {
              const [, color, size] = m.variantKey.split("|");
              return (
                <div key={m.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className={cn("rounded px-1.5 py-px text-[11px] font-medium", MOVE_LABEL[m.type].cls)}>{MOVE_LABEL[m.type].label}</span>
                      <span className="truncate">
                        {color} · {size} · {branchName(m.branch)}
                      </span>
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {fDateTime(m.date)} {m.ref && `· ${m.ref}`} {m.note && `· ${m.note}`}
                    </div>
                  </div>
                  <span className={cn("font-medium tabular", m.qty > 0 && "text-success")}>{m.qty > 0 ? `+${m.qty}` : m.qty}</span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Entradas, traspasos y ajustes                                        */
/* ------------------------------------------------------------------ */
const MOVE_META = {
  entrada: { label: "Entrada de mercancía", icon: PackagePlus, desc: "Registra lo que llegó del proveedor, por color y talla." },
  traspaso: { label: "Traspaso", icon: ArrowLeftRight, desc: "Mueve piezas entre sucursales." },
  ajuste: { label: "Ajuste", icon: SlidersHorizontal, desc: "Corrige por conteo físico, merma o prenda dañada." },
};

function StockMoveDialog({ product, kind }: { product: Product; kind: "entrada" | "traspaso" | "ajuste" }) {
  const moveStock = useErp((s) => s.moveStock);
  const transferStock = useErp((s) => s.transferStock);
  const branches = useActiveBranches();
  const warehouse = useWarehouse();
  const branchName = useBranchName();
  const [open, setOpen] = useState(false);
  const [branch, setBranch] = useState<BranchId>((warehouse ?? branches[0])?.id ?? "");
  const [to, setTo] = useState<BranchId>(branches.find((b) => b.id !== (warehouse ?? branches[0])?.id)?.id ?? "");
  const [qty, setQty] = useState<QtyMap>({});
  const [ref, setRef] = useState("");
  const [sign, setSign] = useState<1 | -1>(-1);
  const [saving, setSaving] = useState(false);
  const total = Object.values(qty).reduce((a, b) => a + b, 0);
  const meta = MOVE_META[kind];
  const Icon = meta.icon;

  const submit = async () => {
    const entries = Object.entries(qty)
      .filter(([, v]) => v > 0)
      .map(([key, v]) => ({ variantKey: key, qty: v }));
    if (!entries.length) return toast.error("Captura al menos una pieza");
    if (kind === "traspaso" && branch === to) return toast.error("Elige sucursales distintas");
    setSaving(true);
    try {
      if (kind === "entrada") {
        await moveStock(entries, branch, "entrada", { ref: ref.trim() || undefined, note: product.brand ? `Proveedor ${product.brand}` : undefined });
        toast.success(`+${total} piezas en ${branchName(branch)}`);
      } else if (kind === "traspaso") {
        await transferStock(entries, branch, to);
        toast.success(`${total} piezas traspasadas de ${branchName(branch)} a ${branchName(to)}`);
      } else {
        await moveStock(
          entries.map((e) => ({ ...e, qty: e.qty * sign })),
          branch,
          "ajuste",
          { note: ref || (sign < 0 ? "Merma / conteo físico" : "Conteo físico") },
        );
        toast.success(`Ajuste de ${sign > 0 ? "+" : "−"}${total} piezas en ${branchName(branch)}`);
      }
    } catch (e) {
      return toast.error(errorMessage(e));
    } finally {
      setSaving(false);
    }
    setQty({});
    setRef("");
    setOpen(false);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant={kind === "entrada" ? "default" : "outline"} size="sm" disabled={kind === "traspaso" && branches.length < 2}>
          <Icon /> {meta.label}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {meta.label} · {product.name}
          </DialogTitle>
          <DialogDescription>{meta.desc}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="grid gap-1.5">
              <Label className="text-xs">{kind === "traspaso" ? "Desde" : "Sucursal"}</Label>
              <Select
                value={branch}
                onValueChange={(v) => {
                  setBranch(v as BranchId);
                  if (v === to) setTo(branches.find((b) => b.id !== v)?.id ?? "");
                  setQty({});
                }}
              >
                <SelectTrigger className="w-44">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {branches.map((b) => (
                    <SelectItem key={b.id} value={b.id}>
                      {b.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {kind === "traspaso" && (
              <div className="grid gap-1.5">
                <Label className="text-xs">Hacia</Label>
                <Select value={to} onValueChange={(v) => setTo(v as BranchId)}>
                  <SelectTrigger className="w-44">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {branches
                      .filter((b) => b.id !== branch)
                      .map((b) => (
                        <SelectItem key={b.id} value={b.id}>
                          {b.name}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            {kind === "ajuste" && (
              <div className="flex gap-1.5">
                <Button size="sm" variant={sign < 0 ? "default" : "outline"} onClick={() => setSign(-1)}>
                  Restar
                </Button>
                <Button size="sm" variant={sign > 0 ? "default" : "outline"} onClick={() => setSign(1)}>
                  Sumar
                </Button>
              </div>
            )}
            {kind !== "traspaso" && (
              <div className="grid min-w-40 flex-1 gap-1.5">
                <Label className="text-xs">{kind === "entrada" ? "Orden de compra / factura" : "Motivo"}</Label>
                <Input value={ref} onChange={(e) => setRef(e.target.value)} placeholder={kind === "entrada" ? "OC-2231" : "Prenda dañada"} />
              </div>
            )}
          </div>
          <VariantQtyGrid
            product={product}
            branch={branch}
            qty={qty}
            onChange={(k, v) => setQty({ ...qty, [k]: v })}
            mode={kind === "entrada" || (kind === "ajuste" && sign > 0) ? "in" : "out"}
          />
        </div>
        <DialogFooter>
          <span className="mr-auto self-center text-sm text-muted-foreground">{total} piezas</span>
          <Button disabled={saving} onClick={() => void submit()}>Registrar</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PhotoCard({ product }: { product: Product }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  const run = async (job: () => Promise<void>, done: string) => {
    setBusy(true);
    try {
      await job();
      toast.success(done);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const onFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) void run(() => uploadProductPhoto(product.id, file), "Foto actualizada");
  };

  return (
    <div className="flex flex-wrap items-center gap-4 rounded-xl border p-4">
      <div className="flex h-28 w-24 shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-muted/40">
        {product.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- la foto viene de Storage y ya se redujo al subirla
          <img src={product.imageUrl} alt={`Foto de ${product.name}`} className="size-full object-cover" />
        ) : (
          <ImagePlus className="size-6 text-muted-foreground" />
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="text-sm font-medium">Foto del catálogo</div>
        <p className="text-xs text-muted-foreground">
          {product.imageUrl ? "Sale en el catálogo mientras tenga piezas en el almacén." : "Sin foto no aparece en el catálogo."}
        </p>
        <div className="flex flex-wrap gap-2">
          <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={onFile} />
          <Button variant="outline" size="sm" disabled={busy} onClick={() => fileRef.current?.click()}>
            {busy ? <Loader2 className="animate-spin" /> : <ImagePlus />} {product.imageUrl ? "Reemplazar foto" : "Subir foto"}
          </Button>
          {product.imageUrl && (
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => void run(() => removeProductPhoto(product.id), "Foto quitada")}>
              <Trash2 /> Quitar
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
