import { useEffect, useMemo, useState } from 'react';
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity, ActivityIndicator, Alert,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { collection, doc, onSnapshot, query, orderBy } from '@react-native-firebase/firestore';
import { db, Collections } from '@/services/firebase';
import { useAuth } from '@/context/AuthContext';
import { markRunSheetRowDone } from '@/services/gameService';
import { friendlyError } from '@/services/errorUtils';
import { useNow } from '@/hooks/useNow';
import { formatDuration } from '@/hooks/useElapsed';
import { Colors } from '@/constants/colors';
import type { Game, ScheduledEvent } from '@/types';

/**
 * The crew screen (ROADMAP #109) — the run sheet, and nothing else.
 *
 * The workbook has an entire tab, **"Gus-only Cadence"**, that is nothing but the run sheet
 * filtered to one person, and the main cadence tab splits its rows between two names in a
 * "Responsible Party" column. That tab exists because the app had no way to express it.
 *
 * The crew *were* in the app on Day 1 — **as GMs**, because "helper" and "game master" were
 * one role. Running a voucher site therefore required the full console: elimination,
 * `fireRunbookEntry`, and every trap in the runbook. This screen is the other half of
 * fixing that: there is no map here, no roster, no runbook, no checkpoint coordinates. The
 * Firestore rules enforce all of that independently — a crew member who reached the GM
 * screens by any means would simply be denied.
 *
 * **`firedAt` and `doneAt` are different facts**, and the distinction is the point. The run
 * sheet fires automatically and nobody confirms the physical action happened; a voucher site
 * is "live" in the app the moment its announcement goes out, whether or not anyone is
 * standing at it.
 */
export default function CrewScreen() {
  const { gameId } = useLocalSearchParams<{ gameId: string }>();
  const router = useRouter();
  const { user, profile } = useAuth();
  const now = useNow(1000);

  const [game, setGame] = useState<Game | null>(null);
  const [events, setEvents] = useState<ScheduledEvent[]>([]);
  const [mineOnly, setMineOnly] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (!gameId) return;
    return onSnapshot(
      doc(db, Collections.GAMES, gameId),
      (snap) => { const d = snap.data(); if (d) setGame({ id: snap.id, ...d } as Game); },
      (err: Error) => console.error('[crew] game listener error', err)
    );
  }, [gameId]);

  useEffect(() => {
    if (!gameId) return;
    return onSnapshot(
      query(
        collection(db, Collections.GAMES, gameId, Collections.SCHEDULED_EVENTS),
        orderBy('offsetMinutes', 'asc')
      ),
      (snap) => setEvents(snap.docs.map((d) => ({ id: d.id, ...d.data() } as ScheduledEvent))),
      (err: Error) => console.error('[crew] run-sheet listener error', err)
    );
  }, [gameId]);

  const startedMs = game?.startedAt?.toMillis?.() ?? null;
  const mine = useMemo(
    () => events.filter((e) => e.assigneeId === user?.uid),
    [events, user]
  );
  // The filter defaults on — "Gus-only Cadence" is the view crew actually work from — but
  // the full sheet stays one tap away, because a run sheet is a shared schedule: knowing a
  // voucher site opens at +90 is how you know when to be somewhere else.
  const shown = mineOnly && mine.length > 0 ? mine : events;
  const outstanding = mine.filter((e) => !e.doneAt).length;

  async function markDone(e: ScheduledEvent) {
    if (!user) return;
    setBusyId(e.id);
    try {
      await markRunSheetRowDone(gameId!, e.id, {
        userId: user.uid,
        displayName: profile?.displayName ?? 'Crew',
      });
    } catch (err) {
      Alert.alert('Could not tick that off', friendlyError(err));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} hitSlop={12}>
          <Ionicons name="chevron-back" size={26} color={Colors.text} />
        </TouchableOpacity>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>{game?.name ?? 'Run sheet'}</Text>
          <Text style={styles.sub}>
            Crew
            {startedMs != null && ` · running ${formatDuration(Math.floor((now - startedMs) / 1000))}`}
            {outstanding > 0 && ` · ${outstanding} of yours left`}
          </Text>
        </View>
      </View>

      {mine.length > 0 && (
        <View style={styles.filterRow}>
          {([[true, `Mine (${mine.length})`], [false, `Everything (${events.length})`]] as const).map(
            ([v, label]) => (
              <TouchableOpacity
                key={String(v)}
                style={[styles.chip, mineOnly === v && styles.chipOn]}
                onPress={() => setMineOnly(v)}
              >
                <Text style={[styles.chipText, mineOnly === v && styles.chipTextOn]}>{label}</Text>
              </TouchableOpacity>
            )
          )}
        </View>
      )}

      <ScrollView contentContainerStyle={styles.list}>
        {events.length === 0 && (
          <Text style={styles.empty}>
            Nothing on the run sheet yet. Your Game Master builds it before the game starts.
          </Text>
        )}

        {shown.map((e) => {
          const isMine = e.assigneeId === user?.uid;
          const dueMs = startedMs != null && typeof e.offsetMinutes === 'number'
            ? startedMs + e.offsetMinutes * 60_000
            : null;
          const due = dueMs != null && now >= dueMs;
          const done = !!e.doneAt;
          return (
            <View key={e.id} style={[styles.card, done && styles.cardDone, due && !done && styles.cardDue]}>
              <View style={styles.cardHeader}>
                <Ionicons
                  name={done ? 'checkmark-circle' : due ? 'alert-circle' : 'time-outline'}
                  size={20}
                  color={done ? Colors.success : due ? Colors.primary : Colors.textSecondary}
                />
                <Text style={styles.when}>
                  {typeof e.offsetMinutes === 'number' ? `+${e.offsetMinutes} min` : 'unscheduled'}
                </Text>
                {isMine && <Text style={styles.yours}>YOURS</Text>}
                {!isMine && e.assigneeName && (
                  <Text style={styles.assignee}>{e.assigneeName}</Text>
                )}
              </View>

              <Text style={styles.message}>
                {e.message || (e.type === 'gm-reminder' ? 'Reminder' : e.type)}
              </Text>

              <Text style={styles.status}>
                {/*
                  Two clocks, deliberately shown apart. The app firing an announcement is not
                  the same as somebody having gone and done the thing — Day 1's voucher sites
                  3, 4 and 5 "opened" in the run sheet and never opened in the woods.
                */}
                {e.firedAt ? '📢 Announced' : due ? '📢 Due now' : '⏳ Not yet'}
                {done && ` · ✅ done by ${e.doneByName ?? 'crew'}`}
              </Text>

              {isMine && !done && (
                <TouchableOpacity
                  style={styles.btn}
                  onPress={() => markDone(e)}
                  disabled={busyId === e.id}
                >
                  {busyId === e.id
                    ? <ActivityIndicator size="small" color={Colors.background} />
                    : <Ionicons name="checkmark" size={16} color={Colors.background} />}
                  <Text style={styles.btnText}>Mark done</Text>
                </TouchableOpacity>
              )}
            </View>
          );
        })}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.background },
  header: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    paddingHorizontal: 16, paddingVertical: 12,
    borderBottomWidth: 1, borderBottomColor: Colors.border,
  },
  title: { color: Colors.text, fontSize: 20, fontWeight: '800' },
  sub: { color: Colors.textSecondary, fontSize: 12 },
  filterRow: { flexDirection: 'row', gap: 8, padding: 16, paddingBottom: 0 },
  chip: {
    paddingVertical: 6, paddingHorizontal: 14, borderRadius: 999,
    borderWidth: 1, borderColor: Colors.border,
  },
  chipOn: { borderColor: Colors.primary, backgroundColor: 'rgba(212,137,63,0.15)' },
  chipText: { color: Colors.textSecondary, fontSize: 13 },
  chipTextOn: { color: Colors.primary, fontWeight: '700' },
  list: { padding: 16, gap: 12, paddingBottom: 48 },
  empty: { color: Colors.textSecondary, fontSize: 14, textAlign: 'center', padding: 24 },
  card: {
    backgroundColor: Colors.surface, borderRadius: 12, padding: 14, gap: 8,
    borderWidth: 1, borderColor: Colors.border,
  },
  cardDue: { borderColor: Colors.primary },
  cardDone: { opacity: 0.6 },
  cardHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  when: { color: Colors.text, fontWeight: '700', fontSize: 14, flex: 1 },
  yours: {
    color: Colors.primary, fontSize: 10, fontWeight: '800',
    letterSpacing: 0.5,
  },
  assignee: { color: Colors.textSecondary, fontSize: 12 },
  message: { color: Colors.text, fontSize: 14, lineHeight: 20 },
  status: { color: Colors.textSecondary, fontSize: 12 },
  btn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
    backgroundColor: Colors.primary, borderRadius: 10, paddingVertical: 11,
  },
  btnText: { color: Colors.background, fontWeight: '700', fontSize: 14 },
});
