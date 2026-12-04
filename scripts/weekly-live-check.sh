#!/bin/zsh
# Runs the live checks and shows a macOS notification when they fail. The weekly launchd job calls this; it can also be run by hand.
cd "$(dirname "$0")/.." || exit 1
LOG="$HOME/Library/Logs/langqueue-live-check.log"
{
  echo "=== $(date) ==="
  npm run build && npm run e2e:live
} > "$LOG" 2>&1
STATUS=$?
if [ $STATUS -ne 0 ]; then
  if grep -q "SIGNED_OUT" "$LOG"; then
    MESSAGE="A test account session expired. Run npm run live:login in the LangQueue folder."
  else
    MESSAGE="A live check failed. See ~/Library/Logs/langqueue-live-check.log"
  fi
  osascript -e "display notification \"$MESSAGE\" with title \"LangQueue live check\" sound name \"Basso\""
fi
exit $STATUS
