import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  fetchYouTubeVideoStatistics,
  youtubeVideoIdPattern,
} from "../src/lib/server/youtube";

export const YOUTUBE_VERIFY_VIDEO_ID = "M7lc1UVf-VE";

export type VerifyYouTubeApiOptions = {
  apiKey?: string;
  fetcher?: typeof fetch;
  now?: Date;
  videoId?: string;
  write?: (message: string) => void;
};

export type YouTubeVerifyArguments = {
  help: boolean;
  videoId: string;
};

export function parseYouTubeVerifyArguments(
  argumentsList: readonly string[],
): YouTubeVerifyArguments {
  let videoId = YOUTUBE_VERIFY_VIDEO_ID;
  let help = false;
  for (let index = 0; index < argumentsList.length; index += 1) {
    const argument = argumentsList[index];
    if (argument === "--help" || argument === "-h") {
      help = true;
      continue;
    }
    if (argument === "--video-id") {
      const value = argumentsList[index + 1];
      if (!value || !youtubeVideoIdPattern.test(value)) {
        throw new Error("--video-id must be followed by an 11-character YouTube video ID.");
      }
      videoId = value;
      index += 1;
      continue;
    }
    throw new Error(`Unknown YouTube verification option: ${argument}`);
  }
  return { help, videoId };
}

/** Verifies public Data API access without placing or printing the API key. */
export async function verifyYouTubeApi(
  options: VerifyYouTubeApiOptions = {},
): Promise<void> {
  const apiKey = (options.apiKey ?? process.env.YOUTUBE_API_KEY ?? "").trim();
  if (!apiKey) {
    throw new Error(
      "YouTube verification requires YOUTUBE_API_KEY in .env.local. "
        + "Enable YouTube Data API v3 and add a server-only API key before retrying.",
    );
  }
  const videoId = options.videoId ?? YOUTUBE_VERIFY_VIDEO_ID;
  if (!youtubeVideoIdPattern.test(videoId)) {
    throw new Error("YouTube verification video ID must contain exactly 11 valid characters.");
  }

  const video = await fetchYouTubeVideoStatistics(videoId, {
    apiKey,
    fetcher: options.fetcher,
    now: options.now,
  });
  const write = options.write ?? ((message: string) => process.stdout.write(message));
  write("YouTube Data API v3 verification succeeded.\n");
  write(`Video ID: ${video.videoId}\n`);
  write(`Title: ${video.videoTitle}\n`);
  write(`Channel: ${video.channelTitle}\n`);
  write(`Observed views: ${video.viewCount.toLocaleString("en-US")}\n`);
  write(`Fetched at: ${video.fetchedAt.toISOString()}\n`);
}

const invokedPath = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : null;

export async function runYouTubeVerificationCli(
  argumentsList: readonly string[] = process.argv.slice(2),
): Promise<void> {
  const parsedArguments = parseYouTubeVerifyArguments(argumentsList);
  if (parsedArguments.help) {
    process.stdout.write(
      "Usage: pnpm youtube:verify [--video-id <11-character-id>]\n",
    );
    return;
  }
  await verifyYouTubeApi({ videoId: parsedArguments.videoId });
}

if (invokedPath === import.meta.url) {
  runYouTubeVerificationCli().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : "YouTube verification failed"}\n`);
    process.exitCode = 1;
  });
}
