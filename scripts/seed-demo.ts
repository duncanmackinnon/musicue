import { readFile } from "node:fs/promises";
import path from "node:path";
import { Temporal } from "@js-temporal/polyfill";
import { productConfig } from "../src/config/product";
import { DEMO_PUZZLES } from "../src/data/demo-catalogue";
import { normalizeCatalogueText } from "../src/lib/catalog/normalize";
import { database, disconnectDatabaseForTests } from "../src/lib/server/db-core";

type ManifestStem = {
  slot: number;
  storageKey: string;
  relativePath: string;
  sha256: string;
  bytes: number;
  sampleRate: number;
  frameCount: number;
  durationSeconds: number;
  waveformPeaks: number[];
};

type Manifest = {
  puzzles: Array<{ slug: string; stems: ManifestStem[] }>;
};

function dateKeys(count: number): string[] {
  const timeZone = process.env.PUZZLE_TIME_ZONE ?? productConfig.canonicalTimeZone;
  const today = Temporal.Now.instant().toZonedDateTimeISO(timeZone).toPlainDate();
  return Array.from({ length: count }, (_, index) => today.add({ days: index }).toString());
}

function fixtureLocation(stem: ManifestStem): { storageKey: string; storageKind: string } {
  return { storageKey: stem.storageKey, storageKind: "FILESYSTEM" };
}

async function main() {
  const upload = process.argv.includes("--upload");
  if (process.env.ALLOW_DEMO_CATALOGUE !== "true") {
    throw new Error("Demo seeding is disabled. Set ALLOW_DEMO_CATALOGUE=true only in a disposable automated-test environment.");
  }
  if (upload) {
    throw new Error("Test fixtures cannot be uploaded to remote Blob storage.");
  }
  const configuredMediaRoot = (process.env.MEDIA_ROOT ?? "var/media").replaceAll("\\", "/").replace(/^\.\//u, "");
  if (!configuredMediaRoot || configuredMediaRoot.split("/").includes("..") || path.isAbsolute(configuredMediaRoot)) {
    throw new Error("MEDIA_ROOT must be a project-relative path without parent traversal");
  }
  const manifestPath = path.join(process.cwd(), configuredMediaRoot, "demo", "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Manifest;
  const db = await database();
  const revisionIds: string[] = [];

  for (const puzzle of DEMO_PUZZLES) {
    const generated = manifest.puzzles.find((item) => item.slug === puzzle.slug);
    if (!generated || generated.stems.length !== puzzle.stems.length) {
      throw new Error(`Audio manifest is incomplete for ${puzzle.slug}; run pnpm audio:generate`);
    }
    const artistKey = normalizeCatalogueText(puzzle.artist);
    const artist = await db.artist.findFirst({ where: { normalizedName: artistKey } }) ?? await db.artist.create({
      data: { name: puzzle.artist, normalizedName: artistKey },
    });
    for (const alias of puzzle.artistAliases) {
      const normalizedValue = normalizeCatalogueText(alias);
      await db.artistAlias.upsert({
        where: { artistId_normalizedValue: { artistId: artist.id, normalizedValue } },
        create: { artistId: artist.id, value: alias, normalizedValue },
        update: { value: alias },
      });
    }
    const genreSlug = normalizeCatalogueText(puzzle.genre).replaceAll(" ", "-");
    const genre = await db.genre.upsert({
      where: { slug: genreSlug },
      create: { slug: genreSlug, label: puzzle.genre },
      update: { label: puzzle.genre },
    });
    const song = await db.song.upsert({
      where: { slug: puzzle.slug },
      create: {
        slug: puzzle.slug,
        title: puzzle.title,
        normalizedTitle: normalizeCatalogueText(puzzle.title),
        artistId: artist.id,
        releaseYear: puzzle.releaseYear,
        artworkPath: puzzle.cover.path,
        demo: true,
        genres: { create: { genreId: genre.id } },
        rights: { create: puzzle.rights },
      },
      update: {
        title: puzzle.title,
        normalizedTitle: normalizeCatalogueText(puzzle.title),
        artistId: artist.id,
        releaseYear: puzzle.releaseYear,
        artworkPath: puzzle.cover.path,
        demo: true,
      },
    });
    const variants = [...new Map(puzzle.aliases.map((value) => [normalizeCatalogueText(value), value])).entries()];
    for (const [normalizedValue, value] of variants) {
      await db.answerVariant.upsert({
        where: { songId_normalizedValue: { songId: song.id, normalizedValue } },
        create: { songId: song.id, value, normalizedValue, kind: "TITLE" },
        update: { value, kind: "TITLE" },
      });
    }
    await db.rightsRecord.upsert({
      where: { songId: song.id },
      create: { songId: song.id, ...puzzle.rights },
      update: puzzle.rights,
    });
    const arrangement = await db.arrangement.upsert({
      where: { publicKey: `demo-${puzzle.slug}` },
      create: { publicKey: `demo-${puzzle.slug}`, songId: song.id, status: "PUBLISHED", difficulty: puzzle.difficulty },
      update: { songId: song.id, status: "PUBLISHED", difficulty: puzzle.difficulty },
    });
    let revision = await db.arrangementRevision.findUnique({
      where: { arrangementId_revisionNumber: { arrangementId: arrangement.id, revisionNumber: 1 } },
    });
    if (!revision) {
      revision = await db.arrangementRevision.create({
        data: {
          arrangementId: arrangement.id,
          revisionNumber: 1,
          durationMs: puzzle.durationSeconds * 1000,
          sampleRate: 44_100,
          syncConfirmedAt: new Date(),
          publishedAt: new Date(),
        },
      });
      for (const [index, stemDefinition] of puzzle.stems.entries()) {
        const stem = generated.stems.find((item) => item.slot === stemDefinition.slot);
        if (!stem) throw new Error(`Missing stem ${stemDefinition.slot} for ${puzzle.slug}`);
        const location = fixtureLocation(stem);
        const asset = await db.mediaAsset.upsert({
          where: { storageKey: location.storageKey },
          create: {
            ...location,
            bytes: stem.bytes,
            checksumSha256: stem.sha256,
            sampleRate: stem.sampleRate,
            frameCount: stem.frameCount,
            durationMs: Math.round(stem.durationSeconds * 1000),
            waveformJson: JSON.stringify(stem.waveformPeaks),
          },
          update: {},
        });
        await db.stem.create({
          data: {
            revisionId: revision.id,
            mediaAssetId: asset.id,
            slot: stemDefinition.slot,
            instrument: stemDefinition.instrument,
            label: stemDefinition.label,
          },
        });
        if (index === puzzle.stems.length - 1) {
          for (const [hintIndex, hint] of puzzle.hints.entries()) {
            await db.hint.create({ data: { revisionId: revision.id, position: hintIndex + 1, ...hint } });
          }
        }
      }
    }
    revisionIds.push(revision.id);
  }

  const pack = await db.pack.upsert({
    where: { slug: "demo-classics" },
    create: { slug: "demo-classics", title: "Demo Classics", description: "Five freshly synthesized public-domain arrangements.", published: true },
    update: { published: true },
  });
  const itemCount = await db.packItem.count({ where: { packId: pack.id } });
  if (itemCount === 0) {
    for (const [position, revisionId] of revisionIds.entries()) {
      await db.packItem.create({ data: { packId: pack.id, revisionId, position } });
    }
  }

  const dates = dateKeys(revisionIds.length);
  let nextNumber = (await db.dailyPuzzle.findFirst({ orderBy: { puzzleNumber: "desc" }, select: { puzzleNumber: true } }))?.puzzleNumber ?? 0;
  for (const [index, revisionId] of revisionIds.entries()) {
    const dateKey = dates[index]!;
    const existing = await db.dailyPuzzle.findUnique({ where: { dateKey } });
    if (existing) continue;
    nextNumber += 1;
    await db.dailyPuzzle.create({ data: { dateKey, revisionId, puzzleNumber: nextNumber, published: true } });
  }

  console.log(`Seeded ${revisionIds.length} automated-test fixture puzzles (local filesystem media).`);
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectDatabaseForTests();
  });
