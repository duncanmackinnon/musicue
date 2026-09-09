export type PublicPackStep = {
  ordinal: number;
};

export type PublicPackSummary = {
  slug: string;
  title: string;
  description: string | null;
  itemCount: number;
  difficulty: "Easy" | "Medium" | "Hard" | "Mixed";
};

export type PublicPackDetail = PublicPackSummary & {
  steps: PublicPackStep[];
};

export type PublicPackCatalogue = {
  packs: PublicPackSummary[];
};
