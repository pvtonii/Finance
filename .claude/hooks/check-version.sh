#!/bin/bash
# PreToolUse (Bash): block "git commit" when index.html changed but the version
# was not bumped in both places (header "vXXX.YY</span>" and Settings "Version XXX.YY ·").
cmd=$(jq -r '.tool_input.command // empty')
case "$cmd" in *"git commit"*) ;; *) exit 0 ;; esac
dir="${CLAUDE_PROJECT_DIR:-/Users/pvsmacbookpro/ClaudeCodePV/Finance}"
diff=$(git -C "$dir" diff HEAD -- index.html 2>/dev/null)
[ -z "$diff" ] && exit 0   # index.html not part of this commit
hdr=$(echo "$diff" | grep -cE '^\+.*v[0-9]+\.[0-9]+</span>')
set=$(echo "$diff" | grep -cE '^\+.*Version [0-9]+\.[0-9]+ ·')
if [ "$hdr" -eq 0 ] || [ "$set" -eq 0 ]; then
  echo "Blocked: index.html changed but the version was not bumped in both places (header vXXX.YY and Settings 'Version XXX.YY · date'). Bump it, then commit again." >&2
  exit 2
fi
exit 0
