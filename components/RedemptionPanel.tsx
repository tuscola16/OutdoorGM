import { useEffect, useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, TextInput, Alert, ActivityIndicator } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { collection, onSnapshot, query, where } from '@react-native-firebase/firestore';
import { db, Collections } from '@/services/firebase';
import { Colors } from '@/constants/colors';
import { Button } from '@/components/ui/Button';
import { CameraCapture } from '@/components/CameraCapture';
import { submitRedemption } from '@/services/gameService';
import { uploadRedemptionPhoto } from '@/services/storage';
import { friendlyError } from '@/services/errorUtils';
import type { Obligation, Redemption } from '@/types';

/**
 * Redeeming a numbered card (ROADMAP #106).
 *
 * Rules 37–38 sent this through WhatsApp: *"send a photo of the medkit and rip up the
 * medkit, or we will trigger the trap consequences."* That put one human in charge of
 * medical, traps and medkits at once, on a channel with no record.
 *
 * It is the ration loop with a different noun — live camera capture, upload, GM verdict —
 * so it deliberately reuses `CameraCapture` and reads the same way. **A medkit spent
 * against a deadline is the point**: picking the obligation here is what finally makes
 * *"can be cancelled by a medkit"* true, after four Day 1 hazards promised it.
 *
 * Trap kits are not here. They arm with their code in `TrapKitPanel` (#97), because that
 * mechanic needs a site as well and a photo can't say where you're standing.
 */
export function RedemptionPanel({
  gameId,
  playerId,
  obligations,
}: {
  gameId: string;
  playerId: string;
  /** #104: open deadlines a medkit could cancel. */
  obligations: Obligation[];
}) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<'voucher' | 'medkit'>('medkit');
  const [number, setNumber] = useState('');
  const [target, setTarget] = useState<string | null>(null);
  const [showCamera, setShowCamera] = useState(false);
  const [busy, setBusy] = useState(false);
  const [mine, setMine] = useState<Redemption[]>([]);

  // This player's own redemptions, so the panel can show what is still awaiting a verdict.
  // Scoped by `playerId` to match firestore.rules.
  useEffect(() => {
    if (!gameId || !playerId) return;
    return onSnapshot(
      query(
        collection(db, Collections.GAMES, gameId, Collections.REDEMPTIONS),
        where('playerId', '==', playerId)
      ),
      (snap) => setMine(snap.docs.map((d) => ({ id: d.id, ...d.data() } as Redemption))),
      (err: Error) => console.error('[RedemptionPanel] listener error', err)
    );
  }, [gameId, playerId]);

  const pending = mine.filter((r) => r.status === 'pending');
  const cancellable = obligations.filter((o) => o.status === 'open');

  async function onCaptured(uri: string) {
    setShowCamera(false);
    setBusy(true);
    try {
      const url = await uploadRedemptionPhoto(gameId, playerId, kind, number.trim(), uri);
      await submitRedemption({
        gameId,
        kind,
        number: number.trim(),
        photoUrl: url,
        targetObligationId: kind === 'medkit' ? target : null,
      });
      setNumber('');
      setTarget(null);
      setOpen(false);
      Alert.alert(
        'Sent to your Game Master',
        kind === 'medkit' && target
          ? 'Once they accept it, your deadline is cancelled.'
          : 'They will check the photo and get back to you.'
      );
    } catch (err) {
      // Every refusal here is a server judgement the player can act on — a number that was
      // never printed, a card already spent, a deadline that has closed. Surfaced verbatim
      // rather than queued for retry: none of them can succeed later.
      Alert.alert('Not accepted', friendlyError(err));
    } finally {
      setBusy(false);
    }
  }

  function startCapture() {
    if (!number.trim()) {
      Alert.alert('Card number', 'Type the number printed on the card first.');
      return;
    }
    setShowCamera(true);
  }

  return (
    <View style={styles.card}>
      <CameraCapture
        visible={showCamera}
        onClose={() => setShowCamera(false)}
        onCapture={onCaptured}
      />
      <TouchableOpacity style={styles.headerRow} onPress={() => setOpen((o) => !o)} activeOpacity={0.7}>
        <Ionicons name="ticket-outline" size={18} color={Colors.primary} />
        <Text style={styles.title}>Use a card</Text>
        <View style={{ flex: 1 }} />
        {pending.length > 0 && (
          <Text style={styles.pendingCount}>
            {pending.length} awaiting
          </Text>
        )}
        <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={18} color={Colors.textSecondary} />
      </TouchableOpacity>

      {pending.map((r) => (
        <View key={r.id} style={styles.statusRow}>
          <ActivityIndicator size="small" color={Colors.primary} />
          <Text style={styles.pendingText}>
            {r.kind} {r.number} — waiting on your Game Master.
          </Text>
        </View>
      ))}

      {open && (
        <>
          <Text style={styles.hint}>
            Photograph a voucher or medkit to spend it. Your Game Master checks the photo.
          </Text>

          <View style={styles.kindRow}>
            {(['medkit', 'voucher'] as const).map((k) => (
              <TouchableOpacity
                key={k}
                style={[styles.kindChip, kind === k && styles.kindChipOn]}
                onPress={() => { setKind(k); if (k !== 'medkit') setTarget(null); }}
              >
                <Text style={[styles.kindText, kind === k && styles.kindTextOn]}>
                  {k === 'medkit' ? 'Medkit' : 'Voucher'}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          <TextInput
            style={styles.input}
            value={number}
            onChangeText={setNumber}
            placeholder="Card number"
            placeholderTextColor={Colors.textSecondary}
            keyboardType="numbers-and-punctuation"
            autoCapitalize="characters"
          />

          {/*
            A medkit is only worth spending against something, so the deadline is picked
            here rather than guessed by the server — a player with two open orders knows
            which one they mean to buy off, and nothing else does.
          */}
          {kind === 'medkit' && cancellable.length > 0 && (
            <>
              <Text style={styles.label}>Cancel which deadline?</Text>
              {cancellable.map((o) => (
                <TouchableOpacity
                  key={o.id}
                  style={[styles.obRow, target === o.id && styles.obRowOn]}
                  onPress={() => setTarget(target === o.id ? null : o.id)}
                >
                  <Ionicons
                    name={target === o.id ? 'radio-button-on' : 'radio-button-off'}
                    size={18}
                    color={target === o.id ? Colors.primary : Colors.textSecondary}
                  />
                  <Text style={styles.obText} numberOfLines={2}>
                    {o.kind === 'reach'
                      ? `Get to ${o.checkpointName ?? 'a site'}`
                      : `Eat ${o.requiredCount ?? 1} rations`}
                  </Text>
                </TouchableOpacity>
              ))}
            </>
          )}

          {kind === 'medkit' && cancellable.length === 0 && (
            <Text style={styles.hint}>
              You have no deadline to cancel right now — a medkit spent now just gets logged.
            </Text>
          )}

          <Button
            title={busy ? 'Sending…' : 'Photograph the card'}
            onPress={startCapture}
            disabled={busy}
          />
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: Colors.surface,
    borderColor: Colors.border,
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    gap: 8,
  },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { color: Colors.text, fontWeight: '700', fontSize: 15 },
  pendingCount: { color: Colors.primary, fontSize: 12, fontWeight: '600' },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  pendingText: { color: Colors.textSecondary, fontSize: 13, flex: 1 },
  hint: { color: Colors.textSecondary, fontSize: 13, lineHeight: 18 },
  label: {
    color: Colors.textSecondary, fontSize: 12, fontWeight: '700',
    textTransform: 'uppercase', letterSpacing: 0.5, marginTop: 4,
  },
  kindRow: { flexDirection: 'row', gap: 8 },
  kindChip: {
    flex: 1, paddingVertical: 8, borderRadius: 8, borderWidth: 1,
    borderColor: Colors.border, alignItems: 'center',
  },
  kindChipOn: { borderColor: Colors.primary, backgroundColor: 'rgba(212,137,63,0.15)' },
  kindText: { color: Colors.textSecondary, fontWeight: '600', fontSize: 13 },
  kindTextOn: { color: Colors.primary },
  input: {
    backgroundColor: Colors.background,
    borderColor: Colors.border,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: Colors.text,
    fontSize: 15,
  },
  obRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6 },
  obRowOn: {},
  obText: { color: Colors.text, fontSize: 13, flex: 1 },
});
