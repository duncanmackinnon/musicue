import type { Metadata } from "next";
import { ArrangementList } from "../../_components/arrangement-list";

export const metadata: Metadata = { title: "Arrangements" };

export default function AdminArrangementsPage() {
  return <ArrangementList />;
}
