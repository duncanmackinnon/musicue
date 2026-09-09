import type { Metadata } from "next";

import { PackCatalog } from "@/components/packs/pack-catalog";

export const metadata: Metadata = {
  title: "Puzzle packs",
  description: "Play curated sets of progressive music puzzles.",
};

export default function PacksPage() {
  return <PackCatalog />;
}
