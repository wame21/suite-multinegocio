import { Skeleton } from "@/components/ui/skeleton";

/** Forma genérica de una pantalla (encabezado, fila de KPI y una tarjeta grande) mientras llegan sus datos. */
export function ScreenSkeleton() {
  return (
    <div role="status" aria-busy="true" className="flex flex-col gap-6">
      <span className="sr-only">Cargando…</span>
      <div className="flex flex-col gap-2">
        <Skeleton className="h-8 w-56 max-w-full" />
        <Skeleton className="h-4 w-80 max-w-full" />
      </div>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-28 rounded-[22px]" />
        ))}
      </div>
      <Skeleton className="h-80 rounded-[22px]" />
    </div>
  );
}

/** Menú lateral mientras se sabe el giro y el rol (aún no hay qué enlazar). */
export function SidebarSkeleton() {
  return (
    <div className="flex h-full flex-col gap-8 px-5 py-6" aria-hidden>
      <Skeleton className="h-9 w-40 bg-sidebar-accent" />
      <div className="flex flex-col gap-3">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <Skeleton key={i} className="h-9 bg-sidebar-accent" />
        ))}
      </div>
    </div>
  );
}
