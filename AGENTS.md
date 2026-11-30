# Repository Instructions

## Android Build

Android Gradle builds require Java 21. Use an installed JDK 21 explicitly and verify the
Java major version before building.

- Prefer `JAVA21_HOME`; on this machine use
  `/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home`.
- `scripts/build-android.sh` must select and validate Java 21 even when the inherited
  `JAVA_HOME` points to Java 17 or another version.
- Build Android with `bash scripts/build-android.sh`. For direct Gradle use, export the
  Java 21 `JAVA_HOME` first, then run `(cd android && ./gradlew assembleDebug)`.
- Treat `invalid source release: 21` as a wrong-JDK environment error, not a source failure.
