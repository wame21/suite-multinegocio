"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { mxnCents } from "@/lib/format";
import { fetchCarta, type CartaMenu } from "@/lib/restaurant";
import { BackButton, bigButton, Mark, Screen, Unavailable } from "./frame";
import { MenuHero } from "./hero";
import { MenuList, Thumb } from "./menu-app";
import { MenuTheme } from "./menu-theme";

type Item = CartaMenu["categories"][number]["items"][number];

/** Carta pública del restaurante (`/carta/[token]`): solo para ver el menú; pedir sigue siendo desde el QR de la mesa. */
export function PublicMenu({ token }: { token: string }) {
  const [data, setData] = useState<CartaMenu | null | "error" | undefined>();
  const [attempt, setAttempt] = useState(0);
  const [item, setItem] = useState<Item | null>(null);

  useEffect(() => {
    let live = true;
    fetchCarta(token).then(
      (menu) => live && setData(menu),
      () => live && setData("error"),
    );
    return () => {
      live = false;
    };
  }, [token, attempt]);
  useEffect(() => { window.scrollTo(0, 0); }, [item]);

  if (data === undefined) {
    return (
      <Screen>
        <div className="flex flex-col gap-4 pt-16" aria-busy="true" aria-label="Cargando el menú">
          <Skeleton className="mx-auto size-20 rounded-full" />
          <Skeleton className="mx-auto h-8 w-48" />
          <Skeleton className="h-24 w-full rounded-2xl" />
        </div>
      </Screen>
    );
  }
  if (data === "error") {
    const retry = () => {
      setData(undefined);
      setAttempt((n) => n + 1);
    };
    return (
      <Unavailable
        title="No pudimos cargar el menú"
        text="Revisa tu conexión e inténtalo de nuevo."
        action={<Button type="button" className={bigButton + " max-w-xs justify-center"} onClick={retry}>Reintentar</Button>}
      />
    );
  }
  if (!data) return <Unavailable title="Este menú no está disponible" text="El enlace ya no es válido o el restaurante no está atendiendo por ahora." />;

  return (
    <>
      <MenuTheme palette={data.design?.palette ?? null} />
      {item ? <ItemDetail item={item} onBack={() => setItem(null)} /> : <List data={data} onPick={setItem} />}
    </>
  );
}

function List({ data, onPick }: { data: CartaMenu; onPick: (i: Item) => void }) {
  const { business } = data;
  return (
    <MenuList
      readOnly
      menu={data}
      onPick={onPick}
      intro={<MenuHero name={business.name} logoUrl={business.logoUrl} welcome={business.welcome} cover={data.design?.cover ?? null} />}
      top={
        <>
          <Mark name={business.name} logoUrl={business.logoUrl} />
          <div className="min-w-0 grow">
            <div className="truncate font-semibold">{business.name}</div>
          </div>
        </>
      }
    />
  );
}

function ItemDetail({ item, onBack }: { item: Item; onBack: () => void }) {
  return (
    <Screen
      top={
        <>
          <BackButton label="Volver al menú" onClick={onBack} />
          <div className="min-w-0 grow truncate text-lg font-semibold">{item.name}</div>
        </>
      }
    >
      <Thumb item={item} className="h-56 w-full" />
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold">{item.name}</h1>
          {item.description && <p className="text-sm text-muted-foreground">{item.description}</p>}
        </div>
        <span className="text-xl font-bold text-gold tabular-nums">{mxnCents(item.price)}</span>
      </div>
      {item.modifiers.map((g) => (
        <section key={g.id} className="flex flex-col gap-2">
          <h2 className="font-semibold">{g.nombre}</h2>
          <ul className="flex flex-col divide-y rounded-2xl border">
            {g.opciones.map((o) => (
              <li key={o.id} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                <span className={o.disponible ? undefined : "text-muted-foreground line-through"}>{o.nombre}</span>
                <span className="text-muted-foreground tabular-nums">{!o.disponible ? "Agotado" : o.precio_extra > 0 ? `+${mxnCents(o.precio_extra)}` : ""}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </Screen>
  );
}
