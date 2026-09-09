export const PRIVATE_AUDIO_GENERATOR = "musicue-private-source-separation" as const;
export const PRIVATE_AUDIO_GENERATOR_VERSION = 2 as const;

/** Formats accepted for operator-supplied local source recordings. */
export const PRIVATE_AUDIO_SOURCE_EXTENSIONS = [
  ".wav",
  ".flac",
  ".mp3",
  ".m4a",
  ".ogg",
] as const;

