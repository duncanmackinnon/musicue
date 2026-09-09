import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PackCatalog } from "./pack-catalog";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("PackCatalog", () => {
  it("renders the published pack catalogue returned by the API", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        packs: [{
          slug: "admin-published-pack",
          title: "Admin Published Pack",
          description: "A newly curated sequence.",
          itemCount: 3,
          difficulty: "Mixed",
        }],
      }), { status: 200, headers: { "Content-Type": "application/json" } }),
    ));

    render(<PackCatalog />);

    const packLink = await screen.findByRole("link", { name: /Admin Published Pack/ });
    expect(packLink).toHaveAttribute("href", "/packs/admin-published-pack");
    expect(screen.getByText("3 puzzles")).toBeVisible();
    expect(screen.getByText("A newly curated sequence.")).toBeVisible();
    expect(screen.queryByText("Keys After Dark")).not.toBeInTheDocument();
  });
});
