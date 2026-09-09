import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

const { pushMock } = vi.hoisted(() => ({ pushMock: vi.fn() }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
}));

import { PracticeSelector } from "./practice-selector";

afterEach(() => {
  cleanup();
  pushMock.mockReset();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("PracticeSelector", () => {
  it("loads published packs and sends every selected catalogue filter", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/packs") {
        return new Response(JSON.stringify({
          packs: [{
            slug: "admin-published-pack",
            title: "Admin Published Pack",
            description: null,
            itemCount: 2,
            difficulty: "Mixed",
          }],
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url === "/api/practice/select" && init?.method === "POST") {
        return new Response(JSON.stringify({ id: "practice-42" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<PracticeSelector />);

    expect(screen.getByRole("option", { name: "Any pack" })).toBeInTheDocument();
    expect(await screen.findByRole("option", { name: "Admin Published Pack" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "2 instruments" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "3 instruments" })).toBeInTheDocument();
    await user.selectOptions(screen.getByRole("combobox", { name: "Genre" }), "Traditional");
    await user.selectOptions(screen.getByRole("combobox", { name: "Decade" }), "1820");
    await user.selectOptions(screen.getByRole("combobox", { name: "Difficulty" }), "HARD");
    await user.selectOptions(screen.getByRole("combobox", { name: "Instrument count" }), "5");
    await user.selectOptions(screen.getByRole("combobox", { name: "Completion" }), "COMPLETED");
    await user.selectOptions(screen.getByRole("combobox", { name: "Curated pack" }), "admin-published-pack");
    await user.click(screen.getByRole("button", { name: "Start practice" }));

    await waitFor(() => expect(pushMock).toHaveBeenCalledWith("/play/practice/practice-42"));
    const practiceCall = fetchMock.mock.calls.find(([input]) => input === "/api/practice/select");
    const request = practiceCall?.[1] as RequestInit;
    expect(JSON.parse(String(request.body))).toEqual({
      genre: "Traditional",
      decade: 1820,
      difficulty: "HARD",
      instrumentCount: 5,
      completion: "COMPLETED",
      packSlug: "admin-published-pack",
    });
  });

  it("keeps Any pack usable when the pack catalogue is unavailable", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/packs") throw new Error("offline");
      if (url === "/api/practice/select" && init?.method === "POST") {
        return new Response(JSON.stringify({ id: "practice-any-pack" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();

    render(<PracticeSelector />);

    expect(await screen.findByText("Published packs are unavailable. You can still practice with Any pack.")).toBeVisible();
    expect(screen.getByRole("combobox", { name: "Curated pack" })).toHaveValue("");
    expect(screen.getByRole("option", { name: "Any pack" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Start practice" }));

    await waitFor(() => expect(pushMock).toHaveBeenCalledWith("/play/practice/practice-any-pack"));
    const practiceCall = fetchMock.mock.calls.find(([input]) => input === "/api/practice/select");
    const request = practiceCall?.[1] as RequestInit;
    expect(JSON.parse(String(request.body))).toEqual({});
  });
});
