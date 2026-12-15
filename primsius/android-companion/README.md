# Primsius Android Companion 0.2.0

This is a native Android companion for a Primsius server already running on a trusted local network. It reuses Primsius's existing one-time pairing code, HTTPS session cookie, revocation, and server-side Android approvals; it does not add a new server listener or public-network route.

## What it can do

After pairing, the app can read the host's ADB status and device list. If the corresponding server permission is already enabled, it can request one tap at coordinates from 0 to 32767, request entry of simple text up to 240 characters, or request a screen capture. The app shows the exact tap/text or capture disclosure and waits for a separate user confirmation before submitting the server's one-use approval token. The server remains the final authority and revalidates the action, target device, permission, and token.

The app cannot enable server permissions, run shell commands, launch apps, unlock a phone, create macros, or send action sequences. Control and screen-capture permissions stay independent and closed by default; enable them in Primsius's existing device panel on the computer. A server restart closes them again.

## Requirements and setup

- Android 6.0 (API 23) or newer.
- Primsius running on the computer that has ADB installed and the target Android device attached/authorized. USB debugging or Android Wireless debugging setup is performed on that host as described in the main Primsius guide.
- The companion phone can reach the host over the same trusted LAN or a private VPN route. This app accepts only a literal private IPv4 address; it rejects public addresses, DNS names, HTTP, credentials, and URL paths.
- The host's Primsius server must be explicitly configured for HTTPS remote pairing with a certificate the phone trusts. Follow the main README section **«اقتران متصفح الهاتف عبر HTTPS»**: set `PRIMSIUS_REMOTE_ACCESS=1`, bind `HOST` to the host's private IPv4, set the exact `PRIMSIUS_ALLOWED_HOSTS`, and provide `PRIMSIUS_TLS_CERT` / `PRIMSIUS_TLS_KEY`. The app blocks cleartext and does not bypass certificate warnings. Do not bind to `0.0.0.0` or port-forward the server.

Start Primsius and use the HTTPS URL and one-time code printed by its terminal. Enter the local URL, such as `https://192.168.1.20:5116`, and the code in this app. Pairing codes expire after five minutes and are single-use. The app stores the session cookie encrypted with AES-GCM using a non-exportable Android Keystore key; the session can be revoked from this app or the existing Primsius device panel.

After pairing, check that the ADB device appears in the app. If the device or permission is unavailable, use the host's Primsius device panel to complete ADB authorization or explicitly enable the relevant permission. This companion does not alter ADB pairing or permissions itself.

## Build

Install JDK 17+, Android SDK Platform 35, and Android Build Tools 35.0.0, then run from this directory:

```sh
./gradlew test
./gradlew assembleDebug      # test build, unsigned by the debug key, not for install
./gradlew assembleRelease    # installable build, signed with your release key
```

The project uses Android Gradle Plugin 8.7.3 and Gradle 8.10.2. No AI provider key is used or needed.

### Debuggable

Both build types are built with `debuggable false`. The 2.12.0 APK was a debug build, which let any process with adb access attach a debugger and read the paired session out of memory. There is nothing in this app that is meant to be debugged on a real phone.

### Release signing

`assembleRelease` reads signing material from Gradle properties or environment variables. Nothing secret belongs in this repository.

1. Create a keystore once, outside the repo:

   ```sh
   keytool -genkeypair -v \
     -keystore ~/.primsius/android/primsius-release.jks \
     -alias primsius \
     -keyalg RSA -keysize 4096 -validity 10000 \
     -storetype PKCS12
   ```

   Keep that file and its passwords somewhere you can restore; losing it means you cannot ship an update to the same app id.

2. Point the build at it. Either export the values for one shell:

   ```sh
   export PRIMSIUS_KEYSTORE_FILE="$HOME/.primsius/android/primsius-release.jks"
   export PRIMSIUS_KEYSTORE_PASSWORD='…'
   export PRIMSIUS_KEY_ALIAS=primsius
   export PRIMSIUS_KEY_PASSWORD='…'
   ```

   or put the same four values in `~/.gradle/gradle.properties` as `primsiusKeystoreFile`, `primsiusKeystorePassword`, `primsiusKeyAlias`, `primsiusKeyPassword`.

3. Build:

   ```sh
   ./gradlew assembleRelease
   ```

   The APK lands in `app/build/outputs/apk/release/app-release.apk`. Without signing material the build still succeeds and writes `app-release-unsigned.apk`, which Android will not install.

The debug signing key (the public Android Debug key that ships with the SDK) is never used for a release build, and `assembleRelease` never falls back to it.

## Certificates: what a release build accepts

`app/src/main/res/xml/network_security_config.xml` is the trust model that ships:

- Cleartext HTTP is refused everywhere, so the pairing code, the session cookie, and every tap/text payload only travel over TLS.
- Only the platform system trust store is used. User-installed CAs are not accepted. 2.12.0 trusted user CAs in the same APK it handed to the phone, so anyone who could install a CA on the device could read or rewrite the paired session.

Consequences you should plan for:

- A **self-signed certificate** on the Primsius host is rejected by a release build. Use a certificate from a public CA for a name the phone can resolve, or use the debug variant on a lab network.
- `app/src/debug/res/xml/network_security_config.xml` overrides this for the debug source set and trusts user CAs so a self-signed test certificate works while testing. That variant is not a release artifact.
- **Pinning is not implemented.** A release build trusts any certificate that chains to a system CA for the host it connects to. If you want pinning, add a `<pin-set>` for the host certificate in the release config and ship a new build whenever that certificate is renewed. A pin that outlives its certificate bricks pairing until the app is rebuilt, so this needs a rotation plan.

## Verification status

Be precise about what has actually been run:

- The debug APK built successfully, and all five `CompanionProtocolTest` JVM tests passed for private IPv4 allowlisting, HTTPS-only endpoint parsing, and tap/text bounds.
- The `debuggable false`, release signing, minify and ProGuard configuration, and the split release/debug network security configs in 0.2.0 are build-configuration changes. **They were not compiled or built in the environment that produced this archive**: it has no Android SDK. Verify them with `./gradlew assembleRelease` and check the artifact with `aapt dump badging app-release.apk` (expect `application-debuggable` to be absent) before trusting them.
- A real device, Android emulator, Android Keystore operation on hardware, trusted-certificate installation and validation, successful pairing over the user's LAN, and ADB action execution have not been verified anywhere yet.
