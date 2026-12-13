import { PENDING_BATCH } from '../../supabase/functions/_shared/purchases';

/** Whether an entry is a charge the bank has not finished posting. Its batch says so. */
export const isPending = (row: { batch?: string | null }): boolean => row.batch === PENDING_BATCH;

/** A small muted mark that sits with the amount of a pending charge. A posted one shows nothing. */
export function PendingTag({ pending }: { pending: boolean | undefined }) {
  return pending ? <span className="tag-pending" data-testid="pending-tag">pending</span> : null;
}
