import { useEffect, useMemo, useState } from 'react';
import {
  View, Text, StyleSheet, Modal, TouchableOpacity, ScrollView, TextInput,
  type NativeSyntheticEvent, type NativeScrollEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { collection, onSnapshot, doc, updateDoc, serverTimestamp } from '@react-native-firebase/firestore';
import { db, Collections } from '@/services/firebase';
import { Colors } from '@/constants/colors';
import type { GameRule } from '@/types';

/**
 * The rulebook, readable during play (ROADMAP #111).
 *
 * Day 1's 38 rules were briefed at an evening meeting, repeated in a morning-of tab, and
 * closed with *"PLEASE RE-READ THE ENTIRE RULE SET before we play tomorrow"* — while
 * `game.rules` in Firestore stayed the empty string. The recurring briefing problem is
 * really a missing screen: rules that are searchable **mid-game** replace the ones a player
 * has to have memorised.
 *
 * The search box is the feature. Nobody reads 38 rules in the woods; they look up the one
 * about medkits while holding a medkit.
 */
export function RulebookSheet({
  gameId,
  userId,
  visible,
  onClose,
}: {
  gameId: string;
  /** Omitted for a GM, who reads the set but never acknowledges it. */
  userId?: string;
  visible: boolean;
  onClose: () => void;
}) {
  const [rules, setRules] = useState<GameRule[]>([]);
  const insets = useSafeAreaInsets(); // Android draws a Modal under the status bar
  const [q, setQ] = useState('');
  const [acked, setAcked] = useState(false);

  useEffect(() => {
    if (!gameId || !visible) return;
    return onSnapshot(
      collection(db, Collections.GAMES, gameId, Collections.RULES),
      (snap) => setRules(
        snap.docs
          .map((d) => ({ id: d.id, ...d.data() } as GameRule))
          .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      ),
      (err: Error) => console.error('[RulebookSheet] listener error', err)
    );
  }, [gameId, visible]);

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return rules;
    return rules.filter(
      (r) => r.text.toLowerCase().includes(needle)
        || r.number.toLowerCase().includes(needle)
        || (r.section ?? '').toLowerCase().includes(needle)
    );
  }, [rules, q]);

  /**
   * Stamp the acknowledgement when they reach the bottom.
   *
   * Deliberately not a button. A button records that someone tapped a button; scrolling to
   * the end records that the set was actually put in front of them, which is what briefing
   * it twice was trying to achieve. Fire-and-forget and once per mount — it is a signal for
   * the GM's glance, not a contract, and a failed write must not interrupt reading.
   *
   * Suppressed while searching: a filtered list of two rules is trivially "scrolled to the
   * end" and would mark someone as having read a set they never saw.
   */
  function onScroll(e: NativeSyntheticEvent<NativeScrollEvent>) {
    if (acked || !userId || q.trim() !== '' || rules.length === 0) return;
    const { layoutMeasurement, contentOffset, contentSize } = e.nativeEvent;
    if (contentOffset.y + layoutMeasurement.height < contentSize.height - 40) return;
    setAcked(true);
    updateDoc(doc(db, Collections.GAMES, gameId, Collections.MEMBERS, userId), {
      rulesAckAt: serverTimestamp(),
    }).catch(() => setAcked(false));
  }

  // Section headers are interleaved into one flat list rather than nested scroll views,
  // which is what lets the scroll-to-end acknowledgement above mean "read the whole set".
  const withHeaders: { key: string; section?: string; rule?: GameRule }[] = [];
  let lastSection: string | null = null;
  for (const r of shown) {
    const section = (r.section ?? '').trim() || 'Other';
    if (section !== lastSection) {
      withHeaders.push({ key: `s_${section}`, section });
      lastSection = section;
    }
    withHeaders.push({ key: r.id, rule: r });
  }

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={[styles.container, { paddingTop: insets.top + 12 }]}>
        <View style={styles.header}>
          <Text style={styles.title}>Rules</Text>
          <View style={{ flex: 1 }} />
          <TouchableOpacity onPress={onClose} hitSlop={12}>
            <Ionicons name="close" size={26} color={Colors.text} />
          </TouchableOpacity>
        </View>

        {rules.length === 0 ? (
          <Text style={styles.empty}>
            Your Game Master hasn't published a rulebook for this game.
          </Text>
        ) : (
          <>
            <View style={styles.searchRow}>
              <Ionicons name="search" size={16} color={Colors.textSecondary} />
              <TextInput
                style={styles.search}
                value={q}
                onChangeText={setQ}
                placeholder={`Search ${rules.length} rules`}
                placeholderTextColor={Colors.textSecondary}
                autoCorrect={false}
              />
              {q !== '' && (
                <TouchableOpacity onPress={() => setQ('')} hitSlop={10}>
                  <Ionicons name="close-circle" size={18} color={Colors.textSecondary} />
                </TouchableOpacity>
              )}
            </View>

            <ScrollView
              style={{ flex: 1 }}
              contentContainerStyle={styles.list}
              onScroll={onScroll}
              scrollEventThrottle={200}
              keyboardShouldPersistTaps="handled"
            >
              {withHeaders.length === 0 && (
                <Text style={styles.empty}>No rule mentions "{q.trim()}".</Text>
              )}
              {withHeaders.map((row) =>
                row.section ? (
                  <Text key={row.key} style={styles.section}>{row.section}</Text>
                ) : (
                  <View key={row.key} style={styles.ruleRow}>
                    <Text style={styles.ruleNumber}>{row.rule!.number}</Text>
                    <Text style={styles.ruleText}>{row.rule!.text}</Text>
                  </View>
                )
              )}
            </ScrollView>
          </>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.background },
  header: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    paddingHorizontal: 16, paddingBottom: 12,
    borderBottomWidth: 1, borderBottomColor: Colors.border,
  },
  title: { color: Colors.text, fontSize: 20, fontWeight: '800' },
  searchRow: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    marginHorizontal: 16, marginTop: 12, paddingHorizontal: 12,
    backgroundColor: Colors.surface, borderRadius: 8,
    borderWidth: 1, borderColor: Colors.border,
  },
  search: { flex: 1, color: Colors.text, paddingVertical: 10, fontSize: 15 },
  list: { padding: 16, paddingBottom: 48, gap: 2 },
  section: {
    color: Colors.textSecondary, fontSize: 11, fontWeight: '700',
    textTransform: 'uppercase', letterSpacing: 0.6, marginTop: 18, marginBottom: 6,
  },
  ruleRow: { flexDirection: 'row', gap: 10, paddingVertical: 5 },
  ruleNumber: {
    color: Colors.textSecondary, fontSize: 14, minWidth: 38,
    fontVariant: ['tabular-nums'],
  },
  ruleText: { color: Colors.text, fontSize: 14, flex: 1, lineHeight: 20 },
  empty: { color: Colors.textSecondary, fontSize: 14, padding: 24, textAlign: 'center' },
});
