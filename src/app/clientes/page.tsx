"use client";

import { AlertCircle, Search, UserPlus, Users, Wallet } from "lucide-react";
import { useSearchParams } from "next/navigation";
import dynamic from "next/dynamic";
import { Suspense, useMemo, useState } from "react";
import { NewCustomerDialog } from "@/components/customer-picker";
import { CountUp } from "@/components/count-up";
import { KpiCard, PageHeader } from "@/components/erp";
import { FilterChips } from "@/components/filter-chips";
import { useReveal } from "@/components/reveal";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CUSTOMER_TYPE_LABEL } from "@/lib/constants";
import { fRelative, mxn, num } from "@/lib/format";
import { customerStats } from "@/lib/metrics";
import { useErp, useWholesaleEnabled } from "@/lib/store";
import type { CustomerType } from "@/lib/types";
import { cn } from "@/lib/utils";
import type { Row } from "./_components/customer-sheet";

// Ficha pesada: se descarga al abrirla (o al pasar el mouse por la tabla)
const loadSheet = () => import("./_components/customer-sheet");
const CustomerSheet = dynamic(() => loadSheet().then((m) => m.CustomerSheet));

const DAY = 86_400_000;

export default function ClientesPage() {
  return (
    <Suspense>
      <Clientes />
    </Suspense>
  );
}

function Clientes() {
  const params = useSearchParams();
  const customers = useErp((s) => s.customers);
  const orders = useErp((s) => s.orders);
  const wholesaleOn = useWholesaleEnabled();
  const [q, setQ] = useState("");
  const [type, setType] = useState<CustomerType | "all" | "inactivos">("all");
  const [selected, setSelected] = useState<string | null>(params.get("c"));
  const [now] = useState(() => Date.now());

  const rows = useMemo<Row[]>(
    () =>
      customerStats(customers, orders).map((s) => ({
        ...s,
        inactive: s.customer.type !== "menudeo" && (!s.last || now - new Date(s.last).getTime() > 30 * DAY),
      })),
    [customers, orders, now],
  );

  const filtered = rows
    .filter((r) => (type === "all" ? true : type === "inactivos" ? r.inactive : r.customer.type === type))
    .filter((r) =>
      q ? `${r.customer.name} ${r.customer.business ?? ""} ${r.customer.city} ${r.customer.phone} ${r.customer.instagram ?? ""}`.toLowerCase().includes(q.toLowerCase()) : true,
    );

  const wholesale = rows.filter((r) => r.customer.type !== "menudeo");
  const ar = rows.reduce((a, r) => a + r.balance, 0);
  const selectedRow = rows.find((r) => r.customer.id === selected);
  const revealKpis = useReveal<HTMLDivElement>(80);
  const revealTable = useReveal<HTMLDivElement>(240);

  return (
    <>
      <PageHeader
        title="Clientes"
        description={`Historial, saldos y frecuencia de compra de cada cliente${wholesaleOn ? ", de menudeo y de mayoreo" : ""}.`}
        actions={
          <NewCustomerDialog
            trigger={
              <Button className="h-9">
                <UserPlus /> Nuevo cliente
              </Button>
            }
          />
        }
      />

      <div className="rise-stagger grid grid-cols-2 gap-3 lg:grid-cols-4" {...revealKpis}>
        <KpiCard
          label="Clientes registrados"
          value={<CountUp value={customers.length} format={num} delay={80} />}
          hint={wholesaleOn ? <span>{wholesale.length} mayoristas y distribuidores</span> : "en tu cartera"}
          icon={Users}
        />
        {wholesaleOn && <KpiCard label="Top 5 mayoristas" value={<CountUp value={wholesale.slice(0, 5).reduce((a, r) => a + r.total, 0)} format={mxn} delay={150} />} hint="compras acumuladas" icon={Wallet} accent />}
        <KpiCard label="Saldos por cobrar" value={<CountUp value={ar} format={mxn} delay={wholesaleOn ? 220 : 150} />} hint="anticipos y pedidos pendientes" icon={Wallet} />
        {wholesaleOn && <KpiCard label="Mayoristas sin comprar 30+ días" value={<CountUp value={wholesale.filter((r) => r.inactive).length} format={num} delay={290} />} hint="oportunidad para reactivar" icon={AlertCircle} />}
      </div>

      <Card className="rise-in mt-4 gap-0 py-0" onPointerEnter={() => void loadSheet()} {...revealTable}>
        <div className="flex flex-col gap-3 border-b p-4 md:flex-row md:items-center md:justify-between">
          <FilterChips
            value={type}
            onChange={setType}
            options={(wholesaleOn ? (["all", "menudeo", "mayorista", "distribuidor", "inactivos"] as const) : (["all", "menudeo"] as const)).map((t) => ({
              value: t,
              label: t === "all" ? "Todos" : t === "inactivos" ? "Mayoristas inactivos" : CUSTOMER_TYPE_LABEL[t],
            }))}
          />
          <div className="relative md:w-72">
            <Search className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Nombre, negocio, ciudad, teléfono…" className="h-9 pl-8" />
          </div>
        </div>
        <Table className="min-w-[55rem] table-fixed">
          <TableHeader>
            <TableRow>
              <TableHead className="pl-4">Cliente</TableHead>
              <TableHead className="w-28">Tipo</TableHead>
              <TableHead className="w-36">Ciudad</TableHead>
              <TableHead className="w-20 text-right">Pedidos</TableHead>
              <TableHead className="w-32 text-right">Total comprado</TableHead>
              <TableHead className="w-36">Última compra</TableHead>
              <TableHead className="w-28 pr-4 text-right">Saldo</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody animateKey={type}>
            {filtered.map((r) => (
              <TableRow key={r.customer.id} className="cursor-pointer" onClick={() => setSelected(r.customer.id)}>
                <TableCell className="pl-4">
                  <div className="truncate font-medium">{r.customer.business ?? r.customer.name}</div>
                  <div className="truncate text-xs text-muted-foreground">{r.customer.business ? r.customer.name : r.customer.instagram ?? r.customer.phone}</div>
                </TableCell>
                <TableCell>
                  <Badge variant={r.customer.type === "menudeo" ? "secondary" : "outline"} className={cn(r.customer.type !== "menudeo" && "border-gold/40 text-gold")}>
                    {CUSTOMER_TYPE_LABEL[r.customer.type]}
                  </Badge>
                </TableCell>
                <TableCell className="truncate text-muted-foreground">{r.customer.city}</TableCell>
                <TableCell className="text-right tabular">{r.orders.length}</TableCell>
                <TableCell className="text-right font-medium tabular">{mxn(r.total)}</TableCell>
                <TableCell className={cn("text-sm", r.inactive ? "text-warning" : "text-muted-foreground")}>{r.last ? fRelative(r.last) : "Sin compras"}</TableCell>
                <TableCell className={cn("pr-4 text-right tabular", r.balance > 0 ? "text-warning" : "text-muted-foreground")}>
                  {r.balance > 0 ? mxn(r.balance) : "—"}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>

      <Sheet open={!!selectedRow} onOpenChange={(o) => !o && setSelected(null)}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-xl">{selectedRow && <CustomerSheet row={selectedRow} now={now} />}</SheetContent>
      </Sheet>
    </>
  );
}
