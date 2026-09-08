import { useMemo, useState } from 'react';
import { Modal } from '@/components/Modal';
import { friendlyError } from '@/services/errorUtils';
import { reviewRedemption } from '@/services/gameService';
import { checkCard, KIND_LABELS } from '@/services/itemsCsv';
import type { GameItem, Obligation, Redemption } from '@shared/types';

/**
 * GM review of redeemed cards (ROADMAP #106).
 *
 * The ration review feed with a different noun, deliberately — a GM already knows how to
 * work this screen. What it adds is the consequence: accepting a medkit that names a
 * deadline **cancels that deadline**, which is the promise four Day 1 hazards made and the
 * app could not keep.
 *
 * The registry flags from #105 ride along, so a number that was never printed or is already
 * spent shows up before the GM decides rather than after.
 */
export function RedemptionsModal({
  gameId, redemptions, items, obligations, onClose,
}: {
  gameId: string;
  redemptions: Redemption[];
  items: GameItem[];
  obligations: Obligation[];
  onClose: () => void;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<string | null>(null);

  const obligationById = useMemo(
    () => new Map(obligations.map((o) => [o.id, o])),
    [obligations]
  );

  // Pending first — this is a queue somebody is standing still waiting on, unlike the
  // ration feed where a submission can sit until the GM gets to it.
  const rank = (s: Redemption['status']) => (s === 'pending' ? 0 : s === 'rejected' ? 1 : 2);
  const ordered = [...redemptions].sort(
    (a, b) => rank(a.status) - rank(b.status) ||
      (b.submittedAt?.toMillis?.() ?? 0) - (a.submittedAt?.toMillis?.() ?? 0)
  );
  const pendingCount = redemptions.filter((r) => r.status === 'pending').length;

  async function review(r: Redemption, status: 'valid' | 'rejected') {
    let reason: string | undefined;
    if (status === 'rejected') {
      // The player is told the reason, so it is worth asking for one. Cancelling the
      // prompt cancels the rejection — a stray Escape must not reject someone's medkit.
      const input = window.prompt(
        `Reject ${KIND_LABELS[r.kind]} ${r.number} from ${r.playerName}? They'll be told why.`,
        ''
      );
      if (input == null) return;
      reason = input.trim() || undefined;
    }
    setBusyId(r.id);
    try {
      const res = await reviewRedemption(gameId, r.id, status, reason);
      if (res.cancelledObligation) {
        window.alert(`${r.playerName}'s deadline is cancelled.`);
      }
    } catch (err) {
      window.alert(friendlyError(err));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Modal title="Card redemptions" onClose={onClose} maxWidth={640}>
      <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: 14 }}>
        {pendingCount > 0 ? `${pendingCount} awaiting review` : 'All caught up'}
      </p>

      {ordered.length === 0 && (
        <p style={{ color: 'var(--text-secondary)' }}>
          No cards redeemed yet. Players photograph a voucher or medkit to spend it; trap kits
          arm with their code instead.
        </p>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {ordered.map((r) => {
          const check = r.status === 'rejected'
            ? null
            : checkCard(r.kind, r.number, r.playerId, items);
          const target = r.targetObligationId ? obligationById.get(r.targetObligationId) : null;
          return (
            <div key={r.id} className="card" style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
              <img
                src={r.photoUrl}
                onClick={() => setLightbox(r.photoUrl)}
                style={{ width: 56, height: 56, borderRadius: 8, objectFit: 'cover', cursor: 'pointer', flexShrink: 0 }}
              />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 700 }}>{r.playerName}</div>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  {KIND_LABELS[r.kind]} {r.number}
                </div>
                {target && (
                  <div style={{ fontSize: 12, color: 'var(--primary)', fontWeight: 600 }}>
                    ⏳ Cancels: {target.kind === 'reach'
                      ? `get to ${target.checkpointName ?? 'a site'}`
                      : `eat ${target.requiredCount ?? 1} rations`}
                    {target.status !== 'open' && ' (no longer open)'}
                  </div>
                )}
                {check?.unregistered && (
                  <div style={{ color: 'var(--danger)', fontSize: 12, fontWeight: 600 }}>
                    ⚠ No card with that number was registered
                  </div>
                )}
                {check?.spent && (
                  <div style={{ color: 'var(--danger)', fontSize: 12, fontWeight: 600 }}>
                    ⚠ That card is already spent
                  </div>
                )}
                {check?.assignedElsewhere && (
                  <div style={{ color: 'var(--warning, #D4893F)', fontSize: 12, fontWeight: 600 }}>
                    Issued to {check.assignedElsewhere}
                  </div>
                )}
                {r.status === 'valid' && (
                  <div style={{ color: 'var(--success)', fontSize: 12, fontWeight: 600 }}>
                    ✓ Accepted{r.cancelledObligation ? ' · deadline cancelled' : ''}
                  </div>
                )}
                {r.status === 'rejected' && (
                  <div style={{ color: 'var(--danger)', fontSize: 12, fontWeight: 600 }}>
                    ✕ Rejected{r.rejectReason ? ` — ${r.rejectReason}` : ''}
                  </div>
                )}
              </div>
              {r.status === 'pending' && (
                <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
                  <button
                    className="btn btn--ghost"
                    style={{ padding: '6px 10px' }}
                    disabled={busyId === r.id}
                    onClick={() => review(r, 'rejected')}
                  >
                    Reject
                  </button>
                  <button
                    className="btn"
                    style={{ padding: '6px 10px' }}
                    disabled={busyId === r.id}
                    onClick={() => review(r, 'valid')}
                  >
                    Accept
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {lightbox && (
        <div
          onClick={() => setLightbox(null)}
          style={{
            position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.85)', zIndex: 200,
            display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'zoom-out',
          }}
        >
          <img src={lightbox} style={{ maxWidth: '90vw', maxHeight: '90vh', objectFit: 'contain' }} />
        </div>
      )}
    </Modal>
  );
}
