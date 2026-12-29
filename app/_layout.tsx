import { useEffect } from 'react';
import { Platform } from 'react-native';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import * as SplashScreen from 'expo-splash-screen';
import * as Notifications from 'expo-notifications';
import { getCrashlytics, setCrashlyticsCollectionEnabled } from '@react-native-firebase/crashlytics';
import { AuthProvider } from '@/context/AuthContext';
import { GameProvider } from '@/context/GameContext';
import '@/services/locationTask';

SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  useEffect(() => {
    setCrashlyticsCollectionEnabled(getCrashlytics(), !__DEV__);

    if (Platform.OS === 'android') {
      // MAX importance → heads-up banner + sound even when the app is backgrounded
      // or the phone is locked, so a GM/event alert can't be silently missed (#17).
      // No `sound` key: omitted means the system default; 'default' is looked up as a file.
      Notifications.setNotificationChannelAsync('arrivals', {
        name: 'Checkpoint Arrivals',
        importance: Notifications.AndroidImportance.MAX,
        vibrationPattern: [0, 250, 250, 250],
        lightColor: '#D4893F',
      });
      // GM messages, hazard/boon events, death/winner & player-count pushes
      // (the geofence + broadcast functions push to channelId 'broadcasts').
      Notifications.setNotificationChannelAsync('broadcasts', {
        name: 'Game Alerts',
        importance: Notifications.AndroidImportance.MAX,
        vibrationPattern: [0, 250, 250, 250],
        lightColor: '#D4893F',
      });
      /**
       * #114: the two stealth channels.
       *
       * Rule 27 told players not to silence their phone *and* warned that a loud one gives
       * away their position — a conflict the rules were arbitrating because the app forced
       * it. These are the resolution: critical alerts still buzz, chatter waits silently.
       *
       * `sound: null` is what makes them quiet on O+, where the channel and not the message
       * decides. **Android freezes a channel's settings after creation**, so these names and
       * behaviours cannot be changed by editing this code — a later change needs a new
       * channel id. Chosen deliberately rather than tuned later.
       */
      Notifications.setNotificationChannelAsync('critical-silent', {
        name: 'Critical (vibrate only)',
        // Still MAX: the point is that a safety alert or a hazard reaches a hidden player
        // through Doze. Only the *sound* is gone.
        importance: Notifications.AndroidImportance.MAX,
        vibrationPattern: [0, 250, 250, 250],
        lightColor: '#D4893F',
        sound: null,
      });
      Notifications.setNotificationChannelAsync('quiet', {
        name: 'Quiet updates',
        // No heads-up banner either — DEFAULT importance posts to the shade and waits.
        importance: Notifications.AndroidImportance.DEFAULT,
        vibrationPattern: null,
        enableVibrate: false,
        lightColor: '#D4893F',
        sound: null,
      });
    }
    SplashScreen.hideAsync();
  }, []);

  return (
    <SafeAreaProvider>
      <AuthProvider>
        <GameProvider>
          <StatusBar style="light" />
          <Stack screenOptions={{ headerShown: false, animation: 'fade' }} />
        </GameProvider>
      </AuthProvider>
    </SafeAreaProvider>
  );
}
