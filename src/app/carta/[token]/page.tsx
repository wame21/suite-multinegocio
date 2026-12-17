import { PublicMenu } from "@/components/comensal/public-menu";

export default async function CartaPage({ params }: PageProps<"/carta/[token]">) {
  const { token } = await params;
  return <PublicMenu token={token} />;
}
