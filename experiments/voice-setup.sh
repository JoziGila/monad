#!/usr/bin/env bash
# Get voice running on this computer: the models (about 1 GB, into ~/.monad/voice) and a copy of
# pi-claude-bridge that keeps Claude awake between turns (into .monad/, which git ignores).
# Every file comes over HTTPS from a fixed release and must match its SHA-256. Safe to run again.
#
#   npm install && experiments/voice-setup.sh
set -euo pipefail
cd "$(dirname "$0")/.."
V="$HOME/.monad/voice"
mkdir -p "$V"

sum() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }
# get <url> <sha256> <file>
get() {
  if [[ -f "$3" && "$(sum "$3")" == "$2" ]]; then return; fi
  echo "getting $(basename "$3")"
  curl -fL --proto '=https' --progress-bar -o "$3.part" "$1"
  if [[ "$(sum "$3.part")" != "$2" ]]; then rm -f "$3.part"; echo "checksum mismatch: $1" >&2; exit 1; fi
  mv "$3.part" "$3"
}
# unpack <url> <sha256> <folder>: a release archive with one folder in it
unpack() {
  if [[ -f "$V/$3/.from" && "$(cat "$V/$3/.from")" == "$2" ]]; then return; fi
  local tmp; tmp="$(mktemp -d "$V/.unpack.XXXXXX")"
  get "$1" "$2" "$tmp/a.tar.bz2"
  mkdir "$tmp/x" && tar -xjf "$tmp/a.tar.bz2" -C "$tmp/x" --strip-components 1
  echo "$2" > "$tmp/x/.from"
  rm -rf "${V:?}/$3" && mv "$tmp/x" "$V/$3" && rm -rf "$tmp"
}

R=https://github.com/k2-fsa/sherpa-onnx/releases/download
unpack "$R/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8.tar.bz2" 6fc4426b54aa549a0019b8a75b8dea59164e71790a37ac56a045ad57f915f714 words
unpack "$R/tts-models/kokoro-int8-multi-lang-v1_0.tar.bz2" 72c347230107ef8a31098ec4d468a605244beef5f1ed00db97efa13518800653 mouth
get https://raw.githubusercontent.com/snakers4/silero-vad/v6.2/src/silero_vad/data/silero_vad.onnx 1a153a22f4509e292a94e67d6f9b85e8deb25b4988682b7e174c65279d8788e3 "$V/speech.onnx"
get https://huggingface.co/pipecat-ai/backchannel-detector/resolve/4896f4774cdf1a9c5b581b0cd4a0c4000e8bb854/backchannel-fp32.onnx 3e5d47740e5f75211cc78c5df701be9afe7b76c4115144212a18598766909240 "$V/nod.onnx"

B=.monad/pi-claude-bridge
if [[ -d node_modules/pi-claude-bridge ]]; then
  mkdir -p .monad && rm -rf "$B" && cp -R node_modules/pi-claude-bridge "$B"
  patch -s -p1 -d "$B" < patches/pi-claude-bridge.patch
fi

cat <<DONE

Ready. Start it with:
  node src/monad.js --extension $B
then open http://localhost:4747 and press the mic.
DONE
