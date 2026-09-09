import type { Metadata } from "next";
import { PackManager } from "../../_components/pack-manager";

export const metadata: Metadata = { title: "Packs" };

export default function AdminPacksPage() {
  return <PackManager />;
}
