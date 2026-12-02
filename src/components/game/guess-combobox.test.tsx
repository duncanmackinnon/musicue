import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { GuessCombobox } from "./guess-combobox";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("GuessCombobox", () => {
  it("supports keyboard selection without exposing answer aliases", async () => {
    const onSubmit = vi.fn();
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify([{ token: "opaque-candidate", title: "Ode to Joy", artist: "L. van Beethoven", display: "Ode to Joy — L. van Beethoven" }]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();

    render(<GuessCombobox onSubmit={onSubmit} />);
    const input = screen.getByRole("combobox", { name: "Name that song" });
    await user.type(input, "ode");
    const option = await screen.findByRole("option", { name: /Ode to Joy/ });
    expect(option).toHaveTextContent("L. van Beethoven");
    expect(document.body).not.toHaveTextContent("accepted aliases");

    await user.keyboard("{ArrowDown}{Enter}");
    expect(input).toHaveValue("Ode to Joy · L. van Beethoven");
    await user.click(screen.getByRole("button", { name: "Submit guess" }));

    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith({
        text: "Ode to Joy · L. van Beethoven",
        candidateToken: "opaque-candidate",
      }),
    );
  });

  it("keeps exact text submission available when search is down", async () => {
    const onSubmit = vi.fn();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const user = userEvent.setup();
    render(<GuessCombobox onSubmit={onSubmit} />);

    await user.type(screen.getByRole("combobox", { name: "Name that song" }), "Greensleeves");
    expect(await screen.findByText(/Search is unavailable/)).toBeVisible();
    const submit = screen.getByRole("button", { name: "Submit guess" });
    await user.click(submit);
    expect(onSubmit).toHaveBeenCalledWith({ text: "Greensleeves", candidateToken: undefined });
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });
});
