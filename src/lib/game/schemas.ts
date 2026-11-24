import { z } from "zod";

export const attemptMutationSchema = z.object({
  requestId: z.string().min(8).max(128),
  expectedVersion: z.number().int().nonnegative(),
});

export const revealMutationSchema = attemptMutationSchema.extend({
  giveUp: z.boolean().optional().default(false),
});

export const guessMutationSchema = attemptMutationSchema.extend({
  text: z.string().trim().min(1).max(160).optional(),
  candidateToken: z.string().min(16).max(2048).optional(),
}).refine((value) => Boolean(value.text || value.candidateToken), {
  message: "Provide text or candidateToken",
});

export const practiceSelectionSchema = z.object({
  minimumViews: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  genre: z.string().trim().max(64).optional(),
  decade: z.number().int().min(1000).max(3000).optional(),
  difficulty: z.string().trim().max(32).optional(),
  packSlug: z.string().trim().max(100).optional(),
  instrumentCount: z.number().int().min(2).max(6).optional(),
  completion: z.enum(["ALL", "UNPLAYED", "COMPLETED"]).default("ALL"),
  excludeRevisionIds: z.array(z.string().min(1)).max(500).default([]),
}).default({ excludeRevisionIds: [], completion: "ALL" });

export const partySessionSchema = z.object({
  rounds: z.number().int().min(1).max(10),
  packSlug: z.string().trim().max(100).optional(),
});

export const adminLoginSchema = z.object({
  password: z.string().min(1).max(1024),
});
