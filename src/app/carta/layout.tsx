import type { Metadata } from "next";

// Carta pública del restaurante: sin sesión y fuera de buscadores (el enlace lleva un token que el dueño puede cambiar).
// La descripción propia evita que la vista previa al compartir herede la del layout raíz (boutiques).
export const metadata: Metadata = { title: "Menú", description: "Menú del restaurante", robots: { index: false, follow: false } };

export default function CartaLayout({ children }: LayoutProps<"/carta">) {
  return children;
}
