"""PDF 의 표를 JSON 으로 낸다 — tools/scraper/pdfSource.ts 가 uvx 로 부른다(docs/14 §3).

  uvx --with pdfplumber==0.11.7 python -I scripts/pdf_tables.py a.pdf b.pdf

출력: 파일마다 [표][행][칸]. 병합되어 가려진 칸은 null, 빈 칸은 "" 이다.
"""
import json
import sys

import pdfplumber

files = []
for path in sys.argv[1:]:
    with pdfplumber.open(path) as pdf:
        files.append([table for page in pdf.pages for table in page.extract_tables()])
json.dump(files, sys.stdout, ensure_ascii=False)
