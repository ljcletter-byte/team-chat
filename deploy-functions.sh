#!/usr/bin/env bash
# 가족메신저 서버 기능 올리기 (Firebase 콘솔의 Cloud Shell에서 실행)
# 처음:  git clone https://github.com/ljcletter-byte/team-chat.git && cd team-chat && bash deploy-functions.sh
# 다음부터: cd ~/team-chat && git pull && bash deploy-functions.sh
set -e
PROJECT=my-team-chat-2712e
cd "$(dirname "$0")"
if command -v firebase >/dev/null 2>&1; then FB=firebase; else FB="npx --yes firebase-tools@latest"; fi
echo "== 1/3 준비물 설치 (1~2분) =="
(cd functions && npm install --no-audit --no-fund --silent)
echo "== 2/3 구글 계정 확인 =="
if ! $FB projects:list >/dev/null 2>&1; then
  echo "로그인이 필요합니다. 아래 안내에 따라 로그인해 주세요."
  $FB login --no-localhost
fi
echo "== 3/3 서버 기능 올리기 (처음엔 5~10분) =="
$FB deploy --only functions --project "$PROJECT" --force
echo ""
echo "완료되었습니다. 이 창을 닫으셔도 됩니다."
