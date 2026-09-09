import type { Metadata } from "next";
import { PartyConsole } from "../party-console";

export const metadata: Metadata = {
  title: "Party console",
  description: "Local MusiCue party scoreboard and buzzer console.",
};

export default async function PartySessionPage({
  params,
}: {
  params: Promise<{ sessionId: string }>;
}) {
  const { sessionId } = await params;
  return <PartyConsole sessionId={sessionId} />;
}
