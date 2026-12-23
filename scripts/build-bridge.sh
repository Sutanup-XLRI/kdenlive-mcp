#!/usr/bin/env bash
# Build the two plugins for Linux and Windows from a Linux machine.
#   QT_DIR   a Qt 6.9 tree holding gcc_64/ and mingw_64/ (aqtinstall layout)
#   OUT      build directory
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
: "${QT_DIR:?set QT_DIR to a directory that contains gcc_64 and mingw_64}"
OUT="${OUT:-$here/build}"
mkdir -p "$OUT/lin" "$OUT/win" "$here/server/plugins/linux/generic" "$here/server/plugins/win32/generic"
lin() {
  cmake -G Ninja -S "$here/bridge" -B "$OUT/lin" -DCMAKE_PREFIX_PATH="$QT_DIR/gcc_64" >"$OUT/lin.log" 2>&1 && ninja -C "$OUT/lin" >>"$OUT/lin.log" 2>&1
}
win() {
  cmake -G Ninja -S "$here/bridge" -B "$OUT/win" -DCMAKE_TOOLCHAIN_FILE="$here/bridge/mingw-ucrt.cmake" \
    -DCMAKE_PREFIX_PATH="$QT_DIR/mingw_64" -DQT_HOST_PATH="$QT_DIR/gcc_64" >"$OUT/win.log" 2>&1 && ninja -C "$OUT/win" >>"$OUT/win.log" 2>&1
}
lin & l=$!; win & w=$!
ok=0; wait $l || { ok=1; grep -E "error|Error|FAILED" "$OUT/lin.log" | head -20; tail -5 "$OUT/lin.log"; }
wait $w || { ok=1; grep -E "error|Error|FAILED" "$OUT/win.log" | head -20; tail -5 "$OUT/win.log"; }
[ $ok = 0 ] || exit 1
# A file without the plugin entry point still links; catch that here, not in Kdenlive.
for p in claudebridge claudepanel; do
  for f in "$OUT/lin/$p.so" "$OUT/win/$p.dll"; do
    grep -q qt_plugin_instance "$f" && grep -q "$p" "$f" || { echo "no Qt plugin entry point in $f"; exit 1; }
  done
  cp "$OUT/lin/$p.so" "$here/server/plugins/linux/generic/"
  cp "$OUT/win/$p.dll" "$here/server/plugins/win32/generic/"
done
grep -h "warning:" "$OUT/lin.log" "$OUT/win.log" | sort -u | head || true
echo "plugins built"
