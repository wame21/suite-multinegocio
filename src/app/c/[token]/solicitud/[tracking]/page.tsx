import { RequestTracker } from "@/components/catalogo/request-tracker";

export default async function SolicitudPage({ params }: PageProps<"/c/[token]/solicitud/[tracking]">) {
  const { token, tracking } = await params;
  return <RequestTracker token={token} tracking={tracking} />;
}
