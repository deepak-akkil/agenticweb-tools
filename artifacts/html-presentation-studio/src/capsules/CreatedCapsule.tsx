import { useState } from 'react';
import { Link } from 'wouter';
import { useMutation } from '@tanstack/react-query';
import { ArrowRight, Check, Trash2 } from 'lucide-react';
import { CopyField, CredentialsButton, confirmDiscardToken } from '@/site/created';
import { apiErrorMessage, formatDeadline } from '@/polls/pollFormat';
import { deleteCapsule, type CreatedCapsule } from './api';

/**
 * The link to share, the admin token and the hash of the sealed message, shown once to whoever sealed the capsule:
 * on the capsule page they are taken to, and on /capsule if they come back before dismissing it.
 */
export function CreatedCapsulePanel({ created, linkToCapsule, dismissLabel, onDismiss, onDeleted }: {
  created: CreatedCapsule;
  linkToCapsule?: boolean;
  dismissLabel: string;
  onDismiss: () => void;
  onDeleted: () => void;
}) {
  // Copying or downloading the token counts as saved; otherwise leaving the panel asks first.
  const [saved, setSaved] = useState(false);
  // The admin token only ever leaves this page as the bearer header of the delete request.
  const remove = useMutation({ mutationFn: () => deleteCapsule(created.id, created.adminToken), onSuccess: onDeleted });
  const name = created.title ?? 'Time capsule';

  return <div className="poll-panel poll-created capsule-created" aria-live="polite">
    <span className="poll-panel-kicker"><Check size={12} /> CAPSULE SEALED</span>
    <h3 className="capsule-created-title">{name}</h3>
    <p className="capsule-opens">Opens <b>{formatDeadline(created.opensAt)}</b>. Nobody can read the message before then.</p>
    <CopyField label="Capsule link: send this to everyone who should read the message" value={created.url} testId="text-created-capsule-url" />
    <CopyField label="Admin token: shown only once" value={created.adminToken} secret testId="text-created-capsule-token" onCopied={() => setSaved(true)} />
    <CopyField label="SHA-256 of the ciphertext: keep this" value={created.ciphertextSha256} testId="text-created-capsule-hash" />
    <p className="poll-hint">The token has one use: deleting this capsule, before or after it opens. The SHA-256 identifies the sealed message. Keep it, or give it to the readers now: after the opening it shows that the sealed message was not swapped. The link is for the readers: <b>anyone who has it can read the message once the capsule has opened</b>. All three stay here, in this tab only, until you choose “{dismissLabel}”.</p>
    <div className="poll-actions">
      {linkToCapsule && <Link href={`/c/${created.id}`} className="site-button" data-testid="link-open-created-capsule">Open capsule page <ArrowRight size={14} /></Link>}
      <CredentialsButton fileName={`capsule-${created.id}.txt`} testId="button-download-capsule-credentials" onSaved={() => setSaved(true)}
        lines={[['Capsule', name], ['Capsule page', created.url], ['Capsule id', created.id], ['Opens at', created.opensAt], ['SHA-256 of the ciphertext', created.ciphertextSha256], ['Admin token', created.adminToken]]} />
      <button type="button" className="site-button secondary" disabled={remove.isPending} data-testid="button-delete-capsule"
        onClick={() => { if (window.confirm('Delete this capsule? It is removed for everyone, and its link stops working. Anyone who copied the sealed message can still open their copy once its time has come.')) remove.mutate(); }}>
        <Trash2 size={13} /> {remove.isPending ? 'Deleting…' : 'Delete capsule'}
      </button>
      <button type="button" className="poll-ghost" onClick={() => { if (confirmDiscardToken(saved, 'admin')) onDismiss(); }} data-testid="button-dismiss-created-capsule">{dismissLabel}</button>
    </div>
    {remove.isError && <p className="poll-error" role="alert">{apiErrorMessage(remove.error)}</p>}
  </div>;
}
