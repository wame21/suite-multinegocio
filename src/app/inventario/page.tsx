"use client";

import { AlertTriangle, BookOpen, Boxes, Check, CircleDollarSign, Copy, FileDown, Loader2, PackageMinus, PackagePlus, Plus, RefreshCw, Search, Tag } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { CountUp } from "@/components/count-up";
import { ColorSwatch, KpiCard, PageHeader } from "@/components/erp";
import { FilterChips } from "@/components/filter-chips";
import { useReveal } from "@/components/reveal";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { catalogLink, catalogPdfUrl, loadCatalogs, regenerateCatalogToken, type CatalogInfo, type CatalogKind } from "@/lib/catalogo";
import { fDateTime, mxn, num, pct } from "@/lib/format";
import { inventoryValue, replenishment } from "@/lib/metrics";
import { errorMessage, useActiveBranches, useBranchName, useCanMoveStock, useErp, useIsOwner, useWholesaleEnabled } from "@/lib/store";
import type { Category, MovementType, Product, StockMap } from "@/lib/types";
import { cn } from "@/lib/utils";
import { MOVE_LABEL } from "./_components/move-label";
import { hasKeySeparator, productStock, stockOf, variantKey } from "@/lib/variants";

// Ficha pesada: se descarga al abrirla (o al pasar el mouse por las filas)
const loadSheet = () => import("./_components/product-sheet");
const ProductSheet = dynamic(() => loadSheet().then((m) => m.ProductSheet));

const MOVE_PAGE = 50;

type StockState = "ok" | "bajo" | "agotado";

function stockState(p: Product, stock: StockMap): StockState {
  let out = 0;
  let low = 0;
  const variants = p.colors.length * p.sizes.length;
  for (const c of p.colors)
    for (const s of p.sizes) {
      const n = stockOf(stock, variantKey(p.id, c.name, s));
      if (n === 0) out++;
      else if (n <= p.minStock) low++;
    }
  if (out === variants) return "agotado";
  if (out + low >= Math.ceil(variants / 3)) return "bajo";
  return "ok";
}

export default function InventarioPage() {
  return (
    <Suspense>
      <Inventario />
    </Suspense>
  );
}

function Inventario() {
  const params = useSearchParams();
  const products = useErp((s) => s.products);
  const stock = useErp((s) => s.stock);
  const orders = useErp((s) => s.orders);
  const movements = useErp((s) => s.movements);
  const owner = useIsOwner();
  const canMoveStock = useCanMoveStock();
  const branches = useActiveBranches();
  const branchName = useBranchName();

  const [tab, setTab] = useState(params.get("tab") ?? "existencias");
  const [q, setQ] = useState("");
  const [cat, setCat] = useState<Category | "all">("all");
  const [selected, setSelected] = useState<string | null>(null);
  const [moveFilter, setMoveFilter] = useState<MovementType | "all">("all");
  const [moveLimit, setMoveLimit] = useState(MOVE_PAGE);

  const value = useMemo(() => inventoryValue(products, stock), [products, stock]);
  const repl = useMemo(() => replenishment(products, stock, orders), [products, stock, orders]);
  const outVariants = useMemo(() => Object.keys(stock).filter((k) => stockOf(stock, k) === 0).length, [stock]);

  const categories = [...new Set(products.map((p) => p.category))];
  const rows = products
    .filter((p) => (cat === "all" ? true : p.category === cat))
    .filter((p) => (q ? `${p.name} ${p.sku} ${p.brand}`.toLowerCase().includes(q.toLowerCase()) : true));

  const product = products.find((p) => p.id === selected);
  const reorder = repl.filter((r) => r.coverageDays < 21 && r.suggested > 0).sort((a, b) => a.coverageDays - b.coverageDays);
  const stale = repl.filter((r) => r.onHand > 0 && r.sold30 <= Math.max(2, r.onHand * 0.05)).sort((a, b) => b.capital - a.capital);
  const filteredMoves = movements.filter((m) => (moveFilter === "all" ? true : m.type === moveFilter));
  const revealKpis = useReveal<HTMLDivElement>(80);
  const revealTabs = useReveal<HTMLDivElement>(240);

  return (
    <>
      <PageHeader
        title="Inventario"
        description="Existencias exactas por modelo, color, talla y sucursal. Cada venta, entrada y traspaso queda registrado."
        actions={
          <>
            {canMoveStock && <CatalogoDialog />}
            <NewProductDialog onCreated={(id) => setSelected(id)} />
          </>
        }
      />

      <div className="rise-stagger grid grid-cols-2 gap-3 lg:grid-cols-4" {...revealKpis}>
        <KpiCard label="Piezas en existencia" value={<CountUp value={value.units} format={num} delay={80} />} hint={<span>{products.length} modelos · {branches.length} {branches.length === 1 ? "sucursal" : "sucursales"}</span>} icon={Boxes} />
        {owner ? (
          <>
            <KpiCard label="Inventario a costo" value={<CountUp value={value.cost} format={mxn} delay={150} />} hint="dinero invertido en mercancía" icon={CircleDollarSign} accent />
            <KpiCard label="Valor a precio de venta" value={<CountUp value={value.retail} format={mxn} delay={220} />} hint={<span>utilidad potencial {mxn(value.retail - value.cost)}</span>} icon={Tag} />
          </>
        ) : (
          <>
            <KpiCard label="Modelos por reabastecer" value={<CountUp value={reorder.length} format={num} delay={150} />} hint="menos de 3 semanas de stock" icon={PackagePlus} />
            <KpiCard label="Modelos sin movimiento" value={<CountUp value={stale.length} format={num} delay={220} />} hint="poca venta en 30 días" icon={PackageMinus} />
          </>
        )}
        <KpiCard label="Variantes agotadas" value={<CountUp value={outVariants} format={num} delay={290} />} hint="color + talla sin piezas" icon={AlertTriangle} />
      </div>

      <Tabs value={tab} onValueChange={setTab} className="rise-in mt-4" {...revealTabs}>
        <TabsList>
          <TabsTrigger value="existencias">Existencias</TabsTrigger>
          <TabsTrigger value="reabasto">
            Reabasto
            {reorder.length > 0 && <Badge className="ml-1 h-4 bg-warning/20 px-1.5 text-[10px] text-warning">{reorder.length}</Badge>}
          </TabsTrigger>
          <TabsTrigger value="movimientos">Movimientos</TabsTrigger>
        </TabsList>

        <TabsContent value="existencias">
          <Card className="gap-0 py-0">
            <div className="flex flex-col gap-3 border-b p-4 md:flex-row md:items-center">
              <div className="relative md:w-72">
                <Search className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar modelo, SKU o marca…" className="h-9 pl-8" />
              </div>
              <Select value={cat} onValueChange={(v) => setCat(v as Category | "all")}>
                <SelectTrigger className="h-9 md:w-56">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Todas las categorías</SelectItem>
                  {categories.map((c) => (
                    <SelectItem key={c} value={c}>
                      {c}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {/* min-width = anchos fijos (dependen del rol y de las sucursales) + ~10rem para Modelo. */}
            <Table className="table-fixed" style={{ minWidth: `${(owner ? 40 : 29) + branches.length * 4}rem` }}>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-4">Modelo</TableHead>
                  {owner && <TableHead className="w-24 text-right">Costo</TableHead>}
                  <TableHead className="w-24 text-right">Precio</TableHead>
                  {owner && <TableHead className="w-20 text-right">Margen</TableHead>}
                  {branches.map((b) => (
                    <TableHead key={b.id} className="w-16 text-right">
                      {b.short}
                    </TableHead>
                  ))}
                  <TableHead className="w-20 text-right">Total</TableHead>
                  <TableHead className="w-32 pr-4">Estado</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody animateKey={cat}>
                {rows.map((p) => {
                  const st = stockState(p, stock);
                  return (
                    <TableRow key={p.id} className="cursor-pointer" onPointerEnter={() => void loadSheet()} onClick={() => setSelected(p.id)}>
                      <TableCell className="pl-4">
                        <div className="flex items-center gap-2">
                          <div className="flex -space-x-1">
                            {p.colors.slice(0, 3).map((c) => (
                              <ColorSwatch key={c.name} hex={c.hex} className="ring-2 ring-card" />
                            ))}
                          </div>
                          <div className="min-w-0">
                            <div className="truncate font-medium">{p.name}</div>
                            <div className="truncate text-xs text-muted-foreground">
                              {p.sku} · {p.category}
                            </div>
                          </div>
                        </div>
                      </TableCell>
                      {owner && <TableCell className="text-right text-muted-foreground tabular">{mxn(p.cost)}</TableCell>}
                      <TableCell className="text-right tabular">{mxn(p.price)}</TableCell>
                      {owner && <TableCell className="text-right tabular">{pct((p.price - p.cost) / p.price, 0)}</TableCell>}
                      {branches.map((b) => (
                        <TableCell key={b.id} className="text-right tabular">
                          {productStock(p, stock, b.id)}
                        </TableCell>
                      ))}
                      <TableCell className="text-right font-semibold tabular">{productStock(p, stock)}</TableCell>
                      <TableCell className="pr-4">
                        <Badge
                          variant="outline"
                          className={cn(
                            "border-0 ring-1",
                            st === "ok" && "bg-success/12 text-success ring-success/30",
                            st === "bajo" && "bg-warning/15 text-warning ring-warning/30",
                            st === "agotado" && "bg-destructive/10 text-destructive ring-destructive/30",
                          )}
                        >
                          {st === "ok" ? "Surtido" : st === "bajo" ? "Tallas bajas" : "Agotado"}
                        </Badge>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </Card>
        </TabsContent>

        <TabsContent value="reabasto" className="flex flex-col gap-4">
          <Card className="gap-0 pb-0">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm">Qué comprar y cuánto</CardTitle>
              <CardDescription>Basado en lo vendido en los últimos 30 días. Sugerencia para cubrir 45 días de venta.</CardDescription>
            </CardHeader>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-4">Modelo</TableHead>
                  <TableHead className="text-right">Vendidas 30 días</TableHead>
                  <TableHead className="text-right">Existencia</TableHead>
                  <TableHead className="text-right">Te alcanza para</TableHead>
                  <TableHead className="text-right">Comprar</TableHead>
                  {owner && <TableHead className="pr-4 text-right">Inversión</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {reorder.map((r) => (
                  <TableRow key={r.product.id} className="cursor-pointer" onPointerEnter={() => void loadSheet()} onClick={() => setSelected(r.product.id)}>
                    <TableCell className="pl-4 font-medium">{r.product.name}</TableCell>
                    <TableCell className="text-right tabular">{r.sold30}</TableCell>
                    <TableCell className="text-right tabular">{r.onHand}</TableCell>
                    <TableCell className={cn("text-right tabular", r.coverageDays < 10 ? "text-destructive" : "text-warning")}>
                      {Math.round(r.coverageDays)} días
                    </TableCell>
                    <TableCell className="text-right font-semibold tabular">{r.suggested} pzs</TableCell>
                    {owner && <TableCell className="pr-4 text-right tabular">{mxn(r.suggested * r.product.cost)}</TableCell>}
                  </TableRow>
                ))}
                {reorder.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                      Todo tu inventario cubre más de 3 semanas de venta.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </Card>

          <Card className="gap-0 pb-0">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm">Mercancía detenida</CardTitle>
              <CardDescription>
                Modelos con poca venta en 30 días. {owner && "Es dinero parado: considera promoción, paquete de mayoreo o liquidación."}
              </CardDescription>
            </CardHeader>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-4">Modelo</TableHead>
                  <TableHead className="text-right">Existencia</TableHead>
                  <TableHead className="text-right">Vendidas 30 días</TableHead>
                  {owner && <TableHead className="pr-4 text-right">Capital detenido</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {stale.map((r) => (
                  <TableRow key={r.product.id} className="cursor-pointer" onPointerEnter={() => void loadSheet()} onClick={() => setSelected(r.product.id)}>
                    <TableCell className="pl-4 font-medium">{r.product.name}</TableCell>
                    <TableCell className="text-right tabular">{r.onHand}</TableCell>
                    <TableCell className="text-right tabular">{r.sold30}</TableCell>
                    {owner && <TableCell className="pr-4 text-right font-medium tabular">{mxn(r.capital)}</TableCell>}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
        </TabsContent>

        <TabsContent value="movimientos">
          <Card className="gap-0 py-0">
            <FilterChips
              className="border-b p-4"
              value={moveFilter}
              onChange={(v) => {
                setMoveFilter(v);
                setMoveLimit(MOVE_PAGE);
              }}
              options={(["all", "venta", "entrada", "traspaso", "ajuste", "cancelacion"] as const).map((t) => ({
                value: t,
                label: t === "all" ? "Todos" : MOVE_LABEL[t].label,
              }))}
            />
            <Table className="min-w-[62rem] table-fixed">
              <TableHeader>
                <TableRow>
                  <TableHead className="w-40 pl-4">Fecha</TableHead>
                  <TableHead className="w-28">Tipo</TableHead>
                  <TableHead>Producto</TableHead>
                  <TableHead className="w-36">Variante</TableHead>
                  <TableHead className="w-32">Sucursal</TableHead>
                  <TableHead className="w-24 text-right">Cantidad</TableHead>
                  <TableHead className="w-48 pr-4">Referencia</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody animateKey={moveFilter}>
                {filteredMoves.slice(0, moveLimit).map((m) => {
                  const [, color, size] = m.variantKey.split("|");
                  return (
                    <TableRow key={m.id}>
                      <TableCell className="pl-4 text-muted-foreground">{fDateTime(m.date)}</TableCell>
                      <TableCell>
                        <span className={cn("rounded-md px-2 py-0.5 text-xs font-medium", MOVE_LABEL[m.type].cls)}>{MOVE_LABEL[m.type].label}</span>
                      </TableCell>
                      <TableCell className="max-w-52 truncate">{products.find((p) => p.id === m.productId)?.name}</TableCell>
                      <TableCell className="truncate text-muted-foreground">
                        {color} · {size}
                      </TableCell>
                      <TableCell className="truncate">{branchName(m.branch)}</TableCell>
                      <TableCell className={cn("text-right font-medium tabular", m.qty > 0 && "text-success")}>{m.qty > 0 ? `+${m.qty}` : m.qty}</TableCell>
                      <TableCell className="truncate pr-4 text-xs text-muted-foreground">
                        {m.ref}
                        {m.note && <span className="block truncate">{m.note}</span>}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            {filteredMoves.length > moveLimit && (
              <div className="flex justify-center border-t p-3">
                <Button variant="outline" size="sm" onClick={() => setMoveLimit((l) => l + MOVE_PAGE)}>
                  Cargar más
                </Button>
              </div>
            )}
          </Card>
        </TabsContent>
      </Tabs>

      <Sheet open={!!product} onOpenChange={(o) => !o && setSelected(null)}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-2xl">{product && <ProductSheet key={product.id} product={product} />}</SheetContent>
      </Sheet>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Foto del producto y catálogo (dueño y encargado)                     */
/* ------------------------------------------------------------------ */
function CatalogoDialog() {
  const owner = useIsOwner();
  const wholesale = useWholesaleEnabled();
  const token = useErp((s) => s.business?.catalogToken);
  const [open, setOpen] = useState(false);
  const [infos, setInfos] = useState<CatalogInfo[]>([]);
  const [busy, setBusy] = useState<CatalogKind | "token" | null>(null);
  const [copied, setCopied] = useState<CatalogKind | null>(null);
  const [confirming, setConfirming] = useState(false);
  const kinds: CatalogKind[] = wholesale ? ["menudeo", "mayoreo"] : ["menudeo"];

  useEffect(() => {
    if (!open) return;
    let live = true;
    loadCatalogs()
      .then((rows) => live && setInfos(rows))
      .catch((e) => live && toast.error(errorMessage(e)));
    return () => {
      live = false;
    };
  }, [open]);

  const download = async (kind: CatalogKind) => {
    setBusy(kind);
    try {
      window.location.assign(await catalogPdfUrl(kind)); // la URL firmada trae Content-Disposition: attachment
      setInfos(await loadCatalogs());
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  const copy = async (kind: CatalogKind) => {
    try {
      await navigator.clipboard.writeText(catalogLink(token!, kind));
      setCopied(kind);
      setTimeout(() => setCopied(null), 1800);
    } catch {
      toast.error("No se pudo copiar; selecciona el enlace y cópialo a mano");
    }
  };
  const renew = async () => {
    setBusy("token");
    try {
      await regenerateCatalogToken();
      toast.success("Enlace nuevo generado; el anterior ya no sirve");
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
      setConfirming(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline">
          <BookOpen /> Catálogo
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Catálogo</DialogTitle>
          <DialogDescription>
            Entran los productos activos con foto y piezas en el almacén; de cada uno, solo las tallas y colores que tienen piezas.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          {kinds.map((kind) => {
            const info = infos.find((i) => i.kind === kind);
            return (
              <div key={kind} className="flex flex-col gap-3 rounded-xl border p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-medium">{kind === "menudeo" ? "Menudeo" : "Mayoreo"}</div>
                    <div className="text-xs text-muted-foreground">
                      {info ? `${info.products} ${info.products === 1 ? "producto" : "productos"} · generado ${fDateTime(info.generatedAt)}` : "Aún no se genera; se crea al descargar."}
                    </div>
                  </div>
                  <Button size="sm" disabled={busy !== null} onClick={() => void download(kind)}>
                    {busy === kind ? <Loader2 className="animate-spin" /> : <FileDown />} Descargar PDF
                  </Button>
                </div>
                {token && (
                  <div className="flex items-center gap-2">
                    <Input readOnly value={catalogLink(token, kind)} onFocus={(e) => e.currentTarget.select()} className="h-8 text-xs" aria-label={`Enlace público de ${kind}`} />
                    <Button variant="outline" size="sm" onClick={() => void copy(kind)}>
                      {copied === kind ? <Check /> : <Copy />}
                      {copied === kind ? "Copiado" : "Copiar"}
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
          <p className="text-xs text-muted-foreground">El PDF se actualiza solo cuando cambian precios, fotos o existencias.</p>
        </div>
        {owner && token && (
          <DialogFooter className="items-center sm:justify-between">
            <span className="text-xs text-muted-foreground">Un enlace nuevo invalida el anterior y los QR de los PDF ya impresos.</span>
            {confirming ? (
              <div className="flex gap-2">
                <Button variant="destructive" size="sm" disabled={busy !== null} onClick={() => void renew()}>
                  <RefreshCw className={busy === "token" ? "animate-spin" : undefined} /> Sí, regenerar
                </Button>
                <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => setConfirming(false)}>
                  Cancelar
                </Button>
              </div>
            ) : (
              <Button variant="outline" size="sm" onClick={() => setConfirming(true)}>
                <RefreshCw /> Regenerar link
              </Button>
            )}
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ */
/* Alta de producto                                                     */
/* ------------------------------------------------------------------ */
const nextSku = (taken: string[]) => {
  let n = taken.length + 1;
  while (taken.includes(`SKU-${String(n).padStart(4, "0")}`)) n++;
  return `SKU-${String(n).padStart(4, "0")}`;
};

function NewProductDialog({ onCreated }: { onCreated: (id: string) => void }) {
  const addProduct = useErp((s) => s.addProduct);
  const products = useErp((s) => s.products);
  const catalog = useErp((s) => s.catalog);
  const businessName = useErp((s) => s.business?.name ?? "");
  const [open, setOpen] = useState(false);
  const blank = () => ({
    name: "",
    brand: businessName,
    category: catalog.categories[0] ?? "",
    cost: 0,
    price: 0,
    preset: catalog.sizePresets[0]?.name ?? "",
    colors: "Negro, Blanco",
  });
  const [f, setF] = useState(blank);
  const sizes = catalog.sizePresets.find((p) => p.name === f.preset)?.sizes ?? [];
  const missingSetup = catalog.categories.length === 0 || catalog.sizePresets.length === 0;
  const colorList = [...new Set(f.colors.split(",").map((c) => c.trim()).filter(Boolean))];
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    if (!f.name.trim() || f.price <= 0) return toast.error("Nombre y precio son obligatorios");
    if (!f.category || !sizes.length) return toast.error("Elige categoría y tallas");
    if (colorList.some(hasKeySeparator)) return toast.error("Los colores no pueden llevar el carácter «|»");
    const palette = ["#111111", "#f4f4f2", "#1c2a44", "#5e1a26", "#cbb89a", "#56603a", "#8a8a8a"];
    setSaving(true);
    let p: Product;
    try {
      p = await addProduct({
      sku: nextSku(products.map((x) => x.sku)),
      name: f.name.trim(),
      brand: f.brand.trim(),
      category: f.category,
      cost: f.cost,
      price: f.price,
      sizes,
      colors: colorList.map((name, i) => ({ name, hex: palette[i % palette.length] })),
      minStock: 2,
      active: true,
      });
    } catch (e) {
      return toast.error(errorMessage(e));
    } finally {
      setSaving(false);
    }
    toast.success(`${p.name} dado de alta · registra su primera entrada`);
    setOpen(false);
    setF(blank());
    onCreated(p.id);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button className="h-9">
          <Plus /> Nuevo producto
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Nuevo producto</DialogTitle>
          <DialogDescription>Se crean automáticamente todas sus variantes de color y talla.</DialogDescription>
        </DialogHeader>
        {missingSetup && (
          <p className="rounded-lg border border-warning/30 bg-warning/10 p-3 text-sm text-warning">
            Faltan categorías o juegos de tallas. Defínelos en{" "}
            <Link href="/configuracion" className="font-medium underline underline-offset-2">
              Configuración
            </Link>{" "}
            para poder dar de alta productos.
          </p>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid gap-1.5 sm:col-span-2">
            <Label>Nombre</Label>
            <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Ej. Blusa de lino manga corta" />
          </div>
          <div className="grid gap-1.5">
            <Label>Marca</Label>
            <Input value={f.brand} onChange={(e) => setF({ ...f, brand: e.target.value })} />
          </div>
          <div className="grid gap-1.5">
            <Label>Categoría</Label>
            <Select value={f.category} onValueChange={(v) => setF({ ...f, category: v })}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {catalog.categories.map((c) => (
                  <SelectItem key={c} value={c}>
                    {c}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label>Costo</Label>
            <Input type="number" value={f.cost || ""} onChange={(e) => setF({ ...f, cost: Number(e.target.value) || 0 })} />
          </div>
          <div className="grid gap-1.5">
            <Label>Precio de venta</Label>
            <Input type="number" value={f.price || ""} onChange={(e) => setF({ ...f, price: Number(e.target.value) || 0 })} />
          </div>
          <div className="grid gap-1.5">
            <Label>Tallas</Label>
            <Select value={f.preset} onValueChange={(v) => setF({ ...f, preset: v })}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {catalog.sizePresets.map(({ name }) => (
                  <SelectItem key={name} value={name}>
                    {name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label>Colores (separados por coma)</Label>
            <Input value={f.colors} onChange={(e) => setF({ ...f, colors: e.target.value })} />
          </div>
          {f.price > 0 && f.cost > 0 && (
            <p className="text-xs text-muted-foreground sm:col-span-2">
              Margen de {pct((f.price - f.cost) / f.price)} · {sizes.length * colorList.length} variantes
            </p>
          )}
        </div>
        <DialogFooter>
          <Button disabled={saving || missingSetup} onClick={() => void submit()}>Crear producto</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
