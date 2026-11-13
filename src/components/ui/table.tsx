"use client"

import * as React from "react"
import { cn } from "cn"
import { TabsChanged, useHeightAnimation } from "@/components/ui/tabs"

function Table({ className, ...props }: React.ComponentProps<"table">) {
  return (
    <div
      data-slot="table-container"
      className="relative w-full overflow-x-auto"
    >
      <table
        data-slot="table"
        className={cn("w-full caption-bottom text-sm", className)}
        {...props}
      />
    </div>
  )
}

function TableHeader({ className, ...props }: React.ComponentProps<"thead">) {
  return (
    <thead
      data-slot="table-header"
      className={cn("[&_tr]:border-b", className)}
      {...props}
    />
  )
}

/**
 * `animateKey` (opcional) identifica la vista: pestaña, chips, filtro o periodo; nunca el texto de búsqueda ni datos en
 * vivo. Al cambiar, el cuerpo se vuelve a montar, sus renglones "se escriben" (data-write en globals.css) y el
 * contenedor de la tabla pasa de su alto anterior al nuevo. Al montar no se anima: la tarjeta ya tiene su entrada.
 * Una actualización en vivo con la misma clave solo escribe los renglones nuevos y no anima el alto.
 * Dentro de un Tabs, la tabla que se monta por un cambio de pestaña (la de la pestaña nueva) se escribe desde el inicio.
 */
function TableBody({
  className,
  animateKey,
  ...props
}: React.ComponentProps<"tbody"> & { animateKey?: React.Key }) {
  const [initialKey] = React.useState(animateKey)
  const byTabChange = React.useContext(TabsChanged) !== null
  const [changed, setChanged] = React.useState(byTabChange)
  if (!changed && animateKey !== initialKey) setChanged(true)
  const box = React.useRef<HTMLElement | null>(null)
  const animateHeight = useHeightAnimation(box)

  // Antes de pintar la vista nueva: el contenedor pasa del alto anterior al nuevo.
  React.useLayoutEffect(() => {
    if (changed) animateHeight()
  }, [animateKey, changed, animateHeight])

  return (
    <tbody
      key={animateKey}
      // El que cambia de alto es el contenedor del <table>.
      ref={(el) => {
        if (el) box.current = el.parentElement?.parentElement ?? null
      }}
      data-write={changed ? "" : undefined}
      data-slot="table-body"
      className={cn("[&_tr:last-child]:border-0", className)}
      {...props}
    />
  )
}

function TableFooter({ className, ...props }: React.ComponentProps<"tfoot">) {
  return (
    <tfoot
      data-slot="table-footer"
      className={cn(
        "border-t bg-muted/50 font-medium [&>tr]:last:border-b-0",
        className
      )}
      {...props}
    />
  )
}

function TableRow({ className, ...props }: React.ComponentProps<"tr">) {
  return (
    <tr
      data-slot="table-row"
      className={cn(
        "border-b transition-colors hover:bg-muted/50 has-aria-expanded:bg-muted/50 data-[state=selected]:bg-muted",
        className
      )}
      {...props}
    />
  )
}

function TableHead({ className, ...props }: React.ComponentProps<"th">) {
  return (
    <th
      data-slot="table-head"
      className={cn(
        "h-10 px-2 text-left align-middle font-medium whitespace-nowrap text-foreground [&:has([role=checkbox])]:pr-0",
        className
      )}
      {...props}
    />
  )
}

function TableCell({ className, ...props }: React.ComponentProps<"td">) {
  return (
    <td
      data-slot="table-cell"
      className={cn(
        "p-2 align-middle whitespace-nowrap [&:has([role=checkbox])]:pr-0",
        className
      )}
      {...props}
    />
  )
}

function TableCaption({
  className,
  ...props
}: React.ComponentProps<"caption">) {
  return (
    <caption
      data-slot="table-caption"
      className={cn("mt-4 text-sm text-muted-foreground", className)}
      {...props}
    />
  )
}

export {
  Table,
  TableHeader,
  TableBody,
  TableFooter,
  TableHead,
  TableRow,
  TableCell,
  TableCaption,
}
