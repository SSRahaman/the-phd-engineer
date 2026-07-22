#!/usr/bin/env bash
# read_book.sh — pull text from the two reference books by PRINTED page number.
#
# The whole point of this script is to hide the printed->PDF page offset so a
# caller never has to remember it or get it wrong. You give it the page number
# printed on the paper (the number the book's own table of contents and
# cross-references use); it does the conversion and extracts the text.
#
#   Clean Code:           PDF page = printed page + 31
#   Pragmatic Programmer: PDF page = printed page + 25
#
# Usage:
#   read_book.sh clean 31 49          # Clean Code, printed pages 31-49 (Ch 3 Functions)
#   read_book.sh cc 31                # single printed page 31
#   read_book.sh pragmatic 184 195    # Pragmatic Programmer, printed pages 184-195
#   read_book.sh pp --grep "orthogon" # search the whole book; report matching printed pages
#   read_book.sh clean --pdf 32 40    # bypass conversion, give raw PDF page numbers
#
# Book aliases: clean|cc|cleancode  and  pragmatic|pp|pragprog
#
# Requires pdftotext (poppler). If it is missing, use the Read tool on the PDF
# instead with the `pages` argument set to PDF page numbers (printed + offset).

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BOOKS="$HERE/books"

if ! command -v pdftotext >/dev/null 2>&1; then
  echo "ERROR: pdftotext not found. Fallback: use the Read tool on the PDF with pages=<printed+offset>." >&2
  echo "  Clean Code offset +31   ($BOOKS/clean-code.pdf)" >&2
  echo "  Pragmatic offset +25    ($BOOKS/pragmatic-programmer.pdf)" >&2
  exit 127
fi

book_key="${1:-}"; shift || true
case "$book_key" in
  clean|cc|cleancode|clean-code)        PDF="$BOOKS/clean-code.pdf";          OFFSET=31; STRIP="" ;;
  pragmatic|pp|pragprog|pragmatic-*)    PDF="$BOOKS/pragmatic-programmer.pdf"; OFFSET=25; STRIP="Prepared exclusively" ;;
  *) echo "Usage: read_book.sh <clean|pragmatic> <printed_start> [printed_end]   (or --grep PATTERN | --pdf S [E])" >&2; exit 2 ;;
esac

strip() { if [ -n "$STRIP" ]; then grep -v "$STRIP"; else cat; fi; }

mode="${1:-}"
if [ "$mode" = "--grep" ]; then
  pat="${2:?need a pattern}"
  # Walk the book one page at a time so we can report the PDF and printed page of every hit.
  total="$(pdfinfo "$PDF" 2>/dev/null | awk '/^Pages:/{print $2}')"
  hits=0
  for ((p=1; p<=total; p++)); do
    if pdftotext -f "$p" -l "$p" "$PDF" - 2>/dev/null | strip | grep -iqE "$pat"; then
      printed=$((p-OFFSET))
      if [ "$printed" -le 0 ]; then
        printf 'front matter    (PDF p.%s)\n' "$p"
      else
        printf 'printed p.%-4s (PDF p.%s)\n' "$printed" "$p"
      fi
      hits=$((hits+1))
    fi
  done
  [ "$hits" -eq 0 ] && echo "no matches for /$pat/ in $(basename "$PDF")" >&2
  exit 0
fi

if [ "$mode" = "--pdf" ]; then
  s="${2:?need start}"; e="${3:-$s}"
else
  ps="${1:?need a printed start page}"; pe="${2:-$ps}"
  s=$((ps+OFFSET)); e=$((pe+OFFSET))
fi

echo "=== $(basename "$PDF")  |  PDF pages ${s}-${e} ==="
pdftotext -f "$s" -l "$e" "$PDF" - 2>/dev/null | strip
