import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { SongClues } from "./song-clues";

afterEach(cleanup);

describe("SongClues", () => {
  it("shows the release year and compact views with the exact count available", () => {
    render(<SongClues puzzle={{ releaseYear: 2003, youtubeViewCount: "2765727784" }} />);

    const clues = screen.getByLabelText("Song clues");
    expect(within(clues).getByText("2003")).toBeVisible();
    expect(within(clues).getByText("YouTube video views")).toBeVisible();
    expect(within(clues).getByText("2.8B")).toHaveAttribute("title", "2,765,727,784 YouTube video views");
  });

  it("shows the year alone when verified views are unavailable", () => {
    render(<SongClues puzzle={{ releaseYear: 2003, youtubeViewCount: null }} />);
    expect(screen.getByText("2003")).toBeVisible();
    expect(screen.queryByText("YouTube video views")).not.toBeInTheDocument();
  });

  it.each([null, "invalid", "-1"])("omits missing or invalid metadata (%s)", (youtubeViewCount) => {
    render(<SongClues puzzle={{ releaseYear: null, youtubeViewCount }} />);
    expect(screen.queryByLabelText("Song clues")).not.toBeInTheDocument();
  });
});
