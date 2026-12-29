# RUNNING.md — Local Dev Guide for Outdoor GM (Android, Windows)

This guide covers running the app locally on Windows against a physical Android
device or the Pixel6_API34 emulator. The app uses native modules and **cannot
run in Expo Go** — a custom dev client is required.

> **Web GM dashboard:** there is also a desktop web app for Game Masters in
> [`web/`](web/README.md) (Vite + React + Firebase JS SDK + Mapbox GL). It uses
> the same Firebase backend. Dev: `cd web && npm install && npm run dev`.

---

## Prerequisites

| Tool | Where to get it |
|------|-----------------|
| Android Studio (includes JBR + emulator) | developer.android.com/studio |
| Node.js 20+ | nodejs.org |
| Emulator: `Pixel6_API34` AVD | Android Studio → Device Manager |
| Firebase project + `google-services.json` in `android/app/` | Firebase Console |

---

## 1 — Environment variables (set once per session, or persist permanently)

```powershell
$env:JAVA_HOME    = "C:\Program Files\Android\Android Studio\jbr"
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
$env:PATH         = "$env:JAVA_HOME\bin;$env:ANDROID_HOME\platform-tools;$env:ANDROID_HOME\emulator;$env:PATH"

# Critical on Windows: fixes SQLite JDBC tmpdir for Room annotation processing
$env:JAVA_TOOL_OPTIONS = "-Djava.io.tmpdir=$env:TEMP"
$env:NODE_ENV = "development"
```

To make them permanent (run once in an elevated PowerShell):
```powershell
[System.Environment]::SetEnvironmentVariable('JAVA_HOME', 'C:\Program Files\Android\Android Studio\jbr', 'User')
[System.Environment]::SetEnvironmentVariable('ANDROID_HOME', "$env:LOCALAPPDATA\Android\Sdk", 'User')
```

---

## 2 — One-time Windows build fixes

These need to be done once per machine (or after clearing the Gradle cache).

### 2a — Pre-place the SQLite JDBC native DLL

The Room annotation processor (`expo-updates:kaptDebugKotlin`) cannot extract its
SQLite native library due to a Windows tmpdir issue. Pre-place it directly:

```powershell
Add-Type -AssemblyName System.IO.Compression.FileSystem
$jar  = "$env:USERPROFILE\.gradle\caches\modules-2\files-2.1\org.xerial\sqlite-jdbc\3.41.2.2\ddeb8d3a3004f412ed19b4c98b3aec11d9452ab5\sqlite-jdbc-3.41.2.2.jar"
$jdk  = "$env:USERPROFILE\.gradle\jdks\eclipse_adoptium-17-amd64-windows\jdk-17.0.19+10\bin"
$zip  = [System.IO.Compression.ZipFile]::OpenRead($jar)
$entry = $zip.Entries | Where-Object { $_.FullName -eq "org/sqlite/native/Windows/x86_64/sqlitejdbc.dll" }
[System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, "$jdk\sqlitejdbc.dll", $true)
$zip.Dispose()
```

> **Note:** If the Gradle toolchain JDK path changes (different JDK version downloaded),
> repeat this step for the new path. Check `$env:USERPROFILE\.gradle\jdks\` to find it.

### 2b — Pre-populate Prefab CMake output (if `.cxx` directory is missing)

On a clean environment, the Android Gradle Plugin fails to copy the Prefab CLI
output for `expo-modules-core`. After running `expo prebuild` and the first
`assembleDebug` (which may fail), run this to fix it:

```powershell
$env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"
$env:PATH = "$env:JAVA_HOME\bin;$env:PATH"
$env:JAVA_TOOL_OPTIONS = "-Djava.io.tmpdir=$env:TEMP"

$prefabJar   = "$env:USERPROFILE\.gradle\caches\modules-2\files-2.1\com.google.prefab\cli\2.0.0\f2702b5ca13df54e3ca92f29d6b403fb6285d8df\cli-2.0.0-all.jar"
$reactPrefab = "$env:USERPROFILE\.gradle\caches\transforms-3\587f6682c05a965a7b7aa9a82f307c5b\transformed\jetified-react-android-0.74.5-debug\prefab"
$fbjniPrefab = "$env:USERPROFILE\.gradle\caches\transforms-3\5ebd2d5f6fbc082145b51aaba6965530\transformed\jetified-fbjni-0.6.0\prefab"

# Find the .cxx hash dir (changes if Gradle config changes)
$cxxBase = (Get-ChildItem "node_modules\expo-modules-core\android\.cxx\Debug" | Select-Object -First 1).FullName + "\prefab"

foreach ($abi in @("armeabi-v7a","arm64-v8a","x86","x86_64")) {
    $out = "$cxxBase\$abi\prefab"
    $stage = "$env:TEMP\pfb-$abi"
    New-Item -ItemType Directory -Force $out,$stage | Out-Null
    & "$env:JAVA_HOME\bin\java" --class-path $prefabJar com.google.prefab.cli.AppKt `
        --build-system cmake --platform android --abi $abi --os-version 23 `
        --stl "c++_shared" --ndk-version 26 --output $stage $reactPrefab $fbjniPrefab 2>&1 | Out-Null
    Copy-Item -Recurse -Force "$stage\*" $out
    Write-Host "Prefab OK: $abi"
}
```

> **Note:** The transform hashes in the paths above may differ if you have a different
> version of React Native or NDK. Find the correct paths inside
> `$env:USERPROFILE\.gradle\caches\transforms-3\`.

---

## 3 — Generate the Android native project

Only needed after cloning fresh or if you deleted the `android/` directory:

```powershell
cd "C:\Users\tusco\OneDrive\Documents\Code_repositories\OutdoorGM"
npx expo prebuild --platform android --clean
```

---

## 4 — Build and install the debug APK

```powershell
# Set env vars first (Section 1)
cd android

# Build for emulator (x86_64 only — faster build)
.\gradlew assembleDebug -PreactNativeArchitectures=x86_64

# Install on running emulator
$adb = "$env:ANDROID_HOME\platform-tools\adb.exe"
& $adb install -r "app\build\outputs\apk\debug\app-debug.apk"
```

If the build fails on the **first run** with a Prefab/CMake error, run Section 2b
then retry. It will succeed on the second attempt.

If it fails with **"Filename longer than 260 characters"**, the repo's path is too long for the
C++ build (SDK 57 / new architecture). Build from a copy at a short path — this leaves
out dependencies' build output and the Play service-account key, and reinstalls dependencies:
```powershell
robocopy . C:\ogm /E /XD node_modules .git android ios /XF play-service-account.json .secret.local
cd C:\ogm; npm ci; npx expo prebuild --platform android; cd android
.\gradlew assembleDebug -PreactNativeArchitectures=x86_64
```
Install the APK, then run Metro from the real repo as usual. Delete `C:\ogm` afterwards. EAS
builds run on Linux and aren't affected.

To build for a physical device (all ABIs):
```powershell
.\gradlew assembleDebug
```

---

## 5 — Start the Metro bundler

In a **separate terminal**, from the project root:

```powershell
cd "C:\Users\tusco\OneDrive\Documents\Code_repositories\OutdoorGM"
npx expo start --dev-client
```

Metro will start on port 8081. Leave this terminal running.

---

## 6 — Launch the app and connect to Metro

```powershell
$adb = "$env:ANDROID_HOME\platform-tools\adb.exe"

# Forward Metro port to emulator
& $adb -s emulator-5554 reverse tcp:8081 tcp:8081

# Launch the app
& $adb -s emulator-5554 shell am start -n "com.bagelrun.outdoorgm/.MainActivity"
```

The **Expo Dev Client** launcher screen will appear, showing
`http://10.0.2.2:8081` with a green dot. Tap it (use the coordinate below if
tap detection seems off):

```powershell
& $adb -s emulator-5554 shell input swipe 540 408 540 408 80
```

The app will bundle and load to the **Login** screen.

---

## 7 — Navigating the app via ADB (for screenshots)

Use `input swipe x y x y 80` (not `input tap`) for reliable touch delivery.
All coordinates are for the 1080×2400 Pixel6_API34 emulator.

| Screen | ADB command |
|--------|-------------|
| My Games → GM game | `input swipe 540 294 540 294 80` |
| GM Map → Alerts tab | `input swipe 782 431 782 431 80` |
| My Games → Join a Game | `input swipe 540 2044 540 2044 80` |
| My Games → Create a Game | `input swipe 540 2209 540 2209 80` |
| Back | `input keyevent KEYCODE_BACK` |
| Open dev menu (for debugging) | `input keyevent 82` |

> **Known limitation:** The Profile screen header icon (x≈878, y≈92) overlaps
> with the Expo dev client's dev-menu trigger zone and cannot be reached via ADB
> tap. Open the dev menu with `keyevent 82`, tap **Continue**, then quickly tap
> the profile icon via the emulator's graphical window instead.

### Taking and pulling a screenshot

```powershell
$adb = "$env:ANDROID_HOME\platform-tools\adb.exe"
& $adb -s emulator-5554 shell screencap -p /sdcard/screen.png
& $adb -s emulator-5554 pull /sdcard/screen.png .\screenshots\screen.png
```

To resize for use in documentation (requires no extra tools — uses .NET):

```powershell
Add-Type -AssemblyName System.Drawing
$img = [System.Drawing.Image]::FromFile(".\screenshots\screen.png")
$w = [int]($img.Width * 0.38); $h = [int]($img.Height * 0.38)
$bmp = New-Object System.Drawing.Bitmap($w, $h)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$g.DrawImage($img, 0, 0, $w, $h); $g.Dispose(); $img.Dispose()
$enc = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq "image/jpeg" }
$p = New-Object System.Drawing.Imaging.EncoderParameters(1)
$p.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, 78L)
$bmp.Save(".\screenshots\screen.jpg", $enc, $p); $bmp.Dispose()
```

---

## 8 — Firebase emulators (optional, for local dev)

```powershell
firebase emulators:start --config firebase.emulator.json
```

Then start Metro with the emulator flag. `EXPO_PUBLIC_*` vars are inlined into the
bundle, so add `-c` to clear Metro's cache whenever you change them:
```powershell
$env:EXPO_PUBLIC_USE_EMULATOR = "true"
npx expo start --dev-client -c
```

### Reaching the emulators from the app (host resolution)

The emulators run on your dev machine, but "localhost" means something different
inside the app. `services/firebase.ts` picks the host automatically:

| App runs on | Host used | Notes |
|-------------|-----------|-------|
| Android emulator (AVD) | `10.0.2.2` | The AVD's alias for the host's `127.0.0.1`, which is where the emulators bind by default. Works out of the box. |
| iOS simulator | `localhost` | Shares the host network. |
| Physical device | *(your LAN IP)* | Set `EXPO_PUBLIC_EMULATOR_HOST` (see below). |

> Earlier this was hardcoded to `localhost`, which silently failed on the Android
> emulator (every Firestore/Auth call returned `[firestore/unavailable]`, e.g. an
> empty **My Games** list with a `loadGames error` in the console). It is now
> platform-aware.

For a **physical device**, the device must reach your machine over the LAN:
```powershell
# Start the emulators listening on all interfaces (not just 127.0.0.1)
firebase emulators:start --config firebase.emulator.json --host 0.0.0.0

# Point the app at your machine's LAN IP (find it with `ipconfig`), e.g.:
$env:EXPO_PUBLIC_EMULATOR_HOST = "192.168.1.50"
$env:EXPO_PUBLIC_USE_EMULATOR  = "true"
npx expo start --dev-client -c
```
…and make sure Windows Firewall allows inbound connections on ports 8080/9099/5001/9199.

> **Emulator data is separate from production.** The emulators start empty, so
> there will be no account or games until you create them there. To test against
> your real data instead, leave `EXPO_PUBLIC_USE_EMULATOR` unset (or `false`).

---

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| `expo-updates:kaptDebugKotlin FAILED` with SQLite error | Run Section 2a (pre-place DLL) |
| `expo-modules-core:configureCMakeDebug FAILED` — No compatible library | Run Section 2b (Prefab fix) |
| App crashes on launch: "Crashlytics build ID is missing" | You're using the old `outdoor-gm.apk` pre-built release. Build fresh via Section 4 instead. |
| Metro shows "port 8081 in use" | A Metro server is already running — connect to it directly. |
| `autoFocus` crash on Create Game navigation | Transient RN view-hierarchy error — press Reload in the error screen and navigate again. |
| Profile icon tap opens dev menu | See known limitation in Section 7. |
| Empty **My Games** + `loadGames error [firestore/unavailable]` (emulator) | The app can't reach the emulators. Confirm they're running and see Section 8 → host resolution (Android uses `10.0.2.2`; physical device needs `EXPO_PUBLIC_EMULATOR_HOST`). |
| Newly created/joined game never appears in **My Games** | Was a member-doc write aborting on an `undefined` fcmToken (FCM is unavailable on the emulator). Fixed via `ignoreUndefinedProperties` in `services/firebase.ts` + a guarded `joinGame`. Games created *before* that fix are orphaned (no member doc) and won't reappear — just create new ones. |
| Map base is blank/empty (markers + boundary still draw) | The basemap is a raster `UrlTile` (`mapType="none"`), not Google imagery. It uses **Mapbox Outdoors** when `EXPO_PUBLIC_MAPBOX_TOKEN` is set, else falls back to OpenStreetMap. A blank base means tiles aren't loading: confirm the token is set (and re-bundle with `-c`), or that the device can reach the tile host. See `constants/map.ts`. |
| Map goes blank only when zoomed in very far | Fixed: `UrlTile` now sets `maximumNativeZ` so the deepest available tiles upscale instead of vanishing. If it recurs on a new tile source, lower `TOPO_MAX_NATIVE_ZOOM` in `constants/map.ts` to that source's real max zoom. |
| Blank/grey Google Map | API-key authorization failure — see below. |

### Blank Google Map (Authorization failure)

A blank/grey map means `react-native-maps` mounted fine but Google rejected the
Android Maps API key (`android.config.googleMaps.apiKey` in `app.json`). The
emulator already has Google Play services, so that is **not** the cause. Confirm
the real cause in logcat while opening the map:

```powershell
$adb = "$env:ANDROID_HOME\platform-tools\adb.exe"
& $adb logcat -d | Select-String "Google Android Maps SDK|Error requesting API token"
```

An `Authorization failure` / `Error requesting API token. StatusCode=INVALID_ARGUMENT`
line confirms it's the key. Two sub-causes:

**1. The key's Android app restriction doesn't match this build.** The key is
restricted by *package name + signing-certificate SHA‑1*. Register the build's
identity in [Cloud Console → APIs & Services → Credentials](https://console.cloud.google.com/apis/credentials):

- **Local debug build** (`gradlew assembleDebug`, Section 4) — signed by the Android
  debug keystore:
  - Package: `com.bagelrun.outdoorgm`
  - SHA‑1: `5E:8F:16:06:2E:A3:CD:2C:4A:0D:54:78:76:BA:A6:F3:8C:AB:F6:25`
    > Regenerate anytime with:
    > `& "$env:JAVA_HOME\bin\keytool.exe" -list -v -keystore "$env:USERPROFILE\.android\debug.keystore" -alias androiddebugkey -storepass android -keypass android`
    > Or read it straight off the installed app: `adb pull $(adb shell pm path com.bagelrun.outdoorgm) base.apk` then `keytool -printcert -jarfile base.apk`.
- **EAS-built APK** — signed by a *different* (EAS) keystore, so it needs its own
  SHA‑1 added. Get it with `eas credentials` → Android → the keystore (e.g.
  `jE7VDI3PFh (default)`).

Quick isolation test: temporarily set the key's **Application restrictions → None**,
save, wait ~1–2 min, reload. Map appears → it was the restriction (add the SHA‑1
above). Still blank → it's #2.

**2. Maps SDK / billing not set up on the key's project.** On the project that owns
the key, enable [**Maps SDK for Android**](https://console.cloud.google.com/apis/library/maps-android-backend.googleapis.com)
and attach a **billing account** — without either, the key returns the same
authorization failure. The key need not live in the `outdoor-gm` Firebase project,
but Maps must be enabled wherever it does.

Changes propagate in 1–5 minutes; fully restart the app (not just a JS reload) to
re-request the API token.
