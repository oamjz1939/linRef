#!/usr/bin/env bash
cd "$(dirname "$0")" || exit 1

export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

npm run dist:mac
exit_code=$?
echo ""
if [ "$exit_code" -eq 0 ]; then
  echo "打包完成，产物位于 release/ 目录。"
else
  echo "打包失败，退出码: $exit_code"
fi
exit "$exit_code"
