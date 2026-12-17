"use client";

import { ImagePlus, Loader2, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { toast } from "sonner";
import { ruleLabel } from "@/components/restaurante/modifiers";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { pct } from "@/lib/format";
import { menuPhotoInUse, removeMenuPhoto, shrinkPhoto, uploadMenuPhoto } from "@/lib/menu-photo";
import { saveMenuItem, type MenuCategory, type MenuItem, type ModifierGroup } from "@/lib/restaurant";
import { errorMessage, useErp } from "@/lib/store";
import { ModifiersEditor } from "./modifiers-editor";

interface Form {
  name: string;
  description: string;
  categoryId: string;
  // Texto tal como lo escribe el dueño: un número controlado no deja borrar el 0 inicial.
  price: string;
  cost: string;
  // URL guardada ("" = sin foto); la foto nueva vive aparte hasta guardar.
  photo: string;
  available: boolean;
  modifiers: ModifierGroup[];
}

export function validateItem(f: Form): string[] {
  const errors: string[] = [];
  if (!f.name.trim()) errors.push("Escribe el nombre del producto");
  if (!f.categoryId) errors.push("Elige una categoría");
  if (!f.price.trim()) errors.push("Escribe el precio");
  else if (!(Number(f.price) >= 0)) errors.push("El precio debe ser un número de 0 o más");
  if (!(Number(f.cost) >= 0)) errors.push("El costo debe ser un número de 0 o más");
  return errors;
}

/** Editor de producto (D07) con los modificadores (D12) en una segunda vista. `item` vacío = producto nuevo. */
export function ItemEditor({
  item,
  categoryId,
  categories,
  items,
  cost,
  nextSort,
  onClose,
  onSaved,
}: {
  item: MenuItem | null;
  categoryId: string;
  categories: MenuCategory[];
  items: MenuItem[];
  cost: number;
  nextSort: number;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form, setForm] = useState<Form>({
    name: item?.name ?? "",
    description: item?.description ?? "",
    categoryId: item?.categoryId ?? categoryId,
    price: item ? String(item.price) : "",
    cost: cost ? String(cost) : "",
    photo: item?.photo ?? "",
    available: item?.available ?? true,
    modifiers: item?.modifiers ?? [],
  });
  const [view, setView] = useState<"form" | "mods">("form");
  const [saving, setSaving] = useState(false);
  // Foto elegida y ya achicada; se sube al guardar para que cancelar no deje archivos sueltos.
  const [pick, setPick] = useState<Blob | null>(null);
  const [reading, setReading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const businessId = useErp((s) => s.profile?.businessId);
  const preview = useMemo(() => (pick ? URL.createObjectURL(pick) : null), [pick]);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);
  const shown = preview ?? (form.photo || null);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));
  const errors = validateItem(form);
  const price = Number(form.price);
  // Costo vacío = 0, igual que un producto sin fila en menu_item_costs.
  const costValue = Number(form.cost);
  const margin = price > 0 ? (price - costValue) / price : 0;

  const onPhoto = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setReading(true);
    try {
      setPick(await shrinkPhoto(file));
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setReading(false);
    }
  };

  const save = async () => {
    if (errors.length) return toast.error(errors[0]);
    setSaving(true);
    let uploaded: string | null = null;
    let photo: string | null;
    try {
      if (pick) {
        if (!businessId) throw new Error("No hay un negocio activo");
        uploaded = await uploadMenuPhoto(businessId, pick);
      }
      photo = uploaded ?? (form.photo || null);
      await saveMenuItem(
        {
          id: item?.id,
          categoryId: form.categoryId,
          name: form.name.trim(),
          description: form.description.trim(),
          price,
          photo,
          available: form.available,
          sort: item?.sort ?? nextSort,
          modifiers: form.modifiers,
        },
        costValue,
      );
    } catch (e) {
      // saveMenuItem escribe el platillo y luego su costo: si falló lo segundo, el platillo ya apunta a la foto.
      if (uploaded && !(await menuPhotoInUse(uploaded))) await removeMenuPhoto(uploaded);
      toast.error(errorMessage(e));
      setSaving(false);
      return;
    }
    if (item?.photo && item.photo !== photo) void removeMenuPhoto(item.photo);
    toast.success(item ? "Producto guardado" : "Producto agregado");
    onSaved();
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{view === "mods" ? "Modificadores" : item ? "Editar producto" : "Nuevo producto"}</DialogTitle>
          <DialogDescription>{view === "mods" ? "Opciones que el comensal puede elegir en este producto." : "Lo que tus comensales ven al escanear el QR. Los cambios se publican al guardar."}</DialogDescription>
        </DialogHeader>

        {view === "mods" ? (
          <ModifiersEditor
            name={form.name}
            groups={form.modifiers}
            others={items.filter((i) => i.id !== item?.id && i.modifiers.length > 0)}
            onBack={() => setView("form")}
            onDone={(groups) => { set("modifiers", groups); setView("form"); }}
          />
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-1.5 sm:col-span-2"><Label htmlFor="p-nombre">Nombre</Label><Input id="p-nombre" value={form.name} maxLength={80} onChange={(e) => set("name", e.target.value)} /></div>
              <div className="grid gap-1.5 sm:col-span-2"><Label htmlFor="p-desc">Descripción</Label><Textarea id="p-desc" rows={2} maxLength={300} value={form.description} onChange={(e) => set("description", e.target.value)} /></div>
              <div className="grid gap-1.5">
                <Label>Categoría</Label>
                <Select value={form.categoryId} onValueChange={(v) => set("categoryId", v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{categories.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="grid gap-1.5">
                <span className="text-sm font-medium">Foto</span>
                <div className="flex items-center gap-3">
                  <div className="grid size-16 shrink-0 place-items-center overflow-hidden rounded-xl border bg-muted/50">
                    {shown ? (
                      // eslint-disable-next-line @next/next/no-img-element -- foto pública del platillo o vista previa local
                      <img src={shown} alt="Foto del platillo" className="size-full object-cover" />
                    ) : (
                      <ImagePlus className="size-5 text-muted-foreground" />
                    )}
                  </div>
                  <input ref={fileRef} type="file" accept="image/*" aria-label="Foto del platillo" className="hidden" onChange={(e) => void onPhoto(e)} />
                  <div className="flex flex-wrap gap-1">
                    <Button size="sm" variant="outline" disabled={reading || saving} onClick={() => fileRef.current?.click()}>
                      {reading ? <Loader2 className="animate-spin" /> : <ImagePlus />} {shown ? "Cambiar foto" : "Subir foto"}
                    </Button>
                    {shown && (
                      <Button size="sm" variant="ghost" aria-label="Quitar foto" disabled={reading || saving} onClick={() => { setPick(null); set("photo", ""); }}>
                        <Trash2 /> Quitar
                      </Button>
                    )}
                  </div>
                </div>
              </div>
              <div className="grid gap-1.5"><Label htmlFor="p-precio">Precio</Label><Input id="p-precio" inputMode="decimal" placeholder="0.00" value={form.price} onChange={(e) => set("price", e.target.value)} /></div>
              <div className="grid gap-1.5">
                <Label htmlFor="p-costo">Costo (opcional)</Label>
                <Input id="p-costo" inputMode="decimal" placeholder="Opcional" value={form.cost} onChange={(e) => set("cost", e.target.value)} />
                <span className="text-xs text-muted-foreground">{form.cost.trim() ? `Margen ${pct(margin)} · ` : ""}El costo solo lo ve el dueño</span>
              </div>
              <label className="flex items-center gap-2 text-sm sm:col-span-2"><Switch checked={form.available} onCheckedChange={(v) => set("available", v)} /> Disponible hoy</label>
            </div>

            <div className="grid gap-2 rounded-2xl border p-3">
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold">Modificadores</span>
                <Button size="sm" variant="outline" onClick={() => setView("mods")}>{form.modifiers.length ? "Editar grupos" : "Agregar grupos"}</Button>
              </div>
              {form.modifiers.length === 0 && <p className="text-xs text-muted-foreground">Sin grupos: el comensal pide el producto tal cual.</p>}
              {form.modifiers.map((g) => (
                <div key={g.id} className="text-sm">
                  <b>{g.nombre}</b> <span className="text-xs text-muted-foreground">{ruleLabel(g)}</span>
                  <div className="text-xs text-muted-foreground">{g.opciones.map((o) => (o.precio_extra ? `${o.nombre} +$${o.precio_extra}` : o.nombre)).join(" · ")}</div>
                </div>
              ))}
            </div>

            <DialogFooter>
              <Button variant="ghost" onClick={onClose}>Cancelar</Button>
              <Button disabled={saving || reading} onClick={() => void save()}>Guardar</Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
