import { cn } from "@/lib/utils";
import { Mark } from "./frame";

/** Portada, logo, nombre y bienvenida del restaurante; la portada es opcional y se pinta sin `lazy` porque es lo primero que se ve. */
export function MenuHero({ name, logoUrl, welcome, cover }: { name: string; logoUrl: string | null; welcome: string | null; cover: string | null }) {
  return (
    <div className="flex flex-col items-center gap-3 text-center">
      {cover && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={cover} alt="" className="aspect-video w-full rounded-2xl object-cover" />
      )}
      {/* Con portada, el logo se monta sobre su borde inferior. */}
      <Mark name={name} logoUrl={logoUrl} className={cn("size-20 text-2xl", cover && "-mt-14 ring-4 ring-background")} />
      <h1 className="font-display text-3xl font-bold">{name}</h1>
      {welcome && <p className="text-sm text-muted-foreground">{welcome}</p>}
    </div>
  );
}
