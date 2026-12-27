import { checkAuthor, checkParent } from "./delivery.js";
import { hash } from "./exchange.js";
import { activeBreaks, mergeEdits, readEdit, validDay, visibleEdits } from "./offline.js";
import type { Edit } from "./offline.js";
import type { PublicVerified, Verified } from "./recovery.js";
import { historicalGrant, withRevisionKey } from "./revision.js";
import type { Hpke, RecoveryDocument, Revision } from "./revision.js";

export type ArchiveEdit = Edit & { generation: string };
export type Boundaries = Record<string, string>;
export type Reference = { operation: string; receipt: string };

export class ArchiveError extends Error {}

export function checkArchive(valid: boolean, message = "Invalid archive. Check the file and unlock material."): asserts valid {
  if (!valid) throw new ArchiveError(message);
}

// Verify the author at the signed tip, both copies and the encrypted
// parent before deriving either view. No record keys escape.
export async function inspectHistory(hpke: Hpke, material: Verified, document: RecoveryDocument,
    revisions: Revision[], boundaries: Boundaries) {
  const edits: ArchiveEdit[] = [], receipts = new Map<string, string>();
  const unverified = new Set<string>();
  for (const revision of revisions) {
    const { record } = revision, generation = record[6], operation = record[9];
    const source = material.generations.get(generation);
    checkArchive(!!source && !receipts.has(operation));
    checkArchive(!!revision.recovery, "Missing recovery copy. Retry with an intact archive.");
    const grant = historicalGrant(source.enrollment.root, source.state, record);
    await withRevisionKey(hpke, source.enrollment, revision, document, async (intent, _, receipt) => {
      checkParent(record, intent);
      if (grant) {
        const approval = await hash(grant[1]), day = boundaries[approval];
        // An older generation can predate the surviving vault. A signed
        // approval commits to encrypted settings, not a recoverable day.
        if (record[11] === approval && !validDay(day)) unverified.add(operation);
        else await checkAuthor(record, intent, grant, day);
      }
      receipts.set(operation, receipt);
      edits.push({ operation, intent, generation });
    }, grant);
  }
  return { edits, receipts, unverified };
}

// Do not join corrections across generations. Project only after validating
// the complete chains. Cross-boundary moves become arrivals or withdrawals.
export function historyView(material: PublicVerified, edits: ArchiveEdit[], drafts: string[],
    unverified: Set<string>, firstDay?: string, projected = false) {
  const records: ArchiveEdit[] = [], pending = new Set(drafts);
  const other: ArchiveEdit[] = [];
  const known = new Set<string>();
  const groups = new Map<string, Edit[]>();
  for (const edit of edits) {
    const { operation, intent, generation } = edit;
    checkArchive(material.generations.has(generation) && !known.has(operation));
    known.add(operation);
    let action;
    try {
      action = readEdit(edit);
    } catch {
      // Older versions accepted opaque observations. checkParent already
      // rejected malformed corrections and mismatched parent references.
      checkArchive(!projected);
      if (!pending.has(operation) && !unverified.has(operation)) other.push(edit);
      continue;
    }
    if (projected) {
      checkArchive(Object.keys(edit).length === 3 && validDay(firstDay) &&
        action.day >= firstDay && (!action.from || action.from >= firstDay));
    } else checkArchive(action.kind !== "arrival" && action.kind !== "withdraw");
    if (pending.has(operation)) continue;
    const group = groups.get(generation) ?? [];
    group.push({ operation, intent });
    groups.set(generation, group);
  }
  checkArchive(pending.size === drafts.length && drafts.every(id => known.has(id)));
  for (const [generation, group] of groups) {
    // Hide an uncertain undo or move together with its ancestors and
    // successors. Do not lose independent breaks in the same generation.
    const { ordered } = mergeEdits([], group);
    const roots = new Map<string, string>(), withheld = new Set<string>();
    for (const { operation, target } of ordered) {
      const root = target ? roots.get(target)! : operation;
      roots.set(operation, root);
      if (unverified.has(operation)) withheld.add(root);
    }
    const verified = group.filter(edit => !withheld.has(roots.get(edit.operation)!));
    for (const edit of visibleEdits(verified, firstDay)) records.push({ ...edit, generation });
  }
  const { active } = activeBreaks({ records, pending: 0 });
  return { records, active, other, drafts: edits.filter(edit => pending.has(edit.operation)) };
}

// A missing move or undo must never release the stale parent to a phone.
export function compareLocal(history: Awaited<ReturnType<typeof inspectHistory>>, generation: string,
    local: { records: Edit[]; receipts: Reference[] }) {
  const known = new Map(history.edits.map(edit => [edit.operation, edit]));
  for (const { operation, intent } of local.records) {
    const saved = known.get(operation);
    checkArchive(saved?.generation === generation && saved.intent === intent,
      "A local edit is missing or different. Sync and retry the export.");
  }
  for (const { operation, receipt } of local.receipts)
    checkArchive(history.receipts.get(operation) === receipt, "Missing or changed recovery record. Repair and retry.");
}
