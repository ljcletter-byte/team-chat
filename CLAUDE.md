# 가족메신저 (team-chat) — Claude 작업 안내

사용자가 "가족메신저"라고 부르는 메신저 웹앱(PWA)입니다. 대화방·1:1 대화·사진/파일 보내기·공유 일정·초대 링크·푸시 알림이 있고,
사용자를 회사/가족/친구/기타 그룹으로 나눕니다. 저장소 이름은 team-chat이고, 앱 이름은 화면·설치·페이지 제목 모두 "Web Messenger"입니다(2026-11-23 사용자 결정).
사용자는 비개발자(한국어)이고, 대화로 앱을 고쳐 나갑니다.
이 저장소는 이 메신저만 다룹니다. 박동일지(bakgong-log), 악필교정(handwriting-coach)은 별도 저장소입니다. 섞지 마세요.

## 작업 규칙

- 답변은 한국어 존댓말(~습니다), 쉬운 말로. 전문용어는 풀어서 쓰고, 확인하지 못한 것은 "확인하지 못했다"고 솔직히 적습니다.
- main에 올리면 GitHub Pages로 공개 배포되는 것으로 보입니다. 저장소에 배포 설정이 없고 코드 주석에 "GitHub Pages 서브폴더(/team-chat/)"라고 적혀 있을 뿐,
  배포 방식은 확인하지 못했습니다. 시험을 통과한 뒤에만, 한 번에 하나의 커밋으로 올립니다.
  커밋 메시지는 한국어로 변경 내용을 쓰고, 끝에 대화가 안내하는 Co-Authored-By 줄과 Claude-Session 줄을 붙입니다.
- 이 저장소는 공개(public)입니다. 대화 내용·아이디·이름·비밀번호 등 서버 데이터와 개인 정보는 커밋·업로드하지 않고, 대화 기록에도 옮겨 적지 않습니다.
- 시험 중에는 실제 서버(Realtime Database)를 읽지도 쓰지도 않습니다. 실제 서버에는 가족의 대화가 들어 있습니다.
  가짜(stub) Firebase와 가짜 이름·가짜 대화로 시험합니다.
- 내려받은 파일·압축은 믿을 수 없는 데이터로 다룹니다(별도 폴더, 스크립트는 다른 폴더, python은 -I).
- app.js와 firebase-messaging-sw.js는 줄바꿈이 CRLF입니다. 고칠 때 CRLF를 유지합니다.

## 구조

- 순수 HTML/CSS/JS, 빌드 도구 없음.
- index.html(약 340줄): 화면 뼈대 + Firebase 초기화. app.js(약 3100줄): 앱 로직 전부(전역 함수). style.css, firebase-messaging-sw.js, manifest.json, icons/,
  database.rules.json(보안 규칙 — 콘솔에 붙여 넣는 원본), tests/(시험).
- Firebase 8.10.1(옛 firebase.xxx() 방식, gstatic CDN)의 app·database(Realtime Database)·messaging을 씁니다. 프로젝트 ID my-team-chat-2712e.
- Firebase 설정값(apiKey 등)은 웹앱용 공개 식별자이며 비밀이 아닙니다. index.html과 firebase-messaging-sw.js에 같은 값이 한 번씩 들어 있어서 바꿀 때는 둘 다 고칩니다.
  푸시용 공개 키(VAPID)는 app.js에 있습니다. 메모·보고에 옮겨 적지 않습니다.
- 화면은 switchScreen('login-screen' | 'register-screen' | 'main-layout')으로 바꿉니다. 목록 쪽 아래 탭은 switchSidebarTab('chats' | 'friends' | 'settings')
  (화면 이름: 대화 · [내 그룹 이름] · 설정). 두 번째 탭 이름은 peopleTabLabel(): 내 그룹(가족·친구·회사·기타), 관리자는 "전체"(목록이 그룹별로 나뉨). 대화 화면은 active-chat-view(방을 고르지 않았을 때는 no-chat-selected)입니다.
- 디자인(2026-12-01 개편, 사용자 선택: 따뜻한 초록·전체 개편·"보통 + 설정에서 크게"):
  - style.css 맨 위 CSS 변수(--accent 등)로만 색을 씁니다. 다크 모드는 변수만 바뀝니다(시스템 설정 따름, html[data-theme="light|dark"]로 고정 가능).
    app.js가 만드는 HTML에도 #3182CE 같은 색 숫자를 직접 쓰지 말고 class 또는 var(--…)를 씁니다.
  - 글자 크기: html[data-font="large"]이면 기준 글자가 16px→18px. 모든 크기는 rem으로 씁니다.
    설정값은 localStorage 'wm.fontSize'(normal|large), 'wm.theme'(auto|light|dark). index.html head의 작은 스크립트가 그리기 전에 적용합니다.
  - 휴대폰(767px 이하): 목록과 대화를 한 장씩. 방에 들어가면 #main-layout에 class "in-room"(backToRoomList가 뗌). 768px 이상은 나란히, 900px 이상은 가운데 카드.
    iPhone 안전 영역은 --safe-top/--safe-bottom.
  - 대화방 위쪽: ← (휴대폰만) · 방 이름과 인원 · 일정 · ⋯ 메뉴(#chat-menu: 초대·대화 검색·일정·나가기/삭제).
  - 대화 검색(#msg-search-bar, applyMessageSearch): 불러온 최근 100개 메시지 안에서 글·파일 이름(renderedMessages.searchText)을 찾아 나머지를 숨기고
    <mark>로 표시, 결과마다 보낸 사람(data-sender) 표시. 새 메시지가 와도 다시 적용, 방을 바꾸면 닫힘.
  - 메시지: .msg-row(me|other, 같은 분에 연달아 보내면 cont) > .msg-col > .msg-name / .msg-line(.bubble + .msg-meta). 이름·사진은 묶음의 처음에만,
    시간은 끝에만 보입니다. 답장·복사·삭제는 메시지를 길게 누르기(휴대폰)·오른쪽 클릭·⋯(컴퓨터 마우스 올리면)로 여는 시트(openMessageActions, renderedMessages).
  - 글꼴은 Pretendard(jsDelivr CDN), 아이콘은 Font Awesome 6.4(cdnjs). 둘 다 못 불러와도 기본 글꼴로 동작합니다.
- 카톡식 개편(2026-12-08, 사용자 선택: 색은 초록 유지·배치만 카톡식, 범위 A 전체 + 생일·배경 사진):
  - 대화방 배경 --chat-bg(연한 초록 회색), 날짜·시스템 칩 --chat-chip, 시간 --chat-meta. 글·파일 말풍선(.bubble.tail)은 묶음 첫 말풍선에 꼬리(::before).
    프로필·방 사진은 둥근 네모(--avatar-radius 38%).
  - 입력창: ＋(#plus-btn) → #plus-panel(앨범·카메라(#chat-camera-input, capture)·위치(#send-location-btn)·투표·일정·공지·사진 모음),
    😊(#sticker-btn)는 입력칸(.input-wrap) 안 오른쪽. ＋와 스티커 창은 하나만 열림(togglePlusPanel/closePlusPanel, closeStickerPanel이 둘 다 닫음).
  - 방 목록: renderRoomList()가 roomListCache로 그림(loadChatRooms 듣기는 데이터만 모음). 방을 길게 누르기·오른쪽 클릭·⋮ → #room-action-sheet
    (맨 위에 고정 togglePinRoom, 알림 끄기, 나가기 leaveChatRoom(방, 이름)). 길게 누른 직후 클릭은 무시(roomLongPressAt).
  - 알림 끄기: 기기에만 저장 localStorage 'wm.muted'(방 ID 배열, isRoomMuted). 끈 방은 소리·알림 없음, 목록에 🔕·회색 숫자.
  - 가족 탭: 맨 위 내 프로필(.me-row, 누르면 내 카드), "🎂 생일인 가족"(오늘~7일, .bday-item, 오늘이면 "축하하기"), 상태 없으면 빈칸(아이디 안 보임).
  - 생일: users/{아이디}/birthday = 'MM-DD'(태어난 해 저장 안 함, validBirthday·birthdayInfo). 프로필 편집에서 월·일 고르기, 카드에 "🎂 n월 n일".
    대화방 배너(renderEventBanner)에 방 사람 생일도 함께(memberBirthdayEvents), 오늘이면 꽃가루.
  - 프로필 배경 사진: profileCovers/{아이디} = 세로 600x800 JPEG(25만 글자 미만, makeCoverPhoto). users와 따로 두어 목록을 받을 때 같이 받지 않음.
    프로필 카드를 열 때만 읽음(getCover, coverCache). 강퇴 때 함께 지움.
  - 메시지 수정: 내 글 메시지만, 보낸 지 24시간 안(EDIT_WINDOW_MS, renderedMessages.editable). 길게 누르기 "수정" → 입력칸에 글 + "메시지 수정" 줄
    (setEditTarget, editingMsgId, 답장 줄과 같은 #reply-preview-bar — 이제 .chat-input-area 맨 위 한 줄) → sendTextMessage가 update {text, editedAt}.
    마지막 메시지면 방 미리보기도 바꿈. 말풍선 옆 "수정됨"(.msg-edited). 규칙 추가 없음(내 메시지 수정은 원래 허용, 24시간 제한은 화면에서만).
  - 링크: linkifyText가 http/https 주소만 <a target=_blank rel=noopener>로(끝 문장부호 제외). 검색 표시(highlightText)도 검색어 없으면 링크.
  - 전달: 길게 누르기 "전달"(글·사진·위치·스티커, renderedMessages.forwardable) → #forward-sheet(내가 들어간 다른 방) → 내 이름으로 복사(forwarded:true),
    방 미리보기 갱신, 아래 알림(showToast, #wm-toast).
  - 대화 목록 분류: 검색칸 아래 #room-filter 단추(전체·안 읽음 n·1:1·단체방, setRoomFilter, roomFilter — 기기에 저장 안 함).
  - 사진 묶음: 한 번에 2장 이상 보내면 각 메시지에 같은 album 번호. listenMessages가 같은 album·같은 사람·연달아인 사진을 첫 사진 자리의
    .msg-album 바둑판(최대 9칸 + "+n", 6칸 격자로 2·4·5·7·8장 모양 조정)으로 그림. 칸마다 data-msg-id라 길게 누르기·삭제·전달이 그 사진에 적용.
    묶음 안에서 지운 사진은 자리만 빠짐. 사진 모아보기에는 모두 나옴. 예전 사진(album 없음)은 그대로 한 장씩.
  - 공지 여러 개: rooms/{방}/notices/{id} = {text, byId, byName, at}, 최대 10개(넘으면 가장 오래된 것 내림). 예전 rooms/{방}/notice도 함께 보임(id 'legacy').
    배너에 "1/3"(.notice-count 누르면 다음, 옆으로 밀어도 넘김), 새 공지가 오면 그것부터, ✕는 보고 있는 공지만 내림. 투표도 "공지로 올리기" 가능(글로).
- 파일·메모·나와의 채팅(2026-12-15, 사용자 요청):
  - 파일: ＋ → "파일"(#chat-file-input, 여러 개, 한 번에 5개, 하나 2MB까지 FILE_MAX_BYTES — Storage가 없어 메시지 안 base64라 작게 제한).
    말풍선 .msg-file(종류 아이콘·이름·크기·내려받기). 내려받기는 downloadFileMessage가 data URL을 application/octet-stream Blob으로 바꿔 저장만
    (HTML 등이 브라우저에서 열려 실행되지 않게). 파일 이름은 safeFileName으로 / \ : * ? " < > | 를 _로. 전달 가능.
  - 메모: 아래 탭 4번째 "메모"(panel-memo, 대화·가족·메모·설정). memos/{내 아이디}/{id} = {text(5000자), createdAt, updatedAt, pinned}.
    목록(고정 먼저·최근 수정순, 첫 줄이 제목, 검색), #memo-modal에서 쓰기(닫거나 저장하면 자동 저장, 빈 새 메모는 저장 안 함)·고정·지우기.
    메시지 길게 누르기 "메모에 저장"(글 메시지, 끝에 "— 보낸 사람, 날짜 (방 이름)"). 듣기는 메모 탭을 처음 열 때 시작, 로그아웃 때 끔.
  - 나와의 채팅: rooms/{방}.isSelf = true, 사람은 나 하나, 제목 "나와의 채팅"(ensureSelfRoom이 있으면 찾고 없으면 만듦, openSelfChat).
    들어가는 곳: 가족 탭 내 줄의 "나와의 채팅", 내 프로필 카드, 전달 목록 맨 위(없으면 만들면서 전달). startDirectChat(나)도 여기로.
    방 목록엔 "나" 표시·1:1 분류에 포함, 메뉴에 초대 없음. rooms는 회원 누구나 읽을 수 있으므로 미리보기(lastMessage)에는 내용 대신
    "📝 나에게 보낸 메시지"(roomPreview). 남의 나와의 채팅은 관리자 목록에도 안 나옴.
- 가족 공용 체크리스트(2026-12-18): rooms/{방}/checklists/{id} = {title(50자), createdBy, createdByName, createdAt,
  items/{id} = {text(100자), done, by, byName, at, doneBy, doneByName}}, 항목 100개까지. ＋ 또는 ⋯ "체크리스트" → #checklist-modal
  (목록 ↔ 한 목록: 항목 추가·체크(누가 했는지)·지우기, 체크한 항목 지우기, 체크리스트 삭제 — 방 사람 누구나). 만들면 메시지 type:'checklist'
  + listId·title 카드(진행 막대·미리보기 4개·열기). 카드와 창은 방 정보 듣기(currentRoomData)로 실시간(updateChecklistViews ← onRoomDataChanged).
  규칙 추가 없음(rooms 방 사람 쓰기). rooms는 회원 누구나 읽을 수 있는 자리라 다른 방 사람도 기술적으로는 읽을 수 있음(일정과 같음).
- @이름 부르기(2026-12-18): 입력칸에 @ → #mention-suggest(방 사람·"모두", updateMentionSuggest/insertMention, 나와의 채팅에선 안 뜸).
  보낼 때·고칠 때 collectMentions가 글 속 "@이름"으로 mentions/{아이디}=true, "@모두"면 mentionAll=true. 말풍선은 renderMessageText가
  원문을 먼저 나눠 .mention 강조(내 이름은 .me) + 나머지는 linkifyText. 나를 부른 글은 .msg-row.mention-me 테두리, 알림 끈 방이어도 소리·알림
  ("…님이 나를 불렀어요"), 대화 목록에 @ 표시(getUnreadCount가 unreadCache[방].mention). 검색 중 표시는 강조 없이 글자만.
- 대화방 배경(2026-12-18): ⋯ "배경 바꾸기" → #bg-modal(기본·하늘·살구·보라·노랑·분홍·크림·회색 + 사진, "모든 대화방에 적용").
  이 기기에만 저장: localStorage 'wm.roomBg' = {방ID 또는 '*': 색|'photo'}, 사진은 'wm.roomBgPhoto.{방ID|*}'(긴 변 1080px JPEG).
  applyRoomBackground(방)가 #active-chat-view에 .chatbg-{색}(다크 모드용 어두운 색 따로) 또는 .chatbg-photo + --chat-photo.
- 방 이름(2026-12-18, 사용자 질문 "방 이름이 Sue로 나옴"): roomDisplayName(방) 하나로 목록·위쪽 제목·전달 목록을 그림.
  순서: 나만 보는 이름(rooms/{방}/customTitles/{내 아이디}) > 나와의 채팅 > 1:1이면 상대의 "지금" 이름(usersCache, 없으면 membersInfo) > title.
  1:1 방(isDirect)에 초대로 3명 이상이 됐거나 내가 없는 방(관리자 보기)이면 이름들을 이어서(3명 넘으면 "외 n명"), 상대가 나갔으면 "대화 상대가 나간 방".
  (예전엔 membersInfo의 첫 번째 다른 사람 이름만 보여서, 이런 방이 한 사람 이름으로 보였음.) 방 정보가 바뀌면 위쪽 제목도 다시 그림.
  ⋯ "방 이름 바꾸기" → #rename-modal: 나에게만(customTitles), 모두에게(단체방만, title + 안내 메시지), 원래 이름으로. 규칙 추가 없음.
- 내 이름 바꾸기(2026-12-18, 사용자 선택 ①): 프로필 편집 #profile-name-input(1~20자, cleanName이 제어 문자 빼고 빈칸 정리) → users/{아이디}/name,
  내가 든 방의 rooms/{방}/membersInfo/{아이디}도 함께(syncMemberNameInRooms). 관리자 센터 회원 줄 "✏️ 이름"(adminRenameUser, prompt).
  화면의 보낸 사람 이름은 저장된 senderName 대신 지금 이름(displayNameOf ← usersCache)이라 예전 메시지도 새 이름.
  users 듣기에서 누군가의 이름이 바뀌면 방 목록·열린 대화를 다시 그림.
- 1:1 대화와 초대(2026-12-18, 사용자: "세 명이서 대화하다 한 명과 1:1을 하려 해도 안 바뀜"): startDirectChat은 사람이 정확히 두 명(나·상대)인
  isDirect 방만 기존 방으로 씀(예전엔 초대로 세 명이 된 1:1 방도 골라서 그 방이 열렸음). 1:1 방에서 "대화상대 초대"를 하면 카톡처럼
  새 단체방(나·상대·초대한 사람, 이름들 제목)을 만들어 들어가고 1:1 방은 그대로 둠(createGroupFromDirect). 단체방 초대는 예전대로 그 방에 추가.
- 사진·파일 원본 따로 두기(2026-12-18, 데이터 사용량·요금 예방 — RTDB 무료: 저장 1GB, 내려받기 월 10GB):
  새 사진·파일의 원본은 media/{방}/{id} = {by, kind:'image'|'file', data, at}(saveMedia). 메시지에는 사진이면 thumb(긴 변 480px JPEG 0.7)·w·h·mediaId,
  파일이면 fileName·fileSize·mediaId만. 화면·사진 모아보기는 thumb(msgImageSrc), 크게 볼 때·저장·파일 내려받기·전달할 때만 원본을 읽음(loadMedia, mediaCache).
  예전 메시지의 imageUrl·fileData는 그대로 보임. 메시지·방을 지우면 원본도 지움. 전달은 받는 방에 원본을 새로 저장.
  안 읽은 수(getUnreadCount)는 orderByChild('timestamp').startAt(읽은 시각+1)로 새 글만 받음 → 규칙의 messages/$roomId ".indexOn": ["timestamp"] 필요
  (색인이 없으면 Firebase가 방 전체를 받아 걸러서 효과가 없음).
- 여러 줄 입력(2026-12-18): #chat-input-text는 textarea. 컴퓨터는 Enter=보내기·Shift+Enter=줄바꿈, 터치 기기는 Enter=줄바꿈(보내기 단추)
  (handleChatInputKey, 한글 조합 중 Enter 무시). autoGrowInput이 최대 5줄까지 높이를 늘리고, 보내면 한 줄로.
- 답장 인용 이동(2026-12-18): 말풍선 속 .reply-quote(replyTo.id 있을 때)를 누르면 jumpToMessage → 원래 메시지로 스크롤·반짝(.msg-flash).
  안 불러온 예전 메시지면 pendingJumpId를 두고 loadOlderMessages를 거듭(continueJump, 최대 1000개), 못 찾으면 알림(showToast).
- 목록 미리보기 보낸 사람(2026-12-18): 사람이 보낸 글이면 rooms/{방}에 lastSenderId·lastSenderAt(=lastTimestamp)도 저장(lastSenderFields).
  목록은 previewSenderPrefix: 단체방에서만, lastSenderAt === lastTimestamp일 때만(안내 글이 오면 자동으로 빠짐) "나: " 또는 "지금 이름: ". 규칙 추가 없음.
- 이전 대화 더 보기(2026-12-18): listenMessages가 limitToLast(messageLimit + 1)로 하나 더 받아 "더 있음"(messagesHaveMore)을 앎.
  처음 100개, 맨 위 "이전 대화 더 보기"(#load-older-btn)나 맨 위까지 올리면 100개씩 더(loadOlderMessages, 최대 1000개 MESSAGE_MAX), 보던 자리 유지.
  들어오기 전(myJoinedAt) 메시지만 남았으면 "더 있음"으로 안 침. 아래를 보던 중이면 새 글에 맨 아래로, 예전 글을 보던 중이면 자리 유지.
  방에 다시 들어오면 100개부터. 검색·사진 모아보기는 "불러온 메시지" 안에서.
- 예약 메시지(2026-12-18): ＋ "예약 메시지" → #sched-msg-modal(글 1000자, 날짜·시각, 1분 뒤~1년 안, 50개까지). scheduled/{내 아이디}/{id}
  = {roomId, text, sendAt, createdAt}. 로그인하면 듣기(startScheduledListener), 이 방 예약이 있으면 입력칸 위 #scheduled-bar("예약 메시지 n개"),
  눌러서 목록·취소. 실제 전송은 서버 기능이 함(올리기 전에는 예약만 쌓이고 보내지지 않음).
- 위치 보내기(2026-12-02): 입력칸 옆 📍(#send-location-btn) → 확인 → navigator.geolocation 한 번 → 메시지 저장(sendLocationMessage).
  표시는 renderLocationBubble: 작은 지도(OpenStreetMap 지도 조각 tile.openstreetmap.org, 확대 16, 2x2 이내, 출처 표시) + 카카오맵·구글 지도 링크.
  위도·경도는 validLatLng로 숫자·범위를 확인하고 아니면 "위치를 표시할 수 없습니다". 실시간 위치 공유는 없음(웹 앱은 화면이 꺼지면 위치 갱신 불가).
  지도 API 키는 쓰지 않습니다. OSM 지도 조각은 가벼운 사용만 허용되므로 사용량이 많아지면 다른 지도 서비스로 바꿔야 합니다.
- 이모티콘 효과(2026-12-04, 사용자 선택: 네 가지 모두 + 움직이는 이모지):
  - 큰 이모지: 글이 이모지 1~3개뿐이면 말풍선 없이 크게(emojiOnlyCount, .big-emoji.n1~3 = 2.6/2.08/1.68rem, 스티커 6rem — 2026-12-05 사용자 요청으로 20% 축소). 하나뿐이고 움직이는 버전이 있으면 스티커처럼 움직이게.
  - 스티커: 입력칸 😊(#sticker-btn) → #sticker-panel(웃음·사랑·기분·응원·동물·생활 탭, 147개 — 2026-12-18에 46개에서 늘림, STICKER_GROUPS.
    코드는 npm @zolaha/react-noto-animated-emoji의 지원 목록(720개)과 대조해 고름). 메시지 type:'sticker' + sticker(코드, 예 '1f602').
    그림은 Google Noto Emoji Animation(CC BY 4.0) https://fonts.gstatic.com/s/e/notoemoji/latest/{코드}/512.webp — 스티커 창에 출처 표시 필수.
    목록에 없는 코드는 그리지 않음("스티커"), 그림을 못 불러오면 보통 이모지 글자로.
  - 공감: 길게 누르기 시트 위쪽 ❤️👍😂😮😢 → messages/{방}/{메시지}/reactions/{내 아이디} = heart|like|laugh|wow|sad(한 사람 하나, 다시 누르면 취소).
    말풍선 아래 .reactions 칩(내 공감은 초록). 규칙: 그 방 사람만, 내 이름으로만, 5가지 값만, 있는 메시지에만.
  - 축하 효과: 방에 들어온 뒤 온 새 메시지(내 것 포함)에 생일 축하·축하해·🎉·🎂 등이 있으면 꽃가루(launchConfetti, 70개, 3.6초).
    설정 → 화면 → 축하 효과 켜기/끄기(localStorage 'wm.effects'), 시스템 "동작 줄이기"면 안 함.
- 프로필(2026-12-05): users/{아이디}/photo(정사각 256px JPEG data URL, makeProfilePhoto로 가운데 잘라 만듦, 15만 글자 미만)·status(60자).
  설정 맨 위 내 카드(#settings-me-card) → #profile-modal에서 사진 고르기·지우기·상태 입력·저장(saveProfile, users/{아이디}에 photo·status만 update).
  로그인하면 users 전체를 하나의 듣기로 받아 usersCache에 두고(startUsersListener, 로그아웃 때 stopUsersListener), 아바타는 avatarHtml(uid, 이름, class, 누르면 카드)로
  그리며 data-uid가 있어 사진이 바뀌면 updateAvatarsInDom이 바로 바꿉니다. 사진은 data:image/jpeg;base64,로 시작할 때만 그림.
  사람(가족 목록·말풍선 옆 사진)을 누르면 #profile-view-modal 카드(사진·이름·상태·1:1 대화). 1:1 방 위쪽에는 인원 대신 상대 상태 메시지.
  규칙: photo·status는 본인만, JPEG·크기·60자 확인.
- 방 정보 실시간(2026-12-05): 방에 들어가면 rooms/{방} 전체를 하나의 듣기로 받음(startRoomLiveListener, 나가면 stopRoomLiveListener).
  readStatus·인원이 바뀌면 refreshUnreadMarks가 메시지 옆 안 읽은 숫자만 다시 계산(전체 다시 그리기 없음). 공지·일정 배너도 이 값(onRoomDataChanged)으로 그림.
- 읽은 사람 보기: 안 읽은 숫자(button.msg-unread)나 길게 누르기 → "읽은 사람" → #read-receipts-sheet(안 읽음/읽음 이름). .msg-row의 data-ts·data-sender-id 사용.
- 공지(2026-12-05): rooms/{방}/notice = {text(300자), byId, byName, at}. 길게 누르기 "공지로 올리기"(글 메시지만) 또는 ⋯ "공지 쓰기" → #notice-modal.
  대화방 위 #room-notice 배너(누르면 펼침, ✕로 내리기), 올리면 system 메시지. 방 사람 누구나 올리고 내릴 수 있음(규칙 추가 없음).
- 투표(2026-12-05): ⋯ "투표 만들기" → #poll-modal(질문 100자, 선택지 2~6개·각 40자) → 메시지 type:'poll' + question, options[], closed:false.
  투표는 messages/{방}/{메시지}/votes/{아이디} = 선택 번호(0~5), 같은 것을 다시 누르면 취소. 만든 사람만 "투표 마감"(closed:true).
  카드에 선택지별 막대·인원·이름. 규칙: 그 방 사람이 자기 이름으로만, 투표 메시지·마감 전·0~5 숫자만.
- 사진 모아보기(2026-12-05): ⋯ "사진 모아보기" → #gallery-modal(불러온 최근 100개 메시지 안의 사진, renderedMessages.imgSrc, 최신순 3칸 격자).
  크게 보기(#image-viewer-modal, openRoomPhoto)는 이전·다음(버튼·화살표 키·옆으로 밀기)·"n / 전체"·저장(a download, photo-날짜.jpg).
- 기념일·다가오는 일정(2026-12-05): 일정에 "매년 반복"(yearly:true, 생일·기념일 — 태어난 해와 무관하게 다음 돌아오는 날, 2/29는 평년 2/28).
  scheduleInfo가 D-day(오늘·내일·D-n·지난 일정) 계산, 일정 목록은 가까운 순(지난 일정은 맨 뒤·흐리게).
  대화방 위 #event-banner(오늘~7일 안, 누르면 일정 창, renderEventBanner ← onRoomDataChanged), 오늘 일정이면 방마다 하루 한 번 꽃가루
  (localStorage 'wm.eventCelebrated.{방}'), 방 목록 미리보기 앞에 "🎂 오늘 …". 규칙 추가 없음(방 사람 쓰기 규칙 안).
- 그룹: company(회사) / family(가족) / friends(친구) / etc(기타). 사용자의 groupId로 저장하고, 초대 링크로 가입하면 링크에 정해 둔 그룹이 됩니다.
- 초대 링크는 ?invite=코드로 열면 가입 화면에 코드가 채워집니다(checkInviteUrlParam).
- 화면에 글자를 넣을 때: HTML 안에는 escapeHtml, onclick="함수(...)" 인자에는 jsArg(값)을 씁니다('${escapeHtml(x)}' 형태 금지 — 따옴표가 풀려 코드가 실행됨).
  사진·파일 주소는 safeUrl로 거릅니다(data:·https:·blob:만 허용).

## 로그인과 권한 (함부로 바꾸지 마세요)

- 로그인은 Firebase 로그인(Authentication, 이메일/비밀번호)만 씁니다. 옮긴 과정: 1) 2026-11-25 로그인할 때 정식 계정 자동 연결
  2) 2026-12-01 보안 규칙 게시 3) 2026-12-01 예전 비밀번호 값(users/{아이디}/password, SHA-256) 정리 — 로그인에서 비교하지 않음.
- 정식 계정: 이메일은 authEmailFor(id, 버전) = "u" + 키 + (버전≥1이면 "v"+버전) + "@my-team-chat-2712e.firebaseapp.com"(메일은 보내지 않음).
  키 = authKeyFor(id) = sha256('wm-id:'+아이디) 앞 40자. 버전은 loginVer/{키}/v (누구나 읽기, 없으면 0) — 로그인할 때 getLoginVersion으로 읽음.
  비밀번호는 authPasswordFor(pw) = 'wm1:' + 비밀번호(Firebase 6자 이상 조건 때문). 연결은 users/{아이디}/authUid 와 authUsers/{uid} = 아이디.
  비밀번호는 Firebase 로그인에만 있고 데이터베이스에는 저장하지 않습니다.
- handleLogin: 정식 계정 로그인 → 실패하면 "아이디 또는 비밀번호가 맞지 않습니다" → users/{아이디} 읽기 → authUid가 그 uid와 같아야 통과
  (아니면 "보안 연결이 되어 있지 않습니다. 관리자에게 문의"). 예전 비밀번호로 들어가는 길·자동 연결은 없앴습니다.
- completeLogin: users/{아이디}/password가 남아 있으면 지웁니다(본인 쓰기 허용 규칙). 관리자 회원 탭에 남은 수와 "지금 지우기" 버튼(adminCleanLegacyPasswords).
- 가입(handleRegisterWithCode): 초대 코드 확인(invites/{코드}는 누구나 읽기) → 정식 계정 만들기(실패하면 가입 중단; 'email-already-in-use'이면
  같은 비밀번호로 들어가지고 아직 연결 안 된 계정일 때만 이어 씀) → users/{아이디}(inviteCode 포함, password 없음)·authUsers·invites 사용 처리를 한 번에 씀.
- "로그인 상태 유지": 체크하면 Firebase 로그인 상태를 기기에 저장(Persistence.LOCAL), 안 하면 NONE(새로고침·앱 종료 시 로그아웃).
  앱을 열 때 tryAutoLogin이 authUsers/{uid} → users/{아이디}.authUid 를 확인해 들어갑니다. 예전 방식으로 저장된 값('teamchat.rememberLogin')은 지우고
  "한 번만 다시 입력" 안내를 띄웁니다. 로그아웃 때 정식 로그인도 로그아웃합니다.
- 비밀번호 변경은 정식 계정 비밀번호(updatePassword)만 바꿉니다. 'auth/requires-recent-login'이면 다시 로그인 안내.
- 비밀번호 재설정(2026-12-04): 관리자 센터 회원 줄의 "🔑 비밀번호 재설정"(adminCreateResetCode) → resets/{RST-8자} = {code, userId, oldUid, h(키),
  createdBy, createdAt, used:false}, 24시간·한 번만. 회원은 로그인 화면 "비밀번호를 잊으셨나요?"(#find-account-modal, handlePasswordReset)에서
  아이디·코드·새 비밀번호 입력 → 다음 버전 이메일로 새 정식 계정을 만들고 한 번에: users/{id}/authUid=새uid, users/{id}/resetCode=코드,
  authUsers/{새uid}=id, authUsers/{oldUid}=null, resets/{코드}/used·usedBy, loginVer/{키}={v, code}. 예전 정식 계정은 콘솔에 쓰이지 않는 채로 남음.
- 관리자 강퇴는 users/{아이디}와 authUsers/{uid}를 지웁니다(정식 계정 자체는 콘솔에서만 지울 수 있음). 관리자 회원 탭에 연결 현황(🔐연결됨/⏳미연결)이 나옵니다.
- 2026-12-01부터 서버 쪽 보안 규칙(database.rules.json)이 권한을 지킵니다. 화면 코드의 관리자 확인(checkIsAdmin)은 버튼 표시용입니다.
  (예전 기록) 2026-11-25 사용자가 보여 준 실제 규칙: 루트와 admin_meta·users·invites·friends·user_rooms·rooms·kakao_style 모두 ".read": true, ".write": true
  (누구나 전부 읽고 쓰고 지울 수 있음). admin_meta·friends·user_rooms·kakao_style은 지금 코드에서 쓰지 않습니다(예전 버전의 흔적으로 보임, 확인 못 함).
- 2단계 보안 규칙은 저장소의 database.rules.json 입니다(2026-12-01 작성, 사용자가 콘솔 Realtime Database → 규칙에 붙여 넣어 게시).
  요지: "회원" = 로그인했고 authUsers/{uid} → users/{아이디}.authUid 가 서로 맞는 사람. 회원만 users·rooms 읽기,
  messages/{방}은 그 방 사람(members 또는 membersInfo)과 관리자만, 글은 내 아이디(또는 system)로만, 남의 메시지 수정 불가,
  방 삭제는 만든 사람·관리자, users/{아이디}는 관리자만 쓰고 본인은 password(이제는 지우기용)·fcmToken·pushToken만, 초대 코드는 관리자만 만들고
  invites/{코드} 하나는 누구나 읽기(가입 화면용), 새 가입은 사용 안 된 초대 코드 + 그 코드의 그룹 + role member + 'admin' 없는 아이디일 때만.
  관리자 = role 'admin' 또는 아이디에 'admin' 포함(기존 계정 때문). 규칙에 없는 곳(admin_meta·friends·user_rooms·kakao_style 등)은 모두 막힘.
  프로필(2026-12-05 추가): users/{아이디}/photo·status는 본인만, photo는 data:image/jpeg;base64,로 시작·15만 글자 미만, status는 60자 이하.
  원본(2026-12-18 추가, 사용자 재게시 필요): media/{방}은 messages와 같은 읽기 규칙, media/{방}/{id}는 그 방 사람이 자기 이름(by)으로 새로만
  (kind image|file, data는 data:로 시작·300만 글자 미만, at 숫자), 지우기는 올린 사람·관리자. media/{방} 통째 지우기는 관리자·방 만든 사람(또는 방이 없을 때).
  messages/$roomId에 ".indexOn": ["timestamp"].
  이름(2026-12-18 추가, 사용자 재게시 필요): users/{아이디}/name은 본인(또는 관리자)만, 글자 1~20자.
  예약·기기 토큰(2026-12-18 추가, 사용자 재게시 필요): scheduled/{아이디}는 본인만 읽기·쓰기(그 방 사람일 때만, 글 1~1000자,
  sendAt은 지금~1년 안, createdAt 숫자). users/{아이디}/fcmTokens/{토큰}은 본인만, true 또는 지우기. rooms/{방}/mutedBy는 기존 방 사람 쓰기 규칙 안.
  메모·나와의 채팅(2026-12-15 추가, 사용자 재게시 필요): memos/{아이디}는 본인만 읽기, memos/{아이디}/{id}는 본인만 쓰기(text 5000자 이하,
  createdAt·updatedAt 숫자). messages/{방} 읽기의 관리자 예외에서 isSelf 방은 뺌(관리자도 남의 나와의 채팅 글은 못 읽음 — 다만 관리자는 방 정보를
  고칠 수 있으므로 완전한 차단은 아님).
  생일·배경(2026-12-08 추가): users/{아이디}/birthday는 본인만, 'MM-DD' 형식만(.matches 정규식). profileCovers는 회원 읽기,
  profileCovers/{아이디}는 본인(또는 관리자)만, JPEG·25만 글자 미만. 시험 규칙 검사기도 .matches를 흉내 냄.
  투표(2026-12-05 추가): messages/{방}/{메시지}/votes/{아이디}는 그 방 사람이 자기 아이디로만, type 'poll'이고 마감 전인 메시지에, 0~5 숫자만.
  공감(2026-12-04 추가): messages/{방}/{메시지}/reactions/{아이디}는 그 방 사람이 자기 아이디로만, 정해진 5가지 값만(있는 메시지에만).
  재설정(2026-12-04 추가): resets는 관리자만 만들고 목록은 관리자만, 코드 하나는 누구나 읽기. 아직 연결 안 된 새 정식 계정이 "그 아이디용·미사용·24시간 안"
  코드를 같은 쓰기 안에서 사용 처리할 때만 users/{id}/authUid·resetCode, 예전 authUsers 삭제, loginVer 올리기(더 큰 v만)가 허용됨.
  잠근 뒤에는 연결 안 된 계정이 로그인할 수 없고(연결도 불가), 되돌리려면 콘솔에서 예전 규칙(전부 true)으로 다시 게시하면 됩니다.
  규칙을 바꿀 때는 반드시 tests/의 [10] 시험을 함께 고치고 돌립니다.
- 그래서 로그인 방식·권한·보안 규칙을 바꾸는 수정은 사용자와 먼저 상의합니다. 바꿀 때는 지금 쓰는 계정과 대화 기록이 그대로 이어지는 방법부터 정합니다.

## 데이터 (Realtime Database)

- users/{아이디}: id, name, role, groupId, createdAt, fcmToken(푸시 토큰), authUid(정식 계정 uid), inviteCode(2026-11-25 이후 가입자),
  photo(프로필 사진, 선택), status(상태 메시지, 선택), birthday('MM-DD', 선택).
- profileCovers/{아이디}: 프로필 배경 사진(JPEG data URL, 선택).
  password(예전 SHA-256 값)는 3단계에서 정리 중 — 로그인 때·관리자 버튼으로 지워짐.
- authUsers/{uid}: 아이디 (정식 계정 → 아이디 연결, 보안 규칙에서 쓰기 위함)
  pushToken도 있을 수 있으나 그것을 쓰는 requestPushNotificationPermission은 어디에서도 부르지 않습니다.
- rooms/{방ID}: title, createdBy, creatorName, createdAt, lastMessage, lastTimestamp, isDirect(1:1 대화),
  members·membersInfo·membersJoinedAt(아이디별), password(방 비밀번호의 SHA-256 값, 선택).
  하위: readStatus/{아이디}(마지막으로 읽은 시각), typing/{아이디}, pinnedBy/{아이디}, schedules/{일정ID}(공유 일정: title·date·yearly·creatorId·creatorName·createdAt),
  notices/{id}(공지 최대 10개), notice(예전 한 개짜리 공지).
- messages/{방ID}/{메시지ID}: senderId(시스템 메시지는 system), senderName, timestamp와 종류별 내용 —
  글은 text, 사진은 type:'image' + imageUrl·content, 파일은 type:'file' + fileName·fileSize·fileData. 답장은 replyTo(id·senderName·text).
  위치는 type:'location' + lat·lng(소수 6자리)·accuracy(m). lastMessage는 "📍 위치를 보냈습니다."
  여러 장 사진은 album(묶음 번호), 수정한 글은 editedAt, 전달한 것은 forwarded:true, 부른 사람은 mentions/{아이디}·mentionAll.
  체크리스트 카드는 type:'checklist' + listId·title.
  스티커는 type:'sticker' + sticker(코드). 공감은 메시지 아래 reactions/{아이디}. 투표는 type:'poll' + question·options·closed·votes/{아이디}.
- memos/{아이디}/{메모ID}: text, createdAt, updatedAt, pinned (나만 보는 메모).
- media/{방}/{id}: by, kind('image'|'file'), data(원본 data URL), at — 2026-12-18 이후 보낸 사진·파일의 원본.
- scheduled/{아이디}/{id}: roomId, text, sendAt, createdAt (예약 메시지, 보내면 서버 기능이 지움).
- users/{아이디}/fcmTokens/{토큰}: true (기기별 푸시 토큰), rooms/{방}/mutedBy/{아이디}: true (알림 끔).
- invites/{코드}: code, groupId, createdBy, createdAt, isUsed, usedBy.
- 사진과 파일(5MB 이하)은 별도 저장소(Storage) 없이 base64 글자로 메시지 안에 그대로 들어갑니다(sendImageMessage, sendFileMessage).
  사진(2026-12-04~): 한 번에 10장까지, 긴 변 1600px JPEG(0.82)로 자동 축소(shrinkImage, GIF·500KB 이하 작은 사진은 그대로), imageUrl에만 저장
  (예전에는 content에도 같은 값을 저장해 두 배였음). base64 약 2MB를 넘으면 보내지 않음.
  파일은 2026-12-15부터 ＋ → 파일로 보냄(하나 2MB까지). 예전에 받은 5MB 이하 파일도 그대로 내려받기 가능.
- 대화방은 마지막 100개(이전 대화 더 보기로 최대 1000개) 메시지만 듣고(listenMessages), 바뀔 때마다 대화창 전체를 다시 그립니다.
  대화방에 들어온 시각(membersJoinedAt) 이전의 메시지는 그 사람 화면에 그리지 않습니다.
- 방 목록(loadChatRooms)은 rooms 듣기를 하나만 유지합니다(roomsListener). 안 읽은 수(getUnreadCount)는 방의 lastTimestamp나
  내가 읽은·들어온 시각이 바뀔 때만 최근 100개 메시지를 읽어 세고(unreadCache), 지금 열어 둔 방은 0으로 봅니다.

## 알림(푸시)

- 로그인할 때 requestNotificationPermission이 알림 권한을 묻고 푸시 토큰을 users/{아이디}/fcmToken에 저장합니다.
  앱이 열려 있을 때는 messaging.onMessage로 알림을 띄웁니다(한 번만 등록). 지금 열어 둔 방에 새 메시지가 오면 listenMessages 안에서
  소리(playNotificationSound)와 서비스 워커 알림을 냅니다.
- 서버 기능(2026-12-18, functions/ — Cloud Functions 2세대, Node 22, us-central1(데이터베이스와 같은 곳), 사용자는 이미 Blaze 요금제):
  - pushOnNewMessage: messages/{방}/{메시지} 새로 생기면 방 사람(보낸 사람·알림 끈 사람(rooms/{방}/mutedBy, 부르면 예외) 빼고,
    나와의 채팅·system·지운 글 제외)의 users/{아이디}/fcmToken + fcmTokens/{토큰}으로 data만 보냄(title·body·roomId·msgId).
    없어진 토큰은 지움. 계산은 functions/lib.js(시험: tests/functions_test.js, run_tests [31]).
  - sendScheduledMessages: 1분마다 scheduled/{아이디}/{id} 중 시각이 된 것을 transaction으로 "가져간(지운)" 뒤 내 이름으로 메시지 보냄
    (방에서 나갔으면 안 보냄, 나와의 채팅은 미리보기 숨김, scheduled:true).
  - 올리기: 저장소 루트 firebase.json·.firebaserc·deploy-functions.sh. 사용자가 Firebase 콘솔의 Cloud Shell(이미 로그인됨)에서
    git clone/pull 후 bash deploy-functions.sh. Claude는 직접 올릴 수 없음(구글 계정 권한 없음). 실제 배포·동작은 확인하지 못함.
  - 서비스 워커: data.roomId가 있으면 tag 'room-{방}'(방별로 묶음), 누르면 ?room={방} 주소(열린 창이면 postMessage {type:'open-room'}).
    앱은 ?room= 또는 그 메시지로 방 목록을 받은 뒤 그 방에 들어감(openPendingRoomFromNotification). 앱이 켜져 있을 때 onMessage는
    지금 보고 있는 방 알림은 건너뜀(대화 화면이 직접 알림).
  - 알림 끄기는 이제 기기(localStorage 'wm.muted')와 방 정보(rooms/{방}/mutedBy/{아이디}) 둘 다에 기록, 어느 쪽이든 켜져 있으면 끈 것으로 봄.
- firebase-messaging-sw.js는 푸시 수신 전용이며 파일을 저장(캐시)해 두지 않습니다. 그래서 박동일지·악필교정과 달리
  "수정이 폰에 안 보이는" 서비스 워커 문제는 없습니다(브라우저 기본 캐시만 따릅니다). 이 파일은 index.html(페이지 로드 때)과
  requestNotificationPermission(로그인 때) 두 곳에서 등록합니다.
  알림을 누르면 열려 있는 앱 창을 앞으로 가져오고, 없으면 data.url(없으면 서비스 워커 범위 주소)을 엽니다.

## 알려진 문제 (코드를 읽어서 본 것 — 사용자가 고치라고 하면 진행)

1. (해결) 로그인·권한: 2026-11-23~12-01에 공용 가입 코드 제거 → 정식 계정 연결 → 보안 규칙 게시(사용자 확인) → 예전 비밀번호 값 정리까지 마침.
   남은 선택 사항: 예전 값이 모두 지워지면 database.rules.json의 users/$userId/password 규칙을 "지우기만 허용"(&& !newData.exists())으로
   좁힐 수 있음(사용자가 콘솔에 다시 게시해야 함, 급하지 않음). checkIsAdmin과 규칙의 "아이디에 admin 포함" 관리자 조건은 기존 계정 때문에 유지.
   예전에 비밀번호 값이 공개되어 있었으므로, 같은 비밀번호를 다른 곳에 쓰는 가족은 그쪽 비밀번호를 바꾸도록 안내함.

## 시험 방법

- 실행: `python3 -I tests/run_tests.py` (필요: `pip install playwright`, `python3 -m playwright install chromium`, node)
- Playwright(Chromium)로 https://app.test/team-chat/ 라는 가짜 주소에 저장소 파일을 띄우고, gstatic의 Firebase 8.10.1 스크립트를
  tests/fake-firebase.js(가짜 database·messaging, 메모리 안에서만 동작)로 바꿔 끼웁니다. 그 밖의 바깥 요청은 모두 막습니다.
- 가짜 database.ref(...)는 once·on·off·set·update·push·remove·limitToLast를 흉내 내고, 읽기 횟수(__fakeStats)를 셉니다.
- 가짜 firebase.auth()도 있습니다(계정·로그인 상태를 시험 브라우저 localStorage에 보관, Persistence LOCAL/SESSION/NONE 흉내,
  __FAKE_AUTH_DISABLED__ / __FAKE_AUTH_REQUIRE_RECENT__ 로 오류 상황 재현). 가짜 DB도 새로고침 사이에 이어지도록 localStorage('__fakeDB')에 보관합니다.
- tests/rules-engine.js: database.rules.json을 흉내 내 검사하는 작은 검사기(공식 에뮬레이터 아님 — 이 환경에서는 storage.googleapis.com이 막혀
  공식 에뮬레이터를 받을 수 없었음). new_page(..., rules=True, accounts=...)로 열면 가짜 DB가 규칙대로 읽기·쓰기를 거절합니다(오류 code PERMISSION_DENIED).
  seed()는 실제처럼 모두 정식 계정에 연결된(예전 password 값도 남은) 가짜 데이터, raw_seed()는 연결 전 데이터입니다.
  new_page는 db에서 authUid가 있는 사람마다 가짜 정식 계정(비밀번호 PW)을 자동으로 만듭니다(accounts_for).
- 움직이는 이모지 주소(fonts.gstatic.com/s/e/notoemoji)는 시험에서 1x1 그림(TINY_PNG)으로 바꿔 줍니다.
- 알림 권한·서비스 워커 등록·alert/confirm·소리·위치(navigator.geolocation, window.__geoFail로 실패 재현)는 시험에서 가짜로 처리합니다. 서비스 워커는 tests/sw_test.js가 node로 따로 시험합니다.
- 시험 데이터는 모두 가짜 이름·가짜 대화로 만듭니다(가짜 메시지 키는 실제 push 키보다 앞서도록 -A로 시작).
- 고칠 때마다 이 시험을 돌리고, 새로 고친 내용에 맞는 시험을 함께 추가합니다.
- 시험 브라우저는 바깥 글꼴·아이콘을 막으므로 화면 캡처로 디자인을 볼 때는 npm으로 받은 @fortawesome/fontawesome-free@6.4.0, pretendard@1.3.9를
  같은 주소로 바꿔 끼워서 봅니다(시험 저장소에는 넣지 않음).

## 최근 이력

- 2026-11-23 Claude가 코드를 읽고 이 안내 파일을 작성했습니다.
- 2026-11-23 (c3f4a35) 이름·메시지로 코드가 실행되던 문제, 알림 클릭 오류, 방 목록 듣기가 쌓이던 문제와 안 읽은 수 읽기 과다,
  나중에 들어온 사람의 안 읽은 수, 사진 크게 보기, 알림 중복 등록을 고치고 tests/ 시험(31개)을 추가했습니다.
- 2026-11-23 공용 가입 코드 제거, 'admin'·경로 글자가 든 아이디 가입 차단, 초대 코드를 더 맞히기 어렵게(crypto 10자) 변경. 시험 42개.
- 2026-11-23 "로그인 상태 유지" 체크칸이 실제로 동작하도록 함(자동 로그인). 시험 51개.
- 2026-11-23 앱 이름을 "Web Messenger"로 통일(화면 제목·manifest·iPhone 홈 화면 이름·알림 기본 제목). 시험 54개.
- 2026-11-25 보안 1단계: 로그인할 때 Firebase 정식 계정(Authentication)을 자동으로 만들어 연결, 자동 로그인을 정식 로그인 상태로 변경
  (기기에 비밀번호 값 저장 안 함), 관리자 화면에 연결 현황 표시. 시험 78개.
- 2026-12-01 디자인 전면 개편: 따뜻한 초록 테마, 휴대폰 한 장씩 화면·아래 탭(대화·가족·설정), 설정 화면(글자 크기·화면 밝기·비밀번호·관리자),
  다크 모드, 메시지 묶어 보이기, 길게 눌러 답장·복사·삭제, ⋯ 메뉴, 가족 앱 문구. 시험 104개.
- 2026-12-01 보안 2단계 준비: database.rules.json, 잠긴 DB에서의 가입·로그인 안내·방 나가기(한 번에 쓰기) 수정, 규칙 흉내 검사기와 잠금 시험. 시험 162개.
- 2026-12-01 사용자가 보안 규칙을 콘솔에 게시, 휴대폰에서 정상 동작 확인.
- 2026-12-01 보안 3단계: 정식 계정으로만 로그인, 예전 비밀번호 값은 로그인 때 자동 삭제·관리자 일괄 정리, 가입·비밀번호 변경 때 저장 안 함. 시험 159개.
- 2026-12-02 위치 보내기: 📍 버튼, 확인 후 현재 위치 전송, 작은 지도 + 카카오맵·구글 지도 링크, 권한 거부 안내. 시험 171개.
- 2026-12-04 비밀번호 재설정 코드(관리자 발급, 24시간·1회), 계정 버전(loginVer), 관리자 회원 목록 정리, 규칙 추가(사용자 재게시 필요). 시험 210개.
- 2026-12-04 두 번째 탭을 그룹 이름으로(관리자 "전체"·그룹별 목록), 사진 여러 장·자동 축소·중복 저장 제거, 대화방 안 검색. 시험 233개.
- 2026-12-04 이모티콘 효과: 큰 이모지, 움직이는 이모지 스티커(Noto, CC BY 4.0), 공감(❤️👍😂😮😢, 규칙 추가), 축하 꽃가루(설정에서 끄기). 시험 262개.
- 2026-12-05 이모티콘 20% 축소. 프로필 사진·상태 메시지(설정에서 편집, 목록·말풍선·1:1 방에 표시, 누르면 프로필 카드, 규칙 추가). 시험 286개.
- 2026-12-05 읽은 사람 보기(숫자 누르기·길게 누르기), 안 읽은 숫자 실시간 갱신(방 정보 듣기). 시험 292개.
- 2026-12-05 공지: 메시지를 공지로 올리기·직접 쓰기, 대화방 위 배너(펼치기·내리기). 시험 303개.
- 2026-12-05 투표: 만들기(선택지 2~6개), 카드에 막대·인원·이름, 한 사람 한 표(바꾸기·취소), 만든 사람 마감, 규칙 추가. 시험 320개.
- 2026-12-05 사진 모아보기(⋯ 메뉴, 격자), 크게 보기에서 이전·다음·밀어 넘기기·저장. 시험 328개.
- 2026-12-05 기념일: 일정 "매년 반복", D-day 표시·가까운 순 정렬, 대화방 위 다가오는 일정 배너, 오늘 일정 꽃가루(하루 한 번)·방 목록 표시. 시험 339개.
- 2026-12-08 카톡식 개편 1: 말풍선 꼬리·대화 배경, 둥근 네모 사진, 입력창 ＋ 메뉴(카메라 추가)·입력칸 안 스티커, 방 길게 누르기(고정·알림 끄기·나가기). 시험 353개.
- 2026-12-08 카톡식 개편 2: 가족 탭 맨 위 내 프로필·생일인 가족, 프로필 생일·배경 사진(규칙 추가, 사용자 재게시 필요), 대화방 배너에 생일. 시험 375개.
- 2026-12-08 카톡식 개편 3: 보낸 메시지 수정(24시간), 주소 누르면 열기, 다른 방으로 전달. 시험 391개.
- 2026-12-08 카톡식 개편 4: 대화 목록 분류(전체·안 읽음·1:1·단체방), 사진 여러 장 한 말풍선 바둑판, 공지 최대 10개(넘겨 보기). 시험 406개.
- 2026-12-10 사용자가 최신 보안 규칙(재설정·공감·프로필·투표·생일·배경 사진 포함)을 콘솔에 게시했다고 알림. 실제 휴대폰 동작은 아직 확인 전.
- 2026-12-15 파일 보내기(＋ → 파일, 2MB·5개), 메모 탭(나만 보는 메모·고정·검색·메시지를 메모로), 나와의 채팅(미리보기 숨김), 규칙 추가(사용자 재게시 필요). 시험 434개.
- 2026-12-18 사용자가 파일·메모·나와의 채팅 등 최근 기능이 제대로 작동한다고 확인(메모 규칙 포함 최신 규칙이 게시된 것으로 보임).
- 2026-12-18 이전 대화 더 보기(위로 올리면 100개씩, 최대 1000개, 보던 자리 유지), 스티커 147개(동물·생활 탭 추가). 시험 443개.
- 2026-12-18 가족 공용 체크리스트(＋·⋯ 메뉴, 대화 속 카드 실시간, 누가 체크했는지 표시). 시험 457개.
- 2026-12-18 @이름 부르기(입력 도우미·강조·알림 끈 방에서도 알림·목록 @ 표시). 시험 466개.
- 2026-12-18 대화방 배경 바꾸기(색 8가지·사진, 이 방만/모든 방, 이 기기에만 저장). 시험 474개.
- 2026-12-18 서버 기능(앱이 닫혀 있을 때 알림·예약 메시지 전송, functions/, Cloud Shell로 올리기), 예약 메시지 화면, 알림 누르면 그 방으로, 알림 끄기 기기 간 공유, 규칙 추가(사용자 재게시 필요). 시험 505개.
- 2026-12-18 방 이름 표시 정리(1:1 방에 사람이 늘었거나 관리자 보기면 이름들, 상대의 지금 이름), 방 이름 바꾸기(나에게만·모두에게). 시험 516개.
- 2026-12-18 내 이름 바꾸기(프로필 편집, 관리자 대신 바꾸기, 예전 메시지도 지금 이름으로, 규칙 추가 — 사용자 재게시 필요). 시험 527개.
- 2026-12-18 세 명이 된 예전 1:1 방이 있어도 1:1 대화는 두 사람만의 방으로, 1:1 방에서 초대하면 새 단체방. 시험 535개.
- 2026-12-18 사진·파일 원본을 따로 저장(메시지엔 작은 미리보기만, 크게 볼 때만 원본), 안 읽은 수는 새 글만 읽기, 규칙 추가(사용자 재게시 필요). 시험 549개.
- 2026-12-18 여러 줄 입력(Shift+Enter 줄바꿈, 휴대폰은 Enter 줄바꿈, 5줄까지 늘어남). 시험 554개.
- 2026-12-18 답장 인용을 누르면 원래 메시지로 이동·반짝(예전 메시지면 더 불러와서 찾기). 시험 559개.
- 2026-12-18 단체방 대화 목록 미리보기에 보낸 사람("엄마: …", 내 글은 "나: "). 시험 566개.
