import { createHash, randomUUID } from "node:crypto";
import { readFile, mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { z } from "zod";

import { privateLibraryInventorySourceSchema } from "./private-library-inventory";
import {
  findMidiClassificationReviews,
  midiClassificationReceiptSchema,
  midiClassificationResolutionSchema,
  persistMidiClassificationReview,
  symbolicRunnerProvenanceFingerprint,
} from "./private-library-midi-classification-review";
import {
  buildMultipassRunnerInvocation,
  buildSymbolicRenderInvocation,
  prepareSymbolicMultipassSource,
  readSymbolicJson,
  symbolicMultipassSettingsSchema,
  verifyMultipassRunnerOutput,
  verifySymbolicRenderOutput,
  type MultipassRunnerReceipt,
  type SymbolicMultipassSettings,
  type VerifiedSymbolicStem,
} from "./private-library-symbolic-multipass";
import {
  runBoundedProcess,
  type ProcessInvocation,
  type ProcessResult,
} from "./private-library-symbolic-pilot";

const youtubeVideoIdSchema = z.string().regex(/^[A-Za-z0-9_-]{11}$/u);
const sha256Schema = z.string().regex(/^[a-f\d]{64}$/u);
const isoTimestampSchema = z.string().datetime({ offset: true });
const sourceRoleSchema = z.enum(["drums", "bass", "other", "vocals"]);
const outputRoleSchema = z.enum(["drums", "bass", "accompaniment", "lead"]);
const dtypeSchema = z.enum(["float16", "float32", "bfloat16"]);

const SOURCE_ROLES = ["drums", "bass", "other", "vocals"] as const;
const OUTPUT_ROLE_BY_SOURCE = {
  drums: "drums",
  bass: "bass",
  other: "accompaniment",
  vocals: "lead",
} as const;

const ROLE_INSTRUMENTS = {
  drums: ["drums"],
  bass: ["acoustic_bass", "electric_bass"],
  other: [
    "acoustic_piano",
    "electric_piano",
    "chromatic_percussion",
    "organ",
    "acoustic_guitar",
    "clean_electric_guitar",
    "distorted_electric_guitar",
    "violin",
    "viola",
    "cello",
    "orchestral_harp",
    "timpani",
    "string_ensemble",
    "synth_strings",
    "orchestra_hit",
    "trumpet",
    "trombone",
    "tuba",
    "french_horn",
    "brass_section",
    "soprano_and_alto_sax",
    "tenor_sax",
    "baritone_sax",
    "oboe",
    "english_horn",
    "bassoon",
    "clarinet",
    "flutes",
    "synth_pad",
  ],
  vocals: ["voice"],
} as const;

const ACCOMPANIMENT_FAMILIES = {
  piano: ["acoustic_piano", "electric_piano"],
  chromatic_percussion: ["chromatic_percussion"],
  organ: ["organ"],
  guitar: [
    "acoustic_guitar",
    "clean_electric_guitar",
    "distorted_electric_guitar",
  ],
  bowed_strings: ["violin", "viola", "cello"],
  harp: ["orchestral_harp"],
  orchestral_percussion: ["timpani", "orchestra_hit"],
  string_ensemble: ["string_ensemble", "synth_strings"],
  brass: ["trumpet", "trombone", "tuba", "french_horn", "brass_section"],
  saxophone: ["soprano_and_alto_sax", "tenor_sax", "baritone_sax"],
  woodwind_reed: ["oboe", "english_horn", "bassoon", "clarinet"],
  flute: ["flutes"],
  synth_pad: ["synth_pad"],
} as const;

const familySchema = z.enum([
  "piano",
  "chromatic_percussion",
  "organ",
  "guitar",
  "bowed_strings",
  "harp",
  "orchestral_percussion",
  "string_ensemble",
  "brass",
  "saxophone",
  "woodwind_reed",
  "flute",
  "synth_pad",
]);
type Family = z.infer<typeof familySchema>;

const uniqueStrings = (minimum = 0) => z.array(z.string().min(1)).min(minimum)
  .refine((items) => new Set(items).size === items.length, "items must be unique");
const uniqueFamilies = z.array(z.union([familySchema, z.literal("drums")]))
  .refine((items) => new Set(items).size === items.length, "families must be unique");

const FAMILY_BY_INSTRUMENT = new Map<string, Family>(
  Object.entries(ACCOMPANIMENT_FAMILIES).flatMap(([family, instruments]) =>
    instruments.map((instrument) => [instrument, family as Family] as const),
  ),
);

const commonSettingsShape = {
  pipelineVersion: z.literal(2),
  durationSeconds: z.literal(24),
  sampleRateHz: z.literal(44_100),
  device: z.string().min(1).max(128),
  cfgCoef: z.number().finite().min(0.1).max(4),
};

const smallStageSchema = z.object({
  model: z.literal("small"),
  dtype: dtypeSchema,
  beamSize: z.number().int().min(1).max(8),
}).strict();

export const symbolicRecreationSettingsSchema = z.discriminatedUnion("profile", [
  z.object({
    ...commonSettingsShape,
    profile: z.literal("small"),
    baseline: smallStageSchema,
  }).strict(),
  z.object({
    ...commonSettingsShape,
    profile: z.literal("hybrid"),
    baseline: smallStageSchema,
    refinement: z.object({
      model: z.literal("medium"),
      dtype: dtypeSchema,
      beamSize: z.number().int().min(1).max(8),
      roles: z.tuple([z.literal("drums"), z.literal("other")]),
    }).strict(),
    familyPolicy: z.literal("small-decoded-family-v1"),
    ambiguityPolicy: z.literal("keep-small-role"),
  }).strict(),
]);

export type SymbolicRecreationSettings = z.infer<
  typeof symbolicRecreationSettingsSchema
>;

const deviceReceiptSchema = z.object({
  requested: z.string().min(1),
  resolved: z.string().min(1),
  name: z.string().min(1),
  cuda_available: z.boolean(),
  cuda_runtime: z.string().min(1).nullable(),
}).strict();

const modelReceiptSchema = z.object({
  family: z.literal("MuScriptor"),
  variant: z.enum(["small", "medium"]),
  repository: z.string().min(1),
  license: z.literal("CC-BY-NC-4.0"),
  weights_sha256: sha256Schema,
  dtype: dtypeSchema,
  beam_size: z.number().int().min(1).max(8),
  cfg_coef: z.number().finite().min(0.1).max(4),
  device: deviceReceiptSchema,
}).strict();

const percussionRescueModelSchema = z.object({
  protocol_version: z.literal(1),
  role: z.literal("drums"),
  input: z.object({
    bytes: z.number().int().positive().safe(),
    sha256: sha256Schema,
  }).strict(),
  provider: z.object({
    family: z.literal("Omnizart"),
    version: z.literal("0.6.3"),
    repository: z.literal("Music-and-Culture-Technology-Lab/omnizart"),
    repository_url: z.literal("https://github.com/Music-and-Culture-Technology-Lab/omnizart"),
    commit: z.literal("bcd8cb44d4da66ce87df10b6abee5c35a8cc2886"),
    license: z.literal("MIT"),
    license_url: z.literal("https://github.com/Music-and-Culture-Technology-Lab/omnizart/blob/bcd8cb44d4da66ce87df10b6abee5c35a8cc2886/LICENSE"),
  }).strict(),
  model: z.object({
    name: z.literal("drum_keras"),
    release_tag: z.literal("checkpoints-20211001"),
    release_url: z.literal("https://github.com/Music-and-Culture-Technology-Lab/omnizart/releases/tag/checkpoints-20211001"),
    files: z.tuple([
      z.object({
        path: z.literal("configurations.yaml"),
        bytes: z.literal(4_183),
        sha256: z.literal("2f7b0b0b7f41f324b8ac38e8cdd53df949a965f09d4ee1f7fb35bd9d76ae6755"),
      }).strict(),
      z.object({
        path: z.literal("saved_model.pb"),
        bytes: z.literal(1_829_175),
        sha256: z.literal("6536f2fd67472cf8fcaea89888410eb6c09b4e3ac72664cb9fffe7441aa6559b"),
      }).strict(),
      z.object({
        path: z.literal("variables/variables.index"),
        bytes: z.literal(5_018),
        sha256: z.literal("dde6e23dd1a5d2452a8c62cc08ea3e73b8a482d7f285103870587cf0ac958600"),
      }).strict(),
      z.object({
        path: z.literal("variables/variables.data-00000-of-00001"),
        bytes: z.literal(31_090_686),
        sha256: z.literal("9e5105215ec8bdee5ebba57c2eef8655a310de99da9f3169b3f857e2185ab464"),
      }).strict(),
    ]),
  }).strict(),
  mapping: z.object({
    profile: z.literal("omnizart-three-class-gm-v1"),
    instrument: z.literal("drums"),
    event_duration_seconds: z.literal(0.05),
    velocity: z.literal(100),
    gm: z.tuple([
      z.object({ source_class: z.literal("bass_drum"), gm_pitch: z.literal(35), gm_name: z.literal("Acoustic Bass Drum") }).strict(),
      z.object({ source_class: z.literal("snare"), gm_pitch: z.literal(38), gm_name: z.literal("Acoustic Snare") }).strict(),
      z.object({ source_class: z.literal("hihat"), gm_pitch: z.literal(42), gm_name: z.literal("Closed Hi-Hat") }).strict(),
    ]),
  }).strict(),
  adapter_sha256: sha256Schema,
  tools: z.object({
    python: z.string().min(1),
    tensorflow: z.string().min(1),
    pretty_midi: z.string().min(1),
  }).strict(),
  adapter_event_sha256: sha256Schema,
  hybrid_event_sha256: sha256Schema,
}).strict();

const vocalRescueModelSchema = z.object({
  protocol_version: z.literal(1),
  role: z.literal("vocals"),
  input: z.object({
    bytes: z.number().int().positive().safe(),
    sha256: sha256Schema,
  }).strict(),
  provider: z.object({
    family: z.literal("Spotify Basic Pitch"),
    version: z.literal("0.4.0"),
    repository: z.literal("spotify/basic-pitch"),
    repository_url: z.literal("https://github.com/spotify/basic-pitch"),
    commit: z.literal("9991303bba609a3b93089d13ec80d1d495083596"),
    license: z.literal("Apache-2.0"),
    license_url: z.literal("https://github.com/spotify/basic-pitch/blob/9991303bba609a3b93089d13ec80d1d495083596/LICENSE"),
    release_tag: z.literal("v0.4.0"),
    release_url: z.literal("https://github.com/spotify/basic-pitch/releases/tag/v0.4.0"),
  }).strict(),
  distribution: z.object({
    file_name: z.literal("basic_pitch-0.4.0-py2.py3-none-any.whl"),
    bytes: z.literal(758_279),
    sha256: z.literal("738adb503aae7fdfc7d1e1511aa0ce35052315f260a19531ef4c356708425db0"),
    url: z.literal("https://files.pythonhosted.org/packages/99/0e/3a36d22562daeb0ae3c78ac78da3f8dba96543c5576ed57d4acb8ddbab5b/basic_pitch-0.4.0-py2.py3-none-any.whl"),
  }).strict(),
  model: z.object({
    name: z.literal("ICASSP_2022"),
    serialization: z.literal("ONNX"),
    file: z.object({
      path: z.literal("basic_pitch/saved_models/icassp_2022/nmp.onnx"),
      bytes: z.literal(230_444),
      sha256: z.literal("2c3c1d144bfa61ad236e92e169c13535c880469a12a047d4e73451f2c059a0ec"),
    }).strict(),
  }).strict(),
  settings: z.object({
    runtime: z.literal("ONNX_CPU"),
    execution_mode: z.literal("ORT_SEQUENTIAL"),
    intra_op_num_threads: z.literal(1),
    inter_op_num_threads: z.literal(1),
    graph_optimization_level: z.literal("ORT_ENABLE_ALL"),
    model_sample_rate_hz: z.literal(22_050),
    onset_threshold: z.literal(0.5),
    frame_threshold: z.literal(0.3),
    minimum_note_length_ms: z.literal(127.7),
    minimum_frequency_hz: z.literal(65.40639132514966),
    maximum_frequency_hz: z.literal(1108.7305239074883),
    multiple_pitch_bends: z.literal(false),
    melodia_trick: z.literal(false),
    midi_tempo_bpm: z.literal(120),
  }).strict(),
  settings_sha256: z.literal("b36c0030245db1cfc29ff0a7ba04243c6bcb474508363081cc6ef0467bdf69cd"),
  mapping: z.object({
    profile: z.literal("basic-pitch-direct-note-events-to-gm-voice-v1"),
    instrument: z.literal("voice"),
    gm_program_zero_based: z.literal(52),
    gm_program_name: z.literal("Choir Aahs"),
    pitch_policy: z.literal("preserve-basic-pitch-integer-midi-pitch"),
    velocity_policy: z.literal("stem-rms-percentile-v1"),
  }).strict(),
  adapter_sha256: sha256Schema,
  tools: z.object({
    python: z.string().min(1),
    basic_pitch: z.literal("0.4.0"),
    onnxruntime: z.string().min(1),
    numpy: z.string().min(1),
    librosa: z.string().min(1),
    pretty_midi: z.string().min(1),
  }).strict(),
  adapter_event_sha256: sha256Schema,
  hybrid_event_sha256: sha256Schema,
}).strict();

const hybridPassSchema = z.object({
  id: z.string().min(1),
  stage: z.enum(["baseline", "refinement", "rescue", "percussion_rescue", "vocal_rescue"]),
  source_role: sourceRoleSchema,
  model_key: z.enum(["baseline", "refinement", "percussion_rescue", "vocal_rescue"]),
  instruments: uniqueStrings(1),
  decoded_instruments: uniqueStrings(),
  decoded_note_count: z.number().int().nonnegative().safe(),
  event_sha256: sha256Schema,
  inferred_families: uniqueFamilies,
  derived_from_pass_id: z.string().min(1).nullable(),
  selected_note_count: z.number().int().positive().safe().nullable(),
}).strict().superRefine((pass, context) => {
  if ((pass.decoded_note_count === 0) !== (pass.decoded_instruments.length === 0)) {
    context.addIssue({
      code: "custom",
      path: ["decoded_note_count"],
      message: "A zero-note pass must have no decoded instruments, and vice versa.",
    });
  }
  if (
    pass.stage !== "baseline"
    && pass.stage !== "rescue"
    && pass.decoded_note_count === 0
  ) {
    context.addIssue({
      code: "custom",
      path: ["decoded_note_count"],
      message: "Refinement and dedicated rescue passes must contain playable notes.",
    });
  }
});

const refinementPlanSchema = z.object({
  source_role: z.enum(["drums", "other"]),
  decision: z.enum(["REFINE_MEDIUM", "KEEP_SMALL"]),
  reason: z.enum([
    "fixed-drums-family",
    "no-small-family",
    "ambiguous-small-families",
    "single-small-family",
  ]),
  inferred_families: uniqueFamilies,
  refinement_instruments: uniqueStrings(),
  derived_from_pass_id: z.string().min(1),
}).strict();

const rescuePlanSchema = z.object({
  source_role: sourceRoleSchema,
  decision: z.literal("RESCUE_MEDIUM"),
  reason: z.literal("empty-small-baseline"),
  rescue_instruments: uniqueStrings(1),
  derived_from_pass_id: z.string().min(1),
  pass_id: z.string().min(1),
}).strict();

const percussionRescuePlanSchema = z.object({
  source_role: z.literal("drums"),
  decision: z.literal("RESCUE_PERCUSSION"),
  reason: z.literal("empty-small-and-medium"),
  rescue_instruments: z.tuple([z.literal("drums")]),
  derived_from_pass_id: z.literal("rescue:drums"),
  medium_pass_id: z.literal("rescue:drums"),
  pass_id: z.literal("percussion_rescue:drums"),
}).strict();

const vocalRescuePlanSchema = z.object({
  source_role: z.literal("vocals"),
  decision: z.literal("RESCUE_VOCAL"),
  reason: z.literal("empty-small-and-medium"),
  rescue_instruments: z.tuple([z.literal("voice")]),
  derived_from_pass_id: z.literal("rescue:vocals"),
  medium_pass_id: z.literal("rescue:vocals"),
  pass_id: z.literal("vocal_rescue:vocals"),
}).strict();

const anyRescuePlanSchema = z.union([
  rescuePlanSchema,
  percussionRescuePlanSchema,
  vocalRescuePlanSchema,
]);

type PlannedRefinement = {
  decision: "REFINE_MEDIUM" | "KEEP_SMALL";
  reason: z.infer<typeof refinementPlanSchema>["reason"];
  inferredFamilies: Array<Family | "drums">;
  instruments: string[];
};

function planRefinement(
  role: "drums" | "other",
  decodedInstruments: readonly string[],
): PlannedRefinement | null {
  if (role === "drums") {
    if (decodedInstruments.some((instrument) => instrument !== "drums")) return null;
    return {
      decision: "REFINE_MEDIUM",
      reason: "fixed-drums-family",
      inferredFamilies: ["drums"],
      instruments: ["drums"],
    };
  }
  const families = [...new Set(decodedInstruments.map((instrument) =>
    FAMILY_BY_INSTRUMENT.get(instrument),
  ))];
  if (families.some((family) => family === undefined)) return null;
  const ordered = familySchema.options.filter((family) => families.includes(family));
  if (ordered.length === 0) {
    return {
      decision: "KEEP_SMALL",
      reason: "no-small-family",
      inferredFamilies: [],
      instruments: [],
    };
  }
  if (ordered.length > 1) {
    return {
      decision: "KEEP_SMALL",
      reason: "ambiguous-small-families",
      inferredFamilies: ordered,
      instruments: [],
    };
  }
  const family = ordered[0]!;
  return {
    decision: "REFINE_MEDIUM",
    reason: "single-small-family",
    inferredFamilies: [family],
    instruments: [...ACCOMPANIMENT_FAMILIES[family]],
  };
}

export const hybridRunnerReceiptSchema = z.object({
  schema_version: z.union([z.literal(2), z.literal(3), z.literal(4), z.literal(5)]),
  strategy: z.literal("SOURCE_ASSISTED_HYBRID"),
  status: z.literal("complete"),
  created_at: isoTimestampSchema,
  inputs: z.array(z.object({
    source_role: sourceRoleSchema,
    output_role: outputRoleSchema,
    path: z.string().min(1).refine((value) => path.isAbsolute(value), "path must be absolute"),
    bytes: z.number().int().positive().safe(),
    sha256: sha256Schema,
  }).strict()).min(2).max(4),
  family_policy: z.literal("small-decoded-family-v1"),
  refinement_plan: z.array(refinementPlanSchema).max(2),
  rescue_plan: z.array(anyRescuePlanSchema).max(4).optional(),
  tempo_reference: z.object({
    source_role: sourceRoleSchema,
    pass_id: z.string().min(1),
    detection: z.literal("best-effort"),
  }).strict(),
  decoding: z.object({
    batch_size: z.literal(1),
    prelude_forcing: z.literal(true),
    sampling: z.literal(false),
    tempo_detection: z.literal("best-effort"),
    velocity_profile: z.literal("stem-rms-percentile-v1"),
  }).strict(),
  models: z.object({
    baseline: modelReceiptSchema,
    refinement: modelReceiptSchema,
    percussion_rescue: percussionRescueModelSchema.optional(),
    vocal_rescue: vocalRescueModelSchema.optional(),
  }).strict(),
  passes: z.array(hybridPassSchema).min(2).max(10),
  selection: z.array(z.object({
    source_role: sourceRoleSchema,
    pass_id: z.string().min(1),
  }).strict()).min(2).max(4),
  tools: z.object({
    runner: z.string().min(1),
    python: z.string().min(1),
    muscriptor: z.literal("0.3.0"),
    torch: z.string().min(1),
    huggingface_hub: z.string().min(1),
  }).strict(),
  output: z.object({
    path: z.literal("transcription.mid"),
    bytes: z.number().int().positive().safe(),
    sha256: sha256Schema,
    midi_format: z.literal(1),
    track_count: z.number().int().min(3).safe(),
    note_count: z.number().int().positive().safe(),
  }).strict(),
}).strict().superRefine((receipt, context) => {
  if (
    receipt.models.baseline.variant !== "small"
    || receipt.models.baseline.repository !== "MuScriptor/muscriptor-small"
  ) {
    context.addIssue({ code: "custom", path: ["models", "baseline"], message: "Baseline model must be MuScriptor Small." });
  }
  if (
    receipt.models.refinement.variant !== "medium"
    || receipt.models.refinement.repository !== "MuScriptor/muscriptor-medium"
  ) {
    context.addIssue({ code: "custom", path: ["models", "refinement"], message: "Refinement model must be MuScriptor Medium." });
  }
  if (
    (receipt.schema_version < 4 && receipt.models.percussion_rescue !== undefined)
    || (receipt.schema_version === 4 && receipt.models.percussion_rescue === undefined)
  ) {
    context.addIssue({
      code: "custom",
      path: ["models", "percussion_rescue"],
      message: "Percussion rescue provenance is allowed only in v4/v5 and required in v4.",
    });
  }
  if ((receipt.schema_version === 5) !== (receipt.models.vocal_rescue !== undefined)) {
    context.addIssue({
      code: "custom",
      path: ["models", "vocal_rescue"],
      message: "Only schema-v5 receipts must include the pinned vocal rescue model.",
    });
  }
  if (receipt.models.percussion_rescue) {
    const drumsInput = receipt.inputs.find((input) => input.source_role === "drums");
    const rescueInput = receipt.models.percussion_rescue?.input;
    if (
      !drumsInput
      || !rescueInput
      || rescueInput.bytes !== drumsInput.bytes
      || rescueInput.sha256 !== drumsInput.sha256
    ) {
      context.addIssue({
        code: "custom",
        path: ["models", "percussion_rescue", "input"],
        message: "Percussion rescue must bind the exact drums input.",
      });
    }
  }
  if (receipt.schema_version === 5) {
    const vocalsInput = receipt.inputs.find((input) => input.source_role === "vocals");
    const rescueInput = receipt.models.vocal_rescue?.input;
    if (
      !vocalsInput
      || !rescueInput
      || rescueInput.bytes !== vocalsInput.bytes
      || rescueInput.sha256 !== vocalsInput.sha256
    ) {
      context.addIssue({
        code: "custom",
        path: ["models", "vocal_rescue", "input"],
        message: "Vocal rescue must bind the exact vocals input.",
      });
    }
  }

  const inputRoles = receipt.inputs.map((input) => input.source_role);
  const canonicalInputRoles = SOURCE_ROLES.filter((role) => inputRoles.includes(role));
  if (
    new Set(inputRoles).size !== inputRoles.length
    || JSON.stringify(inputRoles) !== JSON.stringify(canonicalInputRoles)
    || receipt.inputs.some((input) => input.output_role !== OUTPUT_ROLE_BY_SOURCE[input.source_role])
  ) {
    context.addIssue({ code: "custom", path: ["inputs"], message: "Hybrid inputs must use unique canonical roles and outputs." });
  }

  const passes = new Map(receipt.passes.map((item) => [item.id, item]));
  if (passes.size !== receipt.passes.length) {
    context.addIssue({ code: "custom", path: ["passes"], message: "Hybrid pass IDs must be unique." });
    return;
  }
  receipt.passes.forEach((item, index) => {
    if (
      !inputRoles.includes(item.source_role)
      || item.id !== `${item.stage}:${item.source_role}`
      || item.model_key !== (item.stage === "baseline"
        ? "baseline"
        : item.stage === "percussion_rescue"
          ? "percussion_rescue"
          : item.stage === "vocal_rescue" ? "vocal_rescue" : "refinement")
      || (receipt.schema_version === 2 && item.stage === "rescue")
      || (receipt.schema_version < 4 && item.stage === "percussion_rescue")
      || (receipt.schema_version !== 5 && item.stage === "vocal_rescue")
    ) {
      context.addIssue({
        code: "custom",
        path: ["passes", index],
        message: "Pass stage, model, role, or stable ID is invalid.",
      });
    }
  });
  const baselineIds = inputRoles.map((role) => `baseline:${role}`);
  for (const role of inputRoles) {
    const item = passes.get(`baseline:${role}`);
    if (
      !item
      || item.stage !== "baseline"
      || item.model_key !== "baseline"
      || item.source_role !== role
      || JSON.stringify(item.instruments) !== JSON.stringify(ROLE_INSTRUMENTS[role])
      || item.inferred_families.length !== 0
      || item.derived_from_pass_id !== null
    ) {
      context.addIssue({ code: "custom", path: ["passes"], message: `Baseline pass for ${role} violates the policy.` });
    }
  }

  const emptyBaselineRoles = inputRoles.filter((role) =>
    passes.get(`baseline:${role}`)?.decoded_note_count === 0);
  if (receipt.schema_version === 2 && receipt.rescue_plan !== undefined) {
    context.addIssue({ code: "custom", path: ["rescue_plan"], message: "Schema-v2 receipts cannot contain a rescue plan." });
  }
  if (receipt.schema_version >= 3 && receipt.rescue_plan === undefined) {
    context.addIssue({ code: "custom", path: ["rescue_plan"], message: "Schema-v3+ receipts require a rescue plan." });
  }
  if (receipt.schema_version === 2 && emptyBaselineRoles.length > 0) {
    context.addIssue({ code: "custom", path: ["passes"], message: "Schema-v2 baseline passes cannot be empty." });
  }
  const rescuePlan = receipt.schema_version >= 3 ? (receipt.rescue_plan ?? []) : [];
  if (rescuePlan.length !== emptyBaselineRoles.length) {
    context.addIssue({
      code: "custom",
      path: ["rescue_plan"],
      message: "Rescue plan must cover every and only empty Small baseline role.",
    });
  }
  const rescuePlans = new Map<string, z.infer<typeof anyRescuePlanSchema>>();
  const percussionRescueRoles: string[] = [];
  const vocalRescueRoles: string[] = [];
  rescuePlan.forEach((rescue, index) => {
    const role = emptyBaselineRoles[index];
    if (
      !role
      || rescue.source_role !== role
      || JSON.stringify(rescue.rescue_instruments) !== JSON.stringify(ROLE_INSTRUMENTS[role])
      || (rescue.decision === "RESCUE_PERCUSSION"
        ? receipt.schema_version < 4
          || role !== "drums"
          || rescue.derived_from_pass_id !== "rescue:drums"
          || rescue.medium_pass_id !== "rescue:drums"
          || rescue.pass_id !== "percussion_rescue:drums"
        : rescue.decision === "RESCUE_VOCAL"
          ? receipt.schema_version !== 5
            || role !== "vocals"
            || rescue.derived_from_pass_id !== "rescue:vocals"
            || rescue.medium_pass_id !== "rescue:vocals"
            || rescue.pass_id !== "vocal_rescue:vocals"
        : rescue.derived_from_pass_id !== `baseline:${role}`
          || rescue.pass_id !== `rescue:${role}`)
    ) {
      context.addIssue({
        code: "custom",
        path: ["rescue_plan", index],
        message: "Medium rescue plan violates the empty-role policy.",
      });
      return;
    }
    rescuePlans.set(role, rescue);
    if (rescue.decision === "RESCUE_PERCUSSION") percussionRescueRoles.push(role);
    if (rescue.decision === "RESCUE_VOCAL") vocalRescueRoles.push(role);
  });
  if (
    receipt.schema_version === 4
    && JSON.stringify(percussionRescueRoles) !== JSON.stringify(["drums"])
  ) {
    context.addIssue({
      code: "custom",
      path: ["rescue_plan"],
      message: "Schema-v4 requires exactly one drums-only percussion rescue.",
    });
  }
  if (receipt.schema_version === 4 && vocalRescueRoles.length > 0) {
    context.addIssue({
      code: "custom",
      path: ["rescue_plan"],
      message: "Schema-v4 cannot contain a vocal rescue.",
    });
  }
  if (
    receipt.schema_version === 5
    && JSON.stringify(vocalRescueRoles) !== JSON.stringify(["vocals"])
  ) {
    context.addIssue({
      code: "custom",
      path: ["rescue_plan"],
      message: "Schema-v5 requires exactly one vocals-only vocal rescue.",
    });
  }
  if ((receipt.models.percussion_rescue !== undefined) !== (percussionRescueRoles.length === 1)) {
    context.addIssue({
      code: "custom",
      path: ["models", "percussion_rescue"],
      message: "Percussion rescue plan and model provenance must appear together.",
    });
  }

  const targetRoles = (["drums", "other"] as const).filter((role) => inputRoles.includes(role));
  if (receipt.refinement_plan.length !== targetRoles.length) {
    context.addIssue({ code: "custom", path: ["refinement_plan"], message: "Refinement plans must cover every present target role." });
    return;
  }
  const plans = new Map<string, z.infer<typeof refinementPlanSchema>>();
  const plannedRefinementRoles: string[] = [];
  receipt.refinement_plan.forEach((plan, index) => {
    const role = targetRoles[index];
    const baseline = role ? passes.get(`baseline:${role}`) : undefined;
    const expected = role && baseline
      ? planRefinement(role, baseline.decoded_instruments)
      : null;
    if (
      !role
      || plan.source_role !== role
      || !expected
      || plan.decision !== expected.decision
      || plan.reason !== expected.reason
      || JSON.stringify(plan.inferred_families) !== JSON.stringify(expected.inferredFamilies)
      || JSON.stringify(plan.refinement_instruments) !== JSON.stringify(expected.instruments)
      || plan.derived_from_pass_id !== `baseline:${role}`
    ) {
      context.addIssue({ code: "custom", path: ["refinement_plan", index], message: "Refinement plan does not derive from the Small pass." });
      return;
    }
    plans.set(role, plan);
    if (plan.decision === "REFINE_MEDIUM") plannedRefinementRoles.push(role);
  });
  const refinementRoles = plannedRefinementRoles.filter((role) => !rescuePlans.has(role));
  const refinementIds = refinementRoles.map((role) => `refinement:${role}`);
  const rescueIds = emptyBaselineRoles.map((role) => `rescue:${role}`);
  const percussionRescueIds = percussionRescueRoles.map((role) => `percussion_rescue:${role}`);
  const vocalRescueIds = vocalRescueRoles.map((role) => `vocal_rescue:${role}`);
  if (refinementIds.length === 0 && rescueIds.length === 0) {
    context.addIssue({ code: "custom", path: ["refinement_plan"], message: "Hybrid output must include a Medium refinement or rescue." });
  }
  if (
    JSON.stringify(receipt.passes.map((item) => item.id))
    !== JSON.stringify([
      ...baselineIds,
      ...refinementIds,
      ...rescueIds,
      ...percussionRescueIds,
      ...vocalRescueIds,
    ])
  ) {
    context.addIssue({ code: "custom", path: ["passes"], message: "Pass order does not match the planned stages." });
  }
  for (const role of refinementRoles) {
    const plan = plans.get(role);
    const item = passes.get(`refinement:${role}`);
    if (
      !item
      || plan?.decision !== "REFINE_MEDIUM"
      || item.stage !== "refinement"
      || item.model_key !== "refinement"
      || item.source_role !== role
      || JSON.stringify(item.instruments) !== JSON.stringify(plan.refinement_instruments)
      || JSON.stringify(item.inferred_families) !== JSON.stringify(plan.inferred_families)
      || item.derived_from_pass_id !== `baseline:${role}`
    ) {
      context.addIssue({ code: "custom", path: ["passes"], message: `Refinement pass for ${role} violates the plan.` });
    }
  }
  for (const role of emptyBaselineRoles) {
    const item = passes.get(`rescue:${role}`);
    const usesDedicatedRescue = percussionRescueRoles.includes(role)
      || vocalRescueRoles.includes(role);
    if (
      !item
      || item.stage !== "rescue"
      || item.model_key !== "refinement"
      || item.source_role !== role
      || JSON.stringify(item.instruments) !== JSON.stringify(ROLE_INSTRUMENTS[role])
      || item.inferred_families.length !== 0
      || item.derived_from_pass_id !== `baseline:${role}`
      || (usesDedicatedRescue
        ? item.decoded_note_count !== 0 || item.decoded_instruments.length !== 0
        : item.decoded_note_count < 1 || item.decoded_instruments.length < 1)
    ) {
      context.addIssue({ code: "custom", path: ["passes"], message: `Medium rescue pass for ${role} violates the empty-role policy.` });
    }
  }
  for (const role of percussionRescueRoles) {
    const item = passes.get(`percussion_rescue:${role}`);
    if (
      !item
      || item.stage !== "percussion_rescue"
      || item.model_key !== "percussion_rescue"
      || item.source_role !== "drums"
      || JSON.stringify(item.instruments) !== JSON.stringify(["drums"])
      || JSON.stringify(item.decoded_instruments) !== JSON.stringify(["drums"])
      || item.inferred_families.length !== 0
      || item.derived_from_pass_id !== "rescue:drums"
      || item.decoded_note_count < 1
      || item.event_sha256 !== receipt.models.percussion_rescue?.hybrid_event_sha256
    ) {
      context.addIssue({
        code: "custom",
        path: ["passes"],
        message: "Dedicated percussion rescue pass violates its role-bound provenance.",
      });
    }
  }
  for (const role of vocalRescueRoles) {
    const item = passes.get(`vocal_rescue:${role}`);
    if (
      !item
      || item.stage !== "vocal_rescue"
      || item.model_key !== "vocal_rescue"
      || item.source_role !== "vocals"
      || JSON.stringify(item.instruments) !== JSON.stringify(["voice"])
      || JSON.stringify(item.decoded_instruments) !== JSON.stringify(["voice"])
      || item.inferred_families.length !== 0
      || item.derived_from_pass_id !== "rescue:vocals"
      || item.decoded_note_count < 1
      || item.event_sha256 !== receipt.models.vocal_rescue?.hybrid_event_sha256
    ) {
      context.addIssue({
        code: "custom",
        path: ["passes"],
        message: "Dedicated vocal rescue pass violates its role-bound provenance.",
      });
    }
  }

  if (receipt.selection.length !== inputRoles.length) {
    context.addIssue({ code: "custom", path: ["selection"], message: "Selection must choose every input role." });
    return;
  }
  const selectedIds = new Set<string>();
  const selectedInstruments = new Set<string>();
  let selectedNotes = 0;
  receipt.selection.forEach((selection, index) => {
    const role = inputRoles[index];
    const plan = role ? plans.get(role) : undefined;
    const expectedId = role
      ? rescuePlans.has(role)
        ? vocalRescueRoles.includes(role)
          ? `vocal_rescue:${role}`
          : percussionRescueRoles.includes(role)
            ? `percussion_rescue:${role}`
            : `rescue:${role}`
        : plan?.decision === "REFINE_MEDIUM" ? `refinement:${role}` : `baseline:${role}`
      : "";
    const selected = passes.get(expectedId);
    if (selection.source_role !== role || selection.pass_id !== expectedId || !selected) {
      context.addIssue({ code: "custom", path: ["selection", index], message: "Selection violates the hybrid policy." });
      return;
    }
    if (selected.selected_note_count === null) {
      context.addIssue({ code: "custom", path: ["passes"], message: `Selected pass ${expectedId} lacks a final MIDI count.` });
      return;
    }
    selectedNotes += selected.selected_note_count;
    for (const instrument of selected.decoded_instruments) {
      if (selectedInstruments.has(instrument)) {
        context.addIssue({ code: "custom", path: ["selection"], message: "Selected instruments overlap across roles." });
      }
      selectedInstruments.add(instrument);
    }
    selectedIds.add(expectedId);
  });
  for (const item of receipt.passes) {
    if (!selectedIds.has(item.id) && item.selected_note_count !== null) {
      context.addIssue({ code: "custom", path: ["passes"], message: `Unselected pass ${item.id} claims a final MIDI count.` });
    }
    if (item.decoded_instruments.some((instrument) => !item.instruments.includes(instrument))) {
      context.addIssue({ code: "custom", path: ["passes"], message: `Pass ${item.id} escaped its instrument allowlist.` });
    }
  }
  if (receipt.output.note_count !== selectedNotes) {
    context.addIssue({ code: "custom", path: ["output", "note_count"], message: "Output notes do not equal selected pass notes." });
  }

  const tempoRole = inputRoles.includes("drums") ? "drums" : inputRoles[0];
  if (
    receipt.tempo_reference.source_role !== tempoRole
    || receipt.tempo_reference.pass_id !== `baseline:${tempoRole}`
  ) {
    context.addIssue({ code: "custom", path: ["tempo_reference"], message: "Tempo must use the canonical Small pass." });
  }
});

export type HybridRunnerReceipt = z.infer<typeof hybridRunnerReceiptSchema>;

export const symbolicRecreationManifestSchema = z.object({
  schemaVersion: z.literal(2),
  status: z.literal("COMPLETE"),
  strategy: z.literal("SOURCE_ASSISTED_RECREATION"),
  profile: z.enum(["hybrid", "small"]),
  execution: z.enum(["HYBRID", "SMALL", "SMALL_FALLBACK"]),
  fallbackReason: z.string().min(1).max(1_000).nullable(),
  youtubeVideoId: youtubeVideoIdSchema,
  inputFingerprint: sha256Schema,
  completedAt: isoTimestampSchema,
  source: privateLibraryInventorySourceSchema,
  separationCheckpoint: z.object({
    inputFingerprint: sha256Schema,
    completedAt: isoTimestampSchema,
    arrangementSlug: z.string().min(1),
    stems: z.array(z.object({
      role: sourceRoleSchema,
      bytes: z.number().int().positive().safe(),
      sha256: sha256Schema,
    }).strict()).min(2).max(4),
  }).strict(),
  settings: symbolicRecreationSettingsSchema,
  runner: z.object({
    schemaVersion: z.union([
      z.literal(1),
      z.literal(2),
      z.literal(3),
      z.literal(4),
      z.literal(5),
    ]),
    strategy: z.enum(["SOURCE_ASSISTED_MULTIPASS", "SOURCE_ASSISTED_HYBRID"]),
  }).strict(),
  artifacts: z.object({
    midi: z.literal("transcription.mid"),
    runnerReceipt: z.literal("receipt.json"),
    renderDirectory: z.literal("rendered"),
    renderReceipt: z.literal("rendered/render-receipt.json"),
    classificationReceipt: z.literal("classification-receipt.json").optional(),
    classificationResolution: z.literal("classification-resolution.json").optional(),
  }).strict(),
  review: z.object({
    required: z.literal(true),
    promoted: z.literal(false),
    reason: z.string().min(1),
  }).strict(),
}).strict().superRefine((manifest, context) => {
  if (manifest.profile !== manifest.settings.profile) {
    context.addIssue({ code: "custom", path: ["profile"], message: "Manifest profile does not match its settings." });
  }
  if (
    (manifest.artifacts.classificationReceipt === undefined)
    !== (manifest.artifacts.classificationResolution === undefined)
  ) {
    context.addIssue({
      code: "custom",
      path: ["artifacts"],
      message: "Classification review receipt and resolution must appear together.",
    });
  }
  if (
    manifest.profile === "small"
    && (manifest.execution !== "SMALL" || manifest.fallbackReason !== null)
  ) {
    context.addIssue({ code: "custom", path: ["execution"], message: "Small profile must use a direct Small execution." });
  }
  if (
    manifest.profile === "hybrid"
    && manifest.execution === "SMALL"
  ) {
    context.addIssue({ code: "custom", path: ["execution"], message: "Hybrid profile must use Hybrid or an explicit Small fallback." });
  }
  if (
    manifest.profile === "hybrid"
    && manifest.execution === "HYBRID"
    && manifest.fallbackReason !== null
  ) {
    context.addIssue({ code: "custom", path: ["fallbackReason"], message: "Successful hybrid execution cannot have a fallback reason." });
  }
  if (
    manifest.profile === "hybrid"
    && manifest.execution === "SMALL_FALLBACK"
    && manifest.fallbackReason === null
  ) {
    context.addIssue({ code: "custom", path: ["fallbackReason"], message: "Small fallback must record its stable-marker reason." });
  }
  const hybridRunner = manifest.execution === "HYBRID";
  if (
    (hybridRunner
      ? manifest.runner.schemaVersion !== 2
        && manifest.runner.schemaVersion !== 3
        && manifest.runner.schemaVersion !== 4
        && manifest.runner.schemaVersion !== 5
      : manifest.runner.schemaVersion !== 1)
    || manifest.runner.strategy !== (hybridRunner
      ? "SOURCE_ASSISTED_HYBRID"
      : "SOURCE_ASSISTED_MULTIPASS")
  ) {
    context.addIssue({ code: "custom", path: ["runner"], message: "Runner contract does not match the recorded execution." });
  }
});

export type SymbolicRecreationManifest = z.infer<
  typeof symbolicRecreationManifestSchema
>;

export type SymbolicRecreationArguments = {
  help: boolean;
  videoId?: string;
  inventoryPath: string;
  checkpointRoot: string;
  mediaRoot: string;
  outputRoot: string;
  settings: SymbolicRecreationSettings;
  hybridRunnerCommand?: string;
  percussionRescuePython?: string;
  vocalRescuePython?: string;
  smallRunnerCommand?: string;
  rendererCommand?: string;
};

function numericEnvironment(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Error(`${name} must be numeric.`);
  return value;
}

export function parseSymbolicRecreationArguments(
  argumentsList: readonly string[],
): SymbolicRecreationArguments {
  let profile = process.env.MUSICUE_RECREATION_PROFILE?.trim() || "hybrid";
  let device = process.env.MUSICUE_TRANSCRIPTION_DEVICE?.trim() || "cuda";
  let cfgCoef = numericEnvironment("MUSICUE_TRANSCRIPTION_CFG_COEF", 1);
  let smallBeamSize = numericEnvironment("MUSICUE_TRANSCRIPTION_BEAM_SIZE", 4);
  let mediumBeamSize = numericEnvironment("MUSICUE_TRANSCRIPTION_BEAM_SIZE", 4);
  let smallDtype = "float32";
  let mediumDtype = "float16";
  let profileSeen = false;
  let mediumOptionSeen = false;
  let percussionOptionSeen = false;
  let vocalOptionSeen = false;
  const parsed = {
    help: false,
    videoId: undefined as string | undefined,
    inventoryPath: "var/private-library/inventory.v1.json",
    checkpointRoot: "var/media/private/checkpoints",
    mediaRoot: "var/media",
    outputRoot: "var/private-library/recreations",
    hybridRunnerCommand: process.env.MUSICUE_HYBRID_RUNNER_COMMAND?.trim() || undefined,
    percussionRescuePython: process.env.MUSICUE_OMNIZART_RESCUE_PYTHON?.trim() || undefined,
    vocalRescuePython: process.env.MUSICUE_BASIC_PITCH_RESCUE_PYTHON?.trim() || undefined,
    smallRunnerCommand: process.env.MUSICUE_MULTIPASS_RUNNER_COMMAND?.trim() || undefined,
    rendererCommand: process.env.MUSICUE_SYMBOLIC_RENDERER_COMMAND?.trim() || undefined,
  };
  const valueFlags = new Set([
    "--video-id", "--profile", "--inventory", "--checkpoint-root", "--media-root",
    "--output-root", "--device", "--cfg-coef", "--beam-size",
    "--small-beam-size", "--medium-beam-size", "--small-dtype", "--medium-dtype",
    "--hybrid-runner-command", "--percussion-rescue-python", "--vocal-rescue-python",
    "--small-runner-command", "--renderer-command",
  ]);
  for (let index = 0; index < argumentsList.length; index += 1) {
    const argument = argumentsList[index];
    if (argument === "--") continue;
    if (argument === "--help" || argument === "-h") {
      parsed.help = true;
      continue;
    }
    if (!valueFlags.has(argument)) throw new Error(`Unknown recreation option: ${argument}`);
    const value = argumentsList[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`${argument} requires a value.`);
    if (argument === "--video-id") {
      if (parsed.videoId) throw new Error("Pass exactly one --video-id.");
      parsed.videoId = youtubeVideoIdSchema.parse(value);
    } else if (argument === "--profile") {
      if (profileSeen) throw new Error("Pass at most one --profile.");
      profile = z.enum(["hybrid", "small"]).parse(value);
      profileSeen = true;
    } else if (argument === "--inventory") parsed.inventoryPath = value;
    else if (argument === "--checkpoint-root") parsed.checkpointRoot = value;
    else if (argument === "--media-root") parsed.mediaRoot = value;
    else if (argument === "--output-root") parsed.outputRoot = value;
    else if (argument === "--device") device = value;
    else if (argument === "--cfg-coef") cfgCoef = Number(value);
    else if (argument === "--beam-size") {
      smallBeamSize = Number(value);
      mediumBeamSize = Number(value);
    } else if (argument === "--small-beam-size") smallBeamSize = Number(value);
    else if (argument === "--medium-beam-size") {
      mediumBeamSize = Number(value);
      mediumOptionSeen = true;
    } else if (argument === "--small-dtype") smallDtype = value;
    else if (argument === "--medium-dtype") {
      mediumDtype = value;
      mediumOptionSeen = true;
    } else if (argument === "--hybrid-runner-command") parsed.hybridRunnerCommand = value;
    else if (argument === "--percussion-rescue-python") {
      parsed.percussionRescuePython = value;
      percussionOptionSeen = true;
    }
    else if (argument === "--vocal-rescue-python") {
      parsed.vocalRescuePython = value;
      vocalOptionSeen = true;
    }
    else if (argument === "--small-runner-command") parsed.smallRunnerCommand = value;
    else parsed.rendererCommand = value;
    index += 1;
  }
  if (!parsed.help && !parsed.videoId) {
    throw new Error("Pass exactly one --video-id <11-character-id>.");
  }
  if (profile === "small" && mediumOptionSeen) {
    throw new Error("Medium settings require --profile hybrid.");
  }
  if (profile === "small" && (percussionOptionSeen || parsed.percussionRescuePython)) {
    throw new Error("Percussion rescue requires --profile hybrid.");
  }
  if (profile === "small" && (vocalOptionSeen || parsed.vocalRescuePython)) {
    throw new Error("Vocal rescue requires --profile hybrid.");
  }
  const common = {
    pipelineVersion: 2 as const,
    durationSeconds: 24 as const,
    sampleRateHz: 44_100 as const,
    device,
    cfgCoef,
    baseline: { model: "small" as const, dtype: smallDtype, beamSize: smallBeamSize },
  };
  const settings = symbolicRecreationSettingsSchema.parse(profile === "small"
    ? { ...common, profile: "small" }
    : {
        ...common,
        profile: "hybrid",
        refinement: {
          model: "medium",
          dtype: mediumDtype,
          beamSize: mediumBeamSize,
          roles: ["drums", "other"],
        },
        familyPolicy: "small-decoded-family-v1",
        ambiguityPolicy: "keep-small-role",
      });
  return { ...parsed, settings };
}

export function symbolicRecreationInputFingerprint(input: {
  videoId: string;
  sourceSha256: string;
  checkpointFingerprint: string;
  stems: readonly Pick<VerifiedSymbolicStem, "role" | "bytes" | "sha256">[];
  settings: SymbolicRecreationSettings;
}): string {
  const canonical = {
    videoId: youtubeVideoIdSchema.parse(input.videoId),
    sourceSha256: sha256Schema.parse(input.sourceSha256),
    checkpointFingerprint: sha256Schema.parse(input.checkpointFingerprint),
    stems: input.stems.map((stem) => ({
      role: sourceRoleSchema.parse(stem.role),
      bytes: z.number().int().positive().safe().parse(stem.bytes),
      sha256: sha256Schema.parse(stem.sha256),
    })),
    settings: symbolicRecreationSettingsSchema.parse(input.settings),
  };
  return createHash("sha256")
    .update("musicue-symbolic-recreation-v2\0", "utf8")
    .update(JSON.stringify(canonical), "utf8")
    .digest("hex");
}

export function buildHybridRunnerInvocation(input: {
  projectRoot: string;
  outputPath: string;
  stems: readonly Pick<VerifiedSymbolicStem, "role" | "path">[];
  settings: Extract<SymbolicRecreationSettings, { profile: "hybrid" }>;
  runnerCommand?: string;
  percussionRescuePython?: string;
  vocalRescuePython?: string;
}): ProcessInvocation {
  const args = [
    input.outputPath,
    ...input.stems.flatMap((stem) => ["--stem", `${stem.role}=${stem.path}`]),
    "--device", input.settings.device,
    "--small-dtype", input.settings.baseline.dtype,
    "--medium-dtype", input.settings.refinement.dtype,
    "--small-beam-size", String(input.settings.baseline.beamSize),
    "--medium-beam-size", String(input.settings.refinement.beamSize),
    "--cfg-coef", String(input.settings.cfgCoef),
  ];
  if (input.percussionRescuePython) {
    args.push(
      "--percussion-rescue-python",
      path.resolve(input.projectRoot, input.percussionRescuePython),
    );
  }
  if (input.vocalRescuePython) {
    args.push(
      "--vocal-rescue-python",
      path.resolve(input.projectRoot, input.vocalRescuePython),
    );
  }
  if (input.runnerCommand) {
    return { command: input.runnerCommand, args, cwd: input.projectRoot };
  }
  return {
    command: process.env.UV_PATH?.trim() || "uv",
    args: [
      "run", "--project", path.join(input.projectRoot, "tools", "symbolic-recreation"),
      "--python", "3.12", "musicue-transcribe-hybrid", ...args,
    ],
    cwd: input.projectRoot,
  };
}

function smallMultipassSettings(
  settings: SymbolicRecreationSettings,
): SymbolicMultipassSettings {
  return symbolicMultipassSettingsSchema.parse({
    pipelineVersion: 1,
    durationSeconds: 24,
    sampleRateHz: 44_100,
    model: "small",
    device: settings.device,
    dtype: settings.baseline.dtype,
    beamSize: settings.baseline.beamSize,
    cfgCoef: settings.cfgCoef,
  });
}

function inspectMidi(payload: Buffer): { format: number; trackCount: number } {
  if (payload.length < 14 || payload.toString("ascii", 0, 4) !== "MThd") {
    throw new Error("The recreation runner returned an invalid MIDI header.");
  }
  const headerLength = payload.readUInt32BE(4);
  const format = payload.readUInt16BE(8);
  const trackCount = payload.readUInt16BE(10);
  if (headerLength < 6 || format !== 1 || trackCount < 3) {
    throw new Error("The recreation runner must return type-1 multitrack MIDI.");
  }
  let cursor = 8 + headerLength;
  for (let index = 0; index < trackCount; index += 1) {
    if (
      cursor + 8 > payload.length
      || payload.toString("ascii", cursor, cursor + 4) !== "MTrk"
    ) {
      throw new Error("The recreation runner returned malformed MIDI tracks.");
    }
    cursor += 8 + payload.readUInt32BE(cursor + 4);
    if (cursor > payload.length) {
      throw new Error("The recreation runner returned truncated MIDI tracks.");
    }
  }
  if (cursor !== payload.length) {
    throw new Error("The recreation runner returned trailing MIDI data.");
  }
  return { format, trackCount };
}

async function verifyHybridRunnerOutput(input: {
  directory: string;
  stems: readonly VerifiedSymbolicStem[];
  settings: Extract<SymbolicRecreationSettings, { profile: "hybrid" }>;
}): Promise<HybridRunnerReceipt> {
  const receipt = hybridRunnerReceiptSchema.parse(
    await readSymbolicJson(path.join(input.directory, "receipt.json")),
  );
  if (
    receipt.models.baseline.dtype !== input.settings.baseline.dtype
    || receipt.models.baseline.beam_size !== input.settings.baseline.beamSize
    || receipt.models.refinement.dtype !== input.settings.refinement.dtype
    || receipt.models.refinement.beam_size !== input.settings.refinement.beamSize
    || receipt.models.baseline.cfg_coef !== input.settings.cfgCoef
    || receipt.models.refinement.cfg_coef !== input.settings.cfgCoef
    || receipt.models.baseline.device.requested !== input.settings.device
    || receipt.models.refinement.device.requested !== input.settings.device
    || receipt.inputs.length !== input.stems.length
  ) {
    throw new Error("Hybrid runner receipt does not match the requested settings.");
  }
  receipt.inputs.forEach((item, index) => {
    const stem = input.stems[index];
    if (
      !stem
      || item.source_role !== stem.role
      || item.output_role !== OUTPUT_ROLE_BY_SOURCE[stem.role]
      || path.resolve(item.path) !== path.resolve(stem.path)
      || item.bytes !== stem.bytes
      || item.sha256 !== stem.sha256
    ) {
      throw new Error("Hybrid runner receipt does not match its separated inputs.");
    }
  });
  const midi = await readFile(path.join(input.directory, "transcription.mid"));
  const midiFacts = inspectMidi(midi);
  if (
    midi.byteLength !== receipt.output.bytes
    || createHash("sha256").update(midi).digest("hex") !== receipt.output.sha256
    || midiFacts.format !== receipt.output.midi_format
    || midiFacts.trackCount !== receipt.output.track_count
  ) {
    throw new Error("Hybrid MIDI does not match its runner receipt.");
  }
  return receipt;
}

function hybridFallbackReason(error: unknown): string | null {
  if (!error || typeof error !== "object" || !("stderr" in error)) return null;
  const stderr = (error as { stderr?: unknown }).stderr;
  if (typeof stderr !== "string") return null;
  const prefix = "MUSICUE_HYBRID_REFINEMENT_UNAVAILABLE: ";
  const line = stderr.split(/\r?\n/u).find((candidate) => candidate.startsWith(prefix));
  const reason = line?.slice(prefix.length).trim();
  return reason ? reason.slice(0, 1_000) : null;
}

function expectedOutputRoles(receipt: HybridRunnerReceipt | MultipassRunnerReceipt) {
  if ("selection" in receipt) {
    return receipt.selection.map((selection) => OUTPUT_ROLE_BY_SOURCE[selection.source_role]);
  }
  return receipt.inputs.map((item) => item.output_role);
}

async function verifyCompletedRecreation(input: {
  destination: string;
  videoId: string;
  inputFingerprint: string;
  source: z.infer<typeof privateLibraryInventorySourceSchema>;
  checkpoint: Awaited<ReturnType<typeof prepareSymbolicMultipassSource>>["checkpoint"];
  stems: readonly VerifiedSymbolicStem[];
  settings: SymbolicRecreationSettings;
}): Promise<SymbolicRecreationManifest> {
  const manifest = symbolicRecreationManifestSchema.parse(
    await readSymbolicJson(path.join(input.destination, "orchestration.json")),
  );
  const expectedCheckpoint = {
    inputFingerprint: input.checkpoint.inputFingerprint,
    completedAt: input.checkpoint.completedAt,
    arrangementSlug: input.checkpoint.arrangement.slug,
    stems: input.stems.map((stem) => ({
      role: stem.role,
      bytes: stem.bytes,
      sha256: stem.sha256,
    })),
  };
  if (
    manifest.youtubeVideoId !== input.videoId
    || manifest.inputFingerprint !== input.inputFingerprint
    || JSON.stringify(manifest.source) !== JSON.stringify(input.source)
    || JSON.stringify(manifest.separationCheckpoint) !== JSON.stringify(expectedCheckpoint)
    || JSON.stringify(manifest.settings) !== JSON.stringify(input.settings)
  ) {
    throw new Error("Existing recreation does not match its profile, source, checkpoint, or settings.");
  }

  let runner: HybridRunnerReceipt | MultipassRunnerReceipt;
  if (manifest.execution === "HYBRID") {
    if (input.settings.profile !== "hybrid") {
      throw new Error("A hybrid execution cannot satisfy Small profile settings.");
    }
    runner = await verifyHybridRunnerOutput({
      directory: input.destination,
      stems: input.stems,
      settings: input.settings,
    });
    if (manifest.runner.schemaVersion !== runner.schema_version) {
      throw new Error("Hybrid manifest and runner receipt schema versions differ.");
    }
  } else {
    runner = await verifyMultipassRunnerOutput(input.destination, {
      stems: input.stems,
      settings: smallMultipassSettings(input.settings),
    });
  }
  const render = await verifySymbolicRenderOutput(
    path.join(input.destination, "rendered"),
    runner.output.sha256,
  );
  if (
    JSON.stringify(render.outputs.map((output) => output.role))
    !== JSON.stringify(expectedOutputRoles(runner))
  ) {
    throw new Error("Rendered role order does not match the selected recreation passes.");
  }
  const hasClassificationEvidence = manifest.artifacts.classificationReceipt !== undefined
    && manifest.artifacts.classificationResolution !== undefined;
  if (Boolean(render.manual_resolution) !== hasClassificationEvidence) {
    throw new Error("Recreation classification provenance is incomplete.");
  }
  if (render.manual_resolution && hasClassificationEvidence) {
    const [classificationReceiptBytes, resolutionBytes] = await Promise.all([
      readFile(path.join(input.destination, manifest.artifacts.classificationReceipt!)),
      readFile(path.join(input.destination, manifest.artifacts.classificationResolution!)),
    ]);
    const classificationReceipt = midiClassificationReceiptSchema.parse(
      JSON.parse(classificationReceiptBytes.toString("utf8")) as unknown,
    );
    const resolution = midiClassificationResolutionSchema.parse(
      JSON.parse(resolutionBytes.toString("utf8")) as unknown,
    );
    const runnerProvenanceSha256 = symbolicRunnerProvenanceFingerprint(runner);
    const assignments = new Map(
      resolution.assignments.map((assignment) => [assignment.track_index, assignment.assigned_role]),
    );
    const unresolved = classificationReceipt.classification.tracks.filter(
      (track) => track.assigned_role === null,
    );
    const resolvedRoleSet = new Set(
      classificationReceipt.classification.tracks.map((track) =>
        track.assigned_role ?? assignments.get(track.index)),
    );
    const resolvedRoles = (["drums", "bass", "accompaniment", "lead"] as const)
      .filter((role) => resolvedRoleSet.has(role));
    if (
      classificationReceipt.input.bytes !== runner.output.bytes
      || classificationReceipt.input.sha256 !== runner.output.sha256
      || classificationReceipt.runner_provenance_sha256 !== runnerProvenanceSha256
      || resolution.subject_sha256 !== classificationReceipt.subject_sha256
      || resolution.input_sha256 !== runner.output.sha256
      || resolution.runner_provenance_sha256 !== runnerProvenanceSha256
      || resolution.classifier_sha256 !== classificationReceipt.classifier.source_sha256
      || createHash("sha256").update(resolutionBytes).digest("hex")
        !== render.manual_resolution.resolution_sha256
      || !isDeepStrictEqual(render.manual_resolution, {
        ...resolution,
        resolution_sha256: createHash("sha256").update(resolutionBytes).digest("hex"),
      })
      || assignments.size !== unresolved.length
      || !isDeepStrictEqual(resolvedRoles, expectedOutputRoles(runner))
      || unresolved.some((track) => {
        const role = assignments.get(track.index);
        return !role
          || !track.candidates.includes(role)
          || (role === "drums" && !track.channels.includes(9))
          || (role !== "drums" && track.channels.includes(9))
          || (track.channels.includes(9) && track.channels.some((channel) => channel !== 9));
      })
    ) {
      throw new Error("Recreation classification evidence is stale or changed.");
    }
    const renderedTracks = new Map(render.classification.tracks.map((track) => [track.index, track]));
    if (renderedTracks.size !== classificationReceipt.classification.tracks.length) {
      throw new Error("Recreation classification evidence is stale or changed.");
    }
    for (const reviewedTrack of classificationReceipt.classification.tracks) {
      const renderedTrack = renderedTracks.get(reviewedTrack.index);
      const selectedRole = reviewedTrack.assigned_role ?? assignments.get(reviewedTrack.index);
      const expectedEvidence = reviewedTrack.assigned_role === null && selectedRole
        ? [...reviewedTrack.evidence, `manual review selected ${selectedRole} from recorded candidates`]
        : reviewedTrack.evidence;
      if (
        !renderedTrack
        || renderedTrack.name !== reviewedTrack.name
        || renderedTrack.note_count !== reviewedTrack.note_count
        || !isDeepStrictEqual(renderedTrack.channels, reviewedTrack.channels)
        || !isDeepStrictEqual(renderedTrack.programs, reviewedTrack.programs)
        || renderedTrack.assigned_role !== selectedRole
        || !isDeepStrictEqual(renderedTrack.candidates, [selectedRole])
        || !isDeepStrictEqual(renderedTrack.evidence, expectedEvidence)
      ) {
        throw new Error("Recreation classification evidence is stale or changed.");
      }
    }
  }
  return manifest;
}

export type RunSymbolicRecreationOptions = SymbolicRecreationArguments & {
  projectRoot?: string;
};

/**
 * Verify an existing recreation without entering any creation, subprocess, or
 * staging-directory path. Audition and review tooling must use this function,
 * never `runSymbolicRecreation`, so a missing destination fails closed.
 */
export async function verifyExistingSymbolicRecreation(
  options: RunSymbolicRecreationOptions,
): Promise<{
  status: "resumed";
  destination: string;
  manifest: SymbolicRecreationManifest;
}> {
  if (!options.videoId) throw new Error("A video ID is required.");
  const prepared = await prepareSymbolicMultipassSource({
    projectRoot: options.projectRoot,
    videoId: options.videoId,
    inventoryPath: options.inventoryPath,
    checkpointRoot: options.checkpointRoot,
    mediaRoot: options.mediaRoot,
  });
  const { projectRoot, source, checkpoint, stems } = prepared;
  const settings = symbolicRecreationSettingsSchema.parse(options.settings);
  const inputFingerprint = symbolicRecreationInputFingerprint({
    videoId: options.videoId,
    sourceSha256: source.sha256,
    checkpointFingerprint: checkpoint.inputFingerprint,
    stems,
    settings,
  });
  const destination = path.resolve(
    projectRoot,
    options.outputRoot,
    settings.profile,
    options.videoId,
  );
  const manifest = await verifyCompletedRecreation({
    destination,
    videoId: options.videoId,
    inputFingerprint,
    source,
    checkpoint,
    stems,
    settings,
  });
  return { status: "resumed", destination, manifest };
}

const ATOMIC_RENAME_RETRY_DELAYS_MS = [50, 100, 200, 400, 800, 1_600, 3_200] as const;

type SymbolicRecreationDependencies = {
  runProcess: (invocation: ProcessInvocation) => Promise<ProcessResult>;
  renameDirectory?: (source: string, destination: string) => Promise<void>;
  wait?: (delayMs: number) => Promise<void>;
};

function transientWindowsRenameError(error: unknown): boolean {
  if (!error || typeof error !== "object" || !("code" in error)) return false;
  const code = (error as NodeJS.ErrnoException).code;
  return code === "EPERM" || code === "EACCES" || code === "EBUSY";
}

async function renameRecreationAtomically(input: {
  source: string;
  destination: string;
  renameDirectory: (source: string, destination: string) => Promise<void>;
  wait: (delayMs: number) => Promise<void>;
}): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await input.renameDirectory(input.source, input.destination);
      return;
    } catch (error) {
      const delayMs = ATOMIC_RENAME_RETRY_DELAYS_MS[attempt];
      if (!transientWindowsRenameError(error) || delayMs === undefined) throw error;
      await input.wait(delayMs);
    }
  }
}

export async function runSymbolicRecreation(
  options: RunSymbolicRecreationOptions,
  dependencies: SymbolicRecreationDependencies = { runProcess: runBoundedProcess },
): Promise<{
  status: "created" | "resumed";
  destination: string;
  manifest: SymbolicRecreationManifest;
}> {
  if (!options.videoId) throw new Error("A video ID is required.");
  const prepared = await prepareSymbolicMultipassSource({
    projectRoot: options.projectRoot,
    videoId: options.videoId,
    inventoryPath: options.inventoryPath,
    checkpointRoot: options.checkpointRoot,
    mediaRoot: options.mediaRoot,
  });
  const { projectRoot, source, checkpoint, stems } = prepared;
  const settings = symbolicRecreationSettingsSchema.parse(options.settings);
  const inputFingerprint = symbolicRecreationInputFingerprint({
    videoId: options.videoId,
    sourceSha256: source.sha256,
    checkpointFingerprint: checkpoint.inputFingerprint,
    stems,
    settings,
  });
  const profileRoot = path.resolve(projectRoot, options.outputRoot, settings.profile);
  const destination = path.join(profileRoot, options.videoId);
  try {
    const manifest = await verifyCompletedRecreation({
      destination,
      videoId: options.videoId,
      inputFingerprint,
      source,
      checkpoint,
      stems,
      settings,
    });
    return { status: "resumed", destination, manifest };
  } catch (error) {
    if (await stat(destination).then(() => true, () => false)) throw error;
  }

  const classifierSourcePath = path.join(
    process.cwd(),
    "tools",
    "symbolic-recreation",
    "symbolic_recreation",
    "midi_roles.py",
  );
  const classifierSourceSha256 = createHash("sha256")
    .update(await readFile(classifierSourcePath))
    .digest("hex");
  const existingClassificationReviews = await findMidiClassificationReviews({
    profileRoot,
    videoId: options.videoId,
    recreationInputFingerprint: inputFingerprint,
    classifierSha256: classifierSourceSha256,
  });
  if (
    existingClassificationReviews.length === 1
    && !existingClassificationReviews[0]!.resolution
  ) {
    throw new Error(
      `MIDI role classification still needs review. Run pnpm library:classification -- show --video-id ${options.videoId}`,
    );
  }

  await mkdir(profileRoot, { recursive: true });
  const staging = path.join(
    profileRoot,
    `.${options.videoId}.staging-${process.pid}-${randomUUID()}`,
  );
  let execution: SymbolicRecreationManifest["execution"] = settings.profile === "hybrid"
    ? "HYBRID"
    : "SMALL";
  let fallbackReason: string | null = null;
  try {
    let runner: HybridRunnerReceipt | MultipassRunnerReceipt;
    if (settings.profile === "hybrid") {
      try {
        await dependencies.runProcess(buildHybridRunnerInvocation({
          projectRoot,
          outputPath: staging,
          stems,
          settings,
          runnerCommand: options.hybridRunnerCommand,
          percussionRescuePython: options.percussionRescuePython,
          vocalRescuePython: options.vocalRescuePython,
        }));
      } catch (error) {
        fallbackReason = hybridFallbackReason(error);
        if (!fallbackReason) throw error;
        execution = "SMALL_FALLBACK";
        await rm(staging, { recursive: true, force: true });
      }
      if (execution === "HYBRID") {
        runner = await verifyHybridRunnerOutput({ directory: staging, stems, settings });
      } else {
        const fallbackSettings = smallMultipassSettings(settings);
        await dependencies.runProcess(buildMultipassRunnerInvocation({
          projectRoot,
          outputPath: staging,
          stems,
          settings: fallbackSettings,
          runnerCommand: options.smallRunnerCommand,
        }));
        runner = await verifyMultipassRunnerOutput(staging, {
          stems,
          settings: fallbackSettings,
        });
      }
    } else {
      const smallSettings = smallMultipassSettings(settings);
      await dependencies.runProcess(buildMultipassRunnerInvocation({
        projectRoot,
        outputPath: staging,
        stems,
        settings: smallSettings,
        runnerCommand: options.smallRunnerCommand,
      }));
      runner = await verifyMultipassRunnerOutput(staging, {
        stems,
        settings: smallSettings,
      });
    }

    const midiPath = path.join(staging, "transcription.mid");
    const runnerReceiptPath = path.join(staging, "receipt.json");
    const runnerProvenanceSha256 = symbolicRunnerProvenanceFingerprint(runner);
    const matchingClassificationReviews = existingClassificationReviews.filter((review) =>
      review.context.midi.sha256 === runner.output.sha256
      && review.context.runner.provenanceSha256 === runnerProvenanceSha256);
    if (matchingClassificationReviews.length > 1) {
      throw new Error(
        "Multiple current classification review packages match this MIDI; resolve the duplicate queue before rendering.",
      );
    }
    const classificationReview = matchingClassificationReviews[0];
    if (classificationReview && !classificationReview.resolution) {
      throw new Error(
        `MIDI role classification still needs review. Run pnpm library:classification -- show --video-id ${options.videoId}`,
      );
    }
    const frozenClassificationResolutionPath = classificationReview?.resolution
      ? path.join(staging, "classification-resolution.json")
      : undefined;
    if (classificationReview?.resolution) {
      if (!classificationReview.resolutionBytes || !classificationReview.resolutionSha256) {
        throw new Error("Approved classification review is missing its exact resolution bytes.");
      }
      await Promise.all([
        writeFile(
          path.join(staging, "classification-receipt.json"),
          classificationReview.receiptBytes,
          { flag: "wx" },
        ),
        writeFile(
          frozenClassificationResolutionPath!,
          classificationReview.resolutionBytes,
          { flag: "wx", mode: 0o600 },
        ),
      ]);
    }
    const renderDirectory = path.join(staging, "rendered");
    try {
      await dependencies.runProcess(buildSymbolicRenderInvocation({
        projectRoot,
        midiPath,
        outputPath: renderDirectory,
        rendererCommand: options.rendererCommand,
        runnerProvenanceSha256,
        classificationResolutionPath: frozenClassificationResolutionPath,
      }));
    } catch (error) {
      const classificationReceiptPath = path.join(
        renderDirectory,
        "classification-receipt.json",
      );
      if (!await stat(classificationReceiptPath).then((value) => value.isFile(), () => false)) {
        throw error;
      }
      const reviewDirectory = await persistMidiClassificationReview({
        profileRoot,
        videoId: options.videoId,
        profile: settings.profile,
        recreationInputFingerprint: inputFingerprint,
        midiPath,
        runnerReceiptPath,
        runnerProvenanceSha256,
        classificationReceiptPath,
        expectedRoles: expectedOutputRoles(runner),
      });
      const reviewError = new Error(
        `MIDI role classification needs review. Saved ${path.relative(projectRoot, reviewDirectory)}. `
        + `Run pnpm library:classification -- show --video-id ${options.videoId}`,
        { cause: error },
      );
      Object.assign(reviewError, { classificationReviewDirectory: reviewDirectory });
      throw reviewError;
    }
    const render = await verifySymbolicRenderOutput(renderDirectory, runner.output.sha256);
    if (
      JSON.stringify(render.outputs.map((output) => output.role))
      !== JSON.stringify(expectedOutputRoles(runner))
    ) {
      throw new Error("Rendered role order does not match the selected recreation passes.");
    }
    if (classificationReview?.resolution) {
      if (
        !render.manual_resolution
        || !isDeepStrictEqual(render.manual_resolution, {
          ...classificationReview.resolution,
          resolution_sha256: classificationReview.resolutionSha256,
        })
      ) {
        throw new Error("Rendered roles did not preserve the exact approved classification resolution.");
      }
    } else if (render.manual_resolution) {
      throw new Error("Renderer claimed an unrequested manual classification resolution.");
    }
    const manifest = symbolicRecreationManifestSchema.parse({
      schemaVersion: 2,
      status: "COMPLETE",
      strategy: "SOURCE_ASSISTED_RECREATION",
      profile: settings.profile,
      execution,
      fallbackReason,
      youtubeVideoId: options.videoId,
      inputFingerprint,
      completedAt: new Date().toISOString(),
      source,
      separationCheckpoint: {
        inputFingerprint: checkpoint.inputFingerprint,
        completedAt: checkpoint.completedAt,
        arrangementSlug: checkpoint.arrangement.slug,
        stems: stems.map((stem) => ({
          role: stem.role,
          bytes: stem.bytes,
          sha256: stem.sha256,
        })),
      },
      settings,
      runner: execution === "HYBRID"
        ? { schemaVersion: runner.schema_version, strategy: "SOURCE_ASSISTED_HYBRID" }
        : { schemaVersion: 1, strategy: "SOURCE_ASSISTED_MULTIPASS" },
      artifacts: {
        midi: "transcription.mid",
        runnerReceipt: "receipt.json",
        renderDirectory: "rendered",
        renderReceipt: "rendered/render-receipt.json",
        ...(classificationReview?.resolution ? {
          classificationReceipt: "classification-receipt.json" as const,
          classificationResolution: "classification-resolution.json" as const,
        } : {}),
      },
      review: {
        required: true,
        promoted: false,
        reason: "A human listening comparison is required before game audio can change.",
      },
    });
    await writeFile(
      path.join(staging, "orchestration.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
      { encoding: "utf8", flag: "wx" },
    );
    await renameRecreationAtomically({
      source: staging,
      destination,
      renameDirectory: dependencies.renameDirectory ?? rename,
      wait: dependencies.wait ?? ((delayMs) => new Promise((resolve) => {
        setTimeout(resolve, delayMs);
      })),
    });
    return { status: "created", destination, manifest };
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}
