import type { Metadata } from "next";

import { StatisticsDashboard } from "@/components/statistics/statistics-dashboard";

export const metadata: Metadata = {
  title: "Statistics",
  description: "Your private, on-device MusiCue listening history.",
};

export default function StatisticsPage() {
  return <StatisticsDashboard />;
}
