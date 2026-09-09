import type { Metadata } from "next";

import { GameStage } from "@/components/game/game-stage";

export const metadata: Metadata = {
  title: "Practice stage",
};

export default async function PracticeAttemptPage({ params }: { params: Promise<{ attemptId: string }> }) {
  const { attemptId } = await params;
  return <GameStage source={{ kind: "attempt", attemptId }} />;
}
