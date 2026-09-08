import { useEffect, useMemo, useState } from 'react';
import { View, Text, StyleSheet, TextInput, Alert, ActivityIndicator, Keyboard, AppState } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { collection, onSnapshot, query, where, Timestamp } from '@react-native-firebase/firestore';
import { db } from '@/services/firebase';
import { Collections } from '@/services/firebase';
import { submitRation, rationInterval } from '@/services/gameService';
import { uploadRationPhoto } from '@/services/storage';
import { enqueueRation, flushRationQueue, isPermanentRationError } from '@/services/rationQueue';
import { friendlyError } from '@/services/errorUtils';
import { useNow } from '@/hooks/useNow';
import { formatDuration } from '@/hooks/useElapsed';
import { Button } from '@/components/ui/Button';
import { CameraCapture } from '@/components/CameraCapture';
import { Colors } from '@/constants/colors';
import type { GameConfig, RationStatus } from '@/types';

type Ts = Timestamp | null;

/**
 * Player-facing ration-card capture (Rules 6–9). The eat-window is only **open** for
 * the last `rationWindowMinutes` of each interval (#21) — before that the panel shows a
 * muted "opens in …" countdown rather than nagging for a card, and the player gets a
 * scheduled local notification the moment the window opens (fires even backgrounded /
 * locked). When open, the player photographs their numbered card live (anti-cheat: no
 * library picks); it uploads to Storage and is recorded via submitRation() for GM review.
 */
export function RationPanel({
  gameId,
  player,
  startedAt,
  config,
  required = 1,
}: {
  gameId: string;
  player: { userId: string; displayName: string };
  startedAt: Ts;
  config: GameConfig;
  /**
   * #104: how many rations this window owes. 1 unless an open obligation says otherwise —
   * the noxious-swamp hazard asks for two. Resolved by the parent, which holds the
   * obligations; the panel only needs the number.
   */
  required?: number;
}) {
  const now = useNow(1000);
  const interval = useMemo(
    () => rationInterval({ startedAt, config } as any, now),
    [startedAt, config, now]
  );

  const [cardNumber, setCardNumber] = useState('');
  const [busy, setBusy] = useState(false);
  /** Every submission this player has for the current window (#104 allows more than one). */
  const [statuses, setStatuses] = useState<{ id: string; status: RationStatus }[]>([]);
  const [showCamera, setShowCamera] = useState(false);
  // The interval whose capture is sitting in the offline retry queue (#4) — drives the
  // "saved offline" interim state until the flush succeeds (status then becomes pending).
  const [offlineForInterval, setOfflineForInterval] = useState<number | null>(null);
  // On-screen diagnostics so a field tester can see what the camera + reminder
  // scheduling actually did, without needing a logcat. Surfaced as muted lines.
  const [camDebug, setCamDebug] = useState('');

  const intervalIndex = interval?.index ?? null;

  /**
   * Watch this player's submissions for the current window.
   *
   * A *query* rather than the single deterministic doc it used to be, because #104 can put
   * a player on the hook for more than one meal in a window (*"you will have to eat two
   * rations during this time interval"*) and the panel has to know how many are already in
   * to pick the next slot. Scoped by `playerId` to match firestore.rules, which lets a
   * player read only their own rows.
   */
  useEffect(() => {
    if (!gameId || intervalIndex == null) {
      setStatuses([]);
      return;
    }
    setStatuses([]);
    return onSnapshot(
      query(
        collection(db, Collections.GAMES, gameId, Collections.RATIONS),
        where('playerId', '==', player.userId)
      ),
      (snap) => setStatuses(
        snap.docs
          .filter((d) => d.data().intervalIndex === intervalIndex)
          .map((d) => ({ id: d.id, status: d.data().status as RationStatus }))
      ),
      (err: Error) => console.error('[RationPanel] submission listener error', err)
    );
  }, [gameId, player.userId, intervalIndex]);

  // Flush any ration captures queued while offline (#4): once on mount and whenever the
  // app returns to the foreground (the most likely moment signal has come back). A
  // successful flush writes the submission doc, so the listener above flips status to
  // 'pending' and the panel leaves its "saved offline" state on its own.
  useEffect(() => {
    flushRationQueue().catch(() => {});
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') flushRationQueue().catch(() => {});
    });
    return () => sub.remove();
  }, []);

  if (!interval || !interval.isPlaying || intervalIndex == null) return null;

  const requireCard = config.enforceUniqueRationCards;

  /**
   * #104: how many meals this window owes, and which slot the next capture takes.
   *
   * `required` comes from the parent, which holds the player's obligations. A rejected
   * submission does not count toward the total, so the next capture reuses that slot and
   * the player retakes the photo rather than being pushed onto a fresh one.
   */
  const accepted = statuses.filter((s) => s.status !== 'rejected');
  const nextSequence = accepted.length;
  const allEaten = accepted.length >= required;
  // The status shown is the newest submission's — the one the player is waiting on.
  const status: RationStatus | null =
    statuses.length === 0 ? null
      : accepted.length > 0 ? accepted[accepted.length - 1].status
        : 'rejected';

  // Before the eat-window opens: a muted, non-actionable heads-up so the player knows
  // a ration check is coming — not the capture UI (the panel isn't "open at all times").
  if (!interval.isOpen) {
    const opensInSecs = Math.max(0, Math.floor((interval.windowStartsAt - now) / 1000));
    return (
      <View style={[styles.card, styles.cardClosed]}>
        <View style={styles.headerRow}>
          <Ionicons name="restaurant-outline" size={18} color={Colors.textSecondary} />
          <Text style={styles.titleMuted}>Ration check</Text>
          <View style={{ flex: 1 }} />
          <Text style={styles.countdown}>opens in {formatDuration(opensInSecs)}</Text>
        </View>
        <Text style={styles.hint}>
          No card needed yet. When the window opens you'll be alerted to photograph your ration card.
        </Text>
      </View>
    );
  }

  // Approved *and* nothing more owed: treat the window as closed for this player. The
  // `allEaten` half is #104 — with an obligation asking for two, one accepted ration must
  // not close the panel on the second.
  if (status === 'valid' && allEaten) {
    const hasNext = intervalIndex + 1 < interval.total;
    const nextOpensInSecs = hasNext
      ? Math.max(0, Math.floor((interval.windowStartsAt + config.rationIntervalMinutes * 60_000 - now) / 1000))
      : null;
    return (
      <View style={[styles.card, styles.cardClosed]}>
        <View style={styles.headerRow}>
          <Ionicons name="checkmark-circle" size={18} color={Colors.success} />
          <Text style={styles.titleMuted}>Ration check</Text>
          <View style={{ flex: 1 }} />
          {nextOpensInSecs != null && (
            <Text style={styles.countdown}>next in {formatDuration(nextOpensInSecs)}</Text>
          )}
        </View>
        <Text style={styles.statusApproved}>Ration accepted — you're fed this window.</Text>
      </View>
    );
  }

  const remainingSecs = Math.max(0, Math.floor((interval.windowEndsAt - now) / 1000));

  // Open the in-app camera (CameraCapture). Using our own camera view instead of
  // ImagePicker.launchCameraAsync avoids the external-activity result loss that left
  // the old flow stuck on "opening camera…".
  function openCamera() {
    if (busy || showCamera) return;
    if (requireCard && !cardNumber.trim()) {
      Alert.alert('Card number required', 'Enter the number printed on your ration card before submitting.');
      return;
    }
    Keyboard.dismiss();
    setCamDebug('opening camera…');
    setShowCamera(true);
  }

  // A photo came back from the in-app camera → upload + record the submission.
  async function onCaptured(uri: string) {
    setShowCamera(false);
    setBusy(true);
    setCamDebug('uploading…');
    const card = requireCard ? cardNumber.trim() : cardNumber.trim() || undefined;
    try {
      const url = await uploadRationPhoto(gameId, player.userId, intervalIndex!, uri, nextSequence);
      await submitRation(gameId, player, intervalIndex!, url, card, nextSequence);
      setCardNumber('');
      setOfflineForInterval(null);
      setCamDebug('submitted ✓');
    } catch (err) {
      // #68: a server-side rejection (e.g. a duplicate card number with enforcement on) is
      // permanent — surface it and let the player fix the card number, never queue it for
      // retry (which would loop forever). Keep the typed card so they can edit it.
      if (isPermanentRationError(err)) {
        const msg = (err as { message?: string })?.message || friendlyError(err);
        setCamDebug(`rejected: ${msg}`);
        Alert.alert('Ration not submitted', msg);
        setBusy(false);
        return;
      }
      // Offline / poor signal (#4): the Storage upload isn't SDK-queued, so persist the
      // capture durably and flush on reconnect/foreground — a dead zone shouldn't cost
      // the player a ration (= wrongful starvation).
      try {
        await enqueueRation({
          gameId,
          userId: player.userId,
          displayName: player.displayName,
          intervalIndex: intervalIndex!,
          sequence: nextSequence,
          localUri: uri,
          cardNumber: card,
          queuedAt: Date.now(),
        });
        setCardNumber('');
        setOfflineForInterval(intervalIndex!);
        setCamDebug('saved offline — will upload when you reconnect');
        Alert.alert(
          'Saved offline',
          "No signal right now — your ration photo is saved and uploads automatically when you're back online."
        );
      } catch (qerr) {
        setCamDebug(`error: ${err instanceof Error ? err.message : String(err)}`);
        Alert.alert('Could not submit', friendlyError(err));
      }
    } finally {
      setBusy(false);
    }
  }

  // #104: 'done for this window' now means every owed meal is in, not just one.
  const submitted = allEaten && status === 'pending';
  const danger = remainingSecs <= 5 * 60 && !submitted;

  return (
    <View style={[styles.card, danger && styles.cardDanger]}>
      <View style={styles.headerRow}>
        <Ionicons name="restaurant" size={18} color={Colors.primary} />
        <Text style={styles.title}>Ration check</Text>
        <View style={{ flex: 1 }} />
        <Text style={[styles.countdown, danger && styles.countdownDanger]}>
          {submitted ? 'next window' : `eat within ${formatDuration(remainingSecs)}`}
        </Text>
      </View>

      {required > 1 && (
        <Text style={styles.hint}>
          You owe <Text style={styles.owedCount}>{required}</Text> rations this window —{' '}
          {accepted.length} in.
        </Text>
      )}

      {submitted ? (
        <View style={styles.statusRow}>
          <ActivityIndicator size="small" color={Colors.primary} />
          <Text style={styles.statusPending}>Sent — waiting for your Game Master to verify.</Text>
        </View>
      ) : offlineForInterval === intervalIndex ? (
        <View style={styles.statusRow}>
          <Ionicons name="cloud-offline-outline" size={20} color={Colors.warning} />
          <Text style={styles.statusPending}>
            Saved offline — your ration photo uploads automatically when you reconnect.
          </Text>
        </View>
      ) : (
        <>
          {status === 'rejected' && (
            <Text style={styles.rejected}>
              Your last card was rejected. Photograph a valid card before the window closes.
            </Text>
          )}
          <Text style={styles.hint}>
            Photograph your numbered ration card to prove you ate. Miss the window and you starve.
          </Text>
          <TextInput
            style={styles.input}
            value={cardNumber}
            onChangeText={setCardNumber}
            placeholder={requireCard ? 'Ration card number (required)' : 'Ration card number (optional)'}
            placeholderTextColor={Colors.textMuted}
            keyboardType="number-pad"
            editable={!busy}
          />
          <Button
            title={busy ? 'Submitting…' : 'Take ration photo'}
            onPress={openCamera}
            loading={busy}
          />
          {camDebug ? <Text style={styles.debug}>camera: {camDebug}</Text> : null}
        </>
      )}
      <CameraCapture
        visible={showCamera}
        onClose={() => { setShowCamera(false); setCamDebug('camera closed'); }}
        onCapture={onCaptured}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginHorizontal: 16,
    marginBottom: 12,
    backgroundColor: Colors.surface,
    borderRadius: 12,
    padding: 16,
    borderWidth: 1,
    borderColor: Colors.border,
    gap: 10,
  },
  cardDanger: { borderColor: Colors.danger },
  cardClosed: { opacity: 0.85 },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { fontSize: 15, fontWeight: '700', color: Colors.text },
  titleMuted: { fontSize: 15, fontWeight: '700', color: Colors.textSecondary },
  countdown: { fontSize: 13, fontWeight: '700', color: Colors.textSecondary, fontVariant: ['tabular-nums'] },
  countdownDanger: { color: Colors.danger },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  statusValid: { color: Colors.success, fontSize: 14, fontWeight: '600', flex: 1 },
  statusApproved: { color: Colors.success, fontSize: 14, fontWeight: '600' },
  statusPending: { color: Colors.textSecondary, fontSize: 14, flex: 1 },
  owedCount: { color: Colors.primary, fontWeight: '700' as const },
  rejected: { color: Colors.danger, fontSize: 13, fontWeight: '600' },
  hint: { color: Colors.textSecondary, fontSize: 13, lineHeight: 18 },
  debug: { color: Colors.textMuted, fontSize: 11, fontStyle: 'italic' },
  input: {
    backgroundColor: Colors.surfaceElevated,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: Colors.border,
    color: Colors.text,
    fontSize: 16,
    padding: 12,
  },
});
