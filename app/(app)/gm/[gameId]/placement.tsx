import { useEffect, useMemo, useState } from 'react';
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity, Alert, TextInput, ActivityIndicator,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import * as Location from 'expo-location';
import { useGame } from '@/context/GameContext';
import { useAuth } from '@/context/AuthContext';
import { recordPlacement, gameConfig } from '@/services/gameService';
import { friendlyError } from '@/services/errorUtils';
import { distanceMeters, pointInBoundary } from '@/common/geo';
import { Colors } from '@/constants/colors';
import type { Checkpoint } from '@/types';

/**
 * Placement verification (ROADMAP #110).
 *
 * Two P0 rows in the workbook's to-do tab — **"prep drops"** and **"Re-check all
 * sponsorship drops"** — were still unchecked at game time, and the Drop Plan tab names 15
 * physical sites pre-set by three people the day before. This is that checklist, with the
 * one thing paper could not do: it records the coordinate the person was *actually standing
 * on*.
 *
 * That quietly serves #100 as well. A map-guessed coordinate and a surveyed one differ by
 * more than the 20 m geofence radius often enough to matter, and the Day 2 post-mortem is
 * currently attributing all of that error to the GPS fix.
 */
export default function PlacementScreen() {
  const { gameId } = useLocalSearchParams<{ gameId: string }>();
  const router = useRouter();
  const { game, checkpoints, loadGame } = useGame();
  const { user, profile } = useAuth();

  const [pos, setPos] = useState<Location.LocationObject | null>(null);
  const [locating, setLocating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [manifests, setManifests] = useState<Record<string, string>>({});

  useEffect(() => {
    if (gameId) loadGame(gameId, 'gm');
  }, [gameId, loadGame]);

  const config = gameConfig(game);

  /**
   * A fresh fix, at the best accuracy the device will give.
   *
   * `Accuracy.Highest` rather than the `Balanced` the other GM screens use: everywhere else
   * a coarse fix just centres a map, but here it becomes the checkpoint's permanent
   * coordinate. This is the one place in the app where waiting several seconds for a better
   * fix is unambiguously worth it.
   */
  async function locate() {
    setLocating(true);
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') {
        Alert.alert('Location needed', 'Placement records where you are standing, so it needs location access.');
        return;
      }
      setPos(await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Highest }));
    } catch (err) {
      Alert.alert('Could not get a fix', friendlyError(err));
    } finally {
      setLocating(false);
    }
  }

  useEffect(() => { void locate(); /* once on open */ }, []);

  // Unplaced first, then by distance from where the GM is standing — which is the order
  // someone walking a route actually wants.
  const ordered = useMemo(() => {
    const withDist = checkpoints.map((cp) => ({
      cp,
      metres: pos
        ? distanceMeters(pos.coords.latitude, pos.coords.longitude, cp.latitude, cp.longitude)
        : null,
    }));
    return withDist.sort((a, b) => {
      const ap = a.cp.placedAt ? 1 : 0;
      const bp = b.cp.placedAt ? 1 : 0;
      if (ap !== bp) return ap - bp;
      if (a.metres == null || b.metres == null) return a.cp.name.localeCompare(b.cp.name);
      return a.metres - b.metres;
    });
  }, [checkpoints, pos]);

  const placedCount = checkpoints.filter((c) => c.placedAt).length;

  async function place(cp: Checkpoint) {
    if (!pos || !user) return;
    const { latitude, longitude, accuracy } = pos.coords;

    /**
     * Two gates, both refusals rather than warnings.
     *
     * The accuracy one is #100's floor read backwards: a fix too coarse to *confirm* a
     * crossing is too coarse to *define* the site, and a placement recorded from a 90 m fix
     * would move a 20 m checkpoint somewhere nobody stood — worse than the map guess it
     * replaced. The boundary one is #64: a checkpoint outside the play area can never fire.
     */
    const accuracyCeiling = config.minFixAccuracyMeters ?? 100;
    if (typeof accuracy === 'number' && accuracy > accuracyCeiling) {
      Alert.alert(
        'Fix is too rough',
        `Your position is only good to ${Math.round(accuracy)} m. Wait for a better fix — ` +
        `recording this would move "${cp.name}" somewhere you are not standing.`
      );
      return;
    }
    if (game?.boundary && !pointInBoundary(latitude, longitude, game.boundary)) {
      Alert.alert(
        'Outside the play area',
        'You are standing outside the boundary, and a checkpoint out there can never fire.'
      );
      return;
    }

    const moved = Math.round(distanceMeters(latitude, longitude, cp.latitude, cp.longitude));
    const confirm = () => runPlace(cp, latitude, longitude, accuracy ?? null);

    // A big move is worth a second look: it usually means the right site, but it can also
    // mean the wrong row was tapped.
    if (moved > Math.max(cp.radius, 30)) {
      Alert.alert(
        `Move "${cp.name}" ${moved} m?`,
        'That is further than its radius. Confirm you are standing at the right site.',
        [{ text: 'Cancel', style: 'cancel' }, { text: `Move ${moved} m`, onPress: confirm }]
      );
      return;
    }
    confirm();
  }

  async function runPlace(cp: Checkpoint, latitude: number, longitude: number, accuracy: number | null) {
    setBusyId(cp.id);
    try {
      await recordPlacement(gameId!, cp.id, {
        latitude,
        longitude,
        accuracy,
        from: { latitude: cp.latitude, longitude: cp.longitude },
        by: { userId: user!.uid, displayName: profile?.displayName ?? 'A GM' },
        manifest: manifests[cp.id],
      });
    } catch (err) {
      Alert.alert('Could not record it', friendlyError(err));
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
          <Text style={styles.title}>Placement</Text>
          <Text style={styles.sub}>{placedCount} of {checkpoints.length} sites confirmed</Text>
        </View>
        <TouchableOpacity onPress={locate} hitSlop={12} disabled={locating}>
          {locating
            ? <ActivityIndicator size="small" color={Colors.primary} />
            : <Ionicons name="locate" size={22} color={Colors.primary} />}
        </TouchableOpacity>
      </View>

      <View style={styles.fixBar}>
        <Ionicons
          name={pos ? 'navigate-circle' : 'navigate-circle-outline'}
          size={16}
          color={pos ? Colors.success : Colors.textSecondary}
        />
        <Text style={styles.fixText}>
          {pos
            ? `Your fix: ±${Math.round(pos.coords.accuracy ?? 0)} m`
            : locating ? 'Getting a fix…' : 'No fix yet — tap the target to retry.'}
        </Text>
      </View>

      <ScrollView contentContainerStyle={styles.list} keyboardShouldPersistTaps="handled">
        {checkpoints.length === 0 && (
          <Text style={styles.empty}>No checkpoints yet. Place them on the map first.</Text>
        )}

        {ordered.map(({ cp, metres }) => {
          const placed = !!cp.placedAt;
          // Close enough to be standing at it. Deliberately generous — #82 measured why a
          // tighter test would refuse a GM who really is at the site.
          const near = metres != null && metres <= Math.max(cp.radius, 30);
          return (
            <View key={cp.id} style={[styles.card, placed && styles.cardPlaced]}>
              <View style={styles.cardHeader}>
                <Ionicons
                  name={placed ? 'checkmark-circle' : 'ellipse-outline'}
                  size={20}
                  color={placed ? Colors.success : Colors.textSecondary}
                />
                <Text style={styles.name}>{cp.name}</Text>
                {metres != null && (
                  <Text style={[styles.dist, near && styles.distNear]}>
                    {metres < 1000 ? `${Math.round(metres)} m` : `${(metres / 1000).toFixed(1)} km`}
                  </Text>
                )}
              </View>

              {placed ? (
                <Text style={styles.placedNote}>
                  Surveyed by {cp.placedByName ?? 'a GM'}
                  {cp.placedAccuracy != null ? ` (±${cp.placedAccuracy} m)` : ''}
                  {cp.placedFrom
                    ? ` · moved ${Math.round(distanceMeters(
                        cp.latitude, cp.longitude, cp.placedFrom.latitude, cp.placedFrom.longitude
                      ))} m from the map pin`
                    : ''}
                  {cp.manifest ? ` · ${cp.manifest}` : ''}
                </Text>
              ) : (
                <>
                  <TextInput
                    style={styles.input}
                    value={manifests[cp.id] ?? ''}
                    onChangeText={(v) => setManifests((m) => ({ ...m, [cp.id]: v }))}
                    placeholder="What's here? e.g. 3 vouchers, medkit 06"
                    placeholderTextColor={Colors.textSecondary}
                  />
                  <TouchableOpacity
                    style={[styles.btn, (!pos || busyId === cp.id) && styles.btnDisabled]}
                    onPress={() => place(cp)}
                    disabled={!pos || busyId === cp.id}
                  >
                    <Ionicons name="pin" size={16} color={Colors.background} />
                    <Text style={styles.btnText}>
                      {busyId === cp.id ? 'Recording…' : "I'm standing here"}
                    </Text>
                  </TouchableOpacity>
                  {!near && metres != null && (
                    <Text style={styles.warn}>
                      You are {Math.round(metres)} m away — recording moves the site to you.
                    </Text>
                  )}
                </>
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
  fixBar: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    paddingHorizontal: 16, paddingVertical: 10,
    backgroundColor: Colors.surface,
  },
  fixText: { color: Colors.textSecondary, fontSize: 13 },
  list: { padding: 16, gap: 12, paddingBottom: 48 },
  empty: { color: Colors.textSecondary, fontSize: 14, textAlign: 'center', padding: 24 },
  card: {
    backgroundColor: Colors.surface, borderRadius: 12, padding: 14, gap: 10,
    borderWidth: 1, borderColor: Colors.border,
  },
  cardPlaced: { borderColor: 'rgba(90,126,78,0.5)' },
  cardHeader: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  name: { flex: 1, color: Colors.text, fontSize: 15, fontWeight: '700' },
  dist: { color: Colors.textSecondary, fontSize: 13, fontVariant: ['tabular-nums'] },
  distNear: { color: Colors.success, fontWeight: '700' },
  placedNote: { color: Colors.textSecondary, fontSize: 12, lineHeight: 17 },
  input: {
    backgroundColor: Colors.background, borderColor: Colors.border, borderWidth: 1,
    borderRadius: 8, paddingHorizontal: 12, paddingVertical: 9,
    color: Colors.text, fontSize: 14,
  },
  btn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
    backgroundColor: Colors.primary, borderRadius: 10, paddingVertical: 12,
  },
  btnDisabled: { opacity: 0.5 },
  btnText: { color: Colors.background, fontWeight: '700', fontSize: 15 },
  warn: { color: Colors.warning, fontSize: 12 },
});
