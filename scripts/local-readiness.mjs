import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { parseEnv } from "node:util";
import { fileURLToPath } from "node:url";

const DEFAULT_PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE_EXTENSIONS = new Set([".aac", ".wav", ".flac", ".mp3", ".m4a", ".ogg"]);
const PLACEHOLDER_PATTERN = /replace|example|change[-_ ]?me|placeholder|at-least|random|different.*secret/iu;
const STANDARD_GOOGLE_API_KEY_PATTERN = /^AIza[A-Za-z0-9_-]{35}$/u;
const YOUTUBE_VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/u;
const SHA256_PATTERN = /^[a-f\d]{64}$/u;
const BULK_STEM_ROLES = ["drums", "bass", "other", "vocals"];

async function fileStatus(filePath) {
  try {
    return await stat(filePath);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

async function countSourceRecordings(root) {
  let count = 0;
  const visit = async (directory) => {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (error?.code === "ENOENT") return;
      throw error;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) await visit(path.join(directory, entry.name));
      else if (entry.isFile() && SOURCE_EXTENSIONS.has(path.extname(entry.name).toLocaleLowerCase())) count += 1;
    }
  };
  await visit(root);
  return count;
}

async function classifyPrivateManifest(manifestPath) {
  let source;
  try {
    source = await readFile(manifestPath, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return "missing";
    throw error;
  }
  try {
    const manifest = JSON.parse(source);
    if (manifest?.generator === "musicue-private-source-separation"
        && manifest?.generatorVersion === 2
        && manifest?.provenance?.sourceAudioUsed === true
        && manifest?.provenance?.separatedSourceAudio === true) {
      return "source-separated-v2";
    }
    if (manifest?.generator === "musicue-private-midi-synth"
        || manifest?.provenance?.sourceAudioUsed === false
        || manifest?.arrangements?.some?.((arrangement) => arrangement?.midi)) {
      return "legacy-midi-synth";
    }
    return "unknown";
  } catch {
    return "invalid";
  }
}

async function jsonFilesBelow(directory) {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
  const files = [];
  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await jsonFilesBelow(entryPath));
    else if (entry.isFile() && path.extname(entry.name).toLocaleLowerCase() === ".json") {
      files.push(entryPath);
    }
  }
  return files;
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function isPositiveSafeInteger(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.length > 0;
}

function isSafeRelativePosixPath(value) {
  return isNonEmptyString(value)
    && !value.includes("\\")
    && !value.startsWith("/")
    && !/^[A-Za-z]:/u.test(value)
    && value.split("/").every((segment) => segment && segment !== "." && segment !== "..");
}

function validBulkSource(source) {
  return isRecord(source)
    && isSafeRelativePosixPath(source.relativePath)
    && SHA256_PATTERN.test(source.sha256 ?? "")
    && isPositiveSafeInteger(source.bytes)
    && SOURCE_EXTENSIONS.has(source.extension)
    && isFiniteNumber(source.durationSeconds)
    && source.durationSeconds > 0
    && isPositiveSafeInteger(source.sampleRateHz)
    && Number.isSafeInteger(source.channels)
    && source.channels > 0
    && source.channels <= 64
    && isFiniteNumber(source.excerptStartSeconds)
    && source.excerptStartSeconds >= 0
    && source.excerptStartSeconds + 24 <= source.durationSeconds + 0.000_001;
}

function validProgressiveMix(mix) {
  return isRecord(mix)
    && Number.isSafeInteger(mix.revealedStems)
    && mix.revealedStems >= 1
    && mix.revealedStems <= 6
    && isFiniteNumber(mix.peak)
    && mix.peak >= 0
    && isFiniteNumber(mix.peakDbfs)
    && isFiniteNumber(mix.rms)
    && mix.rms >= 0
    && isFiniteNumber(mix.rmsDbfs);
}

function validSeparationMetadata(separation) {
  return isRecord(separation)
    && ["demucs", "external", "test"].includes(separation.engine)
    && isNonEmptyString(separation.version)
    && isNonEmptyString(separation.model)
    && isNonEmptyString(separation.device)
    && isFiniteNumber(separation.segmentSeconds)
    && separation.segmentSeconds > 0
    && isFiniteNumber(separation.overlap)
    && separation.overlap >= 0
    && separation.overlap < 1
    && Number.isSafeInteger(separation.shifts)
    && separation.shifts >= 0
    && isFiniteNumber(separation.contextSeconds)
    && separation.contextSeconds >= 0
    && isRecord(separation.runtime)
    && (separation.runtime.torchVersion === null
      || isNonEmptyString(separation.runtime.torchVersion))
    && separation.runtime.sampleRate === 44_100;
}

function validStemShape(stem, index, arrangementSlug) {
  return isRecord(stem)
    && stem.slot === index + 1
    && BULK_STEM_ROLES.includes(stem.role)
    && isNonEmptyString(stem.instrument)
    && isNonEmptyString(stem.label)
    && isNonEmptyString(stem.fileName)
    && isSafeRelativePosixPath(stem.relativePath)
    && typeof stem.storageKey === "string"
    && stem.storageKey.startsWith(`private/v2/${arrangementSlug}/`)
    && SHA256_PATTERN.test(stem.sha256 ?? "")
    && isPositiveSafeInteger(stem.bytes)
    && stem.sampleRate === 44_100
    && stem.channels === 2
    && stem.bitsPerSample === 24
    && stem.frameCount === 44_100 * 24
    && stem.durationSeconds === 24
    && isFiniteNumber(stem.peakDbfs)
    && isFiniteNumber(stem.rmsDbfs)
    && isFiniteNumber(stem.dcOffset)
    && isFiniteNumber(stem.crestFactor)
    && isFiniteNumber(stem.stereoDifferenceRms)
    && Array.isArray(stem.waveformPeaks)
    && stem.waveformPeaks.length > 0
    && stem.waveformPeaks.every(
      (peak) => isFiniteNumber(peak) && peak >= 0 && peak <= 1,
    );
}

function safePrivateStoragePath(mediaRoot, storageKey) {
  if (typeof storageKey !== "string" || !storageKey.startsWith("private/v2/")) return null;
  const segments = storageKey.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) return null;
  const privateRoot = path.resolve(mediaRoot, "private");
  const assetPath = path.resolve(mediaRoot, ...segments);
  return assetPath.startsWith(`${privateRoot}${path.sep}`) ? assetPath : null;
}

async function validBulkCheckpointFingerprint(checkpointPath, mediaRoot) {
  let checkpoint;
  try {
    checkpoint = JSON.parse(await readFile(checkpointPath, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT" || error instanceof SyntaxError) return null;
    throw error;
  }
  if (!isRecord(checkpoint)
      || checkpoint.schemaVersion !== 1
      || !YOUTUBE_VIDEO_ID_PATTERN.test(checkpoint.youtubeVideoId ?? "")
      || !SHA256_PATTERN.test(checkpoint.inputFingerprint ?? "")
      || !validBulkSource(checkpoint.source)
      || !isNonEmptyString(checkpoint.completedAt)
      || Number.isNaN(Date.parse(checkpoint.completedAt))
      || !isRecord(checkpoint.arrangement)
      || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(checkpoint.arrangement.slug ?? "")
      || checkpoint.arrangement.durationSeconds !== 24
      || !isFiniteNumber(checkpoint.arrangement.commonMixGain)
      || checkpoint.arrangement.commonMixGain <= 0
      || !isFiniteNumber(checkpoint.arrangement.limiterCeilingDbfs)
      || !Array.isArray(checkpoint.arrangement.progressiveMixes)
      || checkpoint.arrangement.progressiveMixes.length < 2
      || checkpoint.arrangement.progressiveMixes.length > 6
      || !checkpoint.arrangement.progressiveMixes.every(validProgressiveMix)
      || !isRecord(checkpoint.arrangement.source)
      || !isNonEmptyString(checkpoint.arrangement.source.fileName)
      || checkpoint.arrangement.source.sha256 !== checkpoint.source.sha256
      || checkpoint.arrangement.source.bytes !== checkpoint.source.bytes
      || !isFiniteNumber(checkpoint.arrangement.source.excerptStartSeconds)
      || Math.abs(
        checkpoint.arrangement.source.excerptStartSeconds
          - checkpoint.source.excerptStartSeconds,
      ) > 1 / 44_100
      || checkpoint.arrangement.source.excerptDurationSeconds !== 24
      || !validSeparationMetadata(checkpoint.arrangement.separation)
      || !isRecord(checkpoint.arrangement.reconstruction)
      || !isFiniteNumber(checkpoint.arrangement.reconstruction.correlation)
      || checkpoint.arrangement.reconstruction.correlation < 0.85
      || checkpoint.arrangement.reconstruction.correlation > 1.000_001
      || !isFiniteNumber(checkpoint.arrangement.reconstruction.relativeErrorDb)
      || !Array.isArray(checkpoint.arrangement.stems)
      || checkpoint.arrangement.stems.length < 2
      || checkpoint.arrangement.stems.length > BULK_STEM_ROLES.length
      || checkpoint.arrangement.progressiveMixes.length !== checkpoint.arrangement.stems.length
      || !checkpoint.arrangement.progressiveMixes.every(
        (mix, index) => mix.revealedStems === index + 1,
      )) {
    return null;
  }
  let previousRoleIndex = -1;
  for (const [index, stem] of checkpoint.arrangement.stems.entries()) {
    const roleIndex = BULK_STEM_ROLES.indexOf(stem.role);
    if (roleIndex <= previousRoleIndex) return null;
    previousRoleIndex = roleIndex;
    const assetPath = validStemShape(stem, index, checkpoint.arrangement.slug)
      ? safePrivateStoragePath(mediaRoot, stem.storageKey)
      : null;
    if (!assetPath
    ) return null;
    const assetMetadata = await fileStatus(assetPath);
    if (!assetMetadata?.isFile() || assetMetadata.size !== stem.bytes) return null;
  }
  return {
    inputFingerprint: checkpoint.inputFingerprint,
    stems: checkpoint.arrangement.stems.map((stem) => ({
      slot: stem.slot,
      storageKey: stem.storageKey,
      checksumSha256: stem.sha256,
    })),
  };
}

async function validBulkCheckpoints(checkpointRoot, mediaRoot) {
  const checkpoints = [];
  for (const checkpointPath of await jsonFilesBelow(checkpointRoot)) {
    const checkpoint = await validBulkCheckpointFingerprint(checkpointPath, mediaRoot);
    if (checkpoint) checkpoints.push(checkpoint);
  }
  return checkpoints;
}

async function databaseHasBulkCheckpoint(databasePath, checkpoints) {
  if (!databasePath || checkpoints.length === 0) return false;
  let database;
  try {
    const { default: Database } = await import("better-sqlite3");
    database = new Database(databasePath, { readonly: true, fileMustExist: true });
    const rows = database.prepare(`
      SELECT revision.id AS revisionId,
             stem.slot AS slot,
             asset.storageKey AS storageKey,
             asset.checksumSha256 AS checksumSha256,
             asset.quarantined AS quarantined
      FROM PackItem AS item
      INNER JOIN Pack AS pack ON pack.id = item.packId
      INNER JOIN ArrangementRevision AS revision ON revision.id = item.revisionId
      INNER JOIN Arrangement AS arrangement ON arrangement.id = revision.arrangementId
      INNER JOIN Stem AS stem ON stem.revisionId = revision.id
      INNER JOIN MediaAsset AS asset ON asset.id = stem.mediaAssetId
      WHERE pack.slug = 'private-library'
        AND pack.published = 1
        AND revision.selectable = 1
        AND revision.sourceFingerprint IS NOT NULL
        AND arrangement.status = 'PRIVATE'
      ORDER BY revision.id, stem.slot
    `).all();
    const rowsByRevision = new Map();
    for (const row of rows) {
      const revisionRows = rowsByRevision.get(row.revisionId) ?? [];
      revisionRows.push(row);
      rowsByRevision.set(row.revisionId, revisionRows);
    }
    return [...rowsByRevision.values()].some((revisionRows) => checkpoints.some((checkpoint) =>
      revisionRows.length === checkpoint.stems.length
      && revisionRows.every((row, index) => {
        const expected = checkpoint.stems[index];
        return row.quarantined === 0
          && row.slot === expected.slot
          && row.storageKey === expected.storageKey
          && row.checksumSha256 === expected.checksumSha256;
      })));
  } catch {
    return false;
  } finally {
    database?.close();
  }
}

function validAdminHash(value) {
  const match = /^scrypt:([A-Za-z0-9_-]+):([A-Za-z0-9_-]+)$/u.exec(value ?? "");
  if (!match) return false;
  try {
    return Buffer.from(match[1], "base64url").byteLength === 16
      && Buffer.from(match[2], "base64url").byteLength === 64;
  } catch {
    return false;
  }
}

function safeProjectRelativeDatabase(projectRoot, databaseUrl) {
  if (!databaseUrl?.startsWith("file:./")) return null;
  const relative = databaseUrl.slice("file:./".length).replaceAll("\\", "/");
  if (!relative || relative.split("/").some((part) => !part || part === "." || part === "..")) return null;
  return path.resolve(projectRoot, relative);
}

export async function inspectLocalReadiness(projectRoot = DEFAULT_PROJECT_ROOT) {
  const envPath = path.join(projectRoot, ".env.local");
  let environment = {};
  let environmentFilePresent = false;
  let environmentParseError = false;
  try {
    environment = parseEnv(await readFile(envPath, "utf8"));
    environmentFilePresent = true;
  } catch (error) {
    if (error?.code !== "ENOENT") environmentParseError = true;
  }

  const nodeReady = Number(process.versions.node.split(".")[0]) === 24;
  const dependenciesInstalled = Boolean(
    await fileStatus(path.join(projectRoot, "node_modules", "next", "package.json")),
  ) && Boolean(await fileStatus(path.join(projectRoot, "node_modules", "tsx", "package.json")));
  const sqliteProfile = environment.DATABASE_KIND === "sqlite"
    && environment.MEDIA_STORAGE === "filesystem";
  const databasePath = safeProjectRelativeDatabase(projectRoot, environment.DATABASE_URL);
  const databaseMetadata = databasePath ? await fileStatus(databasePath) : null;
  const databaseInitialized = Boolean(databaseMetadata?.isFile() && databaseMetadata.size > 0);
  const secretPairReady = Boolean(environment.SESSION_SECRET)
    && Boolean(environment.TOKEN_HASH_SECRET)
    && environment.SESSION_SECRET !== environment.TOKEN_HASH_SECRET
    && environment.SESSION_SECRET.length >= 32
    && environment.TOKEN_HASH_SECRET.length >= 32
    && !PLACEHOLDER_PATTERN.test(environment.SESSION_SECRET)
    && !PLACEHOLDER_PATTERN.test(environment.TOKEN_HASH_SECRET);
  const adminReady = validAdminHash(environment.ADMIN_PASSWORD_HASH);
  const runtimeBlockers = [];
  if (!nodeReady) runtimeBlockers.push("node-24-required");
  if (!dependenciesInstalled) runtimeBlockers.push("dependencies-not-installed");
  if (!environmentFilePresent) runtimeBlockers.push("env-file-missing");
  if (environmentParseError) runtimeBlockers.push("env-file-invalid");
  if (!sqliteProfile) runtimeBlockers.push("local-provider-profile-invalid");
  if (!databasePath) runtimeBlockers.push("database-url-invalid");
  if (!databaseInitialized) runtimeBlockers.push("sqlite-database-not-initialized");
  if (!secretPairReady) runtimeBlockers.push("runtime-secrets-missing-or-invalid");
  if (!adminReady) runtimeBlockers.push("admin-password-hash-missing-or-invalid");

  const youtubeApiKey = environment.YOUTUBE_API_KEY?.trim() ?? "";
  const youtubeApiKeyConfigured = STANDARD_GOOGLE_API_KEY_PATTERN.test(youtubeApiKey);
  const sourceRoot = path.resolve(
    projectRoot,
    environment.PRIVATE_LIBRARY_SOURCE_ROOT || "var/source-audio/private",
  );
  const sourceRecordingCount = await countSourceRecordings(sourceRoot);
  const mediaRoot = path.resolve(projectRoot, environment.MEDIA_ROOT || "var/media");
  const privateMediaRoot = path.join(mediaRoot, "private");
  const [manifestMediaKind, bulkCheckpoints] = await Promise.all([
    classifyPrivateManifest(path.join(privateMediaRoot, "manifest.json")),
    validBulkCheckpoints(path.join(privateMediaRoot, "checkpoints"), mediaRoot),
  ]);
  const generatedMediaKind = bulkCheckpoints.length > 0
    ? "source-separated-bulk-v2"
    : manifestMediaKind;
  const bulkDatabaseReady = generatedMediaKind !== "source-separated-bulk-v2"
    || await databaseHasBulkCheckpoint(databasePath, bulkCheckpoints);
  const privateModeEnabled = environment.PRIVATE_LIBRARY_MODE === "true";
  const sourceSeparatedMediaReady = generatedMediaKind === "source-separated-v2"
    || generatedMediaKind === "source-separated-bulk-v2";
  const localRuntimeReady = runtimeBlockers.length === 0;
  const contentBootstrapBlockers = [];
  if (!youtubeApiKeyConfigured) contentBootstrapBlockers.push(
    youtubeApiKey.length === 0 ? "youtube-api-key-missing" : "youtube-api-key-invalid",
  );
  if (sourceRecordingCount === 0) contentBootstrapBlockers.push("source-recordings-missing");
  const playableBlockers = [];
  if (!localRuntimeReady) playableBlockers.push("local-runtime-not-ready");
  if (!sourceSeparatedMediaReady) playableBlockers.push(
    generatedMediaKind === "legacy-midi-synth" ? "legacy-midi-assets-only" : "source-separated-media-missing",
  );
  if (!bulkDatabaseReady) playableBlockers.push("private-library-database-not-seeded");
  if (!privateModeEnabled) playableBlockers.push("private-library-mode-disabled");

  return {
    schemaVersion: 1,
    localRuntime: {
      ready: localRuntimeReady,
      nodeVersion: process.versions.node,
      node24: nodeReady,
      dependenciesInstalled,
      environmentFilePresent,
      environmentParseError,
      sqliteProfile,
      databaseInitialized,
      runtimeSecretsReady: secretPairReady,
      adminCredentialReady: adminReady,
      blockers: runtimeBlockers,
    },
    youtubeMetadata: {
      ready: youtubeApiKeyConfigured,
      apiKeyConfigured: youtubeApiKeyConfigured,
      blockers: youtubeApiKeyConfigured
        ? []
        : [youtubeApiKey.length === 0 ? "youtube-api-key-missing" : "youtube-api-key-invalid"],
    },
    privateLibrary: {
      playable: playableBlockers.length === 0,
      modeEnabled: privateModeEnabled,
      sourceRecordingsPresent: sourceRecordingCount > 0,
      sourceRecordingCount,
      generatedMediaKind,
      sourceSeparatedMediaReady,
      contentBootstrapReady: contentBootstrapBlockers.length === 0,
      contentBootstrapBlockers,
      playableBlockers,
    },
  };
}

function humanSummary(status) {
  const mark = (ready) => ready ? "READY" : "NOT READY";
  return [
    `Local runtime: ${mark(status.localRuntime.ready)}`,
    `YouTube metadata: ${mark(status.youtubeMetadata.ready)}`,
    `Source recordings: ${status.privateLibrary.sourceRecordingCount}`,
    `Generated media: ${status.privateLibrary.generatedMediaKind}`,
    `Private library playable: ${mark(status.privateLibrary.playable)}`,
  ].join("\n");
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : null;
if (invokedPath === fileURLToPath(import.meta.url)) {
  const argumentsList = process.argv.slice(2);
  const unknown = argumentsList.find((argument) => argument !== "--json");
  if (unknown) {
    process.stderr.write(`Unknown readiness option: ${unknown}\n`);
    process.exitCode = 2;
  } else {
    inspectLocalReadiness().then((status) => {
      process.stdout.write(argumentsList.includes("--json")
        ? `${JSON.stringify(status, null, 2)}\n`
        : `${humanSummary(status)}\n`);
    }).catch((error) => {
      process.stderr.write(`${error instanceof Error ? error.message : error}\n`);
      process.exitCode = 1;
    });
  }
}
