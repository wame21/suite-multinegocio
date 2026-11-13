"use client"

import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"
import { Tabs as TabsPrimitive } from "radix-ui"

/**
 * Devuelve `animate()`: lleva el alto de `ref.current` del último que se pintó (lo sigue un ResizeObserver, cuadro a
 * cuadro también a media animación) al de ahora en 300 ms y lo deja en `auto`. Se llama en un layout effect justo tras el
 * cambio, antes de pintar. Web Animations y no transición CSS: arranca en el primer cuadro que se pinta (montar muchos
 * renglones no se come el inicio). Sin alto previo (al montar), sin cambio de alto o con reduce-motion no hace nada.
 */
function useHeightAnimation(ref: React.RefObject<HTMLElement | null>) {
  const lastHeight = React.useRef(0)
  const running = React.useRef<Animation | null>(null)

  React.useEffect(() => {
    const box = ref.current
    if (!box || typeof ResizeObserver === "undefined") return
    const ro = new ResizeObserver(() => {
      lastHeight.current = box.offsetHeight
    })
    ro.observe(box)
    return () => {
      ro.disconnect()
      running.current?.cancel()
    }
  }, [ref])

  return React.useCallback(() => {
    const box = ref.current
    const from = lastHeight.current
    if (!box || !from || matchMedia("(prefers-reduced-motion: reduce)").matches) return
    running.current?.cancel() // para medir el alto natural y no el de la animación anterior
    const to = box.offsetHeight
    if (Math.abs(to - from) < 1) return
    // clip y no hidden: recorta solo en vertical, sin volver desplazable el otro eje.
    box.style.overflowY = "clip"
    const anim = box.animate({ height: [`${from}px`, `${to}px`] }, { duration: 300, easing: "cubic-bezier(0.4, 0, 0.2, 1)" })
    anim.onfinish = anim.oncancel = () => {
      box.style.overflowY = ""
    }
    running.current = anim
  }, [ref])
}

/**
 * null hasta que el Tabs más cercano cambia de pestaña; desde entonces, la función que anima su alto. Lo que se monta
 * después (la pestaña nueva) anima su entrada: TabsContent el alto y sus bloques (.rise-stagger) y TableBody la
 * escritura de sus renglones.
 */
const TabsChanged = React.createContext<(() => void) | null>(null)

function Tabs({
  className,
  orientation = "horizontal",
  ref,
  value,
  defaultValue,
  onValueChange,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Root>) {
  // La pestaña activa también sin control (defaultValue), para saber cuándo cambió. Radix siempre recibe `active`: sin
  // control avisaría el cambio un efecto después de mover el DOM y el alto "anterior" ya sería el nuevo.
  const [own, setOwn] = React.useState(defaultValue)
  const active = value ?? own
  const [initial] = React.useState(active)
  const [changed, setChanged] = React.useState(false)
  if (!changed && active !== initial) setChanged(true)

  const box = React.useRef<HTMLDivElement | null>(null)
  const animateHeight = useHeightAnimation(box)
  // Aquí cambia el alto del contenido con forceMount + hidden (Configuración); el que Radix monta, un commit después.
  React.useLayoutEffect(() => {
    if (changed) animateHeight()
  }, [active, changed, animateHeight])
  const setRef = React.useCallback(
    (el: HTMLDivElement | null) => {
      box.current = el
      if (typeof ref === "function") ref(el)
      else if (ref) ref.current = el
    },
    [ref]
  )

  return (
    <TabsChanged value={changed ? animateHeight : null}>
      <TabsPrimitive.Root
        ref={setRef}
        data-slot="tabs"
        data-orientation={orientation}
        className={cn(
          "group/tabs flex gap-2 data-horizontal:flex-col",
          className
        )}
        value={active}
        onValueChange={(v) => {
          setOwn(v)
          onValueChange?.(v)
        }}
        {...props}
      />
    </TabsChanged>
  )
}

const tabsListVariants = cva(
  "group/tabs-list relative inline-flex w-fit items-center justify-center rounded-lg p-[3px] text-muted-foreground group-data-horizontal/tabs:h-8 group-data-vertical/tabs:h-fit group-data-vertical/tabs:flex-col data-[variant=line]:rounded-none",
  {
    variants: {
      variant: {
        default: "bg-muted",
        line: "gap-1 bg-transparent",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

type Box = { x: number; y: number; w: number; h: number }

/**
 * Caja (posición y tamaño en px dentro de la lista) del hijo que cumple `selector`, para pintar debajo un indicador
 * que se desliza. Se recalcula cuando cambia cuál está activo (data-state / aria-pressed) o cambia algún tamaño.
 */
function useActiveBox<T extends HTMLElement>(selector: string) {
  const ref = React.useRef<T>(null)
  const [box, setBox] = React.useState<Box | null>(null)
  React.useLayoutEffect(() => {
    const list = ref.current
    if (!list) return
    const measure = () => {
      const el = list.querySelector<HTMLElement>(selector)
      // offset* son de layout: no les afectan las transformaciones de las animaciones de entrada.
      const next = el?.offsetWidth ? { x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight } : null
      setBox((b) => (b && next && b.x === next.x && b.y === next.y && b.w === next.w && b.h === next.h ? b : next))
      for (const child of list.children) ro.observe(child)
    }
    const ro = new ResizeObserver(measure)
    const mo = new MutationObserver(measure)
    ro.observe(list)
    mo.observe(list, { subtree: true, childList: true, attributeFilter: ["data-state", "aria-pressed"] })
    measure()
    return () => {
      ro.disconnect()
      mo.disconnect()
    }
  }, [selector])
  return [ref, box] as const
}

/** Estilo en línea del indicador: se mueve con `translate` y cambia de ancho/alto con transición. */
function boxStyle(box: Box): React.CSSProperties {
  return { translate: `${box.x}px ${box.y}px`, width: box.w, height: box.h }
}

/** Clases base del indicador deslizante (también lo usa FilterChips). */
const slidingIndicator =
  "pointer-events-none absolute top-0 left-0 transition-[translate,width,height] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"

function TabsList({
  className,
  variant = "default",
  children,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.List> &
  VariantProps<typeof tabsListVariants>) {
  const [ref, box] = useActiveBox<HTMLDivElement>('[data-slot="tabs-trigger"][data-state="active"]')
  return (
    <TabsPrimitive.List
      ref={ref}
      data-slot="tabs-list"
      data-variant={variant}
      className={cn(tabsListVariants({ variant }), className)}
      {...props}
    >
      {box && (
        <span
          aria-hidden
          data-slot="tabs-indicator"
          style={boxStyle(box)}
          className={cn(
            slidingIndicator,
            variant === "line"
              ? "after:absolute after:bg-foreground group-data-horizontal/tabs:after:inset-x-0 group-data-horizontal/tabs:after:bottom-[-5px] group-data-horizontal/tabs:after:h-0.5 group-data-vertical/tabs:after:inset-y-0 group-data-vertical/tabs:after:-right-1 group-data-vertical/tabs:after:w-0.5"
              : "rounded-md border border-transparent bg-background shadow-sm dark:border-input dark:bg-input/30"
          )}
        />
      )}
      {children}
    </TabsPrimitive.List>
  )
}

function TabsTrigger({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      className={cn(
        "relative inline-flex h-[calc(100%-1px)] flex-1 items-center justify-center gap-1.5 rounded-md border border-transparent px-1.5 py-0.5 text-sm font-medium whitespace-nowrap text-foreground/60 transition-all group-data-vertical/tabs:w-full group-data-vertical/tabs:justify-start hover:text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 has-data-[icon=inline-end]:pr-1 has-data-[icon=inline-start]:pl-1 dark:text-muted-foreground dark:hover:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        "data-active:text-foreground dark:data-active:text-foreground",
        className
      )}
      {...props}
    />
  )
}

/** Radix monta el contenido de la pestaña nueva un commit después del cambio: hasta aquí se puede medir el alto nuevo. */
function TabsContentMounted() {
  const animateHeight = React.useContext(TabsChanged)
  React.useLayoutEffect(() => animateHeight?.(), [animateHeight])
  return null
}

function TabsContent({
  className,
  children,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Content>) {
  // Tras un cambio, la pestaña que Radix monta entra escalonada como en la carga. Con forceMount (Configuración) las
  // secciones solo se ocultan y no se re-animan.
  const entering = React.useContext(TabsChanged) !== null && !props.forceMount
  return (
    <TabsPrimitive.Content
      data-slot="tabs-content"
      className={cn("flex-1 text-sm outline-none", entering && "rise-stagger", className)}
      {...props}
    >
      <TabsContentMounted />
      {children}
    </TabsPrimitive.Content>
  )
}

export {
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
  tabsListVariants,
  useActiveBox,
  boxStyle,
  slidingIndicator,
  useHeightAnimation,
  TabsChanged,
}
