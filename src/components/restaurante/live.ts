"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import {
  attendTableCall, listOpenCalls, listTables, listTableOrders, setTableOrderStatus, subscribeTableCalls, subscribeTableOrders,
  type DiningTable, type TableCall, type TableOrder, type TableOrderStatus,
} from "@/lib/restaurant";
import { errorMessage, useErp } from "@/lib/store";
import { mergeCalls, upsertCall } from "./calls";
import { mergeOrders, upsertOrder } from "./orders";

/** Medianoche de hoy (ISO) para cargar "hoy"; sin argumento, la lectura trae las últimas 24 horas. */
export const startOfToday = () => new Date(new Date().setHours(0, 0, 0, 0)).toISOString();

/** Reloj para tiempos transcurridos; se actualiza cada `ms`. */
export function useNow(ms = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/** Pedidos y mesas del negocio, con cambios en vivo; `move` pide el cambio de estado a la base (que valida puesto y transición). */
export function useRestaurantLive(since?: string) {
  const [orders, setOrders] = useState<TableOrder[]>([]);
  const [tables, setTables] = useState<DiningTable[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const businessId = useErp((s) => s.profile?.businessId);

  useEffect(() => {
    // Sin negocio aún no hay a qué suscribirse; el efecto se rehace cuando llega o cambia.
    if (!businessId) return;
    let off = false;
    let reads = 0;
    let ok = false;
    // Eventos llegados mientras la lectura en curso va en camino (son más nuevos que ella).
    let events: TableOrder[] = [];
    const read = () => {
      const n = ++reads;
      events = [];
      Promise.all([listTableOrders(since), listTables()])
        .then(([fetched, t]) => {
          if (off || n !== reads) return; // ya va una lectura más nueva
          // Reemplaza, no mezcla con el estado: tras un hueco sin conexión la lista vieja ya no vale.
          setOrders(mergeOrders(fetched, events));
          events = [];
          setTables(t);
          setLoaded(true);
          setError(null);
          ok = true;
        })
        // Si ya se mostró la pantalla, una relectura fallida no la tapa con el error.
        .catch((e) => !off && n === reads && (ok ? toast.error(errorMessage(e)) : setError(errorMessage(e))));
    };
    // Se suscribe antes de leer: lo que llegue mientras carga se mezcla sin perderse.
    const unsubscribe = subscribeTableOrders(businessId, (o) => {
      events.push(o);
      setOrders((list) => upsertOrder(list, o));
    }, read);
    // Lee de una vez aunque Realtime tarde o nunca conecte; cada unión al canal vuelve a leer.
    read();
    return () => {
      off = true;
      unsubscribe();
    };
  }, [since, businessId]);

  const move = useCallback(async (id: string, status: TableOrderStatus, done?: string) => {
    setBusy(id);
    try {
      const o = await setTableOrderStatus(id, status);
      setOrders((list) => upsertOrder(list, o));
      if (done) toast.success(done);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }, []);

  return { orders, tables, loaded, error, busy, move };
}

/** Llamadas al mesero abiertas, en vivo; `attend` la marca atendida (la base valida que sea dueño o mesero). */
export function useTableCalls() {
  const [calls, setCalls] = useState<TableCall[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const businessId = useErp((s) => s.profile?.businessId);

  useEffect(() => {
    if (!businessId) return;
    let off = false;
    let reads = 0;
    // Como en los pedidos: eventos tal cual (también las atendidas, para que `upsertCall` las quite).
    let events: TableCall[] = [];
    const read = () => {
      const n = ++reads;
      events = [];
      listOpenCalls()
        .then((fetched) => {
          if (off || n !== reads) return;
          setCalls(mergeCalls(fetched, events));
          events = [];
          setLoaded(true);
        })
        .catch((e) => !off && n === reads && toast.error(errorMessage(e)));
    };
    // Igual que los pedidos: se suscribe antes de leer para no perder lo que llegue mientras carga.
    const unsubscribe = subscribeTableCalls(businessId, (c) => {
      events.push(c);
      setCalls((list) => upsertCall(list, c));
    }, read);
    read();
    return () => {
      off = true;
      unsubscribe();
    };
  }, [businessId]);

  const attend = useCallback(async (id: string) => {
    setBusy(id);
    try {
      const c = await attendTableCall(id);
      setCalls((list) => upsertCall(list, c));
      toast.success("Llamada atendida");
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }, []);

  return { calls, loaded, busy, attend };
}
