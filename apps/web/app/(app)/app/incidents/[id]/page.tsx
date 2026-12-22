import { IncidentDetail } from "@/components/incidents";
export const metadata = { title: "Incident evidence · TRiage" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <IncidentDetail id={(await params).id} />;
}
