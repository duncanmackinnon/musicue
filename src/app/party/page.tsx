import type { Metadata } from "next";
import { PartySetup } from "./party-setup";

export const metadata: Metadata = {
  title: "Local party",
  description: "Run a pass-and-play MusiCue competition for two to six teams.",
};

export default function PartyPage() {
  return <PartySetup />;
}
