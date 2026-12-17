"use client";

import { Mark } from "@/components/comensal/frame";
import { MenuHero } from "@/components/comensal/hero";
import { MenuList } from "@/components/comensal/menu-app";
import { paletteVars } from "@/lib/menu-palette";
import type { CartaMenu } from "@/lib/restaurant";
import { cn } from "@/lib/utils";
import type { Draft } from "./draft";

/** El menú del comensal en un marco de celular, con el borrador sin guardar. Las variables van en el marco, no en `document`, para no pintar el panel. */
export function MenuPreview({ business, draft, categories }: { business: { name: string; logoUrl: string | null }; draft: Draft; categories: CartaMenu["categories"] }) {
  return (
    <div
      data-testid="vista-previa"
      // Sin paleta el comensal ve el tema oscuro de la app: `dark` redefine los tokens en el marco, sea cual sea el modo de la dueña.
      className={cn("h-[min(720px,calc(100dvh-2rem))] w-[390px] max-w-full overflow-y-auto rounded-[2rem] border-4 bg-background text-foreground", !draft.palette && "dark")}
      style={draft.palette ? paletteVars(draft.palette) : undefined}
    >
      <MenuList
        readOnly
        menu={{ categories }}
        onPick={() => {}}
        intro={<MenuHero name={business.name} logoUrl={business.logoUrl} welcome={draft.welcome.trim() || null} cover={draft.cover} />}
        top={
          <>
            <Mark name={business.name} logoUrl={business.logoUrl} />
            <div className="min-w-0 grow truncate font-semibold">{business.name}</div>
          </>
        }
      />
    </div>
  );
}
