"use client";

import { Minus, Plus, ShoppingBag } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { BackButton, bigButton, ChoiceRow, Mark, Screen, Unavailable } from "@/components/comensal/frame";
import { FilterChips } from "@/components/filter-chips";
import { Turnstile, TURNSTILE_SITE_KEY } from "@/components/turnstile";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { onlyDigits } from "@/lib/clabe";
import { mxnCents } from "@/lib/format";
import { estimate, fetchPublicCatalog, submitCatalogRequest, type CatalogItem, type CatalogKind, type PublicCatalog } from "@/lib/solicitudes";

const MAX_QTY = 999;
const MAX_LINES = 50;
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

interface CartLine { variantKey: string; item: CatalogItem; color: string; size: string; qty: number }
type View = { v: "lista" } | { v: "producto"; item: CatalogItem } | { v: "carrito" };

/** Catálogo público de un negocio (`/c/[token]`): sin sesión; el carrito vive solo en este navegador hasta enviar la solicitud. */
export function CatalogApp({ token, kind }: { token: string; kind: CatalogKind }) {
  const [data, setData] = useState<PublicCatalog | null | "error" | undefined>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    fetchPublicCatalog(token, kind).then(
      (c) => live && setData(c),
      () => live && setData("error"),
    );
    return () => {
      live = false;
    };
  }, [token, kind, attempt]);

  const retry = () => {
    setData(undefined);
    setAttempt((n) => n + 1);
  };
  const retryButton = <Button type="button" className={bigButton + " max-w-xs justify-center"} onClick={retry}>Reintentar</Button>;

  if (data === null) {
    return <Unavailable title="Este catálogo no está disponible" text="El enlace ya no es válido o el negocio no tiene este catálogo activo. Pide a la tienda su enlace actualizado." />;
  }
  if (data === "error") return <Unavailable title="No pudimos cargar el catálogo" text="Revisa tu conexión e inténtalo de nuevo." action={retryButton} />;
  if (!data) {
    return (
      <Screen>
        <div className="flex flex-col gap-4 pt-16" aria-busy="true" aria-label="Cargando el catálogo">
          <Skeleton className="mx-auto size-20 rounded-full" />
          <Skeleton className="mx-auto h-8 w-48" />
          <Skeleton className="h-48 w-full rounded-2xl" />
        </div>
      </Screen>
    );
  }
  return <Flow token={token} catalog={data} />;
}

function Flow({ token, catalog }: { token: string; catalog: PublicCatalog }) {
  const router = useRouter();
  const [view, setView] = useState<View>({ v: "lista" });
  const [cart, setCart] = useState<CartLine[]>([]);
  const wholesale = catalog.kind === "mayoreo";
  const est = useMemo(() => estimate(cart, catalog.tiers), [cart, catalog.tiers]);
  const accent = catalog.business.accentColor && HEX.test(catalog.business.accentColor) ? catalog.business.accentColor : undefined;

  useEffect(() => {
    window.scrollTo(0, 0); // sin `return`: en navegadores nuevos scrollTo devuelve una promesa y React la tomaría por limpieza
  }, [view.v]);

  const canAdd = (key: string) => cart.length < MAX_LINES || cart.some((l) => l.variantKey === key);
  const add = (line: CartLine) =>
    setCart((c) =>
      c.some((l) => l.variantKey === line.variantKey)
        ? c.map((l) => (l.variantKey === line.variantKey ? { ...l, qty: Math.min(MAX_QTY, l.qty + line.qty) } : l))
        : c.length < MAX_LINES ? [...c, line] : c,
    );
  const setQty = (key: string, qty: number) =>
    setCart((c) => (qty <= 0 ? c.filter((l) => l.variantKey !== key) : c.map((l) => (l.variantKey === key ? { ...l, qty: Math.min(MAX_QTY, qty) } : l))));

  const title = (label: string, sub: string, back: () => void, backLabel: string) => (
    <>
      <BackButton label={backLabel} onClick={back} />
      <div className="min-w-0 grow">
        <div className="truncate text-lg font-semibold">{label}</div>
        <div className="truncate text-xs text-muted-foreground">{sub}</div>
      </div>
    </>
  );

  if (view.v === "producto") {
    return (
      <Product
        key={view.item.id}
        item={view.item}
        tiers={catalog.tiers}
        canAdd={canAdd}
        title={title(view.item.name, view.item.sku, () => setView({ v: "lista" }), "Volver al catálogo")}
        onAdd={(line) => {
          add(line);
          setView({ v: "lista" });
        }}
      />
    );
  }

  if (view.v === "carrito") {
    return (
      <Request
        token={token}
        catalog={catalog}
        cart={cart}
        est={est}
        onQty={setQty}
        onBack={() => setView({ v: "lista" })}
        onSent={(tracking) => {
          setCart([]);
          router.push(`/c/${token}/solicitud/${tracking}`);
        }}
        title={title("Tu solicitud", `${est.pieces} piezas`, () => setView({ v: "lista" }), "Seguir viendo el catálogo")}
      />
    );
  }

  return (
    <List
      catalog={catalog}
      accent={accent}
      top={
        <>
          <Mark name={catalog.business.name} logoUrl={catalog.business.logoUrl} />
          <div className="min-w-0 grow">
            <div className="truncate font-semibold">{catalog.business.name}</div>
            <div className="truncate text-xs text-muted-foreground">{wholesale ? "Catálogo de mayoreo" : "Catálogo"}</div>
          </div>
        </>
      }
      onPick={(item) => setView({ v: "producto", item })}
      foot={cart.length > 0 && (
        <Button type="button" onClick={() => setView({ v: "carrito" })} className={bigButton}>
          <span className="flex items-center gap-2"><Badge variant="secondary" className="h-6 min-w-6 px-1.5">{est.pieces}</Badge>Ver mi solicitud</span>
          <span className="tabular-nums">{mxnCents(est.subtotal)}</span>
        </Button>
      )}
    />
  );
}

function Thumb({ item, className }: { item: CatalogItem; className: string }) {
  return item.imageUrl ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={item.imageUrl} alt={item.name} loading="lazy" className={`${className} rounded-xl bg-muted object-cover`} />
  ) : (
    <span aria-hidden className={`${className} grid place-items-center rounded-xl bg-muted font-display text-2xl font-semibold text-muted-foreground`}>{item.name.charAt(0).toUpperCase()}</span>
  );
}

/** Precio de lista y, en mayoreo, el precio de cada nivel con sus piezas mínimas. */
function Prices({ item, tiers }: { item: CatalogItem; tiers: PublicCatalog["tiers"] }) {
  const prices = item.prices;
  const levels = prices && tiers ? tiers.filter((t) => t.minPieces > 1 && prices[t.id] != null).sort((a, b) => a.minPieces - b.minPieces) : [];
  return (
    <span className="block">
      <span className="block text-sm font-semibold text-gold tabular-nums">{mxnCents(item.price)}</span>
      {levels.map((t) => (
        <span key={t.id} className="block text-xs text-muted-foreground tabular-nums">{t.minPieces}+ pzs · {mxnCents(prices![t.id])}</span>
      ))}
    </span>
  );
}

function List({ catalog, accent, top, foot, onPick }: { catalog: PublicCatalog; accent?: string; top: ReactNode; foot: ReactNode; onPick: (item: CatalogItem) => void }) {
  const categories = useMemo(() => [...new Set(catalog.items.map((i) => i.category))], [catalog.items]);
  const [cat, setCat] = useState<string | null>(null);
  const items = cat ? catalog.items.filter((i) => i.category === cat) : catalog.items;

  return (
    <Screen top={top} foot={foot}>
      {accent && <div aria-hidden className="-mx-4 -mt-4 h-1" style={{ backgroundColor: accent }} />}
      {catalog.kind === "mayoreo" && catalog.tiers && (
        <Card className="gap-1 p-4 text-sm">
          <div className="font-semibold">Precios por volumen</div>
          <p className="text-xs text-muted-foreground">
            {[...catalog.tiers].sort((a, b) => a.minPieces - b.minPieces).map((t) => `${t.minPieces}+ pzs: ${t.name}`).join(" · ")}. Mezcla modelos, colores y tallas.
          </p>
        </Card>
      )}
      {categories.length > 1 && (
        <div role="group" aria-label="Categorías">
          {/* "" = Todo; una categoría vacía ya equivalía a «Todo» en el filtro de abajo. */}
          <FilterChips
            className="gap-2 [&>button]:h-11 [&>button]:px-4 [&>button]:text-sm"
            value={cat ?? ""}
            onChange={(c) => setCat(c || null)}
            options={[{ value: "", label: "Todo" }, ...categories.filter(Boolean).map((c) => ({ value: c, label: c }))]}
          />
        </div>
      )}
      {items.length === 0 ? (
        <p className="py-10 text-center text-sm text-muted-foreground">Por ahora no hay prendas disponibles en este catálogo.</p>
      ) : (
        <ul className="grid grid-cols-2 gap-3">
          {items.map((i) => (
            <li key={i.id}>
              <button type="button" onClick={() => onPick(i)} className="flex h-full w-full flex-col gap-2 rounded-2xl border bg-card p-2 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
                <Thumb item={i} className="aspect-[3/4] w-full" />
                <span className="block px-1 pb-1">
                  <span className="line-clamp-2 block text-sm font-semibold">{i.name}</span>
                  <span className="block text-xs text-muted-foreground">{i.sku}</span>
                  <Prices item={i} tiers={catalog.tiers} />
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Screen>
  );
}

function Stepper({ qty, label, onChange }: { qty: number; label: string; onChange: (q: number) => void }) {
  return (
    <div className="flex items-center gap-1">
      <Button type="button" variant="outline" aria-label={`Quitar una pieza de ${label}`} className="size-11 p-0" onClick={() => onChange(qty - 1)}><Minus /></Button>
      <span className="w-10 text-center font-semibold tabular-nums" aria-live="polite">{qty}</span>
      <Button type="button" variant="outline" aria-label={`Agregar una pieza de ${label}`} disabled={qty >= MAX_QTY} className="size-11 p-0" onClick={() => onChange(qty + 1)}><Plus /></Button>
    </div>
  );
}

function Product({ item, tiers, canAdd, title, onAdd }: { item: CatalogItem; tiers: PublicCatalog["tiers"]; canAdd: (key: string) => boolean; title: ReactNode; onAdd: (line: CartLine) => void }) {
  const colors = useMemo(() => [...new Map(item.variants.map((v) => [v.color, v.hex])).entries()], [item.variants]);
  const [color, setColor] = useState(colors[0]?.[0] ?? "");
  const [size, setSize] = useState("");
  const [qty, setQty] = useState(1);
  const variant = item.variants.find((v) => v.color === color && v.size === size);
  const fits = variant ? canAdd(variant.variantKey) : true;

  return (
    <Screen
      top={title}
      foot={
        <>
          {!fits && <p role="alert" className="text-xs text-destructive">La solicitud admite hasta {MAX_LINES} renglones distintos.</p>}
          <Button type="button" disabled={!variant || !fits} className={bigButton + " justify-center"} onClick={() => variant && onAdd({ variantKey: variant.variantKey, item, color, size, qty })}>
            {variant ? `Agregar ${qty} a mi solicitud` : "Elige color y talla"}
          </Button>
        </>
      }
    >
      <Thumb item={item} className="aspect-[3/4] w-full" />
      <div>
        <h1 className="font-display text-2xl font-bold">{item.name}</h1>
        <div className="text-xs text-muted-foreground">{[item.sku, item.brand].filter(Boolean).join(" · ")}</div>
        <div className="mt-2"><Prices item={item} tiers={tiers} /></div>
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 font-semibold">Color</legend>
        <div className="flex flex-wrap gap-2">
          {colors.map(([c, hex]) => (
            <Button key={c} type="button" aria-pressed={c === color} variant={c === color ? "default" : "outline"} className="h-11 gap-2 rounded-full px-4" onClick={() => { setColor(c); setSize(""); }}>
              {hex && HEX.test(hex) && <span aria-hidden className="size-4 rounded-full border" style={{ backgroundColor: hex }} />}
              {c}
            </Button>
          ))}
        </div>
      </fieldset>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 font-semibold">Talla</legend>
        <div className="flex flex-wrap gap-2">
          {item.variants.filter((v) => v.color === color).map((v) => (
            <Button key={v.variantKey} type="button" aria-pressed={v.size === size} variant={v.size === size ? "default" : "outline"} className="h-11 min-w-11 rounded-full px-4" onClick={() => setSize(v.size)}>
              {v.size}
            </Button>
          ))}
        </div>
      </fieldset>
      <div className="flex items-center justify-between">
        <span className="font-semibold">Cantidad</span>
        <Stepper qty={qty} label={item.name} onChange={(q) => setQty(Math.min(MAX_QTY, Math.max(1, q)))} />
      </div>
    </Screen>
  );
}

function Request({
  token, catalog, cart, est, onQty, onBack, onSent, title,
}: {
  token: string;
  catalog: PublicCatalog;
  cart: CartLine[];
  est: ReturnType<typeof estimate>;
  onQty: (key: string, qty: number) => void;
  onBack: () => void;
  onSent: (tracking: string) => void;
  title: ReactNode;
}) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [city, setCity] = useState("");
  const [note, setNote] = useState("");
  const [consent, setConsent] = useState(false);
  const [captcha, setCaptcha] = useState<string | null>(null);
  const [run, setRun] = useState(0);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const onToken = useCallback((t: string | null) => setCaptcha(t), []);
  const digits = onlyDigits(phone);
  const ready = cart.length > 0 && name.trim() !== "" && digits.length === 10 && consent && Boolean(captcha) && !sending;

  async function send() {
    if (!ready || !captcha) return;
    setSending(true);
    setError(null);
    try {
      const placed = await submitCatalogRequest({
        captcha, token, kind: catalog.kind, name: name.trim(), phone: digits, city: city.trim(), note: note.trim(),
        items: cart.map((l) => ({ variantKey: l.variantKey, qty: l.qty })),
      });
      onSent(placed.trackingToken);
    } catch (e) {
      setError((e as Error).message);
      setSending(false);
      setCaptcha(null); // el token de Turnstile es de un solo uso
      setRun((n) => n + 1);
    }
  }

  if (cart.length === 0) {
    return (
      <Screen top={title}>
        <div className="flex flex-1 flex-col items-center justify-center gap-4 text-center">
          <ShoppingBag className="size-10 text-muted-foreground" aria-hidden />
          <p className="text-sm text-muted-foreground">Tu solicitud está vacía.</p>
          <Button type="button" variant="outline" className="h-11" onClick={onBack}>Ver el catálogo</Button>
        </div>
      </Screen>
    );
  }

  return (
    <Screen
      top={title}
      foot={
        <>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <Button type="submit" form="solicitud" disabled={!ready} className={bigButton}>
            <span>{sending ? "Enviando…" : "Enviar solicitud"}</span>
            <span className="tabular-nums">{mxnCents(est.subtotal)}</span>
          </Button>
        </>
      }
    >
      <Card className="gap-4 p-4">
        {cart.map((l) => (
          <div key={l.variantKey} className="flex items-start gap-3">
            <div className="min-w-0 grow">
              <div className="font-semibold">{l.item.name}</div>
              <div className="text-xs text-muted-foreground">{l.color} · talla {l.size}</div>
              <div className="mt-1 text-sm font-semibold tabular-nums">{mxnCents(l.qty * est.unitPrice(l.item))}</div>
            </div>
            <Stepper qty={l.qty} label={l.item.name} onChange={(q) => onQty(l.variantKey, q)} />
          </div>
        ))}
        <div className="flex items-center justify-between border-t pt-3">
          <span className="text-sm text-muted-foreground">{est.pieces} piezas{est.tier ? ` · ${est.tier.name}` : ""}</span>
          <span className="text-xl font-bold tabular-nums">{mxnCents(est.subtotal)}</span>
        </div>
      </Card>
      <p className="rounded-2xl bg-muted px-4 py-3 text-sm text-muted-foreground">
        Este total es un estimado. La tienda revisa la disponibilidad de cada prenda y te confirma el precio final por WhatsApp.
      </p>

      <form id="solicitud" onSubmit={(e) => { e.preventDefault(); void send(); }} className="flex flex-col gap-3">
        <div className="flex flex-col gap-2">
          <Label htmlFor="cat-nombre">Tu nombre</Label>
          <Input id="cat-nombre" className="h-12 text-base" value={name} maxLength={60} autoComplete="name" required onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="cat-whatsapp">Tu WhatsApp (10 dígitos)</Label>
          <Input id="cat-whatsapp" className="h-12 text-base" value={phone} inputMode="tel" autoComplete="tel-national" maxLength={16} required aria-invalid={phone !== "" && digits.length !== 10} onChange={(e) => setPhone(e.target.value)} />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="cat-ciudad">Ciudad</Label>
          <Input id="cat-ciudad" className="h-12 text-base" value={city} maxLength={60} autoComplete="address-level2" onChange={(e) => setCity(e.target.value)} />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="cat-nota">Nota (opcional)</Label>
          <Textarea id="cat-nota" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
        </div>
        <ChoiceRow type="checkbox" name="consentimiento" checked={consent} onChange={() => setConsent((c) => !c)} title="Acepto que me contacten por WhatsApp para esta solicitud" />
        <Turnstile run={run} onToken={onToken} />
        {!TURNSTILE_SITE_KEY && <p className="text-xs text-muted-foreground">La verificación anti-robots no está configurada; por ahora no se puede enviar.</p>}
      </form>
    </Screen>
  );
}
