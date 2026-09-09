import { Temporal } from "@js-temporal/polyfill";

export type BulkPrivateLibraryScheduleRow = {
  id: string;
  dateKey: string;
  puzzleNumber: number;
  revisionId: string;
  published: boolean;
  attemptCount: number;
  ownership: "BULK" | "LEGACY" | "OTHER";
};

export type BulkPrivateLibrarySchedulePlan = {
  updates: Array<{
    id: string;
    revisionId: string;
    published: boolean;
  }>;
  creates: Array<{
    dateKey: string;
    puzzleNumber: number;
    revisionId: string;
    published: true;
  }>;
};

/**
 * Reconciles only schedule rows owned by the private-library seed/importer.
 * Historical rows and rows with attempts stay immutable, and unrelated rows
 * retain their dates and puzzle numbers.
 */
export function planBulkPrivateLibrarySchedule(input: {
  revisionIds: readonly string[];
  today: string;
  rows: readonly BulkPrivateLibraryScheduleRow[];
}): BulkPrivateLibrarySchedulePlan {
  const eligibleRevisionIds = [...new Set(input.revisionIds)];
  const eligible = new Set(eligibleRevisionIds);
  const managedRows = input.rows
    .filter((row) => row.dateKey >= input.today && row.attemptCount === 0)
    .filter((row) => row.ownership === "BULK"
      || (row.ownership === "LEGACY" && !row.published))
    .sort((left, right) => left.dateKey.localeCompare(right.dateKey)
      || left.puzzleNumber - right.puzzleNumber
      || left.id.localeCompare(right.id));
  const managedIds = new Set(managedRows.map((row) => row.id));
  const preservedRevisionIds = new Set(input.rows
    .filter((row) => !managedIds.has(row.id) && eligible.has(row.revisionId))
    .map((row) => row.revisionId));
  const revisionsToPlace = eligibleRevisionIds.filter(
    (revisionId) => !preservedRevisionIds.has(revisionId),
  );

  const remainingCounts = new Map<string, number>();
  for (const row of managedRows) {
    remainingCounts.set(row.revisionId, (remainingCounts.get(row.revisionId) ?? 0) + 1);
  }
  for (const revisionId of revisionsToPlace.slice(0, managedRows.length)) {
    const count = remainingCounts.get(revisionId) ?? 0;
    if (count > 0) remainingCounts.set(revisionId, count - 1);
  }
  const remainderRevisionIds: string[] = [];
  for (const row of managedRows) {
    const count = remainingCounts.get(row.revisionId) ?? 0;
    if (count === 0) continue;
    remainderRevisionIds.push(row.revisionId);
    remainingCounts.set(row.revisionId, count - 1);
  }

  const assignments = [
    ...revisionsToPlace.slice(0, managedRows.length).map((revisionId) => ({
      revisionId,
      published: true,
    } as const)),
    ...remainderRevisionIds.map((revisionId) => ({
      revisionId,
      published: false,
    } as const)),
  ];
  const updates = managedRows.flatMap((row, index) => {
    const assignment = assignments[index];
    if (!assignment) return [];
    if (row.revisionId === assignment.revisionId && row.published === assignment.published) {
      return [];
    }
    return [{ id: row.id, ...assignment }];
  });

  const occupiedDates = new Set(input.rows.map((row) => row.dateKey));
  let candidateDate = Temporal.PlainDate.from(input.today);
  let nextPuzzleNumber = input.rows.reduce(
    (maximum, row) => Math.max(maximum, row.puzzleNumber),
    0,
  );
  const creates: BulkPrivateLibrarySchedulePlan["creates"] = [];
  for (const revisionId of revisionsToPlace.slice(managedRows.length)) {
    while (occupiedDates.has(candidateDate.toString())) {
      candidateDate = candidateDate.add({ days: 1 });
    }
    const dateKey = candidateDate.toString();
    nextPuzzleNumber += 1;
    creates.push({ dateKey, puzzleNumber: nextPuzzleNumber, revisionId, published: true });
    occupiedDates.add(dateKey);
    candidateDate = candidateDate.add({ days: 1 });
  }
  return { updates, creates };
}
