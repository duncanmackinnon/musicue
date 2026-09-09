import type { NextRequest } from "next/server";
import { z } from "zod";
import { normalizeCatalogueText } from "@/lib/catalog/normalize";
import { rejectUnauthenticatedAdmin } from "@/lib/server/admin-api";
import { database } from "@/lib/server/db";
import { noStoreJson, readJson, validationError } from "@/lib/server/http";
import { randomToken } from "@/lib/server/crypto";
import { adminSongDto } from "@/lib/server/admin-dto";

export const runtime = "nodejs";

const rightsSchema = z.object({
  status: z.enum(["ORIGINAL", "PUBLIC_DOMAIN", "LICENSED", "INTERNAL_TESTING", "RIGHTS_UNKNOWN"]),
  sourceUrl: z.string().url().refine((value) => ["http:", "https:"].includes(new URL(value).protocol), "URL must use HTTP or HTTPS").optional(),
  sourceLabel: z.string().max(200).optional(),
  jurisdiction: z.string().max(100).optional(),
  creatorOwner: z.string().max(200).optional(),
  arranger: z.string().max(200).optional(),
  rationale: z.string().max(2000).optional(),
  licensor: z.string().max(200).optional(),
  evidence: z.string().max(2000).optional(),
  validFrom: z.coerce.date().optional(),
  validUntil: z.coerce.date().optional(),
}).strict();

const songSchema = z.object({
  title: z.string().trim().min(1).max(200),
  artist: z.string().trim().min(1).max(200),
  aliases: z.array(z.string().trim().min(1).max(200)).max(30).default([]),
  artistAliases: z.array(z.string().trim().min(1).max(200)).max(30).default([]),
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u).optional(),
  releaseYear: z.number().int().min(1000).max(3000).optional(),
  album: z.string().trim().max(200).optional(),
  externalUrl: z.string().url().refine((value) => ["http:", "https:"].includes(new URL(value).protocol), "URL must use HTTP or HTTPS").optional(),
  youtubeVideoId: z.string().trim().regex(/^[A-Za-z0-9_-]{11}$/u, "YouTube video ID must be exactly 11 characters").optional(),
  artworkUrl: z.string().trim().max(1000).refine((value) => {
    if (value.startsWith("/")) return true;
    try {
      return ["http:", "https:"].includes(new URL(value).protocol);
    } catch {
      return false;
    }
  }, "Artwork must be an HTTP(S) URL or app path").optional(),
  genre: z.string().trim().min(1).max(64).default("Other"),
  rights: rightsSchema,
}).strict();

export async function GET(request: NextRequest) {
  const denied = rejectUnauthenticatedAdmin(request);
  if (denied) return denied;
  const db = await database();
  const songs = await db.song.findMany({
    include: {
      artist: { include: { aliases: true } },
      answerVariants: true,
      genres: { include: { genre: true } },
      rights: true,
      arrangements: { select: { id: true, status: true, difficulty: true } },
    },
    orderBy: { title: "asc" },
  });
  return noStoreJson({ songs: songs.map(adminSongDto) });
}

export async function POST(request: NextRequest) {
  const denied = rejectUnauthenticatedAdmin(request, true);
  if (denied) return denied;
  const parsed = songSchema.safeParse(await readJson(request));
  if (!parsed.success) return validationError(parsed.error);
  const input = parsed.data;
  const normalizedAnswers = [input.title, ...input.aliases].map(normalizeCatalogueText);
  if (normalizedAnswers.some((value) => !value) || new Set(normalizedAnswers).size !== normalizedAnswers.length) {
    return noStoreJson({ error: { code: "BAD_REQUEST", message: "Accepted answers contain semantic duplicates or empty normalized values" } }, { status: 422 });
  }
  const normalizedArtistAliases = input.artistAliases.map(normalizeCatalogueText);
  if (
    normalizedArtistAliases.some((value) => !value || value === normalizeCatalogueText(input.artist))
    || new Set(normalizedArtistAliases).size !== normalizedArtistAliases.length
  ) {
    return noStoreJson({ error: { code: "BAD_REQUEST", message: "Artist aliases contain semantic duplicates or duplicate the display artist" } }, { status: 422 });
  }
  if (!normalizeCatalogueText(input.genre)) {
    return noStoreJson({ error: { code: "BAD_REQUEST", message: "Genre must contain letters or numbers" } }, { status: 422 });
  }
  const db = await database();
  const artistKey = normalizeCatalogueText(input.artist);
  const existingArtist = await db.artist.findFirst({
    where: { normalizedName: artistKey },
    include: { aliases: true },
  });
  const artist = existingArtist ?? await db.artist.create({
    data: { name: input.artist, normalizedName: artistKey },
  });
  if (existingArtist && input.artistAliases.some((alias) => {
    const normalized = normalizeCatalogueText(alias);
    return !existingArtist.aliases.some((saved) => saved.normalizedValue === normalized && saved.value === alias);
  })) {
    const publishedUse = await db.arrangementRevision.findFirst({
      where: { publishedAt: { not: null }, arrangement: { song: { artistId: existingArtist.id } } },
      select: { id: true },
    });
    if (publishedUse) {
      return noStoreJson({
        error: { code: "IMMUTABLE_PUBLISHED_CATALOGUE", message: "Aliases for an artist used by published content are immutable" },
      }, { status: 409 });
    }
  }
  for (const alias of input.artistAliases) {
    const normalizedValue = normalizeCatalogueText(alias);
    await db.artistAlias.upsert({
      where: { artistId_normalizedValue: { artistId: artist.id, normalizedValue } },
      create: { artistId: artist.id, value: alias, normalizedValue },
      update: { value: alias },
    });
  }
  const genreSlug = normalizeCatalogueText(input.genre).replaceAll(" ", "-");
  const genre = await db.genre.upsert({
    where: { slug: genreSlug },
    create: { slug: genreSlug, label: input.genre },
    update: {},
  });
  const baseSlug = input.slug ?? (normalizeCatalogueText(input.title).replaceAll(" ", "-") || `song-${randomToken(4)}`);
  const existingSlug = await db.song.findUnique({ where: { slug: baseSlug } });
  const slug = existingSlug ? `${baseSlug}-${randomToken(3).toLowerCase()}` : baseSlug;
  const variants = [...new Map([input.title, ...input.aliases].map((value) => [normalizeCatalogueText(value), value])).entries()];
  const song = await db.song.create({
    data: {
      slug,
      title: input.title,
      normalizedTitle: normalizeCatalogueText(input.title),
      artistId: artist.id,
      releaseYear: input.releaseYear,
      album: input.album,
      externalUrl: input.externalUrl,
      youtubeVideoId: input.youtubeVideoId,
      artworkPath: input.artworkUrl,
      answerVariants: { create: variants.map(([normalizedValue, value]) => ({ value, normalizedValue, kind: "TITLE" })) },
      genres: { create: { genreId: genre.id } },
      rights: { create: input.rights },
    },
    include: { artist: { include: { aliases: true } }, answerVariants: true, genres: { include: { genre: true } }, rights: true },
  });
  return noStoreJson(adminSongDto({ ...song, arrangements: [] }), { status: 201 });
}
