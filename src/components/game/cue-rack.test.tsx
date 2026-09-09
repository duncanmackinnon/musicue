import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { CueRack } from "./cue-rack";

const slots = [
  { slot: 1, instrument: "drums", label: "Drum kit" },
  { slot: 2, instrument: "bass", label: "Electric bass" },
  { slot: 3, instrument: "keys", label: "Piano" },
];

afterEach(cleanup);

describe("CueRack", () => {
  it("communicates every layer state with visible text", () => {
    render(<CueRack slots={slots} revealedCount={1} newestSlot={1} />);

    const items = screen.getAllByRole("listitem");
    expect(within(items[0]).getByText("Drum kit")).toBeVisible();
    expect(within(items[0]).getByText("New layer")).toBeVisible();
    expect(within(items[1]).getByText("Electric bass")).toBeVisible();
    expect(within(items[1]).getByText("Locked")).toBeVisible();
    expect(within(items[2]).getByText("Piano")).toBeVisible();
    expect(within(items[2]).getByText("Unavailable")).toBeVisible();
  });

  it("marks the complete arrangement live after a terminal result", () => {
    render(<CueRack slots={slots} revealedCount={2} terminal />);
    expect(screen.getAllByText("Live")).toHaveLength(3);
    expect(screen.getByRole("list", { name: "All 3 layers available" })).toBeVisible();
  });
});
