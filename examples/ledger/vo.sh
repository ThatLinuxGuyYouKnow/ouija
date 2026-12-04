#!/usr/bin/env bash
# Generate Deepgram TTS voiceover for sync-demo.mp4 and mux it in.
# Usage: DG_KEY='<deepgram-api-key>' ./vo.sh
# Output: examples/ledger/sync-demo-vo.mp4 (video untouched, AAC narration added)
set -euo pipefail
cd "$(dirname "$0")"

: "${DG_KEY:?Set DG_KEY to your Deepgram API key}"
MODEL="${DG_MODEL:-aura-2-thalia-en}"
VIDEO="sync-demo.mp4"
SEGMENTS="vo-segments.txt"
WORK="vo-work"
OUT="sync-demo-vo.mp4"

mkdir -p "$WORK"
rm -f "$WORK"/seg-*.mp3 "$WORK"/delayed-*.m4a

i=0
> "$WORK/inputs.txt"
while IFS= read -r line; do
  case "$line" in ''|\#*) continue;; esac
  start="${line%%|*}"
  text="${line#*|}"
  i=$((i+1))
  seg=$(printf "$WORK/seg-%02d.mp3" "$i")
  echo "[$i @ ${start}s] $text"
  code=$(curl -s --max-time 90 -X POST \
    "https://api.deepgram.com/v1/speak?model=${MODEL}" \
    -H "Authorization: Token ${DG_KEY}" \
    -H "Content-Type: application/json" \
    -d "$(python3 -c 'import json,sys; print(json.dumps({"text": sys.argv[1]}))' "$text")" \
    -o "$seg" -w "%{http_code}")
  if [ "$code" != "200" ]; then
    echo "TTS failed (http $code): $(head -c 300 "$seg")"
    exit 1
  fi
  # Re-encode each segment and push it to its timestamp
  start_ms=$(python3 -c "print(int(float('$start')*1000))")
  ffmpeg -nostdin -y -v error -i "$seg" -c:a aac "$WORK/delayed-$(printf '%02d' "$i").m4a"
  echo "file 'delayed-$(printf '%02d' "$i").m4a'" >> "$WORK/inputs.txt"
  echo "DELAY_$i=$start_ms" >> "$WORK/delays.env"
done < "$SEGMENTS"

# Build adelay + amix filter across all segments
n=$i
filter=""
inputs=""
for j in $(seq 1 "$n"); do
  ms=$(grep "^DELAY_$j=" "$WORK/delays.env" | cut -d= -f2)
  idx=$((j-1))
  inputs="$inputs -i $WORK/delayed-$(printf '%02d' "$j").m4a"
  filter="${filter}[$idx:a]adelay=${ms}|${ms}[a$j];"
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
