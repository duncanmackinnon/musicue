export function hasScheduleCollision(
  existing: { revisionId: string } | null,
  requestedRevisionId: string,
): boolean {
  return Boolean(existing && existing.revisionId !== requestedRevisionId);
}
