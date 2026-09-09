import { z } from "zod";

const youtubeVideoIdPattern = /^[A-Za-z0-9_-]{11}$/u;
const sha256Pattern = /^[a-f\d]{64}$/u;

function isSafeRelativePosixPath(value: string): boolean {
  if (value.length === 0 || value.includes("\\") || value.startsWith("/")) return false;
  if (/^[A-Za-z]:/u.test(value)) return false;
  return value.split("/").every((part) => part.length > 0 && part !== "." && part !== "..");
}

function normalizedPathKey(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase("en-US");
}

export const privateLibraryInventorySourceSchema = z.object({
  relativePath: z.string().max(1_024).refine(
    isSafeRelativePosixPath,
    "Source paths must be relative POSIX paths without traversal segments.",
  ),
  sha256: z.string().regex(sha256Pattern),
  bytes: z.number().int().positive().safe(),
  extension: z.enum([".aac", ".flac", ".m4a", ".mp3", ".ogg", ".wav"]),
  durationSeconds: z.number().finite().positive(),
  sampleRateHz: z.number().int().positive().safe(),
  channels: z.number().int().positive().max(64),
  excerptStartSeconds: z.number().finite().nonnegative(),
}).strict().superRefine((source, context) => {
  if (source.excerptStartSeconds >= source.durationSeconds) {
    context.addIssue({
      code: "custom",
      path: ["excerptStartSeconds"],
      message: "The excerpt start must be earlier than the end of the source audio.",
    });
  }
  if (source.excerptStartSeconds + 24 > source.durationSeconds + 0.000_001) {
    context.addIssue({
      code: "custom",
      path: ["excerptStartSeconds"],
      message: "The source must contain the complete 24-second excerpt.",
    });
  }
});

export const privateLibraryInventoryEntrySchema = z.object({
  youtubeVideoId: z.string().regex(youtubeVideoIdPattern),
  source: privateLibraryInventorySourceSchema,
  status: z.literal("AWAITING_METADATA"),
}).strict();

export const privateLibraryInventorySchema = z.object({
  schemaVersion: z.literal(1),
  sourceRoot: z.string().max(1_024).refine(
    isSafeRelativePosixPath,
    "The source root must be a relative POSIX path without traversal segments.",
  ),
  entries: z.array(privateLibraryInventoryEntrySchema).min(1),
}).strict().superRefine((inventory, context) => {
  const videoIds = new Set<string>();
  const paths = new Set<string>();
  let previousVideoId: string | null = null;

  inventory.entries.forEach((entry, index) => {
    if (videoIds.has(entry.youtubeVideoId)) {
      context.addIssue({
        code: "custom",
        path: ["entries", index, "youtubeVideoId"],
        message: `Duplicate YouTube video ID: ${entry.youtubeVideoId}`,
      });
    }
    videoIds.add(entry.youtubeVideoId);

    const pathKey = normalizedPathKey(entry.source.relativePath);
    if (paths.has(pathKey)) {
      context.addIssue({
        code: "custom",
        path: ["entries", index, "source", "relativePath"],
        message: `Duplicate normalized source path: ${entry.source.relativePath}`,
      });
    }
    paths.add(pathKey);

    if (previousVideoId !== null && previousVideoId.localeCompare(entry.youtubeVideoId) > 0) {
      context.addIssue({
        code: "custom",
        path: ["entries", index, "youtubeVideoId"],
        message: "Inventory entries must be sorted by YouTube video ID.",
      });
    }
    previousVideoId = entry.youtubeVideoId;
  });
});

export type PrivateLibraryInventorySource = z.infer<
  typeof privateLibraryInventorySourceSchema
>;

export type PrivateLibraryInventoryEntry = z.infer<
  typeof privateLibraryInventoryEntrySchema
>;

export type PrivateLibraryInventory = z.infer<typeof privateLibraryInventorySchema>;
