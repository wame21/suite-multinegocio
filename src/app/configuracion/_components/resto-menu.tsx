"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { errorMessage } from "@/lib/store";
import { cn } from "@/lib/utils";
import { SaveBar } from "./fields";
import { validateAppColor } from "./resto";
import { patchProfile, readProfile } from "./resto-data";

const ACCENTS = ["#b8892b", "#0f766e", "#1d4ed8", "#7c3aed", "#be123c", "#c2410c", "#15803d", "#334155"];

export function RestoMenuSection() {
  // undefined = cargando; null = sin color
  const [saved, setSaved] = useState<string | null | undefined>(undefined);
  const [accent, setAccent] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    readProfile()
      .then((p) => {
        const a = (p.accentColor as string | null) ?? null;
        setSaved(a);
        setAccent(a);
      })
      .catch((e) => toast.error(errorMessage(e)));
  }, []);

  if (saved === undefined) return <p className="py-6 text-sm text-muted-foreground">Cargando…</p>;

  const save = async () => {
    setSaving(true);
    try {
      await patchProfile({ accentColor: accent });
      setSaved(accent);
      toast.success("Color guardado");
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Color y menú</CardTitle>
        <CardDescription>El logo, la descripción, los colores y el enlace del menú público se editan en el diseño del menú.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-5">
        <div className="grid gap-2">
          <span className="text-sm font-medium">Color de la app</span>
          <div className="flex flex-wrap gap-2">
            {ACCENTS.map((c) => (
              <button
                key={c}
                type="button"
                aria-label={`Color ${c}`}
                aria-pressed={accent === c}
                onClick={() => setAccent(c)}
                className={cn("size-8 rounded-full ring-offset-2 ring-offset-background", accent === c && "ring-2 ring-foreground")}
                style={{ background: c }}
              />
            ))}
            {accent && <Button size="sm" variant="ghost" onClick={() => setAccent(null)}>Quitar color</Button>}
          </div>
        </div>
        <SaveBar errors={validateAppColor(accent)} dirty={accent !== saved} saving={saving} onSave={() => void save()} />
        <Button variant="outline" asChild className="justify-self-start"><Link href="/menu/diseno">Abrir el diseño del menú</Link></Button>
      </CardContent>
    </Card>
  );
}
