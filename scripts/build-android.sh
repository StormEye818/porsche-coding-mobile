#!/bin/bash
# build-android.sh — 构建安卓 APK
set -euo pipefail
cd "$(dirname "$0")/.."

# Android Gradle 工程要求 Java 21。即使 shell 已有 JAVA_HOME=17/26，
# 也必须显式切换到本机 JDK 21；优先使用 JAVA21_HOME 覆盖。
resolve_java21() {
  local candidate major
  local candidates=()
  if [ -n "${JAVA21_HOME:-}" ]; then candidates+=("$JAVA21_HOME"); fi
  if [ -n "${JAVA_HOME:-}" ]; then candidates+=("$JAVA_HOME"); fi
  if [ -x /usr/libexec/java_home ]; then
    candidates+=("$(/usr/libexec/java_home -v 21 2>/dev/null || true)")
  fi
  candidates+=(
    /opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home
    /opt/homebrew/Cellar/openjdk@21/*/libexec/openjdk.jdk/Contents/Home
  )
  for candidate in "${candidates[@]}"; do
    [ -n "$candidate" ] || continue
    [ -x "$candidate/bin/java" ] || continue
    major=$("$candidate/bin/java" -version 2>&1 \
      | awk -F'"' '/version/ { split($2, v, "."); print v[1]; exit }')
    if [ "$major" = "21" ]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  return 1
}

if ! JAVA_HOME="$(resolve_java21)"; then
  echo "❌ Android 构建要求 Java 21，但未找到可用的 JDK 21" >&2
  echo "   可显式设置：JAVA21_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home" >&2
  exit 1
fi
export JAVA_HOME
echo "Java 21: $JAVA_HOME"
if [ "${1:-}" = "--check-java" ]; then
  exit 0
fi

echo "── 1/4 同步 web 产物 ──"
npm run sync
npx cap sync android

echo "── 2/4 发版面泄漏检查 ──"
# 口径与 install-device.sh 一致：发版面=代码（bundle+html），data 不扫 ——
# 车件参数名（如泊车雷达阈值类参数）会误触发，那是车件语义不是工具指代（2026-11-04）
LEAK=$(grep -rnE "[Xx]43[0-9]|YZ[A-Z]{2}|DS[A-Z]{5}|Un[a-z]+rn|[Oo]racle|逆[向]|破[解]|libPORSC[HE]|flat-si[x]|0x1e2b0|0x1e348|[Rr]ijndael|反[汇]编|LFS[R]" \
       android/app/src/main/assets/public/*.js android/app/src/main/assets/public/*.html 2>/dev/null || true)
if [ -n "$LEAK" ]; then
  echo "❌ 发版面有泄漏，中止"
  echo "$LEAK" | head -5
  exit 1
fi
echo "   ✅ 干净"

echo "── 3/4 构建 APK ──"
cd android
# 共享盘/跨机构建会残留旧 project_dex_archive 分片；增量 D8 合并可能报
# duplicate classes（如 androidx.appcompat.resources.R$drawable），先定向清理。
rm -rf app/build/intermediates/project_dex_archive
./gradlew assembleDebug 2>&1 | tail -10

# ⚠️ 2026-11-04：已在 android/ 目录里，路径不能再带 android/ 前缀
#   （旧写法永远「APK 未生成」假阴性，产物其实好好地在）
APK=app/build/outputs/apk/debug/app-debug.apk
if [ -f "$APK" ]; then
  echo "── 4/4 构建完成 ──"
  echo "   ✅ $APK"
  ls -la "$APK"
else
  echo "❌ APK 未生成"
  exit 1
fi
