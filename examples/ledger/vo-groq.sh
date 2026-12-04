#!/usr/bin/env bash
# Generate Groq TTS voiceover for sync-demo.mp4 and mux it in.
# Prerequisite: org admin must accept the Orpheus model terms once at
#   https://console.groq.com/playground?model=canopylabs%2Forpheus-v1-english
# Usage: GROQ_KEY='gsk_...' ./vo-groq.sh   (optional: GROQ_VOICE=tara|leah|leo|...)
# Output: examples/ledger/sync-demo-vo.mp4 (video untouched, narration added)
set -euo pipefail
cd "$(dirname "$0")"

: "${GROQ_KEY:?Set GROQ_KEY to your Groq API key}"
MODEL="${GROQ_MODEL:-canopylabs/orpheus-v1-english}"
VOICE="${GROQ_VOICE:-autumn}"
VIDEO="sync-demo.mp4"
SEGMENTS="vo-segments.txt"
WORK="vo-work-groq"
OUT="sync-demo-vo.mp4"

mkdir -p "$WORK"
rm -f "$WORK"/seg-*.wav "$WORK"/delayed-*.m4a "$WORK/delays.env"

i=0
while IFS= read -r line; do
  case "$line" in ''|\#*) continue;; esac
  start="${line%%|*}"
  text="${line#*|}"
  i=$((i+1))
  seg=$(printf "$WORK/seg-%02d.wav" "$i")
  echo "[$i @ ${start}s] $text"
  code=$(curl -s --max-time 90 -X POST \
    "https://api.groq.com/openai/v1/audio/speech" \
    -H "Authorization: Bearer ${GROQ_KEY}" \
    -H "Content-Type: application/json" \
    -d "$(python3 -c 'import json,sys; print(json.dumps({"model": sys.argv[1], "voice": sys.argv[2], "input": sys.argv[3], "response_format": "wav"}))' "$MODEL" "$VOICE" "$text")" \
    -o "$seg" -w "%{http_code}")
  if [ "$code" != "200" ]; then
    echo "TTS failed (http $code): $(head -c 300 "$seg")"
    exit 1
  fi
  start_ms=$(python3 -c "print(int(float('$start')*1000))")
  ffmpeg -nostdin -y -v error -i "$seg" -c:a aac "$WORK/delayed-$(printf '%02d' "$i").m4a"
  echo "DELAY_$i=$start_ms" >> "$WORK/delays.env"
done < "$SEGMENTS"

n=$i
filter=""
inputs=""
for j in $(seq 1 "$n"); do
  ms=$(grep "^DELAY_$j=" "$WORK/delays.env" | cut -d= -f2)
  inputs="$inputs -i $WORK/delayed-$(printf '%02d' "$j").m4a"
  filter="${filter}[$((j-1)):a]adelay=${ms}|${ms}[a$j];"
done
for j in $(seq 1 "$n"); do filter="${filter}[a$j]"; done
# shellcheck disable=SC2086
ffmpeg -y -v error $inputs -filter_complex "${filter}amix=inputs=${n}:normalize=0,volume=1.2,apad[aout]" \
  -map "[aout]" -c:a aac -t "$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$VIDEO")" \
  "$WORK/vo-full.m4a"

ffmpeg -y -v error -i "$VIDEO" -i "$WORK/vo-full.m4a" \
  -map 0:v -map 1:a -c:v copy -c:a aac -movflags +faststart -shortest "$OUT"
echo "Wrote $OUT"
ffprobe -v error -show_entries stream=codec_name,duration -of default=noprint_wrappers=1 "$OUT"
