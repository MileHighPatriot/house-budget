import { SEED_STAMP, type Match } from './types';

// Prefer the newest edit, breaking ties by device and ID so every phone agrees.
function newer(a: Match, b: Match): boolean {
  const at = a.updatedAt ?? SEED_STAMP;
  const bt = b.updatedAt ?? SEED_STAMP;
  if (at !== bt) return at > bt;
  const by = a.updatedBy ?? '';
  const other = b.updatedBy ?? '';
  return by !== other ? by > other : a.id > b.id;
}

/** A transaction can have only one match, even if two writers used different IDs. */
export function uniqueMatches(matches: Match[]): Match[] {
  const byRow = new Map<string, Match>();
  for (const match of matches) {
    const old = byRow.get(match.rowId);
    if (!old || newer(match, old)) byRow.set(match.rowId, match);
  }
  return byRow.size === matches.length ? matches : [...byRow.values()];
}
