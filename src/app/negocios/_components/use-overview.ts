"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import type { Overview } from "@/lib/owner";
import { supabase } from "@/lib/supabase/client";

/**
 * `owner_overview()` del rango [from, to). `data` es `null` solo en la primera carga: al cambiar de rango se queda el
 * anterior hasta que llega el nuevo (o se queda si falla). `loading`: se pide un rango distinto al mostrado.
 * `dataKey`: rango de los datos en pantalla (cambia cuando llegan, no al pedirlos).
 */
export function useOverview(from: Date, to: Date) {
  const key = `${from.getTime()}|${to.getTime()}`;
  const [loaded, setLoaded] = useState<{ key: string; data: Overview } | null>(null);
  const [failed, setFailed] = useState<string>();
  // Un fallo vale solo para su rango: al pedir otro se olvida (si se vuelve a él, se vuelve a ver "cargando").
  if (failed !== undefined && failed !== key) setFailed(undefined);
  useEffect(() => {
    let live = true;
    const [p_from, p_to] = key.split("|").map((ms) => new Date(Number(ms)).toISOString());
    void supabase()
      .rpc("owner_overview", { p_from, p_to })
      .then(({ data, error }) => {
        if (!live) return;
        if (error) {
          setFailed(key);
          toast.error(error.message);
        } else setLoaded({ key, data: data as Overview });
      });
    return () => {
      live = false;
    };
  }, [key]);
  const loading = !!loaded && loaded.key !== key && failed !== key;
  return { data: loaded?.data ?? null, loading, dataKey: loaded?.key };
}
