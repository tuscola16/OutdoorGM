import { useEffect, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Colors } from '@/constants/colors';
import type { Obligation } from '@/types';

/**
 * The player's view of an order with a deadline (ROADMAP #104).
 *
 * Four Day 1 hazards issued one — *"Go to the bathrooms within 10 minutes or die"* — and
 * the app tracked none of them, so the deadline lived in a push notification the player
 * might well have dismissed while walking. **The text is repeated here on purpose**: this
 * card is the durable copy, and it is the reason a player who cleared their notification
 * shade still knows what they were told and how long is left.
 *
 * It never says what happens when the clock runs out, because the app does not decide that
 * — expiry raises the case to the GM and never eliminates (see `obligations.ts`). Promising
 * a consequence the server won't deliver would be worse than saying nothing.
 */
export function ObligationCard({ obligation }: { obligation: Obligation }) {
  const dueMs = obligation.dueAt?.toMillis?.() ?? null;
  const [now, setNow] = useState(() => Date.now());

  // A countdown is the entire feature, so it ticks. One second is the right grain for a
  // ten-minute deadline: any coarser and the last minute feels frozen.
  useEffect(() => {
    if (obligation.status !== 'open' || dueMs == null) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [obligation.status, dueMs]);

  if (obligation.status !== 'open') return null;

  const remainingMs = dueMs == null ? null : dueMs - now;
  const overdue = remainingMs != null && remainingMs <= 0;
  // The last two minutes go red. Before that the countdown is information; after it, it is
  // a prompt to move.
  const urgent = remainingMs != null && remainingMs > 0 && remainingMs <= 120_000;

  const target = obligation.kind === 'reach'
    ? obligation.checkpointName ?? 'the place you were told'
    : `${obligation.requiredCount ?? 1} rations this window`;

  return (
    <View style={[styles.card, urgent && styles.urgent, overdue && styles.overdue]}>
      <View style={styles.header}>
        <Ionicons
          name={obligation.kind === 'reach' ? 'navigate' : 'restaurant'}
          size={18}
          color={overdue ? Colors.danger : urgent ? Colors.danger : Colors.primary}
        />
        <Text style={styles.title}>
          {obligation.kind === 'reach' ? `Get to ${target}` : `Eat ${target}`}
        </Text>
        <Text style={[styles.clock, (urgent || overdue) && styles.clockUrgent]}>
          {overdue ? 'Time up' : formatRemaining(remainingMs)}
        </Text>
      </View>
      {!!obligation.message && <Text style={styles.body}>{obligation.message}</Text>}
      {overdue && (
        <Text style={styles.overdueNote}>
          Your game master has been told. Talk to them.
        </Text>
      )}
    </View>
  );
}

/** `m:ss` under an hour, which every real deadline in this game is. */
function formatRemaining(ms: number | null): string {
  if (ms == null) return '—';
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: Colors.surface,
    borderColor: Colors.primary,
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    gap: 6,
  },
  urgent: { borderColor: Colors.danger },
  overdue: { borderColor: Colors.danger, backgroundColor: 'rgba(232,64,42,0.12)' },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { flex: 1, color: Colors.text, fontWeight: '700', fontSize: 15 },
  clock: {
    color: Colors.primary,
    fontWeight: '800',
    fontSize: 16,
    fontVariant: ['tabular-nums'],
  },
  clockUrgent: { color: Colors.danger },
  body: { color: Colors.textSecondary, fontSize: 13, lineHeight: 18 },
  overdueNote: { color: Colors.danger, fontSize: 12, fontWeight: '600' },
});
