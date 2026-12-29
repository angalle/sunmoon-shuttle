#!/usr/bin/env bash
# 학교가 올린 연간 학사력(HWP)을 1회 내려받아 data/raw/calendar/ 를 갱신한다(docs/10 §4 · npm run term:check).
# 일정 내용(txt)이 그대로면 아무 파일도 바꾸지 않는다.
#
# 이 주소만 받는다. `/Page…` 는 학교 robots.txt 가 막은 경로라 여기에 추가하지 않는다(docs/01 §8).
set -euo pipefail

dir="data/raw/calendar"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

curl -fsS --retry 3 --retry-delay 20 --retry-all-errors --max-time 60 --max-filesize 5000000 \
  -o "$work/학사력.hwp" --get 'https://lily.sunmoon.ac.kr/Download.aspx' --data-urlencode 'file=/haksa/학사력.hwp'

# 오류 페이지(HTML)가 200 으로 올 수 있다 — HWP 5 는 OLE 문서라 첫 4바이트가 정해져 있다.
if [ "$(head -c 4 "$work/학사력.hwp" | od -An -tx1 | tr -d ' \n')" != "d0cf11e0" ]; then
  echo "받은 파일이 HWP 가 아닙니다 — 학교가 주소나 형식을 바꿨는지 확인하세요." >&2
  exit 1
fi

mkdir "$work/txt"
bash scripts/calendar_hwp_to_txt.sh "$work/학사력.hwp" "$work/txt"

changed=0
for file in "$work"/txt/*.txt; do
  if ! cmp -s "$file" "$dir/$(basename "$file")"; then
    cp "$file" "$dir/"
    echo "바뀜: $(basename "$file")"
    changed=1
  fi
done
if [ "$changed" = 1 ]; then cp "$work/학사력.hwp" "$dir/학사력.hwp"; else echo "일정 변경 없음"; fi
