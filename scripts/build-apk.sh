#!/usr/bin/env bash
# 打包 Android 壳层 APK：WebView + 本地 assets。
# 依赖：aapt2 / zipalign / apksigner（Debian android-sdk 包）、javac、d8（/usr/local/lib/r8.jar）。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

SDK_BT="/usr/lib/android-sdk/build-tools/29.0.3"
ANDROID_JAR="/usr/lib/android-sdk/platforms/android-23/android.jar"
R8_JAR="/usr/local/lib/r8.jar"
KEYSTORE="$ROOT/android/canvassheet.keystore"
KEY_PASS="canvassheet"
KEY_ALIAS="canvassheet"

BUILD="$ROOT/build/android"
OUT_APK="$ROOT/dist/CanvasSheet.apk"

export PATH="/usr/local/node/bin:$PATH"

for tool in "$SDK_BT/aapt2" "$SDK_BT/zipalign" "$SDK_BT/apksigner" "$ANDROID_JAR" "$R8_JAR"; do
  if [ ! -e "$tool" ]; then
    echo "缺少 $tool" >&2
    exit 1
  fi
done

echo "==> 构建前端"
npm run build

echo "==> 准备 assets"
rm -rf "$BUILD"
mkdir -p "$BUILD/assets/www/dist" "$BUILD/assets/www/vendor" "$BUILD/res" "$BUILD/classes" "$BUILD/dex"
cp index.html style.css "$BUILD/assets/www/"
cp dist/app.js "$BUILD/assets/www/dist/"
cp vendor/*.js "$BUILD/assets/www/vendor/"

echo "==> 编译资源与清单"
"$SDK_BT/aapt2" compile --dir android/res -o "$BUILD/res/resources.zip"
"$SDK_BT/aapt2" link \
  -o "$BUILD/base.apk" \
  -I "$ANDROID_JAR" \
  --manifest android/AndroidManifest.xml \
  -A "$BUILD/assets" \
  --min-sdk-version 29 \
  --target-sdk-version 33 \
  "$BUILD/res/resources.zip"

echo "==> 编译 Java"
javac -encoding UTF-8 -source 11 -target 11 \
  -classpath "$ANDROID_JAR" \
  -d "$BUILD/classes" \
  android/java/app/canvassheet/MainActivity.java

echo "==> 生成 dex"
java -cp "$R8_JAR" com.android.tools.r8.D8 \
  --release --min-api 29 \
  --lib "$ANDROID_JAR" \
  --output "$BUILD/dex" \
  "$BUILD"/classes/app/canvassheet/*.class

python3 - "$BUILD" <<'PY'
import sys
import zipfile

build = sys.argv[1]
with zipfile.ZipFile(f"{build}/base.apk", "a", zipfile.ZIP_DEFLATED) as apk:
    apk.write(f"{build}/dex/classes.dex", "classes.dex")
PY

echo "==> 对齐与签名"
"$SDK_BT/zipalign" -p -f 4 "$BUILD/base.apk" "$BUILD/aligned.apk"

if [ ! -f "$KEYSTORE" ]; then
  keytool -genkeypair \
    -keystore "$KEYSTORE" \
    -alias "$KEY_ALIAS" \
    -keyalg RSA -keysize 2048 -validity 36500 \
    -storepass "$KEY_PASS" -keypass "$KEY_PASS" \
    -dname "CN=Canvas Sheet, O=Local, C=CN" >/dev/null 2>&1
fi

mkdir -p "$(dirname "$OUT_APK")"
"$SDK_BT/apksigner" sign \
  --ks "$KEYSTORE" \
  --ks-pass "pass:$KEY_PASS" \
  --key-pass "pass:$KEY_PASS" \
  --ks-key-alias "$KEY_ALIAS" \
  --v1-signing-enabled true \
  --v2-signing-enabled true \
  --v3-signing-enabled true \
  --out "$OUT_APK" \
  "$BUILD/aligned.apk"

"$SDK_BT/apksigner" verify "$OUT_APK"
rm -f "$OUT_APK.idsig"
echo "==> 完成：$OUT_APK（$(du -h "$OUT_APK" | cut -f1)）"
