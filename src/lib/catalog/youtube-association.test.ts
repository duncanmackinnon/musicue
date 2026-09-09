import { describe, expect, it } from "vitest";

import { youtubeVideoMatchesSong } from "@/lib/catalog/youtube-association";

describe("youtubeVideoMatchesSong", () => {
  it("matches a complete song title and primary artist in the video title", () => {
    expect(youtubeVideoMatchesSong({
      songTitles: ["Don't Stop Believin'"],
      artistNames: ["Journey"],
      videoTitle: "Journey - Don't Stop Believin' (Official Audio)",
      channelTitle: "Journey",
    })).toBe(true);
  });

  it("matches explicit aliases and compact VEVO or Topic channel additions", () => {
    expect(youtubeVideoMatchesSong({
      songTitles: ["Levels"],
      artistNames: ["Tim Bergling", "Avicii"],
      videoTitle: "Levels (Official Video)",
      channelTitle: "AviciiVEVO",
    })).toBe(true);
    expect(youtubeVideoMatchesSong({
      songTitles: ["Back in Black"],
      artistNames: ["AC/DC"],
      videoTitle: "Back In Black",
      channelTitle: "ACDCTopic",
    })).toBe(true);
  });

  it("rejects a partial title collision and an unrelated artist", () => {
    expect(youtubeVideoMatchesSong({
      songTitles: ["Halo"],
      artistNames: ["Beyoncé"],
      videoTitle: "Shallow (Official Video)",
      channelTitle: "Lady Gaga",
    })).toBe(false);
    expect(youtubeVideoMatchesSong({
      songTitles: ["Halo"],
      artistNames: ["Beyoncé"],
      videoTitle: "Halo (Official Video)",
      channelTitle: "Unrelated Uploads",
    })).toBe(false);
  });

  it("does not compact-match a short artist inside an unrelated channel", () => {
    expect(youtubeVideoMatchesSong({
      songTitles: ["Perfect Match"],
      artistNames: ["Me"],
      videoTitle: "Perfect Match (Official Video)",
      channelTitle: "SomeChannel",
    })).toBe(false);
    expect(youtubeVideoMatchesSong({
      songTitles: ["Perfect Match"],
      artistNames: ["Me"],
      videoTitle: "Perfect Match (Official Video)",
      channelTitle: "MeVEVO",
    })).toBe(true);
  });

  it("accepts an explicit title variant without weakening primary-title matching", () => {
    expect(youtubeVideoMatchesSong({
      songTitles: ["Beyoncé Song", "Beyonce Song"],
      artistNames: ["Example Artist"],
      videoTitle: "Example Artist - Beyonce Song (Official Video)",
      channelTitle: "ExampleArtistVEVO",
    })).toBe(true);
  });
});
