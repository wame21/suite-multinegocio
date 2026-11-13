import { CatalogApp } from "@/components/catalogo/catalog-app";

export default async function CatalogoPage({ params, searchParams }: PageProps<"/c/[token]">) {
  const { token } = await params;
  const { tipo } = await searchParams;
  return <CatalogApp token={token} kind={tipo === "mayoreo" ? "mayoreo" : "menudeo"} />;
}
