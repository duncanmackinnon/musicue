import { describe, expect, it } from "vitest";
import {
  acceptedAnswerKeys,
  isExactAnswer,
  normalizeCatalogueText,
} from "@/lib/catalog/normalize";

describe("normalizeCatalogueText", () => {
  it("normalizes compatibility characters, punctuation, ampersands, and whitespace", () => {
    expect(normalizeCatalogueText("  Rock’n–Roll & Friends!  ")).toBe("rock n roll and friends");
    expect(normalizeCatalogueText("Ｆｒèｒｅ　Ｊａｃｑｕｅｓ")).toBe("frère jacques");
  });

  it("preserves diacritics", () => {
    expect(normalizeCatalogueText("Frère")).not.toBe(normalizeCatalogueText("Frere"));
  });
});

describe("exact answer matching", () => {
  const answer = {
    title: "Frère Jacques",
    titleAliases: ["Brother John"],
    artist: "Traditional",
    artistAliases: ["Folk"],
  };

  it("accepts explicit aliases and title-plus-artist forms", () => {
    expect(isExactAnswer("Brother John", answer)).toBe(true);
    expect(isExactAnswer("Frère Jacques by Folk", answer)).toBe(true);
    expect(isExactAnswer("Traditional - Frère Jacques", answer)).toBe(true);
  });

  it("does not use fuzzy or diacritic-insensitive matching", () => {
    expect(isExactAnswer("Frere Jacques", answer)).toBe(false);
    expect(isExactAnswer("Brother", answer)).toBe(false);
    expect(acceptedAnswerKeys(answer).has("frère jacques")).toBe(true);
  });
});
