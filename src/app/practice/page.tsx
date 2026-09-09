import type { Metadata } from "next";

import { PracticeSelector } from "@/components/practice/practice-selector";

export const metadata: Metadata = {
  title: "Practice",
  description: "Choose a music puzzle by genre, era, or difficulty.",
};

export default function PracticePage() {
  return <PracticeSelector />;
}
