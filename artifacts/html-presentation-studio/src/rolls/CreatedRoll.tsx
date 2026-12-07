import { useState } from 'react';
import { Link } from 'wouter';
import { useMutation } from '@tanstack/react-query';
import { ArrowRight, Check, Trash2 } from 'lucide-react';
import { CopyField, CredentialsButton, confirmDiscardToken } from '@/site/created';
import { apiErrorCode, apiErrorMessage } from '@/polls/pollFormat';
import { cancelRoll, type CreatedRoll } from './api';

/**
 * The link to share and the admin token, shown once to whoever created the roll: on the roll page they are taken
 * to, and on /dice if they come back before dismissing it. `open` is whether the roll can still be cancelled.
 */
export function CreatedRollPanel({ created, open, linkToRoll, dismissLabel, onDismiss, onCancelled }: {
  created: CreatedRoll;
  open: boolean;
  linkToRoll?: boolean;
  dismissLabel: string;
  onDismiss: () => void;
  onCancelled: () => void;
}) {
  // Copying or downloading the token counts as saved; otherwise leaving the panel asks first.
  const [saved, setSaved] = useState(false);
  // The admin token only ever leaves this page as the bearer header of the cancel request.
  const cancel = useMutation({ mutationFn: () => cancelRoll(created.id, created.adminToken), onSuccess: onCancelled });
  const locked = !open || apiErrorCode(cancel.error) === 'roll_locked';
  const name = created.title ?? created.specText;

  return <div className="poll-panel poll-created roll-created" aria-live="polite">
    <span className="poll-panel-kicker"><Check size={12} /> ROLL CREATED</span>
    <h3 className="roll-created-title">{name}</h3>
    <CopyField label="Roll link: send this to the other players" value={created.url} testId="text-created-roll-url" />
    <CopyField label="Admin token: shown only once" value={created.adminToken} secret testId="text-created-roll-token" onCopied={() => setSaved(true)} />
    <p className="poll-hint">The token has one use: cancelling this roll while it is still open. Once joining has ended, the roll and its certificate are permanent. The link is for the other players: <b>anyone who has it can read the roll and join it</b>. Both stay here, in this tab only, until you choose “{dismissLabel}”.</p>
    <div className="poll-actions">
      {linkToRoll && <Link href={`/d/${created.id}`} className="site-button" data-testid="link-open-created-roll">Open roll page <ArrowRight size={14} /></Link>}
      <CredentialsButton fileName={`roll-${created.id}.txt`} testId="button-download-roll-credentials" onSaved={() => setSaved(true)}
        lines={[['Roll', name], ['Roll page', created.url], ['Roll id', created.id], ['Admin token', created.adminToken]]} />
      <button type="button" className="site-button secondary" disabled={locked || cancel.isPending} data-testid="button-cancel-roll"
        onClick={() => { if (window.confirm('Cancel this roll? It is removed for everyone, and its link stops working.')) cancel.mutate(); }}>
        <Trash2 size={13} /> {cancel.isPending ? 'Cancelling…' : locked ? 'Joining has ended' : 'Cancel roll'}
      </button>
      <button type="button" className="poll-ghost" onClick={() => { if (confirmDiscardToken(saved, 'admin')) onDismiss(); }} data-testid="button-dismiss-created-roll">{dismissLabel}</button>
    </div>
    {cancel.isError && <p className="poll-error" role="alert">{apiErrorMessage(cancel.error)}</p>}
  </div>;
}
