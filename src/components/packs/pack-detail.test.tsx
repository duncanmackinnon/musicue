import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

const { pushMock, tagAttemptMock } = vi.hoisted(() => ({
  pushMock: vi.fn(),
  tagAttemptMock: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
}));
vi.mock("@/hooks/use-player-statistics", () => ({
  usePlayerStatistics: () => ({ games: [] }),
  tagAttemptWithPack: tagAttemptMock,
}));

import { PackDetail } from "./pack-detail";

afterEach(() => {
  cleanup();
  pushMock.mockReset();
  tagAttemptMock.mockReset();
  vi.unstubAllGlobals();
});

describe("PackDetail", () => {
  it("starts sequential practice using the API pack slug", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/packs/admin-published-pack") {
        return new Response(JSON.stringify({
          slug: "admin-published-pack",
          title: "Admin Published Pack",
          description: "A newly curated sequence.",
          itemCount: 3,
          difficulty: "Mixed",
          steps: [{ ordinal: 1 }, { ordinal: 2 }, { ordinal: 3 }],
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url === "/api/practice/select" && init?.method === "POST") {
        return new Response(JSON.stringify({ id: "attempt-from-pack" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();

    render(<PackDetail slug="admin-published-pack" />);

    expect(await screen.findByRole("heading", { name: "Admin Published Pack" })).toBeVisible();
    expect(screen.getByRole("list", { name: "0 of 3 pack puzzles completed" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Start pack" }));

    await waitFor(() => expect(pushMock).toHaveBeenCalledWith("/play/practice/attempt-from-pack"));
    const practiceCall = fetchMock.mock.calls.find(([input]) => input === "/api/practice/select");
    expect(practiceCall).toBeDefined();
    expect(JSON.parse(String(practiceCall?.[1]?.body))).toEqual({ packSlug: "admin-published-pack" });
    expect(tagAttemptMock).toHaveBeenCalledWith("attempt-from-pack", "admin-published-pack");
  });

  it("fails cleanly when an unknown slug is not published", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        error: { code: "NOT_FOUND", message: "Published pack not found" },
      }), { status: 404, headers: { "Content-Type": "application/json" } }),
    ));

    render(<PackDetail slug="unknown-pack" />);

    expect(await screen.findByRole("heading", { name: "Pack unavailable" })).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent("Published pack not found");
    expect(screen.queryByRole("button", { name: "Start pack" })).not.toBeInTheDocument();
    expect(screen.queryByText("Demo Classics")).not.toBeInTheDocument();
  });
});
