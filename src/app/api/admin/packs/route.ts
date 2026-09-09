import type { NextRequest } from "next/server";
import { z } from "zod";
import { rejectUnauthenticatedAdmin } from "@/lib/server/admin-api";
import { database } from "@/lib/server/db";
import { noStoreJson, readJson, validationError } from "@/lib/server/http";
import { adminPackDto } from "@/lib/server/admin-dto";
import { currentPlayerRevisionWhere } from "@/lib/server/publication-access";
import { playerAccessForRequest } from "@/lib/server/player-access";

export const runtime = "nodejs";
const packSchema = z.object({
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u),
  title: z.string().trim().min(1).max(100).optional(),
  name: z.string().trim().min(1).max(100).optional(),
  description: z.string().trim().max(500).optional(),
  published: z.boolean().default(false),
  revisionIds: z.array(z.string().min(1)).max(100).default([]),
}).refine((value) => Boolean(value.title || value.name), { message: "Pack name is required", path: ["name"] })
  .refine((value) => !value.published || value.revisionIds.length > 0, { message: "Published packs require at least one item", path: ["revisionIds"] });

export async function GET(request: NextRequest) {
  const denied = rejectUnauthenticatedAdmin(request);
  if (denied) return denied;
  const db = await database();
  const access = playerAccessForRequest(request);
  const [packs, revisions] = await Promise.all([
    db.pack.findMany({
      include: { items: { include: { revision: { include: { arrangement: { include: { song: { include: { artist: true } } } } } } }, orderBy: { position: "asc" } } },
      orderBy: { title: "asc" },
    }),
    db.arrangementRevision.findMany({
      where: currentPlayerRevisionWhere(access),
      include: { arrangement: { include: { song: { include: { artist: true } } } } },
      orderBy: { createdAt: "asc" },
    }),
  ]);
  return noStoreJson({
    packs: packs.map(adminPackDto),
    availableArrangements: revisions.map((revision) => ({
      id: revision.id,
      arrangementId: revision.arrangement.id,
      title: revision.arrangement.song.title,
      artist: revision.arrangement.song.artist.name,
      revision: revision.revisionNumber,
    })),
  });
}

export async function POST(request: NextRequest) {
  const denied = rejectUnauthenticatedAdmin(request, true);
  if (denied) return denied;
  const parsed = packSchema.safeParse(await readJson(request));
  if (!parsed.success) return validationError(parsed.error);
  if (parsed.data.published) {
    return noStoreJson({
      error: { code: "PUBLICATION_BLOCKED", message: "Save the draft, then use the validation-bound pack publish action" },
    }, { status: 422 });
  }
  const db = await database();
  const title = parsed.data.title ?? parsed.data.name!;
  const pack = await db.pack.upsert({
    where: { slug: parsed.data.slug },
    create: {
      slug: parsed.data.slug,
      title,
      description: parsed.data.description,
      published: parsed.data.published,
      items: { create: parsed.data.revisionIds.map((revisionId, position) => ({ revisionId, position })) },
    },
    update: {
      title,
      description: parsed.data.description,
      published: parsed.data.published,
      items: { deleteMany: {}, create: parsed.data.revisionIds.map((revisionId, position) => ({ revisionId, position })) },
    },
    include: { items: { include: { revision: { include: { arrangement: { include: { song: { include: { artist: true } } } } } } }, orderBy: { position: "asc" } } },
  });
  return noStoreJson(adminPackDto(pack), { status: 201 });
}
