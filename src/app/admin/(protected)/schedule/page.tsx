import type { Metadata } from "next";
import { ScheduleManager } from "../../_components/schedule-manager";

export const metadata: Metadata = { title: "Daily schedule" };

export default function AdminSchedulePage() {
  return <ScheduleManager />;
}
