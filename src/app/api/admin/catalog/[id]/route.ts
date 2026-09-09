import type { NextRequest } from "next/server";
import { z } from "zod";
import { normalizeCatalogueText } from "@/lib/catalog/normalize";
import { resetYouTubeStatisticsWhenAssociationChanges } from "@/lib/catalog/youtube-provenance";
import { adminSongDto } from "@/lib/server/admin-dto";
import { rejectUnauthenticatedAdmin } from "@/lib/server/admin-api";
import { database } from "@/lib/server/db";
import { noStoreJson, readJson, validationError } from "@/lib/server/http";

export const runtime = "nodejs";
const webUrl = z.string().trim().max(2000).refine((value) => {
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}, "URL must use HTTP or HTTPS");

const artworkUrl = z.string().trim().max(1000).refine((value) => {
    if (value.startsWith("/")) return true;
    try {
      return ["http:", "https:"].includes(new URL(value).protocol);
    } catch {
      return false;
    }
  }, "Artwork must be an HTTP(S) URL or app path");

const rightsSchema = z.object({
  status: z.enum(["ORIGINAL", "PUBLIC_DOMAIN", "LICENSED", "INTERNAL_TESTING", "RIGHTS_UNKNOWN"]),
  sourceUrl: webUrl.nullable().optional(),
  sourceLabel: z.string().trim().max(200).nullable().optional(),
  jurisdiction: z.string().trim().max(100).nullable().optional(),
  creatorOwner: z.string().trim().max(200).nullable().optional(),
  arranger: z.string().trim().max(200).nullable().optional(),
  rationale: z.string().trim().max(2000).nullable().optional(),
  licensor: z.string().trim().max(200).nullable().optional(),
  evidence: z.string().trim().max(2000).nullable().optional(),
  validFrom: z.coerce.date().nullable().optional(),
  validUntil: z.coerce.date().nullable().optional(),
}).strict();

const schema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  artist: z.string().trim().min(1).max(200).optional(),
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u).optional(),
  releaseYear: z.number().int().min(1000).max(3000).nullable().optional(),
  album: z.string().trim().max(200).nullable().optional(),
  externalUrl: webUrl.nullable().optional(),
  youtubeVideoId: z.string().trim().regex(/^[A-Za-z0-9_-]{11}$/u, "YouTube video ID must be exactly 11 characters").nullable().optional(),
  artworkUrl: artworkUrl.nullable().optional(),
  answerVariants: z.array(z.string().trim().min(1).max(200)).max(30).optional(),
  artistAliases: z.array(z.string().trim().min(1).max(200)).max(30).optional(),
  genres: z.array(z.string().trim().min(1).max(64)).min(1).max(10).optional(),
  rights: rightsSchema.optional(),
}).strict().refine((input) => Object.keys(input).length > 0, "At least one catalogue field is required");

function normalizedUnique(values: readonly string[], label: string): { normalized: string; value: string }[] | string {
  const seen = new Set<string>();
  const result: { normalized: string; value: string }[] = [];
  for (const value of values) {
    const normalized = normalizeCatalogueText(value);
    if (!normalized) return `${label} cannot contain punctuation-only values`;
    if (seen.has(normalized)) return `${label} contains semantic duplicates`;
    seen.add(normalized);
    result.push({ normalized, value });
  }
  return result;
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = rejectUnauthenticatedAdmin(request, true);
  if (denied) return denied;
  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success) return validationError(parsed.error);
  const { id } = await params;
  const db = await database();
  const existing = await db.song.findUnique({
    where: { id },
    include: { artist: { include: { aliases: true } }, answerVariants: true },
  });
  if (!existing) return noStoreJson({ error: { code: "NOT_FOUND", message: "Song not found" } }, { status: 404 });
  const input = parsed.data;
  const publishedRevision = await db.arrangementRevision.findFirst({
    where: { arrangement: { songId: id }, publishedAt: { not: null } },
    select: { id: true },
  });
  if (publishedRevision) {
    return noStoreJson({
      error: {
        code: "IMMUTABLE_PUBLISHED_CATALOGUE",
        message: "Published song, artist, answer, rights, and display metadata are immutable; create a new draft instead",
      },
    }, { status: 409 });
  }
  if (input.artistAliases !== undefined || (input.artist !== undefined
    && normalizeCatalogueText(input.artist) === existing.artist.normalizedName
    && input.artist !== existing.artist.name)) {
    const targetArtist = input.artist === undefined
      ? existing.artist
      : await db.artist.findFirst({ where: { normalizedName: normalizeCatalogueText(input.artist) } });
    if (targetArtist) {
      const publishedArtistUse = await db.arrangementRevision.findFirst({
        where: { publishedAt: { not: null }, arrangement: { song: { artistId: targetArtist.id } } },
        select: { id: true },
      });
      if (publishedArtistUse) {
        return noStoreJson({
          error: { code: "IMMUTABLE_PUBLISHED_CATALOGUE", message: "An artist used by published content cannot be renamed or have aliases replaced" },
        }, { status: 409 });
      }
    }
  }
  const title = input.title ?? existing.title;
  const suppliedVariants = input.answerVariants === undefined ? undefined : normalizedUnique(input.answerVariants, "Accepted answers");
  if (typeof suppliedVariants === "string") return noStoreJson({ error: { code: "BAD_REQUEST", message: suppliedVariants } }, { status: 422 });
  const suppliedArtistAliases = input.artistAliases === undefined ? undefined : normalizedUnique(input.artistAliases, "Artist aliases");
  if (typeof suppliedArtistAliases === "string") return noStoreJson({ error: { code: "BAD_REQUEST", message: suppliedArtistAliases } }, { status: 422 });
  if (suppliedArtistAliases?.some((alias) => alias.normalized === normalizeCatalogueText(input.artist ?? existing.artist.name))) {
    return noStoreJson({ error: { code: "BAD_REQUEST", message: "Artist aliases cannot duplicate the display artist" } }, { status: 422 });
  }
  const suppliedGenres = input.genres === undefined ? undefined : normalizedUnique(input.genres, "Genres");
  if (typeof suppliedGenres === "string") return noStoreJson({ error: { code: "BAD_REQUEST", message: suppliedGenres } }, { status: 422 });
  if (input.slug && input.slug !== existing.slug) {
    const slugOwner = await db.song.findUnique({ where: { slug: input.slug }, select: { id: true } });
    if (slugOwner) return noStoreJson({ error: { code: "BAD_REQUEST", message: "That song slug is already in use" } }, { status: 409 });
  }
  const releaseYearChanged = input.releaseYear !== undefined && input.releaseYear !== existing.releaseYear;
  const youtubeVideoIdChanged = input.youtubeVideoId !== undefined && input.youtubeVideoId !== existing.youtubeVideoId;
  const externalUrlChanged = input.externalUrl !== undefined && input.externalUrl !== existing.externalUrl;
  const titleChanged = input.title !== undefined && input.title !== existing.title;
  const primaryArtistChanged = input.artist !== undefined && input.artist !== existing.artist.name;
  const previousWithoutOldTitle = existing.answerVariants
    .filter((variant) => variant.kind === "TITLE" && variant.normalizedValue !== existing.normalizedTitle)
    .map((variant) => ({ normalized: variant.normalizedValue, value: variant.value }));
  const requestedVariants = suppliedVariants ?? previousWithoutOldTitle;
  const effectiveVariants = new Map<string, string>([[normalizeCatalogueText(title), title]]);
  requestedVariants.forEach((variant) => effectiveVariants.set(variant.normalized, variant.value));
  const existingTitleVariantKeys = existing.answerVariants
    .filter((variant) => variant.kind === "TITLE")
    .map((variant) => variant.normalizedValue)
    .sort();
  const nextTitleVariantKeys = [...effectiveVariants.keys()].sort();
  const titleVariantsChanged = nextTitleVariantKeys.length !== existingTitleVariantKeys.length
    || nextTitleVariantKeys.some((variant, index) => variant !== existingTitleVariantKeys[index]);
  const baseAssociationChanges = {
    title: titleChanged,
    titleVariants: titleVariantsChanged,
    primaryArtist: primaryArtistChanged,
    releaseYear: releaseYearChanged,
    videoId: youtubeVideoIdChanged,
    externalUrl: externalUrlChanged,
  };

  await db.$transaction(async (transaction) => {
    let artistId = existing.artistId;
    let targetArtistAliases = existing.artist.aliases.map((alias) => alias.normalizedValue).sort();
    if (input.artist !== undefined) {
      const normalizedName = normalizeCatalogueText(input.artist);
      const matchingArtist = await transaction.artist.findFirst({
        where: { normalizedName },
        include: { aliases: true },
      });
      if (matchingArtist) {
        artistId = matchingArtist.id;
        targetArtistAliases = matchingArtist.aliases.map((alias) => alias.normalizedValue).sort();
        if (matchingArtist.id === existing.artistId && matchingArtist.name !== input.artist) {
          await transaction.song.updateMany({
            where: { artistId: matchingArtist.id },
            data: resetYouTubeStatisticsWhenAssociationChanges({ primaryArtist: true }),
          });
          await transaction.artist.update({ where: { id: matchingArtist.id }, data: { name: input.artist } });
        }
      } else {
        artistId = (await transaction.artist.create({ data: { name: input.artist, normalizedName } })).id;
        targetArtistAliases = [];
      }
    }
    const nextArtistAliases = suppliedArtistAliases?.map((alias) => alias.normalized).sort();
    const artistAliasesChanged = nextArtistAliases !== undefined && (
      nextArtistAliases.length !== targetArtistAliases.length
      || nextArtistAliases.some((alias, index) => alias !== targetArtistAliases[index])
    );
    const youtubeAssociationReset = resetYouTubeStatisticsWhenAssociationChanges({
      ...baseAssociationChanges,
      artistAliases: artistAliasesChanged,
    });
    if (suppliedArtistAliases) {
      if (artistAliasesChanged) {
        await transaction.song.updateMany({
          where: { artistId },
          data: resetYouTubeStatisticsWhenAssociationChanges({ artistAliases: true }),
        });
      }
      await transaction.artistAlias.deleteMany({ where: { artistId } });
      if (suppliedArtistAliases.length) {
        await transaction.artistAlias.createMany({
          data: suppliedArtistAliases.map((alias) => ({ artistId, value: alias.value, normalizedValue: alias.normalized })),
        });
      }
    }

    await transaction.song.update({
      where: { id },
      data: {
        ...(input.title !== undefined ? { title, normalizedTitle: normalizeCatalogueText(title) } : {}),
        ...(input.slug !== undefined ? { slug: input.slug } : {}),
        ...(input.releaseYear !== undefined ? { releaseYear: input.releaseYear } : {}),
        ...(input.album !== undefined ? { album: input.album || null } : {}),
        ...(input.externalUrl !== undefined ? { externalUrl: input.externalUrl } : {}),
        ...(input.youtubeVideoId !== undefined ? { youtubeVideoId: input.youtubeVideoId } : {}),
        ...youtubeAssociationReset,
        ...(input.artworkUrl !== undefined ? { artworkPath: input.artworkUrl } : {}),
        ...(artistId !== existing.artistId ? { artistId } : {}),
      },
    });

    if (suppliedVariants || input.title !== undefined) {
      await transaction.answerVariant.deleteMany({ where: { songId: id } });
      await transaction.answerVariant.createMany({
        data: [...effectiveVariants].map(([normalizedValue, value]) => ({ songId: id, value, normalizedValue, kind: "TITLE" })),
      });
    }

    if (suppliedGenres) {
      const genreIds: string[] = [];
      for (const item of suppliedGenres) {
        const slug = item.normalized.replaceAll(" ", "-");
        const genre = await transaction.genre.upsert({
          where: { slug },
          create: { slug, label: item.value },
          update: {},
        });
        genreIds.push(genre.id);
      }
      await transaction.songGenre.deleteMany({ where: { songId: id } });
      await transaction.songGenre.createMany({ data: genreIds.map((genreId) => ({ songId: id, genreId })) });
    }

    if (input.rights) {
      const rights = {
        status: input.rights.status,
        sourceUrl: input.rights.sourceUrl ?? null,
        sourceLabel: input.rights.sourceLabel ?? null,
        jurisdiction: input.rights.jurisdiction ?? null,
        creatorOwner: input.rights.creatorOwner ?? null,
        arranger: input.rights.arranger ?? null,
        rationale: input.rights.rationale ?? null,
        licensor: input.rights.licensor ?? null,
        evidence: input.rights.evidence ?? null,
        validFrom: input.rights.validFrom ?? null,
        validUntil: input.rights.validUntil ?? null,
      };
      await transaction.rightsRecord.upsert({ where: { songId: id }, create: { songId: id, ...rights }, update: rights });
    }

    const materialEdit = input.title !== undefined
      || input.artist !== undefined
      || input.answerVariants !== undefined
      || input.artistAliases !== undefined
      || input.genres !== undefined
      || input.rights !== undefined
      || releaseYearChanged
      || youtubeVideoIdChanged
      || externalUrlChanged;
    if (materialEdit) {
      await transaction.validationReport.deleteMany({
        where: { revision: { arrangement: { songId: id } } },
      });
    }
  });
  const song = await db.song.findUniqueOrThrow({
    where: { id },
    include: {
      artist: { include: { aliases: true } },
      answerVariants: true,
      genres: { include: { genre: true } },
      rights: true,
      arrangements: true,
    },
  });
  return noStoreJson(adminSongDto(song));
}
