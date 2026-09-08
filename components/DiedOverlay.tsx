import { useEffect, useState } from 'react';
import { View, Text, StyleSheet, Modal, TouchableOpacity, ScrollView, TextInput } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Haptics from 'expo-haptics';
import { Colors } from '@/constants/colors';
import { reportDeathDetails } from '@/services/gameService';

/**
 * The "You died" screen (ROADMAP #89).
 *
 * Before this, a dead player got the same chrome as a living one — the map, the tabs, the
 * stats — with a muted grey "You're out" card swapped in where the action bar had been.
 * Worse, the death toll is broadcast to *all* players (`targetPlayerId: null`), so
 * `AlertOverlay` popped "**Alex** has fallen — 3 tributes remain" in Alex's own face.
 *
 * This replaces that moment with something that reads like what it is. It is **full-screen
 * and blocks interaction until dismissed**, and it is the **same screen regardless of
 * cause** — self-reported, GM elimination and starvation all read identically, because from
 * inside the game they mean one thing.
 *
 * What it deliberately does not do:
 *  - It does **not** suppress other players' death notifications. A dead player keeps
 *    receiving those; only their *own* toll is withheld (by its deterministic
 *    `{userId}_death` id, #26), and this screen is what replaces it.
 *  - It does **not** carry stats, a summary or a "what now". Behind it sits nothing but the
 *    #99 spectator map.
 *
 * Shown **once per game per device**: the dismissal is persisted, so reopening the app
 * hours later doesn't re-announce a death the player has long since processed.
 *
 * **#115 rides on it**: it is the one moment a player is looking at the app right after
 * dying, which is exactly when rule 21's two out-of-band questions can be asked.
 */

/** Sentinel for "the arena / not sure" — stored as a null `killedBy`. */
const UNKNOWN = '__unknown__';

export function DiedOverlay({
  gameId, out, userId, roster,
}: {
  gameId: string;
  out: boolean;
  /** #115: omitted, and the report is skipped, when we don't know who this is. */
  userId?: string;
  /**
   * #115: who they could name. The #88 roster — the only list of other players a player may
   * read — which during play holds exactly the living, i.e. exactly the plausible killers.
   */
  roster?: { userId: string; displayName: string }[];
}) {
  const [killedBy, setKilledBy] = useState<string | null>(null);
  const [manifest, setManifest] = useState('');
  const [saving, setSaving] = useState(false);

  const candidates = (roster ?? []).filter((r) => r.userId !== userId);
  const canReport = !!userId;

  // `loadedFor` is the storage key the flag belongs to, so a game switch reads as "not
  // loaded yet" during render instead of needing an effect to null the state out. Until
  // they agree nothing renders, so the screen can never flash up on a player who dismissed
  // it in a previous session.
  const [state, setState] = useState<{ loadedFor: string | null; dismissed: boolean }>({
    loadedFor: null,
    dismissed: false,
  });
  const storageKey = `died_seen_${gameId}`;

  useEffect(() => {
    let cancelled = false;
    AsyncStorage.getItem(storageKey)
      .then((v) => { if (!cancelled) setState({ loadedFor: storageKey, dismissed: v === '1' }); })
      // Fail *shown*, not hidden: a storage error should not swallow the one screen that
      // tells a player what just happened to them. The worst case is seeing it twice.
      .catch(() => { if (!cancelled) setState({ loadedFor: storageKey, dismissed: false }); });
    return () => { cancelled = true; };
  }, [storageKey]);

  const visible = out && state.loadedFor === storageKey && !state.dismissed;

  useEffect(() => {
    if (!visible) return;
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
  }, [visible]);

  /**
   * #115: file the report on the way out, then dismiss.
   *
   * Awaited rather than fire-and-forget, because unlike the AsyncStorage flag this is the
   * only chance to capture it — the screen is shown once per game per device. It still
   * fails soft: a dead player must never be trapped behind a failed write, so the screen
   * closes either way and the loss is a manifest, not the player's evening.
   */
  async function dismiss() {
    if (canReport && (killedBy || manifest.trim())) {
      setSaving(true);
      try {
        await reportDeathDetails(gameId, userId!, {
          killedBy: killedBy === UNKNOWN ? null : killedBy,
          killedByName: killedBy === UNKNOWN
            ? null
            : candidates.find((c) => c.userId === killedBy)?.displayName ?? null,
          deathManifest: manifest,
        });
      } catch {
        // Nothing to say here that helps them — see above.
      } finally {
        setSaving(false);
      }
    }
    setState({ loadedFor: storageKey, dismissed: true });
    AsyncStorage.setItem(storageKey, '1').catch(() => {});
  }

  return (
    <Modal
      visible={visible}
      transparent={false}
      animationType="fade"
      statusBarTranslucent
      // Blocks interaction until dismissed — including the Android back button, which
      // would otherwise be a way past it.
      onRequestClose={() => {}}
    >
      <ScrollView contentContainerStyle={styles.root} keyboardShouldPersistTaps="handled">
        <Text style={styles.skull}>☠️</Text>
        <Text style={styles.title}>You died</Text>
        <Text style={styles.sub}>
          Your run is over. Wave your red bandana overhead as you leave the arena (Rule 2).
        </Text>

        {/*
          #115: the two things rule 21 asked for out of band. It told players to tap "I've
          been killed" *and* message the GMs before moving, because the button captured
          neither **who** nor **what was left there** — "leave your bag where you died…
          that is how we know where your stuff is in case no one else picks it up."

          Optional, and asked once. A dead player standing in the dark is not the moment
          for a required form, and the report is write-once anyway.
        */}
        {canReport && (
          <View style={styles.report}>
            <Text style={styles.reportLabel}>Who killed you?</Text>
            <View style={styles.chips}>
              {candidates.map((c) => {
                const on = killedBy === c.userId;
                return (
                  <TouchableOpacity
                    key={c.userId}
                    style={[styles.chip, on && styles.chipOn]}
                    onPress={() => setKilledBy(on ? null : c.userId)}
                  >
                    <Text style={[styles.chipText, on && styles.chipTextOn]}>{c.displayName}</Text>
                  </TouchableOpacity>
                );
              })}
              <TouchableOpacity
                style={[styles.chip, killedBy === UNKNOWN && styles.chipOn]}
                onPress={() => setKilledBy(killedBy === UNKNOWN ? null : UNKNOWN)}
              >
                <Text style={[styles.chipText, killedBy === UNKNOWN && styles.chipTextOn]}>
                  The arena / not sure
                </Text>
              </TouchableOpacity>
            </View>

            <Text style={styles.reportLabel}>What did you leave there?</Text>
            <TextInput
              style={styles.input}
              value={manifest}
              onChangeText={setManifest}
              placeholder="e.g. red pack, 2 rations, machete"
              placeholderTextColor={Colors.textSecondary}
              multiline
            />
            <Text style={styles.note}>
              This goes to your Game Master so the cleanup crew can find your bag.
            </Text>
          </View>
        )}

        <Text style={styles.note}>
          You can still raise a safety alert at any time — and you'll keep hearing what
          happens to everyone else.
        </Text>
        <TouchableOpacity style={styles.btn} onPress={dismiss} activeOpacity={0.85} disabled={saving}>
          <Ionicons name="arrow-forward" size={18} color={Colors.background} />
          <Text style={styles.btnText}>{saving ? 'Sending…' : 'Continue'}</Text>
        </TouchableOpacity>
      </ScrollView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flexGrow: 1,
    backgroundColor: Colors.background,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 32,
    gap: 14,
  },
  skull: { fontSize: 72 },
  // #115 — the death report.
  report: {
    width: '100%',
    gap: 8,
    marginTop: 8,
    paddingTop: 18,
    borderTopWidth: 1,
    borderTopColor: Colors.border,
  },
  reportLabel: {
    color: Colors.textSecondary,
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.6,
  },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: Colors.border,
  },
  chipOn: { borderColor: Colors.primary, backgroundColor: 'rgba(212,137,63,0.15)' },
  chipText: { color: Colors.textSecondary, fontSize: 13 },
  chipTextOn: { color: Colors.primary, fontWeight: '700' },
  input: {
    backgroundColor: Colors.surface,
    borderColor: Colors.border,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: Colors.text,
    fontSize: 15,
    minHeight: 60,
    textAlignVertical: 'top',
  },
  title: {
    fontSize: 40,
    fontWeight: '900',
    color: Colors.danger,
    letterSpacing: 2,
    textTransform: 'uppercase',
  },
  sub: { fontSize: 16, color: Colors.text, textAlign: 'center', lineHeight: 23 },
  note: { fontSize: 13, color: Colors.textSecondary, textAlign: 'center', lineHeight: 19 },
  btn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: Colors.primary,
    paddingVertical: 14,
    paddingHorizontal: 28,
    borderRadius: 12,
    marginTop: 18,
  },
  btnText: { color: Colors.background, fontSize: 16, fontWeight: '800' },
});
