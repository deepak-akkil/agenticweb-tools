import { useState } from 'react';
import { Link } from 'wouter';
import { useMutation } from '@tanstack/react-query';
import { ArrowRight, Check, Trash2 } from 'lucide-react';
import { CopyField, CredentialsButton, confirmDiscardToken } from '@/site/created';
import { apiErrorCode, apiErrorMessage } from '@/polls/pollFormat';
import { cancelBidding, type CreatedBidding } from './api';

/**
 * The link to share and the admin token, shown once to whoever created the bidding: on the bidding page they are
 * taken to, and on /bids if they come back before dismissing it. `open` is whether the bidding can still be cancelled.
 */
export function CreatedBiddingPanel({ created, open, linkToBidding, dismissLabel, onDismiss, onCancelled }: {
  created: CreatedBidding;
  open: boolean;
  linkToBidding?: boolean;
  dismissLabel: string;
  onDismiss: () => void;
  onCancelled: () => void;
}) {
  // Copying or downloading the token counts as saved; otherwise leaving the panel asks first.
  const [saved, setSaved] = useState(false);
  // The admin token only ever leaves this page as the bearer header of the cancel request.
  const cancel = useMutation({ mutationFn: () => cancelBidding(created.id, created.adminToken), onSuccess: onCancelled });
  const locked = !open || apiErrorCode(cancel.error) === 'bidding_locked';
  const name = created.title ?? created.specText;

  return <div className="poll-panel poll-created bid-created" aria-live="polite">
    <span className="poll-panel-kicker"><Check size={12} /> BIDDING CREATED</span>
    <h3 className="bid-created-title">{name}</h3>
    <CopyField label="Bidding link: send this to the other bidders" value={created.url} testId="text-created-bidding-url" />
    <CopyField label="Admin token: shown only once" value={created.adminToken} secret testId="text-created-bidding-token" onCopied={() => setSaved(true)} />
    <p className="poll-hint">The token has one use: cancelling this bidding while it is still open, which erases the bids placed so far without showing them. It does not show you any bid. Once bidding has closed, the bidding and its record are permanent. The link is for the other bidders: <b>anyone who has it can read the bidding and place a bid</b>. Both stay here, in this tab only, until you choose “{dismissLabel}”.</p>
    <div className="poll-actions">
      {linkToBidding && <Link href={`/b/${created.id}`} className="site-button" data-testid="link-open-created-bidding">Open bidding page <ArrowRight size={14} /></Link>}
      <CredentialsButton fileName={`bidding-${created.id}.txt`} testId="button-download-bidding-credentials" onSaved={() => setSaved(true)}
        lines={[['Bidding', name], ['Bidding page', created.url], ['Bidding id', created.id], ['Admin token', created.adminToken]]} />
      <button type="button" className="site-button secondary" disabled={locked || cancel.isPending} data-testid="button-cancel-bidding"
        onClick={() => { if (window.confirm('Cancel this bidding? It is removed for everyone, its link stops working, and the bids placed so far are erased without being shown.')) cancel.mutate(); }}>
        <Trash2 size={13} /> {cancel.isPending ? 'Cancelling…' : locked ? 'Bidding has closed' : 'Cancel bidding'}
      </button>
      <button type="button" className="poll-ghost" onClick={() => { if (confirmDiscardToken(saved, 'admin')) onDismiss(); }} data-testid="button-dismiss-created-bidding">{dismissLabel}</button>
    </div>
    {cancel.isError && <p className="poll-error" role="alert">{apiErrorMessage(cancel.error)}</p>}
  </div>;
}
