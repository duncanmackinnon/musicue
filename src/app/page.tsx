import type { Metadata } from "next";
import { GameStage } from "@/components/game/game-stage";

export const metadata: Metadata = {
  title: "Today's music puzzle",
};

export default function Home() {
  return <GameStage source={{ kind: "daily" }} />;
}
