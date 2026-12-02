import { createHash } from "node:crypto";
import { readFile, readdir, realpath } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import { productConfig } from "@/config/product";
import {
  createHostedPrivateLibraryPlan, hostedPrivateCandidateIsEligible,
  hostedPrivateSourceFingerprint, orderHostedPrivateCandidates,
  type HostedPrivateCandidate, type HostedPrivateLiveStatistics,
} from "@/lib/catalog/private-library-hosting";
import { planProductionDraftBundle, verifyReviewedHybridRecreation } from "@/lib/catalog/private-library-production-bundle";
import { genericPrivateLibraryHints } from "@/lib/catalog/private-library-seed";
import { privateLibrarySeparationCheckpointSchema } from "@/lib/catalog/private-library-separation";
import { reviewedCatalogueApprovalFingerprint, reviewedYouTubeCorpusFileSchema } from "@/lib/catalog/youtube-corpus";
import { youtubeVideoMatchesSong } from "@/lib/catalog/youtube-association";
import { inspectPcmWav } from "@/lib/server/wav";

export const HUMMING_ROOT = "var/private-library/humming";
export const HUMMING_TOOL = "tools/symbolic-recreation/symbolic_recreation/humming.py";
const hash = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const json = async (file: string) => JSON.parse(await readFile(file, "utf8")) as unknown;
const sha = z.string().regex(/^[a-f\d]{64}$/u);

export const hummingReceiptSchema = z.object({
  renderer: z.literal("musicue-hummed-arrangement-v1"),
  containsSourceAudio: z.literal(false),
  videoId: z.string().regex(/^[A-Za-z0-9_-]{11}$/u),
  backingArtifactFingerprint: sha,
  analysisSha256: sha,
  toolSha256: sha,
  librosaVersion: z.string().min(1),
  commonGain: z.number().finite().positive(),
  melodySha256: sha,
  noteCount: z.number().int().positive(),
  melodySeconds: z.number().min(3).max(24),
  outputs: z.array(z.object({
    slot: z.number().int().min(1).max(6),
    role: z.enum(["drums", "bass", "accompaniment", "lead"]),
    label: z.string().min(1),
    fileName: z.string().regex(/^\d{2}-(?:drums|bass|accompaniment|lead)\.wav$/u),
    bytes: z.number().int().positive().max(productConfig.limits.maxStemBytes),
    sha256: sha,
    rmsDbfs: z.number().finite().min(-50).max(0),
    peak: z.number().positive().max(0.900001),
  }).strict()).min(2).max(4),
}).strict().superRefine((receipt, context) => {
  const order = ["drums", "bass", "accompaniment", "lead"];
  receipt.outputs.forEach((output, index) => {
    if (output.slot !== index + 1 || (index > 0 && order.indexOf(output.role) <= order.indexOf(receipt.outputs[index - 1]!.role))) {
      context.addIssue({ code: "custom", message: "Hummed cues must use contiguous slots and canonical role order." });
    }
  });
  if (receipt.outputs.at(-1)?.role !== "lead" || receipt.outputs.at(-1)?.label !== "Hummed melody") {
    context.addIssue({ code: "custom", message: "The final cue must be the reconstructed hummed melody." });
  }
});

async function currentRecreations(projectRoot: string, videoId?: string) {
  const readiness = await planProductionDraftBundle({ projectRoot });
  const reviewed = reviewedYouTubeCorpusFileSchema.parse(await json(path.join(projectRoot, "var/private-library/reviewed.v1.json")));
  const candidates = [];
  for (const report of readiness.report.candidates) {
    if (videoId && report.youtubeVideoId !== videoId) continue;
    if (!hostedPrivateCandidateIsEligible(report)) continue;
    const review = reviewed.records.find((record) => record.decision === "APPROVED" && record.identity.videoId === report.youtubeVideoId);
    if (!review || review.decision !== "APPROVED") continue;
    const recreation = await verifyReviewedHybridRecreation(path.join(projectRoot, "var/private-library/recreations/hybrid", report.youtubeVideoId));
    if (recreation.artifactFingerprint !== report.artifactFingerprint) throw new Error("Backing recreation changed during planning.");
    candidates.push({ review, recreation, report });
  }
  if (videoId && candidates.length !== 1) throw new Error(`No verified reconstruction for ${videoId}.`);
  return { readiness, candidates };
}

export async function prepareHummingJobs(projectRoot = process.cwd(), videoId?: string) {
  const { candidates } = await currentRecreations(projectRoot, videoId);
  const checkpointRoot = path.join(projectRoot, "var/media/private/checkpoints");
  const checkpoints = [];
  for (const directory of await readdir(checkpointRoot, { withFileTypes: true })) {
    if (!directory.isDirectory()) continue;
    for (const file of await readdir(path.join(checkpointRoot, directory.name))) {
      if (file.endsWith(".json")) checkpoints.push(privateLibrarySeparationCheckpointSchema.parse(await json(path.join(checkpointRoot, directory.name, file))));
    }
  }
  const jobs = [];
  for (const candidate of candidates) {
    const id = candidate.review.identity.videoId;
    const checkpoint = checkpoints.find((entry) => entry.youtubeVideoId === id
      && entry.inputFingerprint === candidate.recreation.manifest.separationCheckpoint.inputFingerprint);
    const vocals = checkpoint?.arrangement.stems.find((stem) => stem.role === "vocals");
    if (!vocals) throw new Error(`No source-bound melody analysis for ${id}.`);
    const mediaRoot = await realpath(path.join(projectRoot, "var/media/private"));
    const analysisPath = await realpath(path.join(projectRoot, "var/media", vocals.storageKey));
    if (!analysisPath.startsWith(`${mediaRoot}${path.sep}`)) throw new Error("Melody analysis escaped the private media root.");
    if (hash(await readFile(analysisPath)) !== vocals.sha256) throw new Error("Melody analysis bytes changed.");
    jobs.push({
      videoId: id, analysisPath, analysisSha256: vocals.sha256,
      backingArtifactFingerprint: candidate.recreation.artifactFingerprint,
      backing: candidate.recreation.stems.filter((stem) => stem.role !== "lead"),
    });
  }
  return jobs;
}

export async function verifyHummedRecreation(directory: string, expected: {
  videoId: string; backingArtifactFingerprint: string; toolSha256: string; analysisSha256: string;
}): Promise<HostedPrivateCandidate["recreation"]> {
  const receiptBytes = await readFile(path.join(directory, "receipt.json"));
  const receipt = hummingReceiptSchema.parse(JSON.parse(receiptBytes.toString("utf8")) as unknown);
  if (receipt.videoId !== expected.videoId || receipt.backingArtifactFingerprint !== expected.backingArtifactFingerprint
    || receipt.toolSha256 !== expected.toolSha256 || receipt.analysisSha256 !== expected.analysisSha256) throw new Error("Humming provenance changed; rebuild before hosting.");
  const melodyBytes = await readFile(path.join(directory, "melody.json"));
  if (hash(melodyBytes) !== receipt.melodySha256) throw new Error("Hummed melody note events changed.");
  const notes = z.array(z.object({ start: z.number().min(0).max(24), end: z.number().min(0).max(24), pitch: z.number().int().min(36).max(84) }).strict()).parse(JSON.parse(melodyBytes.toString("utf8")));
  if (notes.length !== receipt.noteCount || notes.some((note, i) => note.end <= note.start || (i > 0 && note.start < notes[i - 1]!.end))) throw new Error("Invalid hummed note timeline.");
  const stems: HostedPrivateCandidate["recreation"]["stems"] = [];
  for (const output of receipt.outputs) {
    const sourcePath = path.join(directory, output.fileName);
    const bytes = await readFile(sourcePath);
    const metadata = inspectPcmWav(bytes);
    if (metadata.checksumSha256 !== output.sha256 || metadata.bytes !== output.bytes
      || metadata.channels !== 2 || metadata.bitsPerSample !== 24
      || metadata.sampleRate !== 44_100 || metadata.frameCount !== 1_058_400) throw new Error("Hummed arrangement WAV failed verification.");
    stems.push({ sourcePath, slot: output.slot, role: output.role, label: output.label,
      bytes: metadata.bytes, sha256: metadata.checksumSha256, sampleRate: 44_100,
      channels: 2, bitsPerSample: 24, frameCount: 1_058_400, durationMs: 24_000,
      waveformPeaks: metadata.waveformPeaks });
  }
  return { artifactFingerprint: hash(receiptBytes), stems };
}

export async function planHostedHumming(input: {
  projectRoot?: string; videoId?: string; limit?: number;
  fetchYouTubeStatistics: (videoId: string) => Promise<HostedPrivateLiveStatistics>;
}) {
  const root = input.projectRoot ?? process.cwd();
  const { readiness, candidates } = await currentRecreations(root, input.videoId);
  const toolSha256 = hash(await readFile(path.join(root, HUMMING_TOOL)));
  const planned: HostedPrivateCandidate[] = [];
  for (const candidate of candidates) {
    const videoId = candidate.review.identity.videoId;
    const recreation = await verifyHummedRecreation(path.join(root, HUMMING_ROOT, videoId), {
      videoId, toolSha256, backingArtifactFingerprint: candidate.recreation.artifactFingerprint,
      analysisSha256: candidate.recreation.manifest.separationCheckpoint.stems.find((stem) => stem.role === "vocals")?.sha256 ?? "",
    });
    const youtube = await input.fetchYouTubeStatistics(videoId);
    const review = candidate.review;
    if (youtube.videoId !== videoId || youtube.videoTitle !== review.identity.videoTitle || !youtubeVideoMatchesSong({
      songTitles: [review.song.title, ...review.song.titleAliases], artistNames: [review.song.artist, ...review.song.artistAliases],
      videoTitle: youtube.videoTitle, channelTitle: youtube.channelTitle,
    })) throw new Error(`Live song identity changed for ${videoId}.`);
    const catalogueApprovalFingerprint = reviewedCatalogueApprovalFingerprint(review);
    const hints = genericPrivateLibraryHints(review.song);
    planned.push({ youtubeVideoId: videoId, review, recreation, youtube, catalogueApprovalFingerprint, hints,
      blockers: candidate.report.blockers,
      sourceFingerprint: hostedPrivateSourceFingerprint({ artifactFingerprint: recreation.artifactFingerprint,
        catalogueApprovalFingerprint, scoring: productConfig.scoring, hints, assets: recreation.stems }) });
  }
  return createHostedPrivateLibraryPlan(orderHostedPrivateCandidates(planned).slice(0, input.limit ?? Infinity),
    !input.videoId && input.limit === undefined, readiness.report.summary);
}
