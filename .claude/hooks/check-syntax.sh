#!/bin/bash
# PostToolUse: after Claude edits index.html, syntax-check every inline <script> block.
# Exit 2 sends the error back to Claude so it fixes it before committing.
f=$(jq -r '.tool_input.file_path // .tool_response.filePath // empty')
case "$f" in */Finance/index.html) ;; *) exit 0 ;; esac
tmp=$(mktemp -t finance-js).js
python3 -c "
import re,sys
s=open(sys.argv[1]).read()
open(sys.argv[2],'w').write('\n'.join(re.findall(r'<script>(.*?)</script>',s,re.S)))" "$f" "$tmp" || exit 0
if ! out=$(node --check "$tmp" 2>&1); then
  echo "JS syntax error in index.html — fix before committing:" >&2
  echo "$out" | head -15 >&2
  rm -f "$tmp"; exit 2
fi
rm -f "$tmp"; exit 0
