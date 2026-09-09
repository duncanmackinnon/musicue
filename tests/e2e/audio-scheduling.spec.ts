import { expect, test } from "@playwright/test";

test("OfflineAudioContext schedules revealed impulse stems at the same sample", async ({ page }) => {
  await page.goto("/");

  const supportsOfflineAudio = await page.evaluate(() => {
    const OfflineContext = window.OfflineAudioContext
      ?? (window as typeof window & { webkitOfflineAudioContext?: typeof OfflineAudioContext })
        .webkitOfflineAudioContext;
    return typeof OfflineContext === "function";
  });
  test.skip(
    !supportsOfflineAudio,
    "This Playwright browser build does not expose an offline Web Audio renderer.",
  );

  const alignment = await page.evaluate(async () => {
    const sampleRate = 48_000;
    const durationSeconds = 0.2;
    const startAt = 0.075;
    const OfflineContext = window.OfflineAudioContext
      ?? (window as typeof window & { webkitOfflineAudioContext?: typeof OfflineAudioContext })
        .webkitOfflineAudioContext;
    if (!OfflineContext) throw new Error("OfflineAudioContext became unavailable.");
    const context = new OfflineContext(2, sampleRate * durationSeconds, sampleRate);
    const merger = context.createChannelMerger(2);
    merger.connect(context.destination);

    for (let channel = 0; channel < 2; channel += 1) {
      const impulse = context.createBuffer(1, 32, sampleRate);
      impulse.getChannelData(0)[0] = channel === 0 ? 0.75 : 0.5;
      const source = context.createBufferSource();
      source.buffer = impulse;
      source.connect(merger, 0, channel);
      source.start(context.currentTime + startAt);
    }

    const rendered = await context.startRendering();
    const firstNonZeroSamples = Array.from({ length: 2 }, (_, channel) =>
      rendered.getChannelData(channel).findIndex((sample) => Math.abs(sample) > 0.000_001),
    );

    return {
      expectedSample: Math.round(startAt * sampleRate),
      firstNonZeroSamples,
    };
  });

  expect(alignment.firstNonZeroSamples).toEqual([
    alignment.expectedSample,
    alignment.expectedSample,
  ]);
});
