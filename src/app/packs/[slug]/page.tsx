import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { PackDetail } from "@/components/packs/pack-detail";
import { getPublishedPack } from "@/lib/server/public-packs";

export const metadata: Metadata = { title: "Puzzle pack" };

export default async function PackPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!(await getPublishedPack(slug))) notFound();
  return <PackDetail key={slug} slug={slug} />;
}
