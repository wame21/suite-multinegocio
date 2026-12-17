"use client";

import { Check, Copy, ExternalLink, Eye, ImagePlus, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { toast } from "sonner";
import { patchProfile, patchRestaurant, readProfile } from "@/app/configuracion/_components/resto-data";
import { SaveBar } from "@/app/configuracion/_components/fields";
import { PageHeader } from "@/components/erp";
import { cartaUrl } from "@/components/restaurante/qr";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { regenerateCatalogToken } from "@/lib/catalogo";
import { suggestPalette, type Palette } from "@/lib/menu-palette";
import { removeMenuPhoto, shrinkPhoto, uploadMenuPhoto } from "@/lib/menu-photo";
import { getRestaurantSettings, listMenu, setMenuOrder, type MenuCategory, type MenuItem } from "@/lib/restaurant";
import { errorMessage, useErp } from "@/lib/store";
import { supabase } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import { DESCRIPTION_MAX, HEX, previewMenu, validateDraft, type Draft } from "./_components/draft";
import { MenuPreview } from "./_components/menu-preview";
import { OrderEditor } from "./_components/order-editor";

const BUCKET = "logos";
const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
const pathOf = (url: string | null) => url?.split(`/${BUCKET}/`)[1]?.split("?")[0];
const COLORS: { key: keyof Palette; label: string }[] = [
  { key: "background", label: "Color de fondo" },
  { key: "card", label: "Color de tarjetas" },
  { key: "text", label: "Color de texto" },
  { key: "accent", label: "Color de acento" },
];

export default function DisenoPage() {
  const [accent, setAccent] = useState<string | null>(null);
  const [saved, setSaved] = useState<Draft | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [menu, setMenu] = useState<{ categories: MenuCategory[]; items: MenuItem[] } | null>(null);
  const [logo, setLogo] = useState<string | null>(null);
  const [showPreview, setShowPreview] = useState(false);
  const businessId = useErp((s) => s.profile?.businessId);
  const name = useErp((s) => s.business?.name) ?? "Mi restaurante";
  // Portada elegida y ya achicada; se sube al guardar para que cancelar no deje archivos sueltos.
  const [pick, setPick] = useState<Blob | null>(null);
  const [reading, setReading] = useState(false);
  const [ordering, setOrdering] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const coverRef = useRef<HTMLInputElement>(null);
  const pickUrl = useMemo(() => (pick ? URL.createObjectURL(pick) : null), [pick]);
  useEffect(() => () => { if (pickUrl) URL.revokeObjectURL(pickUrl); }, [pickUrl]);

  useEffect(() => {
    Promise.all([getRestaurantSettings(), readProfile(), listMenu()])
      .then(([r, p, m]) => {
        // Una paleta a medias (llave o hex que falta) se descarta: paletteVars truena con ella.
        const pal = r.design?.palette;
        const s = { welcome: r.welcome ?? "", cover: r.design?.cover ?? null, palette: pal && COLORS.every(({ key }) => HEX.test(String(pal[key]))) ? pal : null };
        setAccent((p.accentColor as string | null) ?? null);
        setSaved(s);
        setDraft(s);
        setMenu(m);
        setLogo((p.logoUrl as string | null) ?? null);
      })
      .catch((e) => setLoadError(errorMessage(e)));
  }, [attempt]);

  if (!saved || !draft || !menu) {
    return (
      <>
        <PageHeader title="Diseño del menú" />
        {loadError ? (
          <div className="grid justify-items-center gap-3 py-10 text-center text-sm">
            <p role="alert" className="text-destructive">{loadError}</p>
            <Button variant="outline" onClick={() => { setLoadError(null); setAttempt((n) => n + 1); }}><RefreshCw /> Reintentar</Button>
          </div>
        ) : (
          <p className="py-10 text-center text-sm text-muted-foreground">Cargando…</p>
        )}
      </>
    );
  }

  const errors = validateDraft(draft);
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved) || pick !== null;
  const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });
  const shownCover = pickUrl ?? draft.cover;

  const onCover = async (e: ChangeEvent<HTMLInputElement>) => {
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
    setSaving(true);
    let uploaded: string | null = null;
    try {
      if (pick) {
        if (!businessId) throw new Error("No hay un negocio activo");
        uploaded = await uploadMenuPhoto(businessId, pick);
      }
      const next = { ...draft, welcome: draft.welcome.trim(), cover: uploaded ?? draft.cover };
      await patchRestaurant({ welcome: next.welcome, design: { cover: next.cover, palette: next.palette } });
      if (saved.cover && saved.cover !== next.cover) void removeMenuPhoto(saved.cover);
      setSaved(next);
      setDraft(next);
      setPick(null);
      toast.success("Diseño del menú guardado");
    } catch (e) {
      // Ya se subió pero no se guardó: nada apunta a ese archivo todavía.
      if (uploaded) await removeMenuPhoto(uploaded);
      toast.error(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  // El orden se publica en cada movimiento; si falla, se recarga lo que quedó en la base.
  const reorder = async (kind: "categorias" | "platillos", ids: string[]) => {
    const sort = (id: string) => ids.indexOf(id) + 1;
    setMenu({
      categories: kind === "categorias" ? menu.categories.map((c) => ({ ...c, sort: sort(c.id) })) : menu.categories,
      items: kind === "platillos" ? menu.items.map((i) => (ids.includes(i.id) ? { ...i, sort: sort(i.id) } : i)) : menu.items,
    });
    setOrdering(true);
    try {
      await setMenuOrder(kind, ids);
    } catch (e) {
      toast.error(errorMessage(e));
      await listMenu().then(setMenu).catch(() => {});
    } finally {
      setOrdering(false);
    }
  };

  const palette = draft.palette;
  const setColor = (key: keyof Palette, value: string) => draft.palette && set({ palette: { ...draft.palette, [key]: value.toLowerCase() } });

  return (
    <>
      <PageHeader title="Diseño del menú" description="Logo, portada y colores de lo que ve el comensal. Los cambios se publican al guardar; el orden, en cada movimiento." />
      <div className="grid gap-4 lg:grid-cols-[1fr_26rem]">
        <div className="grid content-start gap-2 lg:order-last lg:sticky lg:top-4 lg:self-start">
          <Button variant="outline" className="lg:hidden" aria-expanded={showPreview} onClick={() => setShowPreview(!showPreview)}><Eye /> {showPreview ? "Ocultar vista previa" : "Ver vista previa"}</Button>
          <div className={cn("justify-self-center", !showPreview && "max-lg:hidden")}>
            <MenuPreview business={{ name, logoUrl: logo }} draft={{ ...draft, cover: shownCover }} categories={previewMenu(menu.categories, menu.items)} />
          </div>
        </div>
        <div className="grid content-start gap-4">
          <LogoCard logo={logo} onChange={setLogo} />

          <Card>
            <CardHeader><CardTitle>Portada</CardTitle><CardDescription>Imagen y descripción al abrir el menú.</CardDescription></CardHeader>
            <CardContent className="grid gap-4">
              <div className="flex flex-wrap items-center gap-3">
                <div className="grid h-16 w-28 shrink-0 place-items-center overflow-hidden rounded-xl border bg-muted/50">
                  {shownCover ? (
                    // eslint-disable-next-line @next/next/no-img-element -- portada pública o vista previa local
                    <img src={shownCover} alt="Portada del menú" className="size-full object-cover" />
                  ) : (
                    <ImagePlus className="size-5 text-muted-foreground" />
                  )}
                </div>
                <input ref={coverRef} type="file" accept="image/*" aria-label="Imagen de portada" className="hidden" onChange={(e) => void onCover(e)} />
                <div className="flex flex-wrap gap-1">
                  <Button size="sm" variant="outline" disabled={reading || saving} onClick={() => coverRef.current?.click()}>
                    {reading ? <Loader2 className="animate-spin" /> : <ImagePlus />} {shownCover ? "Cambiar" : "Subir"}
                  </Button>
                  {shownCover && <Button size="sm" variant="ghost" disabled={reading || saving} onClick={() => { setPick(null); set({ cover: null }); }}><Trash2 /> Quitar</Button>}
                </div>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="d-desc">Descripción</Label>
                <Textarea id="d-desc" rows={3} value={draft.welcome} onChange={(e) => set({ welcome: e.target.value })} placeholder="Bienvenido a nuestra mesa. Pide desde tu celular y te lo llevamos." />
                <span className="text-xs text-muted-foreground">{draft.welcome.length}/{DESCRIPTION_MAX}</span>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle>Colores</CardTitle><CardDescription>{draft.palette ? "Elige cuatro colores para tu menú." : "El menú usa el tema de la app."}</CardDescription></CardHeader>
            <CardContent className="grid gap-3">
              {palette ? (
                <>
                  {COLORS.map(({ key, label }) => (
                    <div key={key} className="flex items-center gap-3">
                      <input type="color" aria-label={label} className="size-9 shrink-0 cursor-pointer rounded-lg border bg-transparent p-0.5" value={HEX.test(palette[key]) ? palette[key] : "#000000"} onChange={(e) => setColor(key, e.target.value)} />
                      <span className="grow text-sm">{label.replace("Color de ", "").replace(/^./, (c) => c.toUpperCase())}</span>
                      <Input aria-label={`${label} (hex)`} className="w-28 font-mono" maxLength={7} value={palette[key]} onChange={(e) => setColor(key, e.target.value)} />
                    </div>
                  ))}
                  <Button variant="ghost" size="sm" className="justify-self-start" onClick={() => set({ palette: null })}>Usar el tema de la app</Button>
                </>
              ) : (
                <Button variant="outline" className="justify-self-start" onClick={() => set({ palette: suggestPalette(accent) })}>Personalizar colores</Button>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle>Orden</CardTitle><CardDescription>Categorías y platillos, como los ve el comensal.</CardDescription></CardHeader>
            <CardContent><OrderEditor categories={menu.categories} items={menu.items} busy={ordering} onChange={(k, ids) => void reorder(k, ids)} /></CardContent>
          </Card>

          <LinkCard />

          <SaveBar errors={errors} dirty={dirty} saving={saving} onSave={() => void save()} />
        </div>

      </div>
    </>
  );
}

// El logo se guarda en el momento, igual que antes en Configuración.
function LogoCard({ logo, onChange }: { logo: string | null; onChange: (url: string | null) => void }) {
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const removeFile = async (url: string | null) => {
    const path = pathOf(url);
    if (path) await supabase().storage.from(BUCKET).remove([path]).catch(() => {});
  };

  const onLogo = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const ext = EXT[file.type];
    if (!ext) return toast.error("El logo debe ser PNG, JPG o WebP");
    if (file.size > 2 * 1024 * 1024) return toast.error("El logo no puede pesar más de 2 MB");
    setBusy(true);
    try {
      const path = `${useErp.getState().profile?.businessId}/logo-${Date.now()}.${ext}`;
      const up = await supabase().storage.from(BUCKET).upload(path, file, { contentType: file.type, upsert: false });
      if (up.error) throw new Error(up.error.message);
      const url = supabase().storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
      try {
        await patchProfile({ logoUrl: url });
      } catch (err) {
        await removeFile(url);
        throw err;
      }
      await removeFile(logo);
      onChange(url);
      toast.success("Logo actualizado");
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const onRemove = async () => {
    setBusy(true);
    try {
      await patchProfile({ logoUrl: null });
      await removeFile(logo);
      onChange(null);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader><CardTitle>Marca</CardTitle><CardDescription>Tu logo; se guarda al subirlo.</CardDescription></CardHeader>
      <CardContent className="flex flex-wrap items-center gap-4">
        <div className="grid size-20 place-items-center overflow-hidden rounded-2xl border bg-muted/50">
          {logo ? (
            // eslint-disable-next-line @next/next/no-img-element -- logo público del negocio
            <img src={logo} alt="Logo del negocio" className="size-full object-contain" />
          ) : (
            <ImagePlus className="size-6 text-muted-foreground" />
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => void onLogo(e)} />
          <Button variant="outline" disabled={busy} onClick={() => fileRef.current?.click()}>
            {busy ? <Loader2 className="animate-spin" /> : <ImagePlus />} {logo ? "Cambiar logo" : "Subir logo"}
          </Button>
          {logo && <Button variant="ghost" disabled={busy} onClick={() => void onRemove()}><Trash2 /> Quitar</Button>}
        </div>
      </CardContent>
    </Card>
  );
}

// Los restaurantes usan catalog_token como enlace de su carta pública (/carta/<token>).
function LinkCard() {
  const token = useErp((s) => s.business?.catalogToken);
  const [copied, setCopied] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [renewing, setRenewing] = useState(false);
  if (!token) return null;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(cartaUrl(token));
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error("No se pudo copiar; selecciona el enlace y cópialo a mano");
    }
  };

  const renew = async () => {
    setRenewing(true);
    try {
      await regenerateCatalogToken();
      toast.success("Enlace nuevo generado; el anterior ya no sirve");
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setRenewing(false);
      setConfirming(false);
    }
  };

  return (
    <Card>
      <CardHeader><CardTitle>Enlace del menú</CardTitle><CardDescription>Para compartir en redes o en un QR en la entrada. Solo muestra el menú: para pedir se usa el QR de cada mesa.</CardDescription></CardHeader>
      <CardContent className="grid gap-2">
        <div className="flex flex-wrap gap-2">
          <Input readOnly aria-label="Enlace del menú" value={cartaUrl(token)} className="min-w-0 flex-1 basis-64" onFocus={(e) => e.target.select()} />
          <Button variant="outline" onClick={() => void copy()}>{copied ? <Check /> : <Copy />} {copied ? "Copiado" : "Copiar enlace"}</Button>
          <Button variant="outline" asChild><a href={cartaUrl(token)} target="_blank" rel="noopener"><ExternalLink /> Ver mi menú</a></Button>
        </div>
        {confirming ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-muted-foreground">El enlace anterior dejará de funcionar.</span>
            <Button variant="destructive" size="sm" disabled={renewing} onClick={() => void renew()}>
              <RefreshCw className={renewing ? "animate-spin" : undefined} /> Sí, cambiar enlace
            </Button>
            <Button variant="ghost" size="sm" disabled={renewing} onClick={() => setConfirming(false)}>Cancelar</Button>
          </div>
        ) : (
          <Button variant="ghost" size="sm" className="justify-self-start" onClick={() => setConfirming(true)}><RefreshCw /> Cambiar enlace</Button>
        )}
      </CardContent>
    </Card>
  );
}
