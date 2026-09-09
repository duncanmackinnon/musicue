import type { Metadata } from "next";

import { GameStage } from "@/components/game/game-stage";

export const metadata: Metadata = {
  title: "Today’s signal",
  description: "Play today’s progressive instrument puzzle.",
};

export default function TodayPage() {
  return <GameStage source={{ kind: "daily" }} />;
}
