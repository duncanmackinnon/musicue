import type { Metadata } from "next";
import { CatalogManager } from "../../_components/catalog-manager";

export const metadata: Metadata = { title: "Catalogue" };

export default function AdminCatalogPage() {
  return <CatalogManager />;
}
