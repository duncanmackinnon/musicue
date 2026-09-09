import type { Metadata } from "next";
import { ArrangementEditor } from "../../../_components/arrangement-editor";

export const metadata: Metadata = { title: "Arrangement editor" };

export default async function AdminArrangementPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <ArrangementEditor arrangementId={id} />;
}
