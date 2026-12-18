// ==========================================
// 🌟 상태 관리 변수 (Global State)
// ==========================================
let currentUser = null;
let currentRoomId = null;
let pendingRoom = null;
let scheduleListener = null;
let replyingTo = null; // 📩 답장 대상 메시지 { id, senderName, text }
let typingTimeout = null; // ⌨️ 입력 중 상태 디바운스 타임아웃
let typingListener = null; // ⌨️ 입력 중 상태 리스너
let currentRenderId = 0; // 📌 방 목록 비동기 중복 렌더링 방지용 토큰
let currentRoomReadStatus = {}; // 📌 개별 메시지 안 읽은 수 계산용 상태
let currentRoomMembers = {};
let currentRoomMembersJoinedAt = {}; // 🛠️ [신규] 유저별 대화방 입장 시각 관리

// 🔒 가입은 관리자가 만든 일회용 초대 코드(invites/)로만 할 수 있습니다.
//    (예전의 공용 가입 코드는 공개 저장소에 노출되어 없앴습니다)

// 🔒 아이디 규칙: Firebase 경로에 쓰면 안 되는 글자( . # $ [ ] / )와 공백은 금지
function isSafeKey(str) {
    return typeof str === 'string' && str.length > 0 && !/[.#$\[\]\/\s]/.test(str);
}
// 새로 가입하는 아이디: 한글·영문·숫자·_·- 만, 2~20자
function isValidNewId(id) {
    return /^[0-9A-Za-z가-힣_-]{2,20}$/.test(id);
}

// ==========================================
// 🛠️ 유틸리티 함수 (Utility Functions)
// ==========================================

// 👑 관리자 권한 통합 검증 함수
function checkIsAdmin(user) {
    if (!user) return false;
    return (
        user.role === 'admin' || 
        user.role === 'super_admin' || 
        user.isAdmin === true || 
        // ⚠️ 예전부터 있던 아이디에 'admin'이 든 관리자 계정을 위해 남겨 둡니다.
        //    대신 새 가입에서는 'admin'이 든 아이디를 막습니다(handleRegisterWithCode).
        (user.id && user.id.includes('admin'))
    );
}

function escapeHtml(str) {
    if (!str) return '';
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}

// 🛡️ onclick="함수(...)" 안에 넣을 글자를 안전하게 만듭니다.
// (이름·메시지에 따옴표가 있어도 코드로 실행되지 않도록 JSON 문자열 + HTML 이스케이프)
function jsArg(value) {
    return escapeHtml(JSON.stringify(String(value === null || value === undefined ? '' : value)));
}

// 🛡️ 사진/파일 주소는 data:·https:·blob: 만 허용합니다 (javascript: 같은 주소 차단)
function safeUrl(url, imageOnly) {
    if (typeof url !== 'string') return '';
    const u = url.trim();
    const lower = u.slice(0, 20).toLowerCase();
    if (imageOnly) {
        if (lower.startsWith('data:image/') || lower.startsWith('https://') || lower.startsWith('blob:')) return u;
        return '';
    }
    if (lower.startsWith('data:') || lower.startsWith('https://') || lower.startsWith('blob:')) return u;
    return '';
}

function getUserAvatarColor(userId) {
    if (!userId) return '#2E7D57';
    const colors = [
        '#2E7D57', '#C0713A', '#5B6CC4', '#B5577E', '#2C8585',
        '#8A6BBE', '#C25B4E', '#4F7FA8', '#6F8A35', '#A0773C'
    ];
    let hash = 0;
    for (let i = 0; i < userId.length; i++) {
        hash = userId.charCodeAt(i) + ((hash << 5) - hash);
    }
    return colors[Math.abs(hash) % colors.length];
}

async function sha256(message) {
    if (message === null || message === undefined) message = '';
    const msgBuffer = new TextEncoder().encode(String(message));
    if (!window.crypto || !window.crypto.subtle) {
        console.error("Crypto API를 지원하지 않는 환경입니다.");
        return String(message);
    }
    const hashBuffer = await crypto.subtle.digest('SHA-256', msgBuffer);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

function formatTime(timestamp) {
    if (!timestamp) return '';
    const date = new Date(timestamp);
    let hours = date.getHours();
    const minutes = date.getMinutes().toString().padStart(2, '0');
    const ampm = hours >= 12 ? '오후' : '오전';
    hours = hours % 12;
    hours = hours ? hours : 12;
    return `${ampm} ${hours}:${minutes}`;
}

// 📅 날짜 구분선용 날짜 포맷 함수
function formatDateHeader(timestamp) {
    if (!timestamp) return '';
    const date = new Date(timestamp);
    return date.toLocaleDateString('ko-KR', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        weekday: 'long'
    });
}

// 📩 사용자의 대화방 마지막 읽은 시간 갱신 함수
async function updateLastReadTimestamp(roomId) {
    if (!roomId || !currentUser) return;
    try {
        await database.ref(`rooms/${roomId}/readStatus/${currentUser.id}`).set(Date.now());
    } catch (e) {
        console.error("읽음 상태 갱신 실패:", e);
    }
}

// 📱 대화방 목록으로 돌아가기 (휴대폰에서는 목록 화면으로 전환)
function backToRoomList() {
    if (currentRoomId) {
        setTypingStatus(false);
        database.ref(`messages/${currentRoomId}`).off();
        if (typingListener) database.ref(`rooms/${currentRoomId}/typing`).off('value', typingListener);
    }
    currentRoomId = null;
    closeChatMenu();
    closeMessageSearch();
    closeStickerPanel();
    stopRoomLiveListener();

    document.getElementById('main-layout')?.classList.remove('in-room');

    const activeView = document.getElementById('active-chat-view');
    if (activeView) activeView.style.display = 'none';

    const noChatView = document.getElementById('no-chat-selected');
    if (noChatView) noChatView.style.display = 'flex';

    document.querySelectorAll('.chat-room-item').forEach(item => item.classList.remove('active-room'));
}

// 📩 답장 미리보기 바 (입력창 바로 위)
function initReplyPreviewBar() {
    if (document.getElementById('reply-preview-bar')) return;
    const container = document.querySelector('.chat-input-area');
    if (!container) return;
    const bar = document.createElement('div');
    bar.id = 'reply-preview-bar';
    bar.className = 'reply-bar';
    bar.style.display = 'none';
    bar.innerHTML = `
        <i id="reply-bar-icon" class="fa-solid fa-reply"></i>
        <div class="reply-bar-text"><b id="reply-bar-label">답장</b> <span id="reply-preview-text"></span></div>
        <button class="icon-btn" onclick="cancelReply()" aria-label="취소"><i class="fa-solid fa-xmark"></i></button>
    `;
    container.insertBefore(bar, container.firstChild);
}

// ✍️ 여러 줄 입력: 컴퓨터는 Enter=보내기·Shift+Enter=줄바꿈, 휴대폰(터치)은 Enter=줄바꿈(보내기 단추로 보냄). 최대 5줄까지 늘어남
function isTouchDevice() {
    try { return window.matchMedia('(hover: none) and (pointer: coarse)').matches; } catch (e) { return false; }
}
function handleChatInputKey(e) {
    if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
    if (e.shiftKey || e.altKey || isTouchDevice()) return; // 줄바꿈
    e.preventDefault();
    sendTextMessage();
}
function autoGrowInput() {
    const el = document.getElementById('chat-input-text');
    if (!el || el.tagName !== 'TEXTAREA') return;
    el.style.height = 'auto';
    const max = parseFloat(getComputedStyle(el).lineHeight || '24') * 5 + 20;
    el.style.height = Math.min(el.scrollHeight + 2, max) + 'px';
    el.style.overflowY = el.scrollHeight + 2 > max ? 'auto' : 'hidden';
}

function showInputBar(icon, label, text) {
    initReplyPreviewBar();
    const previewBar = document.getElementById('reply-preview-bar');
    if (!previewBar) return;
    document.getElementById('reply-bar-icon').className = icon;
    document.getElementById('reply-bar-label').innerText = label;
    document.getElementById('reply-preview-text').innerText = text;
    previewBar.style.display = 'flex';
}

function setReplyTarget(msgId, senderName, text) {
    if (editingMsgId) cancelReply();
    replyingTo = { id: msgId, senderName: senderName, text: text };
    showInputBar('fa-solid fa-reply', '답장', `${senderName}: ${text}`);
    document.getElementById('chat-input-text')?.focus();
}

// ✏️ 보낸 메시지 수정(24시간 안, 글 메시지만)
const EDIT_WINDOW_MS = 24 * 60 * 60 * 1000;
let editingMsgId = null;
function setEditTarget(msgId, text) {
    replyingTo = null;
    editingMsgId = msgId;
    showInputBar('fa-solid fa-pen', '메시지 수정', text);
    const input = document.getElementById('chat-input-text');
    if (input) { input.value = text; input.focus(); autoGrowInput(); }
}

function cancelReply() {
    replyingTo = null;
    if (editingMsgId) {
        editingMsgId = null;
        const input = document.getElementById('chat-input-text');
        if (input) input.value = '';
    }
    const previewBar = document.getElementById('reply-preview-bar');
    if (previewBar) previewBar.style.display = 'none';
}

// ⌨️ 입력 중 상태 알림 UI
function initTypingIndicatorBar() {
    if (document.getElementById('typing-indicator-bar')) return;
    
    const inputEl = document.getElementById('chat-input-text');
    if (!inputEl) return;

    const inputContainer = inputEl.parentElement;
    if (inputContainer && inputContainer.parentElement) {
        const bar = document.createElement('div');
        bar.id = 'typing-indicator-bar';
        bar.className = 'typing-bar';
        bar.style.display = 'none';
        inputContainer.parentElement.insertBefore(bar, inputContainer);
    }
}

function setTypingStatus(isTyping) {
    if (!currentRoomId || !currentUser) return;
    const typingRef = database.ref(`rooms/${currentRoomId}/typing/${currentUser.id}`);
    // 방을 나간 직후 등에는 쓰기가 거절될 수 있으므로 오류는 무시
    const done = isTyping ? typingRef.set(currentUser.name) : typingRef.remove();
    if (done && done.catch) done.catch(() => {});
}

function handleTyping() {
    if (!currentRoomId || !currentUser) return;
    setTypingStatus(true);
    if (typingTimeout) clearTimeout(typingTimeout);
    typingTimeout = setTimeout(() => { setTypingStatus(false); }, 2500);
}

function listenTypingStatus(roomId) {
    initTypingIndicatorBar();
    const typingBar = document.getElementById('typing-indicator-bar');

    if (typingListener && currentRoomId) {
        database.ref(`rooms/${currentRoomId}/typing`).off('value', typingListener);
    }

    typingListener = database.ref(`rooms/${roomId}/typing`).on('value', (snapshot) => {
        if (!typingBar) return;
        if (!snapshot.exists()) {
            typingBar.style.display = 'none';
            typingBar.innerText = '';
            return;
        }

        const typers = [];
        snapshot.forEach((child) => {
            if (currentUser && child.key !== currentUser.id) {
                typers.push(child.val());
            }
        });

        if (typers.length > 0) {
            const text = typers.length === 1 
                ? `${typers[0]}님이 입력하고 있어요…`
                : `${typers.join(', ')}님이 입력하고 있어요…`;
            typingBar.innerText = text;
            typingBar.style.display = 'block';
        } else {
            typingBar.style.display = 'none';
            typingBar.innerText = '';
        }
    });
}

function switchScreen(screenId) {
    document.querySelectorAll('.screen').forEach(screen => screen.style.display = 'none');
    const targetScreen = document.getElementById(screenId);
    if (targetScreen) targetScreen.style.display = 'flex';
}

function switchSidebarTab(tabName) {
    document.querySelectorAll('.tab-btn').forEach(btn => btn.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach(panel => panel.classList.remove('active'));

    const titles = { chats: '대화', friends: peopleTabLabel(), memo: '메모', settings: '설정' };
    const name = titles[tabName] ? tabName : 'chats';
    document.getElementById(`tab-btn-${name}`)?.classList.add('active');
    document.getElementById(`panel-${name}`)?.classList.add('active');
    const titleEl = document.getElementById('side-title');
    if (titleEl) titleEl.innerText = titles[name];
    const newRoomBtn = document.getElementById('new-room-btn');
    if (newRoomBtn) newRoomBtn.style.visibility = name === 'chats' ? 'visible' : 'hidden';

    if (name === 'chats') loadChatRooms();
    else if (name === 'friends') loadFriendsList();
    else if (name === 'memo') { startMemoListener(); renderMemoList(); }
    else updateSettingsPanel();
}

// ==========================================
// ⚙️ 설정: 내 정보·글자 크기·화면 밝기
// ==========================================
// 두 번째 탭 이름: 내 그룹 이름(가족·친구·회사·기타), 관리자는 "전체"
const GROUP_LABELS = { family: '가족', friends: '친구', company: '회사', etc: '기타' };
function peopleTabLabel() {
    if (!currentUser) return '가족';
    if (checkIsAdmin(currentUser)) return '전체';
    return GROUP_LABELS[currentUser.groupId] || '기타';
}

function updatePeopleTabLabel() {
    const btn = document.getElementById('tab-btn-friends');
    if (btn) btn.innerHTML = `<i class="fa-solid fa-user-group"></i>${escapeHtml(peopleTabLabel())}`;
}

// ==========================================
// 🙂 프로필 사진·상태 메시지
//  users/{아이디}/photo = 정사각 256px JPEG(data:image/jpeg;base64,...), users/{아이디}/status = 60자 이내
// ==========================================
const PROFILE_PHOTO_SIZE = 256;
const STATUS_MAX = 60;
let usersCache = {};
let usersListenerCb = null;

function startUsersListener() {
    if (usersListenerCb) return;
    let lastNames = null;
    usersListenerCb = database.ref('users').on('value', (snap) => {
        usersCache = snap.val() || {};
        if (currentUser && usersCache[currentUser.id]) {
            currentUser.photo = usersCache[currentUser.id].photo || null;
            currentUser.status = usersCache[currentUser.id].status || '';
            if (typeof usersCache[currentUser.id].name === 'string' && usersCache[currentUser.id].name) currentUser.name = usersCache[currentUser.id].name;
        }
        updateAvatarsInDom();
        updateSettingsPanel();
        if (currentRoomId && currentRoomData) renderEventBanner(currentRoomData.schedules);
        // 누군가 이름을 바꾸면 목록·대화의 이름도 다시 그림
        const names = JSON.stringify(Object.keys(usersCache).sort().map(k => [k, (usersCache[k] || {}).name || '']));
        if (lastNames !== null && names !== lastNames) {
            if (roomListCache.length) renderRoomList();
            if (currentRoomId) listenMessages(currentRoomId, true);
        }
        lastNames = names;
    });
}

function stopUsersListener() {
    if (usersListenerCb) database.ref('users').off('value', usersListenerCb);
    usersListenerCb = null;
    usersCache = {};
}

function getUserPhoto(uid) {
    const u = usersCache[uid];
    const src = u && typeof u.photo === 'string' ? u.photo : '';
    return src.startsWith('data:image/jpeg;base64,') ? src : '';
}

function getUserStatus(uid) {
    const u = usersCache[uid];
    return u && typeof u.status === 'string' ? u.status.slice(0, STATUS_MAX) : '';
}

function avatarInner(uid, name) {
    const photo = getUserPhoto(uid);
    return photo ? `<img src="${escapeHtml(photo)}" alt="">` : escapeHtml(String(name || '?').charAt(0));
}

// 사진이 있으면 사진, 없으면 이름 첫 글자 동그라미. data-uid로 나중에 사진이 바뀌면 바로 바꿔 줌
function avatarHtml(uid, name, extraClass, clickable, idAttr) {
    const color = getUserAvatarColor(uid || name || '?');
    const click = clickable && uid ? ` onclick="openProfileView(${jsArg(uid)})" role="button" aria-label="${escapeHtml(String(name || ''))} 프로필"` : '';
    const idPart = idAttr ? ` id="${escapeHtml(idAttr)}"` : '';
    return `<div${idPart} class="avatar ${extraClass || ''}" data-uid="${escapeHtml(uid || '')}" data-name="${escapeHtml(String(name || '?'))}" style="background:${color}"${click}>${avatarInner(uid, name)}</div>`;
}

function updateAvatarsInDom() {
    document.querySelectorAll('.avatar[data-uid]').forEach((el) => {
        const uid = el.dataset.uid;
        if (!uid) return;
        el.innerHTML = avatarInner(uid, el.dataset.name);
    });
    document.querySelectorAll('.person-status[data-uid]').forEach((el) => {
        const st = getUserStatus(el.dataset.uid);
        el.innerText = st;
        el.classList.toggle('has-status', !!st);
    });
}

// 정사각형으로 가운데를 잘라 256px JPEG로
async function makeProfilePhoto(file) {
    const dataUrl = await readFileAsDataURL(file);
    const img = await loadImageElement(dataUrl);
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    const sx = (img.naturalWidth - side) / 2, sy = (img.naturalHeight - side) / 2;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = PROFILE_PHOTO_SIZE;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, PROFILE_PHOTO_SIZE, PROFILE_PHOTO_SIZE);
    ctx.drawImage(img, sx, sy, side, side, 0, 0, PROFILE_PHOTO_SIZE, PROFILE_PHOTO_SIZE);
    return canvas.toDataURL('image/jpeg', 0.85);
}

// 🎂 생일(users/{아이디}/birthday = 'MM-DD', 태어난 해는 저장하지 않음)
const BIRTHDAY_RE = /^(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/;
function validBirthday(v) { return typeof v === 'string' && BIRTHDAY_RE.test(v); }
function formatBirthday(v) { return validBirthday(v) ? `${+v.slice(0, 2)}월 ${+v.slice(3)}일` : ''; }
function birthdayInfo(v, now) {
    if (!validBirthday(v)) return null;
    return scheduleInfo({ date: `2000-${v}`, yearly: true }, now);
}

// 🖼️ 프로필 배경 사진(profileCovers/{아이디} = 세로 600x800 JPEG). 사람 목록과 함께 받지 않고, 프로필 카드를 열 때만 읽습니다.
const COVER_W = 600, COVER_H = 800, COVER_MAX = 250000;
const coverCache = {};
function validCover(v) { return typeof v === 'string' && v.startsWith('data:image/jpeg;base64,') && v.length < COVER_MAX; }
async function getCover(uid, fresh) {
    if (!fresh && uid in coverCache) return coverCache[uid];
    try {
        const v = (await database.ref(`profileCovers/${uid}`).once('value')).val();
        coverCache[uid] = validCover(v) ? v : '';
    } catch (e) {
        coverCache[uid] = '';
    }
    return coverCache[uid];
}
async function makeCoverPhoto(file) {
    const img = await loadImageElement(await readFileAsDataURL(file));
    const want = COVER_W / COVER_H;
    let sw = img.naturalWidth, sh = img.naturalHeight;
    if (sw / sh > want) sw = sh * want; else sh = sw / want;
    const canvas = document.createElement('canvas');
    canvas.width = COVER_W; canvas.height = COVER_H;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, COVER_W, COVER_H);
    ctx.drawImage(img, (img.naturalWidth - sw) / 2, (img.naturalHeight - sh) / 2, sw, sh, 0, 0, COVER_W, COVER_H);
    let out = canvas.toDataURL('image/jpeg', 0.78);
    if (out.length >= COVER_MAX) out = canvas.toDataURL('image/jpeg', 0.55);
    return out;
}
let pendingCover; // undefined = 그대로, null = 지우기, 문자열 = 새 배경

function fillBirthdaySelects(value) {
    const m = document.getElementById('profile-bday-month'), dd = document.getElementById('profile-bday-day');
    if (!m || !dd) return;
    if (!m.options.length) {
        m.innerHTML = '<option value="">월</option>' + Array.from({ length: 12 }, (_, i) => `<option value="${String(i + 1).padStart(2, '0')}">${i + 1}월</option>`).join('');
        dd.innerHTML = '<option value="">일</option>' + Array.from({ length: 31 }, (_, i) => `<option value="${String(i + 1).padStart(2, '0')}">${i + 1}일</option>`).join('');
    }
    m.value = validBirthday(value) ? value.slice(0, 2) : '';
    dd.value = validBirthday(value) ? value.slice(3) : '';
}
function readBirthdaySelects() {
    const m = document.getElementById('profile-bday-month')?.value || '', dd = document.getElementById('profile-bday-day')?.value || '';
    if (!m && !dd) return null;
    const v = `${m}-${dd}`;
    if (!validBirthday(v)) return undefined; // 하나만 고름
    const last = new Date(2000, +m, 0).getDate();
    return +dd <= last ? v : undefined;
}

async function onCoverPicked(input) {
    const file = input && input.files && input.files[0];
    if (!file) return;
    if (!file.type || !file.type.startsWith('image/')) { input.value = ''; return alert('사진 파일을 골라 주세요.'); }
    try {
        pendingCover = await makeCoverPhoto(file);
        renderCoverPreview();
    } catch (e) {
        console.error('배경 사진 읽기 실패:', e);
        alert('이 사진은 쓸 수 없습니다. 다른 사진을 골라 주세요.');
    }
    input.value = '';
}
function removeCover() { pendingCover = null; renderCoverPreview(); }
function renderCoverPreview() {
    const box = document.getElementById('profile-cover-preview');
    if (!box || !currentUser) return;
    const src = pendingCover === undefined ? (coverCache[currentUser.id] || '') : (pendingCover || '');
    box.style.backgroundImage = src ? `url("${src}")` : '';
    box.classList.toggle('has-cover', !!src);
    const rm = document.getElementById('profile-cover-remove');
    if (rm) rm.style.display = src ? 'inline-flex' : 'none';
}

// 👤 이름(users/{아이디}/name, 1~20자). 메시지·목록은 저장된 senderName 대신 지금 이름을 보여 줌
const NAME_MAX = 20;
function displayNameOf(uid, fallback) {
    if (uid && uid !== 'system' && usersCache[uid] && typeof usersCache[uid].name === 'string' && usersCache[uid].name.trim()) return usersCache[uid].name;
    return String(fallback || '알 수 없음');
}
function cleanName(raw) {
    return String(raw || '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
}
// 내가(또는 관리자가) 이름을 바꾸면 그 사람이 들어간 방의 membersInfo도 함께 고침(1:1 방 제목·예전 화면용)
async function syncMemberNameInRooms(uid, name, roomsObj) {
    const updates = {};
    Object.keys(roomsObj || {}).forEach((rid) => {
        const r = roomsObj[rid] || {};
        if ((r.membersInfo && r.membersInfo[uid] !== undefined) || (r.members && r.members[uid])) updates[`rooms/${rid}/membersInfo/${uid}`] = name;
    });
    if (Object.keys(updates).length) await database.ref().update(updates);
}

let pendingProfilePhoto; // undefined = 그대로, null = 지우기, 문자열 = 새 사진

function openProfileEditor() {
    if (!currentUser) return;
    pendingProfilePhoto = undefined;
    pendingCover = undefined;
    const modal = document.getElementById('profile-modal');
    if (!modal) return;
    document.getElementById('profile-status-input').value = getUserStatus(currentUser.id) || currentUser.status || '';
    const nameInput = document.getElementById('profile-name-input');
    if (nameInput) nameInput.value = (usersCache[currentUser.id] && usersCache[currentUser.id].name) || currentUser.name || '';
    fillBirthdaySelects((usersCache[currentUser.id] || {}).birthday);
    renderProfilePreview();
    renderCoverPreview();
    modal.style.display = 'flex';
    getCover(currentUser.id, true).then(() => { if (pendingCover === undefined) renderCoverPreview(); });
}

function closeProfileEditor() {
    const modal = document.getElementById('profile-modal');
    if (modal) modal.style.display = 'none';
    const input = document.getElementById('profile-photo-input');
    if (input) input.value = '';
}

function renderProfilePreview() {
    const box = document.getElementById('profile-preview');
    if (!box || !currentUser) return;
    const photo = pendingProfilePhoto === undefined ? getUserPhoto(currentUser.id) : (pendingProfilePhoto || '');
    box.style.background = getUserAvatarColor(currentUser.id);
    box.innerHTML = photo ? `<img src="${escapeHtml(photo)}" alt="">` : escapeHtml(String(currentUser.name || '?').charAt(0));
    const removeBtn = document.getElementById('profile-photo-remove');
    if (removeBtn) removeBtn.style.display = photo ? 'inline-flex' : 'none';
}

async function onProfilePhotoPicked(input) {
    const file = input && input.files && input.files[0];
    if (!file) return;
    if (!file.type || !file.type.startsWith('image/')) { input.value = ''; return alert('사진 파일을 골라 주세요.'); }
    try {
        pendingProfilePhoto = await makeProfilePhoto(file);
        renderProfilePreview();
    } catch (e) {
        console.error('프로필 사진 읽기 실패:', e);
        alert('이 사진은 쓸 수 없습니다. 다른 사진을 골라 주세요.');
    }
    input.value = '';
}

function removeProfilePhoto() {
    pendingProfilePhoto = null;
    renderProfilePreview();
}

async function saveProfile() {
    if (!currentUser) return;
    const status = (document.getElementById('profile-status-input')?.value || '').trim().slice(0, STATUS_MAX);
    const birthday = readBirthdaySelects();
    if (birthday === undefined) return alert('생일은 월과 일을 모두 골라 주세요. (없는 날짜는 고를 수 없어요)');
    const updates = { status: status || null, birthday: birthday || null };
    if (pendingProfilePhoto !== undefined) updates.photo = pendingProfilePhoto || null;
    const nameEl = document.getElementById('profile-name-input');
    const newName = nameEl ? cleanName(nameEl.value) : currentUser.name;
    if (nameEl && !newName) return alert('이름을 적어 주세요.');
    const nameChanged = !!nameEl && newName !== currentUser.name;
    if (nameChanged) updates.name = newName;
    try {
        await database.ref(`users/${currentUser.id}`).update(updates);
        if (nameChanged) {
            currentUser.name = newName;
            const joined = {};
            roomListCache.forEach((it) => { if (it.isJoined) joined[it.roomId] = it.room; });
            try { await syncMemberNameInRooms(currentUser.id, newName, joined); } catch (e) { console.warn('방 이름표 갱신 실패:', e); }
        }
        if (pendingCover !== undefined) {
            await database.ref(`profileCovers/${currentUser.id}`).set(pendingCover || null);
            coverCache[currentUser.id] = pendingCover || '';
        }
        currentUser.status = status;
        if (pendingProfilePhoto !== undefined) currentUser.photo = pendingProfilePhoto || null;
        const mine = usersCache[currentUser.id] || (usersCache[currentUser.id] = {});
        if (status) mine.status = status; else delete mine.status;
        if (birthday) mine.birthday = birthday; else delete mine.birthday;
        if (nameChanged) mine.name = newName;
        if (pendingProfilePhoto !== undefined) { if (pendingProfilePhoto) mine.photo = pendingProfilePhoto; else delete mine.photo; }
        updateAvatarsInDom();
        updateSettingsPanel();
        closeProfileEditor();
        if (nameChanged) {
            renderRoomList();
            if (currentRoomId) listenMessages(currentRoomId, true);
            showToast(`이름을 '${newName}'(으)로 바꿨어요.`);
        }
    } catch (e) {
        console.error('프로필 저장 실패:', e);
        alert('프로필을 저장하지 못했습니다. 보안 규칙이 최신인지 확인해 주세요.');
    }
}

// 다른 사람(또는 나) 프로필 카드
function openProfileView(uid) {
    if (!uid) return;
    const u = usersCache[uid] || {};
    const modal = document.getElementById('profile-view-modal');
    if (!modal) return;
    const name = u.name || uid;
    const holder = document.getElementById('profile-view-avatar-holder');
    if (holder) holder.innerHTML = avatarHtml(uid, name, 'avatar-xl', false);
    document.getElementById('profile-view-name').innerText = name;
    document.getElementById('profile-view-id').innerText = '@' + uid;
    const st = getUserStatus(uid);
    const stEl = document.getElementById('profile-view-status');
    stEl.innerText = st;
    stEl.style.display = st ? 'block' : 'none';
    const isMe = !!(currentUser && uid === currentUser.id);
    const chatBtn = document.getElementById('profile-view-chat');
    chatBtn.style.display = 'inline-flex';
    chatBtn.innerHTML = isMe ? '<i class="fa-regular fa-comment"></i> 나와의 채팅' : '<i class="fa-regular fa-comment"></i> 1:1 대화';
    chatBtn.onclick = () => { closeProfileView(); if (isMe) openSelfChat(); else startDirectChat(uid, name); };
    const editBtn = document.getElementById('profile-view-edit');
    if (editBtn) editBtn.style.display = isMe ? 'inline-flex' : 'none';
    const bd = document.getElementById('profile-view-bday');
    if (bd) {
        const info = birthdayInfo(u.birthday);
        bd.innerText = info ? `🎂 ${formatBirthday(u.birthday)}${info.days === 0 ? ' · 오늘 생일이에요!' : (info.days <= 7 ? ` · ${info.label}` : '')}` : '';
        bd.style.display = info ? 'block' : 'none';
    }
    const card = modal.querySelector('.profile-card');
    const showCover = (src) => {
        if (!card) return;
        card.style.setProperty('--cover', src ? `url("${src}")` : 'none');
        card.classList.toggle('has-cover', !!src);
    };
    showCover(coverCache[uid] || '');
    modal.style.display = 'flex';
    getCover(uid).then((src) => { if (modal.style.display === 'flex' && document.getElementById('profile-view-name').innerText === name) showCover(src); });
}

function closeProfileView() {
    const modal = document.getElementById('profile-view-modal');
    if (modal) modal.style.display = 'none';
}


function updateSettingsPanel() {
    if (!currentUser) return;
    updatePeopleTabLabel();
    const nameEl = document.getElementById('settings-name');
    const idEl = document.getElementById('settings-id');
    const avatarEl = document.getElementById('settings-avatar');
    if (nameEl) nameEl.innerText = currentUser.name || '';
    if (idEl) idEl.innerText = '@' + currentUser.id;
    if (avatarEl) {
        avatarEl.style.background = getUserAvatarColor(currentUser.id);
        const photo = getUserPhoto(currentUser.id);
        avatarEl.innerHTML = photo ? `<img src="${escapeHtml(photo)}" alt="">` : escapeHtml((currentUser.name || '?').charAt(0));
    }
    const statusEl = document.getElementById('settings-status');
    if (statusEl) {
        const st = getUserStatus(currentUser.id) || currentUser.status || '';
        statusEl.innerText = st || '상태 메시지를 적어 보세요';
        statusEl.classList.toggle('empty-status', !st);
    }
    const adminRow = document.getElementById('settings-admin-row');
    if (adminRow) adminRow.style.display = checkIsAdmin(currentUser) ? 'flex' : 'none';
    syncDisplayControls();
}

function syncDisplayControls() {
    let font = 'normal', theme = 'auto';
    try {
        font = localStorage.getItem('wm.fontSize') === 'large' ? 'large' : 'normal';
        const t = localStorage.getItem('wm.theme');
        theme = (t === 'light' || t === 'dark') ? t : 'auto';
    } catch (e) {}
    document.querySelectorAll('#font-size-control .seg-btn').forEach(b => b.classList.toggle('active', b.dataset.font === font));
    document.querySelectorAll('#theme-control .seg-btn').forEach(b => b.classList.toggle('active', b.dataset.theme === theme));
    let effects = 'on';
    try { effects = localStorage.getItem('wm.effects') === 'off' ? 'off' : 'on'; } catch (e) {}
    document.querySelectorAll('#effects-control .seg-btn').forEach(b => b.classList.toggle('active', b.dataset.effects === effects));
}

function setFontSize(size) {
    const large = size === 'large';
    if (large) document.documentElement.setAttribute('data-font', 'large');
    else document.documentElement.removeAttribute('data-font');
    try { localStorage.setItem('wm.fontSize', large ? 'large' : 'normal'); } catch (e) {}
    syncDisplayControls();
}

function setTheme(theme) {
    if (theme === 'light' || theme === 'dark') document.documentElement.setAttribute('data-theme', theme);
    else document.documentElement.removeAttribute('data-theme');
    try { localStorage.setItem('wm.theme', theme === 'light' || theme === 'dark' ? theme : 'auto'); } catch (e) {}
    syncDisplayControls();
}

// ==========================================
// ⋯ 대화방 메뉴 (초대·나가기·삭제)
// ==========================================
function toggleChatMenu(event) {
    if (event) event.stopPropagation();
    const menu = document.getElementById('chat-menu');
    if (!menu) return;
    menu.classList.toggle('hidden');
}

function closeChatMenu() {
    document.getElementById('chat-menu')?.classList.add('hidden');
}

document.addEventListener('click', (e) => {
    const menu = document.getElementById('chat-menu');
    if (menu && !menu.classList.contains('hidden') && !menu.contains(e.target)) closeChatMenu();
});

// ==========================================
// 🔐 인증 관련 함수 (Auth Functions)
// ==========================================

// ==========================================
// 🔐 Firebase 정식 로그인(Authentication) 연결 — 1단계
//  - 지금까지처럼 아이디/비밀번호로 로그인하면, 뒤에서 Firebase 정식 계정을 만들어
//    users/{아이디}/authUid 와 authUsers/{uid} 에 서로 연결해 둡니다.
//  - 2단계에서 보안 규칙을 "로그인한 회원만"으로 바꾸기 위한 준비입니다.
//  - 정식 로그인이 꺼져 있거나 실패해도, 1단계에서는 기존 방식으로 로그인됩니다.
// ==========================================
const AUTH_EMAIL_DOMAIN = 'my-team-chat-2712e.firebaseapp.com';
let fbAuth = null;
try { if (typeof firebase.auth === 'function') fbAuth = firebase.auth(); } catch (e) { fbAuth = null; }

// 아이디 → 정식 계정용 이메일 (실제로 메일을 보내지 않는 내부용 주소)
//  - 비밀번호를 재설정하면 새 정식 계정을 만들고 버전을 올립니다: u{키}@… → u{키}v1@… → u{키}v2@…
//  - 버전은 loginVer/{키}/v 에 있고 누구나 읽을 수 있습니다(키는 아이디를 알 수 없는 해시)
async function authKeyFor(id) {
    return (await sha256('wm-id:' + id)).slice(0, 40);
}
async function authEmailFor(id, ver) {
    const h = await authKeyFor(id);
    const v = Number(ver) > 0 ? `v${Math.floor(Number(ver))}` : '';
    return `u${h}${v}@${AUTH_EMAIL_DOMAIN}`;
}
async function getLoginVersion(id) {
    try {
        const snap = await database.ref(`loginVer/${await authKeyFor(id)}/v`).once('value');
        const v = Number(snap.val());
        return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
    } catch (e) {
        return 0;
    }
}
// 정식 계정 비밀번호 (Firebase는 6자 이상이 필요해서 앞에 고정 글자를 붙임)
function authPasswordFor(pw) {
    return 'wm1:' + pw;
}
function authPersistence(remember) {
    const P = firebase.auth && firebase.auth.Auth && firebase.auth.Auth.Persistence;
    if (!P) return null;
    return remember ? P.LOCAL : P.NONE; // 체크 안 하면 앱을 닫거나 새로고침하면 로그아웃
}

// 정식 계정으로 로그인 시도 → 성공하면 uid, 아니면 null
async function trySignInAuth(id, pw, remember) {
    if (!fbAuth) return null;
    try {
        const p = authPersistence(remember);
        if (p) await fbAuth.setPersistence(p);
        const ver = await getLoginVersion(id);
        const cred = await fbAuth.signInWithEmailAndPassword(await authEmailFor(id, ver), authPasswordFor(pw));
        return cred && cred.user ? cred.user.uid : null;
    } catch (e) {
        return null;
    }
}

// 정식 계정 만들기 → { uid } 또는 { error: 코드 }
async function tryCreateAuth(id, pw, remember) {
    if (!fbAuth) return { error: 'no-auth' };
    try {
        const p = authPersistence(remember);
        if (p) await fbAuth.setPersistence(p);
        const cred = await fbAuth.createUserWithEmailAndPassword(await authEmailFor(id), authPasswordFor(pw));
        return { uid: cred.user.uid };
    } catch (e) {
        return { error: (e && e.code) || 'unknown' };
    }
}

async function signOutAuth() {
    if (!fbAuth) return;
    try { await fbAuth.signOut(); } catch (e) {}
}

async function handleLogin() {
    const idInput = document.getElementById('login-id');
    const pwInput = document.getElementById('login-pw');
    if (!idInput || !pwInput) return;

    const id = idInput.value.trim();
    const pw = pwInput.value.trim();
    const remember = !!document.getElementById('remember-me')?.checked;

    if (!id || !pw) return alert('아이디와 비밀번호를 입력해 주세요.');
    if (!isSafeKey(id)) return alert('존재하지 않는 아이디입니다.');

    try {
        // 1) 정식 계정(Firebase 로그인)으로 비밀번호 확인 — 3단계부터는 이것만 씁니다
        const authUid = await trySignInAuth(id, pw, remember);
        if (!authUid) return alert('아이디 또는 비밀번호가 맞지 않습니다.');

        // 2) 회원 정보 읽기 (보안 규칙: 연결된 정식 계정만 읽을 수 있음)
        let snapshot;
        try {
            snapshot = await database.ref('users/' + id).once('value');
        } catch (e) {
            if (e && e.code === 'PERMISSION_DENIED') {
                await signOutAuth();
                return alert('이 계정은 보안 연결이 되어 있지 않습니다. 관리자에게 문의해 주세요.');
            }
            throw e;
        }
        const userData = snapshot.exists() ? snapshot.val() : null;

        // 3) 이 아이디에 연결된 정식 계정이 맞는지 확인
        if (!userData || userData.authUid !== authUid) {
            await signOutAuth();
            return alert('이 계정은 보안 연결이 되어 있지 않습니다. 관리자에게 문의해 주세요.');
        }

        clearOldRememberedLogin();
        completeLogin(userData, true);
    } catch (error) {
        console.error("로그인 오류:", error);
        alert("로그인 중 오류가 발생했습니다.");
    }
}

// 로그인 성공 후 화면 전환 (직접 로그인·자동 로그인 공통)
function completeLogin(userData, askNotification) {
    currentUser = { ...userData, groupId: userData.groupId || 'etc' };
    usersCache[currentUser.id] = { ...userData };
    startUsersListener();
    startScheduledListener();

    // 🧹 3단계: 서버에 남아 있던 예전 비밀번호 값(SHA-256)은 로그인할 때 지웁니다
    if (currentUser.password) {
        delete currentUser.password;
        database.ref(`users/${currentUser.id}/password`).remove().catch((e) => console.warn('예전 비밀번호 값 정리 실패:', e));
    }

    const userDisplay = document.getElementById('current-user-display');
    if (userDisplay) userDisplay.innerText = `${currentUser.name} 님`;
    showLoginNotice('');
    updateSettingsPanel();

    switchScreen('main-layout');
    switchSidebarTab('chats');

    // 자동 로그인 때는 알림 권한을 새로 묻지 않고, 이미 허용된 경우에만 토큰을 갱신
    const alreadyGranted = ('Notification' in window) && Notification.permission === 'granted';
    if (askNotification || alreadyGranted) {
        requestNotificationPermission(currentUser.id).catch(err => console.error("알림 오류:", err));
    }
}

// ==========================================
// 🔑 로그인 상태 유지
//  - 체크하고 로그인하면 Firebase 정식 로그인이 이 기기에 로그인 상태를 저장합니다.
//  - 예전 방식(이 기기에 비밀번호 값을 저장)은 없앴습니다. 예전에 저장된 값은 지웁니다.
// ==========================================
const OLD_REMEMBER_KEY = 'teamchat.rememberLogin';

function clearOldRememberedLogin() {
    try { localStorage.removeItem(OLD_REMEMBER_KEY); } catch (e) {}
}

function readOldRememberedLogin() {
    try {
        const saved = JSON.parse(localStorage.getItem(OLD_REMEMBER_KEY) || 'null');
        if (saved && typeof saved.id === 'string') return saved;
    } catch (e) {}
    return null;
}

function showLoginNotice(text) {
    let el = document.getElementById('login-notice');
    if (!el) {
        const pw = document.getElementById('login-pw');
        if (!pw || !text) return;
        el = document.createElement('div');
        el.id = 'login-notice';
        el.style = "margin:8px 0; padding:8px 10px; background:#EBF8FF; color:#2B6CB0; border-radius:8px; font-size:12px; line-height:1.5;";
        pw.insertAdjacentElement('afterend', el);
    }
    el.innerText = text;
    el.style.display = text ? 'block' : 'none';
}

function waitForAuthState() {
    return new Promise((resolve) => {
        if (!fbAuth) return resolve(null);
        let done = false;
        const unsub = fbAuth.onAuthStateChanged((user) => {
            if (done) return;
            done = true;
            try { unsub && unsub(); } catch (e) {}
            resolve(user || null);
        });
        setTimeout(() => { if (!done) { done = true; resolve(null); } }, 8000);
    });
}

// 앱을 열 때 정식 로그인 상태가 남아 있으면 자동으로 들어갑니다.
async function tryAutoLogin() {
    if (currentUser) return;
    if (new URLSearchParams(window.location.search).get('invite')) return; // 초대 링크로 연 경우는 가입 화면 우선

    const old = readOldRememberedLogin();
    const user = await waitForAuthState();
    if (currentUser) return; // 그 사이 직접 로그인한 경우

    if (user) {
        try {
            const idSnap = await database.ref(`authUsers/${user.uid}`).once('value');
            const id = idSnap.val();
            if (typeof id === 'string' && isSafeKey(id)) {
                const snapshot = await database.ref('users/' + id).once('value');
                const userData = snapshot.exists() ? snapshot.val() : null;
                if (userData && userData.authUid === user.uid) {
                    if (currentUser) return;
                    const rememberBox = document.getElementById('remember-me');
                    if (rememberBox) rememberBox.checked = true;
                    clearOldRememberedLogin();
                    completeLogin(userData, false);
                    return;
                }
            }
        } catch (e) {
            console.error("자동 로그인 실패:", e);
            return; // 연결 문제일 수 있으므로 로그인 상태는 그대로 둠
        }
        await signOutAuth(); // 계정이 지워졌거나 연결이 맞지 않음
    }

    // 예전 방식으로 "로그인 상태 유지"를 해 두었던 기기: 한 번만 다시 로그인 안내
    if (old) {
        clearOldRememberedLogin();
        const idInput = document.getElementById('login-id');
        if (idInput && isSafeKey(old.id)) idInput.value = old.id;
        const rememberBox = document.getElementById('remember-me');
        if (rememberBox) rememberBox.checked = true;
        showLoginNotice('🔐 보안 업데이트로 한 번만 비밀번호를 다시 입력해 주세요. 다음부터는 자동으로 로그인됩니다.');
    }
}

window.addEventListener('DOMContentLoaded', tryAutoLogin);

// ==========================================
// 🔑 비밀번호 재설정 (관리자가 준 일회용 코드로)
// ==========================================
const RESET_VALID_MS = 24 * 60 * 60 * 1000;

function toggleFindAccountModal() {
    const modal = document.getElementById('find-account-modal');
    if (!modal) return;
    const open = modal.style.display !== 'flex';
    modal.style.display = open ? 'flex' : 'none';
    if (open) {
        const loginId = document.getElementById('login-id')?.value.trim();
        const resetId = document.getElementById('reset-id');
        if (resetId && loginId && !resetId.value) resetId.value = loginId;
    } else {
        ['reset-code', 'reset-pw', 'reset-pw2'].forEach(k => { const el = document.getElementById(k); if (el) el.value = ''; });
    }
}

async function handlePasswordReset() {
    const id = document.getElementById('reset-id')?.value.trim();
    const code = (document.getElementById('reset-code')?.value || '').trim().toUpperCase();
    const pw = document.getElementById('reset-pw')?.value.trim();
    const pw2 = document.getElementById('reset-pw2')?.value.trim();

    if (!id || !code || !pw || !pw2) return alert('아이디, 재설정 코드, 새 비밀번호를 모두 입력해 주세요.');
    if (pw.length < 4) return alert('비밀번호는 최소 4자리 이상이어야 합니다.');
    if (pw !== pw2) return alert('새 비밀번호가 서로 다릅니다.');
    if (!isSafeKey(id) || !isSafeKey(code)) return alert('재설정 코드가 맞지 않습니다.');
    if (!fbAuth) return alert('지금은 재설정할 수 없습니다. 잠시 후 다시 시도해 주세요.');

    const badCode = '재설정 코드가 맞지 않거나 기한(24시간)이 지났습니다. 관리자에게 새 코드를 받아 주세요.';
    try {
        const snap = await database.ref(`resets/${code}`).once('value');
        const r = snap.val();
        if (!r || r.userId !== id || r.used !== false || !(Number(r.createdAt) > Date.now() - RESET_VALID_MS)) return alert(badCode);

        const key = await authKeyFor(id);
        let ver = (await getLoginVersion(id)) + 1;
        let uid = null;
        const P = firebase.auth && firebase.auth.Auth && firebase.auth.Auth.Persistence;
        if (P) await fbAuth.setPersistence(P.NONE);

        // 새 정식 계정 만들기 (앞서 중간에 멈춘 시도가 있으면 같은 비밀번호일 때 이어 씀)
        for (let i = 0; i < 3 && !uid; i++, ver++) {
            const email = await authEmailFor(id, ver);
            try {
                const cred = await fbAuth.createUserWithEmailAndPassword(email, authPasswordFor(pw));
                uid = cred.user.uid;
                break;
            } catch (e) {
                if (!e || e.code !== 'auth/email-already-in-use') throw e;
                try {
                    const cred = await fbAuth.signInWithEmailAndPassword(email, authPasswordFor(pw));
                    const linked = await database.ref(`authUsers/${cred.user.uid}`).once('value');
                    if (!linked.exists()) { uid = cred.user.uid; break; }
                } catch (_) { /* 다음 버전으로 */ }
                await signOutAuth();
            }
        }
        if (!uid) return alert('지금은 재설정할 수 없습니다. 관리자에게 문의해 주세요.');

        const updates = {
            [`users/${id}/authUid`]: uid,
            [`users/${id}/resetCode`]: code,
            [`authUsers/${uid}`]: id,
            [`resets/${code}/used`]: true,
            [`resets/${code}/usedBy`]: uid,
            [`loginVer/${key}`]: { v: ver, code: code }
        };
        if (typeof r.oldUid === 'string' && isSafeKey(r.oldUid) && r.oldUid !== uid) updates[`authUsers/${r.oldUid}`] = null;

        try {
            await database.ref().update(updates);
        } catch (e) {
            await signOutAuth();
            if (e && e.code === 'PERMISSION_DENIED') {
                return alert('재설정을 마치지 못했습니다. 코드가 맞는지 확인하시고, 계속 안 되면 관리자에게 문의해 주세요.');
            }
            throw e;
        }

        await signOutAuth();
        toggleFindAccountModal();
        const loginId = document.getElementById('login-id');
        if (loginId) loginId.value = id;
        const loginPw = document.getElementById('login-pw');
        if (loginPw) loginPw.value = '';
        alert('비밀번호를 새로 정했습니다. 새 비밀번호로 로그인해 주세요.');
    } catch (error) {
        console.error('비밀번호 재설정 오류:', error);
        await signOutAuth();
        alert('재설정 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.');
    }
}

// 관리자: 회원의 비밀번호 재설정 코드 만들기 (24시간, 한 번만)
async function adminRenameUser(targetUserId, currentName) {
    if (!checkIsAdmin(currentUser)) return;
    const input = prompt(`'${currentName}'님의 새 이름 (20자까지)`, currentName || '');
    if (input === null) return;
    const name = cleanName(input);
    if (!name) return alert('이름을 적어 주세요.');
    if (name === currentName) return;
    try {
        await database.ref(`users/${targetUserId}/name`).set(name);
        const roomsSnap = await database.ref('rooms').once('value');
        try { await syncMemberNameInRooms(targetUserId, name, roomsSnap.val() || {}); } catch (e) { console.warn('방 이름표 갱신 실패:', e); }
        if (usersCache[targetUserId]) usersCache[targetUserId].name = name;
        if (currentUser && targetUserId === currentUser.id) currentUser.name = name;
        showToast(`이름을 '${name}'(으)로 바꿨어요.`);
        if (typeof loadAdminUsersList === 'function') loadAdminUsersList();
    } catch (e) {
        console.error('이름 바꾸기 실패:', e);
        alert('이름을 바꾸지 못했습니다.');
    }
}

async function adminCreateResetCode(targetUserId, targetUserName) {
    if (!currentUser || !checkIsAdmin(currentUser)) return alert("권한이 없습니다.");
    if (!confirm(`${targetUserName} 님의 비밀번호 재설정 코드를 만들까요?\n코드를 받은 분이 새 비밀번호를 정할 수 있습니다.`)) return;
    try {
        const snap = await database.ref(`users/${targetUserId}/authUid`).once('value');
        const oldUid = snap.val();
        const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
        const bytes = new Uint8Array(8);
        crypto.getRandomValues(bytes);
        const code = 'RST-' + Array.from(bytes, b => chars[b % chars.length]).join('');
        const record = {
            code,
            userId: targetUserId,
            h: await authKeyFor(targetUserId),
            createdBy: currentUser.id,
            createdAt: Date.now(),
            used: false
        };
        if (typeof oldUid === 'string') record.oldUid = oldUid;
        await database.ref(`resets/${code}`).set(record);

        const howTo = `${targetUserName} 님 비밀번호 재설정 코드: ${code}\n(24시간 안에 한 번만 쓸 수 있어요)\n\n로그인 화면 → '비밀번호를 잊으셨나요?' → 아이디·코드·새 비밀번호 입력`;
        try { await navigator.clipboard.writeText(howTo); } catch (e) {}
        alert(`🔑 재설정 코드를 만들었습니다 (복사됨).\n\n${howTo}\n\n이 코드는 본인에게만 직접 알려 주세요.`);
    } catch (e) {
        console.error("재설정 코드 만들기 오류:", e);
        alert("재설정 코드를 만들지 못했습니다. 보안 규칙이 최신인지 확인해 주세요.");
    }
}

function handleLogout() {
    if (!confirm("로그아웃 하시겠습니까?")) return;

    if (currentRoomId) {
        setTypingStatus(false);
        database.ref(`messages/${currentRoomId}`).off();
        if (typingListener) database.ref(`rooms/${currentRoomId}/typing`).off('value', typingListener);
        currentRoomId = null;
    }

    database.ref('rooms').off();
    stopUsersListener();
    stopRoomLiveListener();
    stopMemoListener();
    stopScheduledListener();
    roomsListener = null;
    unreadCache = {};
    currentUser = null;
    clearOldRememberedLogin();
    signOutAuth(); // 정식 로그인도 로그아웃 (자동 로그인 해제)

    const idInput = document.getElementById('login-id');
    const pwInput = document.getElementById('login-pw');
    if (idInput) idInput.value = '';
    if (pwInput) pwInput.value = '';

    document.getElementById('active-chat-view').style.display = 'none';
    document.getElementById('no-chat-selected').style.display = 'flex';
    document.getElementById('main-layout')?.classList.remove('in-room');
    closeChatMenu();

    switchScreen('login-screen');
    alert("로그아웃 되었습니다.");
}

async function handleRegisterWithCode() {
    const id = document.getElementById('reg-id')?.value.trim();
    const pw = document.getElementById('reg-pw')?.value.trim();
    const name = document.getElementById('reg-name')?.value.trim();
    const inviteCode = document.getElementById('reg-invite-code')?.value.trim();

    if (!id || !pw || !name || !inviteCode) return alert('모든 항목과 초대 코드를 입력해 주세요.');
    if (!isValidNewId(id)) return alert('아이디는 한글·영문·숫자·_·- 로 2~20자까지 쓸 수 있습니다.');
    if (id.toLowerCase().includes('admin')) return alert("'admin'이 들어간 아이디는 사용할 수 없습니다.");
    if (pw.length < 4) return alert('비밀번호는 최소 4자리 이상이어야 합니다.');
    if (!isSafeKey(inviteCode)) return alert('유효하지 않거나 이미 사용된 초대 코드입니다.');

    try {
        // 이미 있는 아이디인지 확인 (보안 규칙이 잠긴 뒤에는 읽을 수 없으므로, 그때는 저장 단계에서 규칙이 막아 줌)
        try {
            const userSnap = await database.ref('users/' + id).once('value');
            if (userSnap.exists()) return alert('이미 존재하는 아이디입니다.');
        } catch (e) {
            if (!e || e.code !== 'PERMISSION_DENIED') throw e;
        }

        const inviteSnap = await database.ref(`invites/${inviteCode}`).once('value');
        if (!inviteSnap.exists() || inviteSnap.val().isUsed) return alert('유효하지 않거나 이미 사용된 초대 코드입니다.');
        const assignedGroup = inviteSnap.val().groupId || 'etc';

        // 정식 계정 만들기 (비밀번호는 Firebase 로그인에만 보관하고 데이터베이스에는 저장하지 않음)
        let created = await tryCreateAuth(id, pw, false);
        if (created.error === 'auth/email-already-in-use') {
            // 앞서 가입하다 중간에 멈춘 경우: 같은 비밀번호로 들어가지고, 아직 아무 아이디에도 연결 안 된 계정이면 이어서 씀
            const uid = await trySignInAuth(id, pw, false);
            let reusable = false;
            if (uid) {
                try {
                    const linked = await database.ref(`authUsers/${uid}`).once('value');
                    reusable = !linked.exists();
                } catch (e) { reusable = false; }
            }
            if (!reusable) {
                await signOutAuth();
                return alert('이미 사용 중인 아이디입니다. 다른 아이디를 써 주세요.');
            }
            created = { uid };
        }
        if (created.error || !created.uid) {
            console.warn('정식 계정 만들기 실패:', created.error);
            return alert('지금은 가입할 수 없습니다. 잠시 후 다시 시도하거나 관리자에게 문의해 주세요.');
        }

        const newUser = {
            id: id,
            name: name,
            role: 'member',
            groupId: assignedGroup,
            createdAt: Date.now(),
            inviteCode: inviteCode
        };
        newUser.authUid = created.uid;

        const updates = {
            [`users/${id}`]: newUser,
            [`invites/${inviteCode}/isUsed`]: true,
            [`invites/${inviteCode}/usedBy`]: id
        };
        updates[`authUsers/${created.uid}`] = id;
        try {
            await database.ref().update(updates);
        } catch (e) {
            await signOutAuth();
            if (e && e.code === 'PERMISSION_DENIED') {
                return alert('가입할 수 없습니다. 이미 있는 아이디이거나 초대 코드를 쓸 수 없는 상태입니다.');
            }
            throw e;
        }

        await signOutAuth(); // 가입 후에는 로그인 화면에서 다시 로그인
        alert('회원가입이 완료되었습니다! 로그인해 주세요.');
        switchScreen('login-screen');
    } catch (error) {
        console.error("회원가입 오류:", error);
        alert("회원가입 처리 중 오류가 발생했습니다.");
    }
}

// ==========================================
// 👥 팀원 목록 함수
// ==========================================

function loadFriendsList() {
    const listEl = document.getElementById('friends-list');
    if (!listEl) return;

    listEl.innerHTML = '<div class="empty"><span>불러오는 중…</span></div>';

    database.ref('users').once('value', (snapshot) => {
        listEl.innerHTML = '';
        const isSuperAdmin = checkIsAdmin(currentUser);
        const groupMap = { company: '회사', family: '가족', friends: '친구', etc: '기타' };
        const people = [];
        if (snapshot.exists()) {
            snapshot.forEach((child) => {
                const user = child.val();
                if (!user || !user.id) return;
                if (currentUser && user.id === currentUser.id) return;
                if (!isSuperAdmin && user.groupId !== currentUser.groupId) return;
                people.push(user);
            });
        }
        people.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ko'));

        // 맨 위: 내 프로필
        if (currentUser) {
            const meRow = document.createElement('div');
            meRow.className = 'me-row';
            meRow.setAttribute('role', 'button');
            meRow.setAttribute('aria-label', '내 프로필 보기');
            meRow.onclick = () => openProfileView(currentUser.id);
            const myStatus = getUserStatus(currentUser.id) || currentUser.status || '';
            meRow.innerHTML = `${avatarHtml(currentUser.id, currentUser.name, 'avatar-lg', false)}
                <div class="person-body"><div class="person-name">${escapeHtml(currentUser.name || '')}</div>
                <div class="person-id person-status ${myStatus ? 'has-status' : ''}" data-uid="${escapeHtml(currentUser.id)}">${escapeHtml(myStatus)}</div></div>
                <button class="btn btn-soft btn-sm self-chat-btn" onclick="event.stopPropagation(); openSelfChat()"><i class="fa-regular fa-comment"></i> 나와의 채팅</button>`;
            listEl.appendChild(meRow);
        }

        // 생일인 사람(오늘~7일 안)
        const bdays = people.map(u => ({ u, info: birthdayInfo(u.birthday) })).filter(x => x.info && x.info.days <= 7).sort((a, b) => a.info.days - b.info.days);
        if (bdays.length) {
            const label = document.createElement('div');
            label.className = 'section-label';
            label.innerText = '🎂 생일인 가족';
            listEl.appendChild(label);
            bdays.forEach(({ u, info }) => {
                const row = document.createElement('div');
                row.className = 'bday-item';
                row.innerHTML = `${avatarHtml(u.id, u.name, '', true)}
                    <div class="person-body" onclick="openProfileView(${jsArg(u.id)})" role="button">
                        <div class="person-name">${escapeHtml(u.name || '')}</div>
                        <div class="person-id">${escapeHtml(formatBirthday(u.birthday))} · <b class="bday-when ${info.days === 0 ? 'today' : ''}">${escapeHtml(info.label)}</b></div>
                    </div>
                    <button class="btn btn-soft btn-sm" onclick="startDirectChat(${jsArg(u.id)}, ${jsArg(u.name)})">${info.days === 0 ? '🎉 축하하기' : '<i class="fa-regular fa-comment"></i> 대화'}</button>`;
                listEl.appendChild(row);
            });
        }

        if (people.length === 0) {
            listEl.insertAdjacentHTML('beforeend', `<div class="empty"><i class="fa-solid fa-user-group"></i><strong>아직 함께하는 분이 없어요</strong><span>관리자에게 초대 링크를 받아 함께할 분을 초대해 보세요.</span></div>`);
            return;
        }

        const renderPerson = (user) => {
            const isTargetAdmin = checkIsAdmin(user);
            const userDiv = document.createElement('div');
            userDiv.className = 'person-item';
            const st = (typeof user.status === 'string' ? user.status : '').slice(0, STATUS_MAX);
            userDiv.innerHTML = `
                ${avatarHtml(user.id, user.name, '', true)}
                <div class="person-body" onclick="openProfileView(${jsArg(user.id)})" role="button">
                    <div class="person-name">${escapeHtml(user.name || '')}${isTargetAdmin ? ' <i class="fa-solid fa-crown" style="color:#D69E2E;font-size:.75rem" title="관리자"></i>' : ''}</div>
                    <div class="person-id person-status ${st ? 'has-status' : ''}" data-uid="${escapeHtml(user.id)}">${escapeHtml(st)}</div>
                </div>
                <button class="btn btn-soft btn-sm" onclick="startDirectChat(${jsArg(user.id)}, ${jsArg(user.name)})"><i class="fa-regular fa-comment"></i> 대화</button>
            `;
            listEl.appendChild(userDiv);
        };
        const addLabel = (text) => {
            const label = document.createElement('div');
            label.className = 'section-label';
            label.innerText = text;
            listEl.appendChild(label);
        };

        if (isSuperAdmin) {
            // 관리자: 그룹별로 나눠서
            ['family', 'friends', 'company', 'etc'].forEach((g) => {
                const inGroup = people.filter(u => (GROUP_LABELS[u.groupId] ? u.groupId : 'etc') === g);
                if (!inGroup.length) return;
                addLabel(`${GROUP_LABELS[g]} ${inGroup.length}명`);
                inGroup.forEach(renderPerson);
            });
        } else {
            addLabel(`${GROUP_LABELS[currentUser.groupId] || '기타'} ${people.length}명`);
            people.forEach(renderPerson);
        }
    });
}

// ==========================================
// 🗒️ 메모 (memos/{내 아이디}/{메모ID} = {text(5000자), createdAt, updatedAt, pinned}) — 나만 읽고 쓸 수 있음
// ==========================================
const MEMO_MAX = 5000;
let memoCache = {};
let memoListener = null;
let memoLoaded = false;
let editingMemoId = null;
let memoOriginal = '';

function startMemoListener() {
    if (memoListener || !currentUser) return;
    const ref = database.ref(`memos/${currentUser.id}`);
    memoListener = ref.on('value', (snap) => {
        memoCache = snap.val() || {};
        memoLoaded = true;
        renderMemoList();
    }, (err) => {
        console.error('메모 불러오기 실패:', err);
        memoLoaded = true;
        const list = document.getElementById('memo-list');
        if (list) list.innerHTML = '<div class="empty"><i class="fa-regular fa-note-sticky"></i><strong>메모를 불러오지 못했어요</strong><span>관리자가 새 보안 규칙을 게시해야 메모를 쓸 수 있어요.</span></div>';
    });
}
function stopMemoListener() {
    if (memoListener && currentUser) database.ref(`memos/${currentUser.id}`).off('value', memoListener);
    memoListener = null;
    memoCache = {};
    memoLoaded = false;
}

function memoTitle(text) {
    const first = String(text || '').split('\n').find(l => l.trim()) || '빈 메모';
    return first.trim().slice(0, 60);
}
function memoBody(text) {
    const lines = String(text || '').split('\n').filter(l => l.trim());
    return lines.slice(1).join(' ').slice(0, 120);
}
function formatMemoDate(ts) {
    if (!ts) return '';
    const d = new Date(ts), now = new Date();
    if (d.toDateString() === now.toDateString()) return formatTime(ts);
    return d.getFullYear() === now.getFullYear() ? `${d.getMonth() + 1}월 ${d.getDate()}일` : `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()}.`;
}

function renderMemoList() {
    const list = document.getElementById('memo-list');
    if (!list) return;
    const q = (document.getElementById('memo-search-input')?.value || '').trim().toLowerCase();
    const items = Object.keys(memoCache)
        .map(id => ({ id, m: memoCache[id] || {} }))
        .filter(x => typeof x.m.text === 'string')
        .filter(x => !q || x.m.text.toLowerCase().includes(q))
        .sort((a, b) => ((b.m.pinned === true) - (a.m.pinned === true)) || ((b.m.updatedAt || 0) - (a.m.updatedAt || 0)));
    if (!memoLoaded) { list.innerHTML = ''; return; }
    if (!items.length) {
        list.innerHTML = q
            ? '<div class="empty"><i class="fa-solid fa-magnifying-glass"></i><strong>찾는 메모가 없어요</strong></div>'
            : '<div class="empty"><i class="fa-regular fa-note-sticky"></i><strong>아직 메모가 없어요</strong><span>"새 메모"를 눌러 적어 보세요. 나만 볼 수 있어요.</span></div>';
        return;
    }
    list.innerHTML = '';
    items.forEach(({ id, m }) => {
        const row = document.createElement('button');
        row.className = 'memo-item';
        row.dataset.memoId = id;
        row.innerHTML = `<div class="memo-title">${m.pinned === true ? '<i class="fa-solid fa-thumbtack"></i> ' : ''}<span></span></div>
            <div class="memo-sub"><span class="memo-date"></span><span class="memo-preview"></span></div>`;
        row.querySelector('.memo-title span').innerText = memoTitle(m.text);
        row.querySelector('.memo-date').innerText = formatMemoDate(m.updatedAt);
        row.querySelector('.memo-preview').innerText = memoBody(m.text);
        row.onclick = () => openMemoEditor(id);
        list.appendChild(row);
    });
}

function openMemoEditor(memoId, prefill) {
    const modal = document.getElementById('memo-modal');
    const input = document.getElementById('memo-input');
    if (!modal || !input) return;
    editingMemoId = memoId || null;
    const m = memoId ? (memoCache[memoId] || {}) : null;
    memoOriginal = m ? String(m.text || '') : '';
    input.value = m ? memoOriginal : String(prefill || '').slice(0, MEMO_MAX);
    document.getElementById('memo-delete-btn').style.display = memoId ? 'inline-flex' : 'none';
    const pinBtn = document.getElementById('memo-pin-btn');
    pinBtn.style.display = memoId ? 'inline-flex' : 'none';
    pinBtn.classList.toggle('active', !!(m && m.pinned === true));
    pinBtn.setAttribute('aria-label', m && m.pinned === true ? '고정 해제' : '맨 위에 고정');
    document.getElementById('memo-modal-date').innerText = m && m.updatedAt ? `${formatMemoDate(m.updatedAt)} 수정` : '새 메모';
    updateMemoCount();
    modal.style.display = 'flex';
    if (!memoId) setTimeout(() => input.focus(), 50);
}
function updateMemoCount() {
    const input = document.getElementById('memo-input');
    const el = document.getElementById('memo-count');
    if (input && el) el.innerText = `${input.value.length} / ${MEMO_MAX}`;
}

// 닫을 때 자동 저장(바뀐 것이 있을 때만). 빈 새 메모는 저장하지 않음.
async function closeMemoEditor() {
    const modal = document.getElementById('memo-modal');
    const input = document.getElementById('memo-input');
    if (!modal || !input || !currentUser) return;
    const text = input.value.replace(/\s+$/, '').slice(0, MEMO_MAX);
    const now = Date.now();
    try {
        if (editingMemoId) {
            if (text !== memoOriginal) {
                if (!text.trim()) {
                    if (confirm('내용이 비었어요. 이 메모를 지울까요?')) await database.ref(`memos/${currentUser.id}/${editingMemoId}`).remove();
                    else return;
                } else {
                    const cur = memoCache[editingMemoId] || {};
                    await database.ref(`memos/${currentUser.id}/${editingMemoId}`).set({ text, createdAt: cur.createdAt || now, updatedAt: now, pinned: cur.pinned === true });
                }
            }
        } else if (text.trim()) {
            await database.ref(`memos/${currentUser.id}`).push({ text, createdAt: now, updatedAt: now, pinned: false });
        }
    } catch (e) {
        console.error('메모 저장 실패:', e);
        return alert('메모를 저장하지 못했습니다. (관리자가 새 보안 규칙을 게시했는지 확인해 주세요)');
    }
    modal.style.display = 'none';
    editingMemoId = null;
}

async function deleteMemo() {
    if (!editingMemoId || !currentUser || !confirm('이 메모를 지울까요?')) return;
    try {
        await database.ref(`memos/${currentUser.id}/${editingMemoId}`).remove();
        document.getElementById('memo-modal').style.display = 'none';
        editingMemoId = null;
    } catch (e) {
        console.error('메모 삭제 실패:', e);
        alert('메모를 지우지 못했습니다.');
    }
}

async function toggleMemoPin() {
    if (!editingMemoId || !currentUser) return;
    const cur = memoCache[editingMemoId] || {};
    const pinned = cur.pinned !== true;
    try {
        await database.ref(`memos/${currentUser.id}/${editingMemoId}`).set({ text: String(cur.text || ''), createdAt: cur.createdAt || Date.now(), updatedAt: cur.updatedAt || Date.now(), pinned });
        const btn = document.getElementById('memo-pin-btn');
        btn.classList.toggle('active', pinned);
        showToast(pinned ? '맨 위에 고정했어요.' : '고정을 풀었어요.');
    } catch (e) {
        console.error('메모 고정 실패:', e);
    }
}

async function saveMessageToMemo(msgId) {
    const info = renderedMessages[msgId];
    if (!info || !info.memoText || !currentUser) return;
    const roomTitle = document.getElementById('chat-room-title')?.innerText || '';
    const ts = info.timestamp ? new Date(info.timestamp) : new Date();
    const text = `${info.memoText}\n\n— ${info.senderName}, ${ts.getMonth() + 1}월 ${ts.getDate()}일${roomTitle ? ` (${roomTitle})` : ''}`.slice(0, MEMO_MAX);
    const now = Date.now();
    try {
        await database.ref(`memos/${currentUser.id}`).push({ text, createdAt: now, updatedAt: now, pinned: false });
        showToast('메모에 저장했어요.');
    } catch (e) {
        console.error('메모 저장 실패:', e);
        alert('메모를 저장하지 못했습니다. (관리자가 새 보안 규칙을 게시했는지 확인해 주세요)');
    }
}

// ==========================================
// 🏷️ 방 이름: 나만 보는 이름(rooms/{방}/customTitles/{내 아이디}) > 나와의 채팅 > 1:1이면 상대 이름 > 방 제목
// 1:1 방에 사람이 더 들어왔거나(초대) 내가 없는 방(관리자 보기)이면 사람 이름들을 이어서 보여 줌.
// ==========================================
const ROOM_TITLE_MAX = 30;
function personName(room, uid) {
    const info = (room && room.membersInfo) || {};
    return String((usersCache[uid] && usersCache[uid].name) || (typeof info[uid] === 'string' ? info[uid] : '') || uid);
}
function roomMemberIdList(room) {
    const ids = new Set();
    if (room && room.members && typeof room.members === 'object') Object.keys(room.members).forEach(k => ids.add(k));
    if (room && room.membersInfo && typeof room.membersInfo === 'object') Object.keys(room.membersInfo).forEach(k => ids.add(k));
    return [...ids];
}
function directPartnerId(room) {
    if (!room || !room.isDirect || room.isSelf === true || !currentUser) return null;
    const ids = roomMemberIdList(room);
    const others = ids.filter(id => id !== currentUser.id);
    return (ids.includes(currentUser.id) && others.length === 1) ? others[0] : null;
}
function joinNames(names) {
    return names.length > 3 ? `${names.slice(0, 3).join(', ')} 외 ${names.length - 3}명` : names.join(', ');
}
function roomDisplayName(room) {
    if (!room) return '대화방';
    const me = currentUser && currentUser.id;
    const custom = me && room.customTitles && typeof room.customTitles[me] === 'string' ? room.customTitles[me].trim() : '';
    if (custom) return custom.slice(0, ROOM_TITLE_MAX);
    if (room.isSelf === true) return '나와의 채팅';
    if (room.isDirect) {
        const pid = directPartnerId(room);
        if (pid) return personName(room, pid);
        const ids = roomMemberIdList(room);
        const others = ids.filter(id => id !== me);
        if (ids.includes(me) && !others.length) return '대화 상대가 나간 방';
        return joinNames((ids.includes(me) ? others : ids).map(id => personName(room, id))) || String(room.title || '대화방');
    }
    return String(room.title || '대화방');
}

function openRenameRoom() {
    if (!currentRoomId || !currentRoomData) return;
    const modal = document.getElementById('rename-modal');
    if (!modal) return;
    const room = currentRoomData;
    const me = currentUser && currentUser.id;
    const hasCustom = !!(room.customTitles && me && room.customTitles[me]);
    const canAll = !room.isDirect && room.isSelf !== true;
    document.getElementById('rename-input').value = roomDisplayName(room);
    document.getElementById('rename-all-btn').style.display = canAll ? 'inline-flex' : 'none';
    document.getElementById('rename-reset-btn').style.display = hasCustom ? 'inline-flex' : 'none';
    document.getElementById('rename-hint').innerText = canAll
        ? '"나에게만"은 내 화면에서만, "모두에게"는 방 사람 모두의 화면에서 바뀌어요.'
        : '1:1 대화방 이름은 내 화면에서만 바뀌어요.';
    modal.style.display = 'flex';
    setTimeout(() => document.getElementById('rename-input')?.select(), 50);
}
function closeRenameRoom() {
    const modal = document.getElementById('rename-modal');
    if (modal) modal.style.display = 'none';
}
async function saveRoomName(forAll) {
    if (!currentRoomId || !currentUser || !currentRoomData) return;
    const name = (document.getElementById('rename-input')?.value || '').trim().slice(0, ROOM_TITLE_MAX);
    if (!name) return alert('방 이름을 적어 주세요.');
    const roomId = currentRoomId;
    try {
        if (forAll) {
            if (currentRoomData.isDirect || currentRoomData.isSelf === true) return;
            await database.ref(`rooms/${roomId}`).update({ title: name, [`customTitles/${currentUser.id}`]: null });
            await database.ref(`messages/${roomId}`).push({
                senderId: 'system', senderName: '시스템',
                text: `${currentUser.name}님이 방 이름을 '${name}'(으)로 바꿨습니다.`, timestamp: Date.now()
            });
            showToast('모두에게 방 이름을 바꿨어요.');
        } else {
            await database.ref(`rooms/${roomId}/customTitles/${currentUser.id}`).set(name);
            showToast('내 화면에서 방 이름을 바꿨어요.');
        }
        closeRenameRoom();
    } catch (e) {
        console.error('방 이름 바꾸기 실패:', e);
        alert('방 이름을 바꾸지 못했습니다.');
    }
}
async function resetRoomName() {
    if (!currentRoomId || !currentUser) return;
    try {
        await database.ref(`rooms/${currentRoomId}/customTitles/${currentUser.id}`).remove();
        showToast('원래 이름으로 되돌렸어요.');
        closeRenameRoom();
    } catch (e) {
        console.error('방 이름 되돌리기 실패:', e);
    }
}

// 📝 나와의 채팅(rooms/{방}.isSelf = true, 사람은 나 하나).
// 방 정보(rooms)는 회원 누구나 읽을 수 있으므로, 나와의 채팅의 방 미리보기에는 글 내용을 적지 않습니다.
const SELF_PREVIEW = '📝 나에게 보낸 메시지';
function isSelfRoom(roomId) {
    if (!roomId) return false;
    if (roomId === currentRoomId && currentRoomData) return currentRoomData.isSelf === true;
    const it = roomListCache.find(r => r.roomId === roomId);
    return !!(it && it.room.isSelf === true);
}
// 대화 목록 미리보기 앞의 보낸 사람("엄마: …"): 단체방에서만, 마지막 글을 사람이 보냈을 때만(lastSenderAt === lastTimestamp)
function lastSenderFields(ts) {
    return currentUser ? { lastSenderId: currentUser.id, lastSenderAt: ts } : {};
}
function previewSenderPrefix(room) {
    if (!room || room.isSelf === true || !room.lastSenderId || room.lastSenderAt !== room.lastTimestamp || room.lastSenderId === 'system') return '';
    const ids = room.members ? Object.keys(room.members).filter(k => room.members[k]) : [];
    if (room.isDirect && ids.length <= 2) return '';
    if (currentUser && room.lastSenderId === currentUser.id) return '나: ';
    const fallback = room.membersInfo && typeof room.membersInfo[room.lastSenderId] === 'string' ? room.membersInfo[room.lastSenderId] : '';
    const name = displayNameOf(room.lastSenderId, fallback);
    return name ? `${name}: ` : '';
}
function roomPreview(roomId, text) {
    return isSelfRoom(roomId) ? SELF_PREVIEW : text;
}
function findSelfRoomId(roomsObj) {
    if (!currentUser) return null;
    if (roomsObj) {
        const k = Object.keys(roomsObj).find(id => { const r = roomsObj[id] || {}; return r.isSelf === true && r.createdBy === currentUser.id && r.members && r.members[currentUser.id]; });
        return k || null;
    }
    const it = roomListCache.find(r => r.room.isSelf === true && r.room.createdBy === currentUser.id);
    return it ? it.roomId : null;
}
async function ensureSelfRoom() {
    if (!currentUser) return null;
    let id = findSelfRoomId();
    if (!id) {
        const snap = await database.ref('rooms').once('value');
        id = findSelfRoomId(snap.val() || {});
    }
    if (id) return id;
    const now = Date.now();
    const ref = database.ref('rooms').push();
    await ref.set({
        title: '나와의 채팅',
        createdBy: currentUser.id,
        createdAt: now,
        lastMessage: '나와의 채팅이 만들어졌어요.',
        lastTimestamp: now,
        isSelf: true,
        members: { [currentUser.id]: true },
        membersInfo: { [currentUser.id]: currentUser.name },
        membersJoinedAt: { [currentUser.id]: now }
    });
    return ref.key;
}
async function openSelfChat() {
    try {
        const id = await ensureSelfRoom();
        if (id) enterChatRoom(id, '나와의 채팅');
    } catch (e) {
        console.error('나와의 채팅 열기 실패:', e);
        alert('나와의 채팅을 열지 못했습니다.');
    }
}

async function startDirectChat(targetId, targetName) {
    if (!currentUser) return;
    if (targetId === currentUser.id) return openSelfChat();

    try {
        const snapshot = await database.ref('rooms').once('value');
        let existingRoomId = null;

        if (snapshot.exists()) {
            snapshot.forEach((child) => {
                const room = child.val();
                // 진짜 1:1 방만(두 사람만 있는 방). 초대로 3명 이상이 된 예전 1:1 방은 고르지 않음
                const ids = roomMemberIdList(room);
                if (room.isDirect && room.isSelf !== true && ids.length === 2 && ids.includes(currentUser.id) && ids.includes(targetId)
                    && room.members && room.members[currentUser.id] && room.members[targetId]) {
                    existingRoomId = child.key;
                }
            });
        }

        if (existingRoomId) {
            enterChatRoom(existingRoomId, targetName);
            return;
        }

        const now = Date.now();
        const newRoomRef = database.ref('rooms').push();
        const membersObj = {}; membersObj[currentUser.id] = true; membersObj[targetId] = true;
        const membersInfoObj = {}; membersInfoObj[currentUser.id] = currentUser.name; membersInfoObj[targetId] = targetName;
        
        // 🛠️ [수정] 1:1 대화방 생성 시 참여 시각(membersJoinedAt) 기록
        const membersJoinedAtObj = {}; 
        membersJoinedAtObj[currentUser.id] = now; 
        membersJoinedAtObj[targetId] = now;

        await newRoomRef.set({
            title: `${currentUser.name}, ${targetName}`,
            createdBy: currentUser.id,
            createdAt: now,
            lastMessage: "1:1 대화방이 생성되었습니다.",
            lastTimestamp: now,
            isDirect: true,
            members: membersObj,
            membersInfo: membersInfoObj,
            membersJoinedAt: membersJoinedAtObj
        });

        enterChatRoom(newRoomRef.key, targetName);
    } catch (err) {
        console.error("1:1 대화 연결 실패:", err);
    }
}

// ==========================================
// 💬 대화방 입장 및 조작
// ==========================================

function attemptEnterRoom(roomId, roomTitle, roomPassword) {
    if (roomPassword) {
        pendingRoom = { id: roomId, title: roomTitle, password: roomPassword };
        const input = document.getElementById('room-enter-pw');
        if (input) input.value = '';
        const modal = document.getElementById('password-modal');
        if (modal) modal.style.display = 'flex';
    } else {
        enterChatRoom(roomId, roomTitle);
    }
}

async function verifyAndEnterRoom() {
    const inputPw = document.getElementById('room-enter-pw')?.value?.trim();
    if (!pendingRoom || !currentUser) return closePasswordModal();
    if (!inputPw) return alert("비밀번호를 입력해 주세요.");

    try {
        const hashedInputPw = await sha256(inputPw);
        if (hashedInputPw === pendingRoom.password) {
            const targetId = pendingRoom.id;
            const targetTitle = pendingRoom.title;
            closePasswordModal();
            enterChatRoom(targetId, targetTitle);
        } else {
            alert("비밀번호가 일치하지 않습니다.");
        }
    } catch (e) {
        console.error("비밀번호 검증 오류:", e);
    }
}

function closePasswordModal() {
    const modal = document.getElementById('password-modal');
    if (modal) modal.style.display = 'none';
    pendingRoom = null;
}

async function enterChatRoom(roomId, roomTitle) {
    if (!currentUser) return;

    if (currentRoomId) {
        setTypingStatus(false);
        database.ref(`messages/${currentRoomId}`).off();
        if (typingListener) database.ref(`rooms/${currentRoomId}/typing`).off('value', typingListener);
    }

    currentRoomId = roomId;
    cancelReply();
    updateLastReadTimestamp(roomId);

    document.querySelectorAll('.chat-room-item').forEach(item => item.classList.remove('active-room'));
    const activeItem = document.getElementById(`room-item-${roomId}`);
    if (activeItem) activeItem.classList.add('active-room');

    document.getElementById('main-layout')?.classList.add('in-room');
    closeChatMenu();
    closeMessageSearch();
    closeStickerPanel();
    startRoomLiveListener(roomId);
    applyRoomBackground(roomId);
    renderScheduledBar();

    const inputEl = document.getElementById('chat-input-text');
    hideMentionSuggest();
    if (inputEl && !inputEl.dataset.typingBound) {
        inputEl.addEventListener('input', handleTyping);
        inputEl.addEventListener('input', updateMentionSuggest);
        inputEl.addEventListener('blur', () => setTimeout(hideMentionSuggest, 150));
        inputEl.dataset.typingBound = "true";
    }

    try {
        const roomSnap = await database.ref(`rooms/${roomId}`).once('value');
        let displayTitle = roomTitle;
        let isOwner = false;

        if (roomSnap.exists()) {
            const room = roomSnap.val();
            currentRoomReadStatus = room.readStatus || {};
            currentRoomMembers = room.membersInfo || room.members || {};
            currentRoomMembersJoinedAt = room.membersJoinedAt || {}; // 🛠️ [수정] 대화방 멤버별 입장 시각 불러오기

            if (room.createdBy === currentUser.id) isOwner = true;
            displayTitle = roomDisplayName(room);
        }

        const titleEl = document.getElementById('chat-room-title');
        if (titleEl) titleEl.innerText = displayTitle || '대화방';
        const subEl = document.getElementById('chat-room-sub');
        const memberCount = Object.keys(currentRoomMembers || {}).length;
        const partnerUid = Object.keys(currentRoomMembers || {}).find(id => currentUser && id !== currentUser.id);
        const partnerStatus = (memberCount === 2 && partnerUid) ? getUserStatus(partnerUid) : '';
        const selfRoom = !!(roomSnap.exists() && roomSnap.val().isSelf === true);
        if (subEl) subEl.innerText = selfRoom ? '나만 보는 대화방 · 메모·사진·파일 보관' : (partnerStatus || (memberCount ? `${memberCount}명` : ''));

        const headerActions = document.getElementById('chat-header-actions');
        if (headerActions) {
            const exitItem = isOwner
                ? `<button class="menu-item danger" onclick="closeChatMenu(); deleteChatRoom(${jsArg(currentRoomId)})"><i class="fa-solid fa-trash-can"></i>대화방 삭제</button>`
                : `<button class="menu-item danger" onclick="closeChatMenu(); leaveChatRoom()"><i class="fa-solid fa-right-from-bracket"></i>대화방 나가기</button>`;

            headerActions.innerHTML = `
                <button class="icon-btn" onclick="toggleScheduleModal()" aria-label="일정" title="일정"><i class="fa-regular fa-calendar"></i></button>
                <button class="icon-btn" onclick="toggleChatMenu(event)" aria-label="메뉴" title="메뉴"><i class="fa-solid fa-ellipsis"></i></button>
                <div id="chat-menu" class="menu hidden" role="menu">
                    ${selfRoom ? '' : '<button class="menu-item" onclick="closeChatMenu(); toggleInviteMemberModal()"><i class="fa-solid fa-user-plus"></i>대화상대 초대</button>'}
                    <button class="menu-item" onclick="closeChatMenu(); openNoticeEditor()"><i class="fa-solid fa-bullhorn"></i>공지 쓰기</button>
                    <button class="menu-item" onclick="closeChatMenu(); openPollCreator()"><i class="fa-solid fa-square-poll-horizontal"></i>투표 만들기</button>
                    <button class="menu-item" onclick="closeChatMenu(); openChecklist()"><i class="fa-solid fa-list-check"></i>체크리스트</button>
                    <button class="menu-item" onclick="closeChatMenu(); openMessageSearch()"><i class="fa-solid fa-magnifying-glass"></i>대화 검색</button>
                    <button class="menu-item" onclick="closeChatMenu(); openGallery()"><i class="fa-regular fa-images"></i>사진 모아보기</button>
                    <button class="menu-item" onclick="closeChatMenu(); openRenameRoom()"><i class="fa-solid fa-pen"></i>방 이름 바꾸기</button>
                    <button class="menu-item" onclick="closeChatMenu(); openBackgroundPicker()"><i class="fa-solid fa-palette"></i>배경 바꾸기</button>
                    <button class="menu-item" onclick="closeChatMenu(); toggleScheduleModal()"><i class="fa-regular fa-calendar"></i>함께 보는 일정</button>
                    <div class="menu-sep"></div>
                    ${exitItem}
                </div>
            `;
        }

        document.getElementById('no-chat-selected').style.display = 'none';
        document.getElementById('active-chat-view').style.display = 'flex';

        listenMessages(currentRoomId);
        listenTypingStatus(currentRoomId);
    } catch (err) {
        console.error("방 진입 실패:", err);
    }
}

// 💬 메시지 리스너 (수정: 입장 시점 필터링 + 날짜 구분선 + 안 읽은 수 표시 + 🔔 소리/팝업 알림 연동)
// 📜 이전 대화 더 보기: 처음엔 최근 100개, 위로 올리면 100개씩 더(최대 1000개)
const MESSAGE_PAGE = 100;
const MESSAGE_MAX = 1000;
let messageLimit = MESSAGE_PAGE;
let messagesHaveMore = false;
let loadingOlder = false;

function loadOlderMessages() {
    if (!currentRoomId || loadingOlder || !messagesHaveMore || messageLimit >= MESSAGE_MAX) return;
    loadingOlder = true;
    messageLimit = Math.min(MESSAGE_MAX, messageLimit + MESSAGE_PAGE);
    const btn = document.getElementById('load-older-btn');
    if (btn) { btn.disabled = true; btn.innerText = '불러오는 중…'; }
    listenMessages(currentRoomId, true);
}

(function bindOlderScroll() {
    document.addEventListener('scroll', (e) => {
        const box = e.target;
        if (!box || box.id !== 'msg-box') return;
        if (box.scrollTop < 40 && messagesHaveMore && !loadingOlder && !isMessageSearchOpen()) loadOlderMessages();
    }, true);
})();

function listenMessages(roomId, keepLimit) {
    const msgBox = document.getElementById('msg-box');
    if (!msgBox) return;
    if (!keepLimit) { messageLimit = MESSAGE_PAGE; loadingOlder = false; }

    const msgRef = database.ref(`messages/${roomId}`);
    msgRef.off();

    // 🔔 대화방 진입 시각 및 중복 알림 방지용 Set
    const roomListenTime = Date.now();
    const notifiedMsgIds = new Set();
    let firstRender = true;
    const limit = messageLimit;

    // 하나 더 받아서 "더 이전 대화가 있는지" 알아냅니다.
    msgRef.limitToLast(limit + 1).on('value', (snapshot) => {
        if (currentRoomId === roomId) {
            updateLastReadTimestamp(roomId);
        }

        // 스크롤 위치: 처음·아래쪽을 보던 중이면 맨 아래로, 이전 대화를 불러온 경우엔 보던 자리 그대로
        const prevHeight = msgBox.scrollHeight, prevTop = msgBox.scrollTop;
        const nearBottom = prevHeight - prevTop - msgBox.clientHeight < 150;
        const olderLoad = loadingOlder;

        msgBox.innerHTML = '';
        if (!snapshot.exists()) { messagesHaveMore = false; loadingOlder = false; return; }

        const visible = [];

        // 🛠️ 유저가 대화방에 들어온 시각(myJoinedAt) 계산
        const myJoinedAt = (currentUser && currentRoomMembersJoinedAt[currentUser.id]) 
            ? currentRoomMembersJoinedAt[currentUser.id] 
            : 0;

        const children = [];
        snapshot.forEach((child) => { children.push(child); });
        messagesHaveMore = false;
        if (children.length > limit) {
            const extra = children.shift().val() || {};
            // 내가 들어오기 전 메시지는 어차피 안 보이므로 "더 있음"으로 치지 않음
            messagesHaveMore = limit < MESSAGE_MAX && !(myJoinedAt > 0 && (extra.timestamp || 0) < myJoinedAt && extra.senderId !== 'system');
        }

        children.forEach((child) => {
            const msg = child.val();
            const msgId = child.key;

            // 🛠️ 유저의 입장 시점(myJoinedAt) 이전의 과거 대화 메시지는 렌더링하지 않음
            if (msg.senderId !== 'system' && myJoinedAt > 0 && msg.timestamp < myJoinedAt) {
                return;
            }

            // 🛠️ 내 ID와 내 이름(nickname) 모두 추출
            const myId = currentUser ? (typeof currentUser === 'object' ? (currentUser.id || currentUser.uid || '') : currentUser) : '';
            const myName = currentUser && typeof currentUser === 'object' ? currentUser.name : '';

            // 🛠️ DB에 ID로 저장되었든 이름으로 저장되었든 둘 중 하나라도 맞으면 내 메시지로 처리
            const isMe = Boolean(currentUser && (msg.senderId === myId || msg.senderId === myName));
            const isSystem = msg.senderId === 'system';

            // 🔔 ==========================================
            // [핵심 추가] 방에 진입한 이후 도착한 상대방의 새 메시지일 때 소리 + 팝업 알림 실행
            // ==========================================
            // 🎉 축하 말이 담긴 새 메시지가 오면(내가 보낸 것 포함) 꽃가루 효과
            if (!isSystem && !msg.isDeleted && msg.timestamp >= roomListenTime && !celebratedMsgIds.has(msgId)) {
                celebratedMsgIds.add(msgId);
                if (isCelebrationText(msg.text)) setTimeout(launchConfetti, 50);
            }

            const mentionsMe = mentionsUser(msg, currentUser && currentUser.id);
            if (!isMe && !isSystem && msg.timestamp >= roomListenTime && !notifiedMsgIds.has(msgId) && isRoomMuted(currentRoomId) && !mentionsMe) {
                notifiedMsgIds.add(msgId); // 알림 끈 방: 본 것으로만 기록(나중에 켜도 지난 메시지는 울리지 않음)
            }
            if (!isMe && !isSystem && msg.timestamp >= roomListenTime && !notifiedMsgIds.has(msgId)) {
                notifiedMsgIds.add(msgId);

                // 🔊 1) 소리 재생
                playNotificationSound();

                // 📱 2) 팝업 알림 (PC & 안드로이드 완벽 대응)
        if ('Notification' in window && Notification.permission === 'granted') {
            const notifyBody = msg.text || (msg.type === 'image' ? '📷 사진을 보냈습니다.' : (msg.type === 'file' ? '📂 파일을 보냈습니다.' : (msg.type === 'location' ? '📍 위치를 보냈습니다.' : (msg.type === 'sticker' ? '😊 스티커를 보냈습니다.' : (msg.type === 'poll' ? `📊 투표: ${pollQuestion(msg)}` : (msg.type === 'checklist' ? `📋 체크리스트: ${String(msg.title || '')}` : '새 메시지가 도착했습니다.'))))));
            const title = mentionsMe ? `${msg.senderName || '누군가'}님이 나를 불렀어요` : `${msg.senderName || '새 메시지'}님의 메시지`;
            const options = {
                body: notifyBody,
                icon: './icons/icon-192.png',
                badge: './icons/icon-192.png',
                tag: msgId,
                vibrate: [200, 100, 200],
                data: { url: window.location.origin + window.location.pathname }
            };

            // 안드로이드 크롬은 반드시 ServiceWorkerReady를 통해 showNotification을 호출해야 합니다.
            if ('serviceWorker' in navigator) {
                navigator.serviceWorker.ready.then((reg) => {
                    reg.showNotification(title, options);
                }).catch((err) => {
                    console.warn('Service Worker 알림 출력 실패:', err);
                });
            } else {
                // SW를 지원하지 않는 환경(옛날 PC 브라우저 등) 백업
                try {
                    const notification = new Notification(title, options);
                    notification.onclick = () => {
                        window.focus();
                        notification.close();
                    };
                } catch (e) {
                    console.warn('Notification 실행 실패:', e);
                }
            }
        }
    }
                
            // ==========================================

            visible.push({ msg, msgId, isMe, isSystem });
        });

        // 같은 사람이 같은 분에 연달아 보낸 메시지는 묶어서, 이름·사진은 처음에만, 시간은 마지막에만 보여 줍니다.
        const minuteKey = (ts) => Math.floor((ts || 0) / 60000);
        let lastDateHeader = '';
        renderedMessages = {};

        // 📷 한 번에 보낸 사진 여러 장(같은 album 번호·같은 사람·연달아)은 첫 사진 자리에 바둑판으로 모아 보여 줍니다.
        const albumPhotos = {};
        const albumMembers = [];
        {
            const kept = [];
            visible.forEach((item) => {
                const m = item.msg;
                const src = (!m.isDeleted && m.type === 'image') ? msgImageSrc(m) : '';
                const head = kept[kept.length - 1];
                // 묶음 안에서 지운 사진은 자리만 빠짐(묶음이 나뉘지 않게)
                if (m.isDeleted && typeof m.album === 'string' && head && head.msg.album === m.album && head.msg.senderId === m.senderId && albumPhotos[head.msgId]) return;
                if (src && typeof m.album === 'string' && head && head.msg.album === m.album && head.msg.senderId === m.senderId && !head.msg.isDeleted && albumPhotos[head.msgId]
                    && albumPhotos[head.msgId].length < 30) {
                    albumPhotos[head.msgId].push({ id: item.msgId, src });
                    albumMembers.push({ item, src });
                    return;
                }
                if (src && typeof m.album === 'string') albumPhotos[item.msgId] = [{ id: item.msgId, src }];
                kept.push(item);
            });
            Object.keys(albumPhotos).forEach(k => { if (albumPhotos[k].length < 2) delete albumPhotos[k]; });
            visible.length = 0;
            kept.forEach(x => visible.push(x));
        }
        albumMembers.forEach(({ item, src }) => {
            renderedMessages[item.msgId] = {
                senderName: displayNameOf(item.msg.senderId, item.msg.senderName), myReaction: null, text: '', imgSrc: src, mediaId: typeof item.msg.mediaId === 'string' ? item.msg.mediaId : '', timestamp: item.msg.timestamp || 0,
                searchText: '', noticeText: '', pollNotice: '', replyText: '사진', isMe: item.isMe, isDeleted: false, editable: false, forwardable: true
            };
        });

        visible.forEach((item, i) => {
            const { msg, msgId, isMe, isSystem } = item;
            const prev = visible[i - 1];
            const next = visible[i + 1];
            const dateHeaderStr = formatDateHeader(msg.timestamp);

            if (dateHeaderStr && dateHeaderStr !== lastDateHeader) {
                const dateDiv = document.createElement('div');
                dateDiv.className = 'date-divider';
                dateDiv.innerHTML = `<span>${escapeHtml(dateHeaderStr)}</span>`;
                msgBox.appendChild(dateDiv);
                lastDateHeader = dateHeaderStr;
            }

            const msgDiv = document.createElement('div');
            msgDiv.id = `msg-${msgId}`;

            if (isSystem) {
                msgDiv.className = 'msg-system';
                msgDiv.innerHTML = `<span>${escapeHtml(msg.text || msg.content || '')}</span>`;
                msgBox.appendChild(msgDiv);
                return;
            }

            const sameGroupAsPrev = prev && !prev.isSystem && prev.msg.senderId === msg.senderId
                && minuteKey(prev.msg.timestamp) === minuteKey(msg.timestamp)
                && formatDateHeader(prev.msg.timestamp) === dateHeaderStr;
            const sameGroupAsNext = next && !next.isSystem && next.msg.senderId === msg.senderId
                && minuteKey(next.msg.timestamp) === minuteKey(msg.timestamp)
                && formatDateHeader(next.msg.timestamp) === dateHeaderStr;
            const sameSenderAsPrev = prev && !prev.isSystem && prev.msg.senderId === msg.senderId
                && formatDateHeader(prev.msg.timestamp) === dateHeaderStr;

            // 안 읽은 사람 수
            let unreadCount = 0;
            if (currentRoomMembers) {
                Object.keys(currentRoomMembers).forEach(memberId => {
                    if (memberId !== msg.senderId) {
                        const lastRead = currentRoomReadStatus[memberId] || 0;
                        if (lastRead < msg.timestamp) unreadCount++;
                    }
                });
            }

            let replyQuoteHtml = '';
            if (msg.replyTo && !msg.isDeleted) {
                replyQuoteHtml = `<div class="reply-quote"${msg.replyTo.id ? ` role="button" tabindex="0" title="원래 메시지로 가기" onclick="event.stopPropagation(); jumpToMessage(${jsArg(msg.replyTo.id)})"` : ''}><b>${escapeHtml(msg.replyTo.senderName || '')}</b><span>${escapeHtml(msg.replyTo.text || '')}</span></div>`;
            }

            let contentHtml = '';
            const imgSrc = msgImageSrc(msg);
            const isImageMsg = !!(msg.imageUrl || msg.type === 'image');

            if (msg.isDeleted) {
                contentHtml = `<div class="bubble deleted"><i class="fa-solid fa-ban"></i> 삭제된 메시지입니다.</div>`;
            } else if (isImageMsg && albumPhotos[msgId]) {
                const ph = albumPhotos[msgId];
                const shown = ph.slice(0, 9);
                contentHtml = `<div class="msg-album n${Math.min(shown.length, 9)}">${shown.map((p, k) =>
                    `<button class="album-tile bubble-target" data-msg-id="${escapeHtml(p.id)}" onclick="openRoomPhoto(${jsArg(p.id)})" aria-label="사진 ${k + 1}"><img src="${escapeHtml(p.src)}" alt="" loading="lazy">${(k === 8 && ph.length > 9) ? `<span class="album-more">+${ph.length - 9}</span>` : ''}</button>`).join('')}</div>`;
            } else if (isImageMsg) {
                contentHtml = imgSrc
                    ? `<img class="msg-image bubble-target" src="${escapeHtml(imgSrc)}" alt="사진" onclick="openRoomPhoto(${jsArg(msgId)})">`
                    : `<div class="bubble deleted"><i class="fa-regular fa-image"></i> 사진을 표시할 수 없습니다.</div>`;
            } else if (msg.type === 'location') {
                contentHtml = renderLocationBubble(msg);
            } else if (msg.type === 'sticker') {
                contentHtml = renderSticker(msg.sticker);
            } else if (msg.type === 'poll') {
                contentHtml = renderPoll(msgId, msg, isMe);
            } else if (msg.type === 'checklist') {
                contentHtml = `<div class="bubble bubble-target checklist-card" data-list="${escapeHtml(String(msg.listId || ''))}">${checklistCardInner(msg.listId, msg.title)}</div>`;
            } else if (!replyQuoteHtml && emojiOnlyCount(msg.text) > 0) {
                contentHtml = renderBigEmoji(msg.text);
            } else if (msg.type === 'file') {
                const ok = (typeof msg.fileData === 'string' && msg.fileData.startsWith('data:')) || (typeof msg.mediaId === 'string' && !!msg.mediaId);
                if (ok) fileStore[msgId] = { data: typeof msg.fileData === 'string' ? msg.fileData : '', mediaId: msg.mediaId || '', roomId: currentRoomId, name: msg.fileName || 'file' };
                contentHtml = `
                    <div class="bubble bubble-target tail msg-file">
                        <span class="file-ic"><i class="fa-solid ${fileIconClass(msg.fileName)}"></i></span>
                        <div class="file-info"><div class="file-name">${escapeHtml(msg.fileName || 'file')}</div>
                        <div class="file-size">${escapeHtml(formatBytes(msg.fileSize))}</div></div>
                        ${ok ? `<button class="file-dl" onclick="downloadFileMessage(${jsArg(msgId)})" aria-label="파일 내려받기" title="내려받기"><i class="fa-solid fa-download"></i></button>` : '<span class="muted">열 수 없음</span>'}
                    </div>`;
            } else {
                contentHtml = `<div class="bubble bubble-target tail">${replyQuoteHtml}<div class="bubble-text">${renderMessageText(msg)}</div></div>`;
            }

            renderedMessages[msgId] = {
                senderName: displayNameOf(msg.senderId, msg.senderName),
                myReaction: (msg.reactions && currentUser && REACTION_EMOJI[msg.reactions[currentUser.id]]) ? msg.reactions[currentUser.id] : null,
                text: msg.isDeleted ? '' : (msg.type === 'sticker' ? stickerChar(msg.sticker) : msg.type === 'location' ? locationCopyText(msg) : (msg.text || msg.content || '')),
                imgSrc: (!msg.isDeleted && isImageMsg && imgSrc) ? imgSrc : '',
                mediaId: (!msg.isDeleted && typeof msg.mediaId === 'string') ? msg.mediaId : '',
                timestamp: msg.timestamp || 0,
                searchText: msg.isDeleted ? '' : (msg.type === 'checklist' ? String(msg.title || '') : msg.type === 'poll' ? pollQuestion(msg) : String(msg.text || msg.fileName || '')),
                noticeText: (!msg.isDeleted && !msg.type && typeof msg.text === 'string') ? msg.text : '',
                pollNotice: (!msg.isDeleted && msg.type === 'poll') ? `📊 투표: ${pollQuestion(msg)} — 대화방에서 투표해 주세요` : '',
                replyText: msg.type === 'checklist' ? `📋 ${String(msg.title || '체크리스트')}` : msg.type === 'poll' ? `📊 ${pollQuestion(msg)}` : msg.type === 'sticker' ? `${stickerChar(msg.sticker)} 스티커` : msg.type === 'location' ? '📍 위치' : (msg.text || msg.fileName || (isImageMsg ? '사진' : '첨부 메시지')),
                isMe,
                isDeleted: !!msg.isDeleted,
                editable: isMe && !msg.isDeleted && !msg.type && typeof msg.text === 'string' && (Date.now() - (msg.timestamp || 0)) < EDIT_WINDOW_MS,
                forwardable: !msg.isDeleted && !isSystem && (!msg.type || ['image', 'location', 'sticker', 'file'].includes(msg.type)),
                memoText: (!msg.isDeleted && !isSystem && !msg.type && typeof msg.text === 'string') ? msg.text : ''
            };

            const showName = !isMe && !sameSenderAsPrev;
            const showAvatar = !isMe && !sameGroupAsPrev;
            const showTime = !sameGroupAsNext;
            const userColor = getUserAvatarColor(msg.senderId || 'unknown');

            msgDiv.className = `msg-row ${isMe ? 'me' : 'other'} ${sameGroupAsPrev ? 'cont' : ''}${(!isMe && !msg.isDeleted && mentionsUser(msg, currentUser && currentUser.id)) ? ' mention-me' : ''}`;
            msgDiv.dataset.msgId = msgId;
            msgDiv.dataset.ts = String(msg.timestamp || 0);
            msgDiv.dataset.senderId = String(msg.senderId || '');
            msgDiv.dataset.sender = isMe ? '나' : displayNameOf(msg.senderId, msg.senderName);
            msgDiv.innerHTML = `
                ${isMe ? '' : (showAvatar
                    ? avatarHtml(msg.senderId === 'system' ? '' : msg.senderId, displayNameOf(msg.senderId, msg.senderName || '알'), 'avatar-sm', true)
                    : '<div class="avatar-spacer"></div>')}
                <div class="msg-col">
                    ${showName ? `<div class="msg-name">${escapeHtml(displayNameOf(msg.senderId, msg.senderName))}</div>` : ''}
                    <div class="msg-line">
                        ${contentHtml}
                        <div class="msg-meta">
                            ${unreadCount > 0 ? `<button class="msg-unread" onclick="openReadReceipts(${jsArg(msgId)})" aria-label="안 읽은 사람 ${unreadCount}명">${unreadCount}</button>` : ''}
                            ${(msg.editedAt && !msg.isDeleted) ? '<span class="msg-edited">수정됨</span>' : ''}
                            ${showTime ? `<span class="msg-time">${escapeHtml(formatTime(msg.timestamp))}</span>` : ''}
                        </div>
                        ${msg.isDeleted ? '' : `<button class="msg-more" onclick="openMessageActions(${jsArg(msgId)})" aria-label="메시지 메뉴"><i class="fa-solid fa-ellipsis"></i></button>`}
                    </div>
                    ${msg.isDeleted ? '' : renderReactions(msgId, msg.reactions)}
                </div>
            `;
            msgBox.appendChild(msgDiv);
        });
        if (messagesHaveMore) {
            const more = document.createElement('div');
            more.className = 'load-older';
            more.innerHTML = '<button id="load-older-btn" onclick="loadOlderMessages()"><i class="fa-solid fa-chevron-up"></i> 이전 대화 더 보기</button>';
            msgBox.insertBefore(more, msgBox.firstChild);
        } else if (limit > MESSAGE_PAGE) {
            const top = document.createElement('div');
            top.className = 'load-older end';
            top.innerText = limit >= MESSAGE_MAX ? `최근 ${MESSAGE_MAX}개까지 볼 수 있어요` : '대화의 처음이에요';
            msgBox.insertBefore(top, msgBox.firstChild);
        }
        if (olderLoad) {
            msgBox.scrollTop = msgBox.scrollHeight - prevHeight + prevTop;
            loadingOlder = false;
        } else if (firstRender || nearBottom) {
            msgBox.scrollTop = msgBox.scrollHeight;
        } else {
            msgBox.scrollTop = prevTop;
        }
        firstRender = false;
        if (isMessageSearchOpen()) applyMessageSearch();
        if (pendingJumpId) continueJump();
    });
}

// ↩️ 답장 인용을 누르면 원래 메시지로 이동(안 불러온 예전 메시지면 이전 대화를 더 불러오며 찾음)
let pendingJumpId = null;
function findMessageRow(id) {
    const box = document.getElementById('msg-box');
    if (!box || !id) return null;
    const hit = Array.from(box.querySelectorAll('[data-msg-id]')).find((el) => el.dataset.msgId === id);
    return hit ? (hit.closest('.msg-row') || hit) : null;
}
function flashMessageRow(row) {
    row.scrollIntoView({ block: 'center', behavior: 'smooth' });
    row.classList.remove('msg-flash');
    void row.offsetWidth;
    row.classList.add('msg-flash');
    setTimeout(() => row.classList.remove('msg-flash'), 1800);
}
function jumpToMessage(id) {
    if (!id) return;
    if (isMessageSearchOpen() && typeof closeMessageSearch === 'function') closeMessageSearch();
    const row = findMessageRow(id);
    if (row && row.offsetParent !== null) { pendingJumpId = null; flashMessageRow(row); return; }
    if (messagesHaveMore && messageLimit < MESSAGE_MAX) {
        pendingJumpId = id;
        showToast('원래 메시지를 찾는 중…');
        loadOlderMessages();
        return;
    }
    pendingJumpId = null;
    showToast('원래 메시지를 찾을 수 없어요 (지워졌거나 너무 예전 메시지)');
}
function continueJump() {
    const id = pendingJumpId;
    const row = findMessageRow(id);
    if (row) { pendingJumpId = null; setTimeout(() => flashMessageRow(row), 50); return; }
    if (messagesHaveMore && messageLimit < MESSAGE_MAX) { setTimeout(() => { if (pendingJumpId === id) loadOlderMessages(); }, 50); return; }
    pendingJumpId = null;
    showToast('원래 메시지를 찾을 수 없어요 (지워졌거나 너무 예전 메시지)');
}

// ==========================================
// 🔍 대화 검색 (불러온 최근 100개 메시지 안에서)
// ==========================================
function isMessageSearchOpen() {
    const bar = document.getElementById('msg-search-bar');
    return !!bar && !bar.classList.contains('hidden');
}

function openMessageSearch() {
    const bar = document.getElementById('msg-search-bar');
    if (!bar) return;
    bar.classList.remove('hidden');
    const input = document.getElementById('msg-search-input');
    if (input) { input.value = ''; input.focus(); }
    applyMessageSearch();
}

function closeMessageSearch() {
    const bar = document.getElementById('msg-search-bar');
    if (bar) bar.classList.add('hidden');
    const input = document.getElementById('msg-search-input');
    if (input) input.value = '';
    applyMessageSearch();
}

// ==========================================
// 📣 @이름 부르기(멘션). 메시지에 mentions/{아이디}=true, @모두는 mentionAll=true
// ==========================================
const MENTION_ALL = '모두';
function roomMemberNames() {
    const out = [];
    Object.keys(currentRoomMembers || {}).forEach((uid) => {
        if (currentUser && uid === currentUser.id) return;
        const v = currentRoomMembers[uid];
        const name = (usersCache[uid] && usersCache[uid].name) || (typeof v === 'string' ? v : '');
        if (name) out.push({ uid, name: String(name) });
    });
    return out.sort((a, b) => b.name.length - a.name.length);
}
function collectMentions(text) {
    const t = String(text || '');
    const mentions = {};
    roomMemberNames().forEach(({ uid, name }) => { if (t.includes('@' + name)) mentions[uid] = true; });
    return { mentions: Object.keys(mentions).length ? mentions : null, all: t.includes('@' + MENTION_ALL) };
}
function mentionsUser(msg, uid) {
    if (!msg || !uid || msg.senderId === uid) return false;
    return msg.mentionAll === true || !!(msg.mentions && typeof msg.mentions === 'object' && msg.mentions[uid] === true);
}
// 글을 그릴 때: 부른 이름(@이름)은 강조, 나머지는 링크 처리. 원문을 먼저 나눠서 HTML이 섞이지 않게 합니다.
function renderMessageText(msg) {
    const raw = String(msg.text || msg.content || '');
    const names = [];
    if (msg.mentionAll === true) names.push(MENTION_ALL);
    if (msg.mentions && typeof msg.mentions === 'object') {
        Object.keys(msg.mentions).forEach((uid) => {
            const v = currentRoomMembers && currentRoomMembers[uid];
            const n = (usersCache[uid] && usersCache[uid].name) || (typeof v === 'string' ? v : '');
            if (n) names.push(String(n));
        });
    }
    if (!names.length) return linkifyText(raw);
    names.sort((a, b) => b.length - a.length);
    let out = '', i = 0, plainStart = 0;
    while (i < raw.length) {
        const hit = raw[i] === '@' ? names.find(n => raw.startsWith('@' + n, i)) : null;
        if (hit) {
            out += linkifyText(raw.slice(plainStart, i));
            const me = currentUser && (hit === MENTION_ALL || (usersCache[currentUser.id] && usersCache[currentUser.id].name === hit) || currentUser.name === hit);
            out += `<span class="mention${me ? ' me' : ''}">@${escapeHtml(hit)}</span>`;
            i += hit.length + 1;
            plainStart = i;
        } else i++;
    }
    return out + linkifyText(raw.slice(plainStart));
}

// 입력칸에서 @ 를 치면 방 사람 목록을 보여 줌
function updateMentionSuggest() {
    const input = document.getElementById('chat-input-text');
    const box = document.getElementById('mention-suggest');
    if (!input || !box) return;
    const before = input.value.slice(0, input.selectionStart == null ? input.value.length : input.selectionStart);
    const m = before.match(/(^|\s)@([^\s@]{0,12})$/);
    const isSelfRoomNow = isSelfRoom(currentRoomId);
    if (!m || isSelfRoomNow) return hideMentionSuggest();
    const q = m[2];
    const people = roomMemberNames().filter(p => p.name.startsWith(q) || p.name.includes(q)).slice(0, 8);
    const options = people.map(p => ({ label: p.name, uid: p.uid }));
    if (roomMemberNames().length > 1 && MENTION_ALL.startsWith(q)) options.push({ label: MENTION_ALL, uid: '' });
    if (!options.length) return hideMentionSuggest();
    box.innerHTML = '';
    options.forEach((o) => {
        const b = document.createElement('button');
        b.className = 'mention-option';
        b.innerHTML = o.uid ? avatarHtml(o.uid, o.label, 'avatar-sm', false) : '<span class="avatar avatar-sm mention-all-ic">@</span>';
        const span = document.createElement('span');
        span.innerText = o.uid ? o.label : '모두에게 (방 사람 전체)';
        b.appendChild(span);
        b.addEventListener('mousedown', (e) => e.preventDefault());
        b.addEventListener('click', () => insertMention(o.label));
        box.appendChild(b);
    });
    box.classList.remove('hidden');
}
function hideMentionSuggest() {
    document.getElementById('mention-suggest')?.classList.add('hidden');
}
function insertMention(name) {
    const input = document.getElementById('chat-input-text');
    if (!input) return;
    const pos = input.selectionStart == null ? input.value.length : input.selectionStart;
    const before = input.value.slice(0, pos).replace(/@([^\s@]{0,12})$/, '@' + name + ' ');
    input.value = before + input.value.slice(pos);
    input.focus();
    autoGrowInput();
    try { input.setSelectionRange(before.length, before.length); } catch (e) {}
    hideMentionSuggest();
}

// 글 속 인터넷 주소(http/https)를 누르면 새 창으로 열리게
const URL_RE = /https?:\/\/[^\s<>"'`]+/g;
function linkifyText(raw) {
    const s = String(raw || '');
    let out = '', last = 0;
    s.replace(URL_RE, (m, at) => {
        let url = m;
        const trail = url.match(/[.,!?)\]}'"…]+$/);
        if (trail) url = url.slice(0, -trail[0].length);
        out += escapeHtml(s.slice(last, at)) + `<a class="msg-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>`;
        last = at + url.length;
        return m;
    });
    return out + escapeHtml(s.slice(last));
}

function highlightText(raw, q) {
    if (!q) return linkifyText(raw);
    const lower = raw.toLowerCase();
    let out = '', i = 0;
    while (true) {
        const at = lower.indexOf(q, i);
        if (at < 0) break;
        out += escapeHtml(raw.slice(i, at)) + '<mark>' + escapeHtml(raw.slice(at, at + q.length)) + '</mark>';
        i = at + q.length;
    }
    return out + escapeHtml(raw.slice(i));
}

function applyMessageSearch() {
    const box = document.getElementById('msg-box');
    if (!box) return;
    const input = document.getElementById('msg-search-input');
    const q = isMessageSearchOpen() && input ? input.value.trim().toLowerCase() : '';
    const countEl = document.getElementById('msg-search-count');
    let hits = 0;

    box.querySelectorAll('.msg-row').forEach((row) => {
        const info = renderedMessages[row.dataset.msgId] || {};
        const raw = info.searchText || '';
        const match = !!q && raw.toLowerCase().includes(q);
        row.classList.toggle('search-hidden', !!q && !match);
        row.classList.toggle('search-hit', match);
        if (match) hits++;
        const textEl = row.querySelector('.bubble-text');
        if (textEl && raw) textEl.innerHTML = highlightText(raw, match ? q : '');
    });
    box.querySelectorAll('.date-divider, .msg-system').forEach((el) => el.classList.toggle('search-hidden', !!q));
    box.classList.toggle('searching', !!q);

    let empty = document.getElementById('msg-search-empty');
    if (q && hits === 0) {
        if (!empty) {
            empty = document.createElement('div');
            empty.id = 'msg-search-empty';
            empty.className = 'empty';
            box.appendChild(empty);
        }
        empty.innerText = '찾는 내용이 없어요. (불러온 메시지 안에서 찾습니다. 위로 올려 이전 대화를 더 불러오면 함께 찾아요)';
    } else if (empty) {
        empty.remove();
    }
    if (countEl) countEl.innerText = q ? `${hits}개` : '';
    if (q) box.scrollTop = box.scrollHeight;
}

// ==========================================
// 😊 큰 이모지 · 움직이는 스티커 · 공감 · 축하 효과
//  움직이는 이모지: Google Noto Emoji Animation (CC BY 4.0) — fonts.gstatic.com 에서 불러옴
// ==========================================
const NOTO_ANIM_BASE = 'https://fonts.gstatic.com/s/e/notoemoji/latest/';
const STICKER_GROUPS = [
    { label: '웃음', items: ['1f600', '1f602', '1f923', '1f605', '1f60a', '1f607', '1f60b', '1f92a', '1f60e', '1f929', '1f92d', '1f60c', '1f604', '1f601', '1f606', '1f609', '1f643', '1f61c', '1f61d', '1f911', '1fae0', '1f972'] },
    { label: '사랑', items: ['1f970', '1f60d', '1f618', '1f917', '2764_fe0f', '1f496', '1f339', '1f64c', '1f61a', '1f63b', '1f48b', '1f495', '1f49e', '1f493', '1f497', '1f498', '1f490', '1faf6'] },
    { label: '기분', items: ['1f914', '1f644', '1f62e', '1f632', '1f633', '1f62c', '1f924', '1f634', '1f62a', '1f97a', '1f625', '1f622', '1f62d', '1f620', '1f631', '1f610', '1f612', '1f614', '1f61e', '1f621', '1f624', '1f629', '1f630', '1f635', '1f975', '1f976', '1f974', '1f971', '1f922', '1f927', '1f912', '1f915', '1f648', '1f649', '1f64a', '1fae1', '1fae2', '1fae3'] },
    { label: '응원', items: ['1f44d', '1f44c', '1f44f', '1f64f', '1f4aa', '1f44b', '1f389', '1f973', '1f525', '1f4af', '2728', '1f91e', '1f91d', '1f44a', '270c_fe0f', '1f918', '1f919', '1f448', '1f449', '1f446', '1f447', '1f590_fe0f', '1f3c6', '1f947', '1f38a', '1f381', '1f388', '1f31f', '1f680', '1f308'] },
    { label: '동물', items: ['1f415', '1f426', '1f424', '1f425', '1f423', '1f413', '1f42e', '1f438', '1f40e', '1f989', '1f40c', '1f98b', '1f41d', '1f422', '1f419', '1f42c', '1f433', '1f984', '1f996', '1f43e'] },
    { label: '생활', items: ['2615', '1f37b', '1f942', '1f377', '1f382', '1f35c', '1f37f', '1f697', '23f0', '1f4a1', '1f327_fe0f', '2744_fe0f', '26c4', '1f383', '1f30d', '26a1', '1f4f8', '1f3b6', '1f4b8'] }
];
const STICKER_CODES = new Set(STICKER_GROUPS.flatMap(g => g.items));

function stickerChar(code) {
    if (!STICKER_CODES.has(code)) return '';
    return code.split('_').map(h => String.fromCodePoint(parseInt(h, 16))).join('');
}
function codeForEmoji(text) {
    const cps = Array.from(String(text || '').trim()).map(c => c.codePointAt(0).toString(16));
    const withVs = cps.join('_');
    if (STICKER_CODES.has(withVs)) return withVs;
    const noVs = cps.filter(c => c !== 'fe0f').join('_');
    if (STICKER_CODES.has(noVs)) return noVs;
    if (STICKER_CODES.has(noVs + '_fe0f')) return noVs + '_fe0f';
    return null;
}

function renderSticker(code) {
    if (!STICKER_CODES.has(code)) return `<div class="bubble deleted">스티커</div>`;
    const ch = stickerChar(code);
    return `<div class="sticker bubble-target"><img src="${NOTO_ANIM_BASE}${code}/512.webp" alt="${escapeHtml(ch)}" loading="lazy"
        onerror="this.replaceWith(Object.assign(document.createElement('span'), {className: 'sticker-fallback', textContent: this.alt}))"></div>`;
}

// 이모지만 1~3개인 글이면 그 개수, 아니면 0
const EMOJI_ONLY_RE = /^(?:(?:\p{Extended_Pictographic}|\p{Regional_Indicator}{2})(?:\uFE0F|\p{Emoji_Modifier})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)*\s*){1,3}$/u;
const EMOJI_UNIT_RE = /(?:\p{Extended_Pictographic}|\p{Regional_Indicator}{2})(?:\uFE0F|\p{Emoji_Modifier})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)*/gu;
function emojiOnlyCount(text) {
    const t = String(text || '').trim();
    if (!t || t.length > 40 || !EMOJI_ONLY_RE.test(t)) return 0;
    return (t.match(EMOJI_UNIT_RE) || []).length;
}

function renderBigEmoji(text) {
    const t = String(text).trim();
    const n = emojiOnlyCount(t);
    const code = n === 1 ? codeForEmoji(t) : null;
    if (code) return renderSticker(code); // 움직이는 이모지가 있으면 움직이게
    return `<div class="big-emoji n${n} bubble-target">${escapeHtml(t)}</div>`;
}

// 공감
const REACTION_EMOJI = { heart: '❤️', like: '👍', laugh: '😂', wow: '😮', sad: '😢' };
const REACTION_LABEL = { heart: '좋아요', like: '최고예요', laugh: '웃겨요', wow: '놀라워요', sad: '슬퍼요' };

function renderReactions(msgId, reactions) {
    if (!reactions || typeof reactions !== 'object') return '';
    const counts = {};
    let mine = null;
    Object.keys(reactions).forEach(uid => {
        const k = reactions[uid];
        if (!REACTION_EMOJI[k]) return;
        counts[k] = (counts[k] || 0) + 1;
        if (currentUser && uid === currentUser.id) mine = k;
    });
    const keys = Object.keys(REACTION_EMOJI).filter(k => counts[k]);
    if (!keys.length) return '';
    return `<div class="reactions">${keys.map(k =>
        `<button class="react-chip ${mine === k ? 'mine' : ''}" onclick="toggleReaction(${jsArg(msgId)}, ${jsArg(k)})" aria-label="${REACTION_LABEL[k]} ${counts[k]}">${REACTION_EMOJI[k]} <b>${counts[k]}</b></button>`).join('')}</div>`;
}

async function toggleReaction(msgId, kind) {
    if (!currentRoomId || !currentUser || !REACTION_EMOJI[kind] || !msgId) return;
    const info = renderedMessages[msgId];
    const ref = database.ref(`messages/${currentRoomId}/${msgId}/reactions/${currentUser.id}`);
    try {
        if (info && info.myReaction === kind) await ref.remove();
        else await ref.set(kind);
    } catch (e) {
        console.error('공감 저장 실패:', e);
    }
}

// 축하 효과
const CELEBRATION_RE = /(생일\s*축하|축하(해|합니다|드려|드립니다|해요)|congrat|happy\s*birthday|🎉|🎂|🥳)/i;
const celebratedMsgIds = new Set();
function isCelebrationText(text) {
    return typeof text === 'string' && CELEBRATION_RE.test(text);
}
function effectsEnabled() {
    try { if (localStorage.getItem('wm.effects') === 'off') return false; } catch (e) {}
    return !(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}
function launchConfetti() {
    if (!effectsEnabled()) return;
    const host = document.getElementById('main-chat-content') || document.body;
    let layer = document.getElementById('confetti-layer');
    if (layer) layer.remove();
    layer = document.createElement('div');
    layer.id = 'confetti-layer';
    layer.setAttribute('aria-hidden', 'true');
    const colors = ['#2E7D57', '#F2C14E', '#E0533F', '#5B6CC4', '#B5577E', '#4CAF80'];
    for (let i = 0; i < 70; i++) {
        const piece = document.createElement('i');
        piece.className = 'confetti';
        piece.style.left = (Math.random() * 100) + '%';
        piece.style.background = colors[i % colors.length];
        piece.style.animationDelay = (Math.random() * 0.6) + 's';
        piece.style.animationDuration = (1.8 + Math.random() * 1.4) + 's';
        piece.style.setProperty('--drift', ((Math.random() - 0.5) * 120) + 'px');
        piece.style.setProperty('--spin', (Math.random() * 720 - 360) + 'deg');
        layer.appendChild(piece);
    }
    host.appendChild(layer);
    setTimeout(() => layer.remove(), 3600);
}

function setEffects(on) {
    try { localStorage.setItem('wm.effects', on ? 'on' : 'off'); } catch (e) {}
    syncDisplayControls();
}

// 스티커 창
function togglePlusPanel() {
    const panel = document.getElementById('plus-panel');
    if (!panel) return;
    const willOpen = panel.classList.contains('hidden');
    closeStickerPanel();
    if (willOpen) {
        panel.classList.remove('hidden');
        document.getElementById('plus-btn')?.classList.add('active');
    }
}
function closePlusPanel() {
    document.getElementById('plus-panel')?.classList.add('hidden');
    document.getElementById('plus-btn')?.classList.remove('active');
}
function toggleStickerPanel() {
    const panel = document.getElementById('sticker-panel');
    if (!panel) return;
    closePlusPanel();
    if (!panel.dataset.built) buildStickerPanel(panel);
    panel.classList.toggle('hidden');
    document.getElementById('sticker-btn')?.classList.toggle('active', !panel.classList.contains('hidden'));
}
function closeStickerPanel() {
    closePlusPanel();
    document.getElementById('sticker-panel')?.classList.add('hidden');
    document.getElementById('sticker-btn')?.classList.remove('active');
}
function buildStickerPanel(panel) {
    const tabs = STICKER_GROUPS.map((g, i) => `<button class="sticker-tab ${i === 0 ? 'active' : ''}" data-tab="${i}">${escapeHtml(g.label)}</button>`).join('');
    const grids = STICKER_GROUPS.map((g, i) => `<div class="sticker-grid ${i === 0 ? '' : 'hidden'}" data-grid="${i}">${g.items.map(code =>
        `<button class="sticker-pick" data-code="${code}" aria-label="${escapeHtml(stickerChar(code))} 스티커 보내기">${escapeHtml(stickerChar(code))}</button>`).join('')}</div>`).join('');
    panel.innerHTML = `<div class="sticker-tabs">${tabs}</div>${grids}<div class="sticker-credit">움직이는 이모지: Google Noto Emoji (CC BY 4.0)</div>`;
    panel.querySelectorAll('.sticker-tab').forEach(t => t.addEventListener('click', () => {
        panel.querySelectorAll('.sticker-tab').forEach(x => x.classList.toggle('active', x === t));
        panel.querySelectorAll('.sticker-grid').forEach(g => g.classList.toggle('hidden', g.dataset.grid !== t.dataset.tab));
    }));
    panel.querySelectorAll('.sticker-pick').forEach(b => b.addEventListener('click', () => sendSticker(b.dataset.code)));
    panel.dataset.built = '1';
}

async function sendSticker(code) {
    if (!currentRoomId || !currentUser || !STICKER_CODES.has(code)) return;
    const roomId = currentRoomId;
    const now = Date.now();
    try {
        await database.ref(`messages/${roomId}`).push({
            senderId: currentUser.id,
            senderName: currentUser.name,
            type: 'sticker',
            sticker: code,
            timestamp: now
        });
        await database.ref(`rooms/${roomId}`).update({ lastMessage: `${stickerChar(code)} 스티커`, lastTimestamp: now, ...lastSenderFields(now) });
    } catch (e) {
        console.error('스티커 보내기 실패:', e);
        alert('스티커를 보내지 못했습니다.');
    }
}

// ==========================================
// 👀 방 정보 실시간 듣기(읽음·인원·공지·일정) + 읽은 사람 보기
// ==========================================
let roomLiveRef = null;
let roomLiveCb = null;
let currentRoomData = {};

function startRoomLiveListener(roomId) {
    noticeIndex = 0;
    shownNoticeId = null;
    newestNoticeId = null;
    stopRoomLiveListener();
    roomLiveRef = database.ref(`rooms/${roomId}`);
    roomLiveCb = roomLiveRef.on('value', (snap) => {
        if (roomId !== currentRoomId) return;
        const room = snap.val() || {};
        currentRoomData = room;
        currentRoomReadStatus = room.readStatus || {};
        currentRoomMembers = room.membersInfo || room.members || {};
        currentRoomMembersJoinedAt = room.membersJoinedAt || {};
        refreshUnreadMarks();
        if (typeof onRoomDataChanged === 'function') onRoomDataChanged(room);
    });
}

function stopRoomLiveListener() {
    if (roomLiveRef && roomLiveCb) roomLiveRef.off('value', roomLiveCb);
    roomLiveRef = null;
    roomLiveCb = null;
    currentRoomData = {};
}

function readersOf(msgId) {
    const row = document.getElementById(`msg-${msgId}`);
    if (!row) return null;
    const ts = Number(row.dataset.ts) || 0;
    const senderId = row.dataset.senderId;
    const read = [], unread = [];
    Object.keys(currentRoomMembers || {}).forEach((uid) => {
        if (uid === senderId) return;
        const name = (usersCache[uid] && usersCache[uid].name) || (typeof currentRoomMembers[uid] === 'string' ? currentRoomMembers[uid] : uid);
        ((currentRoomReadStatus[uid] || 0) >= ts ? read : unread).push({ uid, name });
    });
    return { read, unread };
}

// 메시지 옆 안 읽은 숫자만 새로 계산 (대화 전체를 다시 그리지 않음)
function refreshUnreadMarks() {
    const box = document.getElementById('msg-box');
    if (!box) return;
    box.querySelectorAll('.msg-row[data-msg-id]').forEach((row) => {
        const r = readersOf(row.dataset.msgId);
        if (!r) return;
        const meta = row.querySelector('.msg-meta');
        if (!meta) return;
        let mark = meta.querySelector('.msg-unread');
        const n = r.unread.length;
        if (n > 0) {
            if (!mark) {
                mark = document.createElement('button');
                mark.className = 'msg-unread';
                mark.onclick = () => openReadReceipts(row.dataset.msgId);
                meta.insertBefore(mark, meta.firstChild);
            }
            mark.textContent = String(n);
            mark.setAttribute('aria-label', `안 읽은 사람 ${n}명`);
        } else if (mark) {
            mark.remove();
        }
    });
}

function openReadReceipts(msgId) {
    const r = readersOf(msgId);
    if (!r) return;
    let sheet = document.getElementById('read-receipts-sheet');
    if (!sheet) {
        sheet = document.createElement('div');
        sheet.id = 'read-receipts-sheet';
        sheet.className = 'sheet-overlay';
        sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.style.display = 'none'; });
        document.body.appendChild(sheet);
    }
    const person = (p) => `<div class="receipt-person">${avatarHtml(p.uid, p.name, 'avatar-sm', false)}<span>${escapeHtml(p.name)}</span></div>`;
    sheet.innerHTML = `
        <div class="sheet" role="dialog" aria-label="읽은 사람">
            <div class="receipt-section"><div class="receipt-title">안 읽음 <b>${r.unread.length}</b></div>
                ${r.unread.length ? r.unread.map(person).join('') : '<div class="receipt-empty">모두 읽었어요 👍</div>'}</div>
            <div class="receipt-section"><div class="receipt-title">읽음 <b>${r.read.length}</b></div>
                ${r.read.length ? r.read.map(person).join('') : '<div class="receipt-empty">아직 아무도 읽지 않았어요</div>'}</div>
            <button class="sheet-btn cancel" onclick="document.getElementById('read-receipts-sheet').style.display='none'">닫기</button>
        </div>`;
    sheet.style.display = 'flex';
}

// ==========================================
// 📊 투표 (메시지 type:'poll' + question, options[2~6], votes/{아이디}=선택 번호, closed)
// ==========================================
const POLL_MAX_OPTIONS = 6;
const POLL_Q_MAX = 100;
const POLL_OPT_MAX = 40;

function pollQuestion(msg) {
    return typeof msg.question === 'string' ? msg.question.slice(0, POLL_Q_MAX) : '';
}
function pollOptions(msg) {
    const raw = Array.isArray(msg.options) ? msg.options : (msg.options && typeof msg.options === 'object' ? Object.values(msg.options) : []);
    return raw.slice(0, POLL_MAX_OPTIONS).map(o => (typeof o === 'string' ? o : '').slice(0, POLL_OPT_MAX));
}

function renderPoll(msgId, msg, isMe) {
    const q = pollQuestion(msg);
    const opts = pollOptions(msg);
    if (!q || opts.length < 2) return `<div class="bubble deleted">투표를 표시할 수 없습니다.</div>`;
    const votes = (msg.votes && typeof msg.votes === 'object') ? msg.votes : {};
    const counts = opts.map(() => []);
    let myVote = null;
    Object.keys(votes).forEach((uid) => {
        const i = votes[uid];
        if (!Number.isInteger(i) || i < 0 || i >= opts.length) return;
        const name = (usersCache[uid] && usersCache[uid].name) || (typeof currentRoomMembers[uid] === 'string' ? currentRoomMembers[uid] : uid);
        counts[i].push(name);
        if (currentUser && uid === currentUser.id) myVote = i;
    });
    const total = counts.reduce((a, c) => a + c.length, 0);
    const closed = msg.closed === true;
    const optHtml = opts.map((o, i) => {
        const n = counts[i].length;
        const pct = total ? Math.round(n * 100 / total) : 0;
        return `<button class="poll-opt ${myVote === i ? 'mine' : ''}" ${closed ? 'disabled' : ''} onclick="votePoll(${jsArg(msgId)}, ${i})">
            <span class="poll-bar" style="width:${pct}%"></span>
            <span class="poll-label">${myVote === i ? '<i class="fa-solid fa-circle-check"></i> ' : ''}${escapeHtml(o)}</span>
            <span class="poll-count">${n}</span>
            ${n ? `<span class="poll-names">${escapeHtml(counts[i].join(', '))}</span>` : ''}
        </button>`;
    }).join('');
    return `<div class="bubble bubble-target poll-card">
        <div class="poll-head"><i class="fa-solid fa-square-poll-horizontal"></i> 투표${closed ? ' <span class="tag">마감</span>' : ''}</div>
        <div class="poll-q">${escapeHtml(q)}</div>
        <div class="poll-opts">${optHtml}</div>
        <div class="poll-foot">${total}명 참여${closed ? ' · 마감됨' : (isMe ? ` · <button class="poll-close" onclick="closePoll(${jsArg(msgId)})">투표 마감</button>` : ' · 누르면 투표, 다시 누르면 취소')}</div>
    </div>`;
}

async function votePoll(msgId, idx) {
    if (!currentRoomId || !currentUser || !msgId) return;
    const ref = database.ref(`messages/${currentRoomId}/${msgId}/votes/${currentUser.id}`);
    try {
        const cur = (await ref.once('value')).val();
        if (cur === idx) await ref.remove(); else await ref.set(idx);
    } catch (e) {
        console.error('투표 실패:', e);
        alert('투표하지 못했습니다.');
    }
}

async function closePoll(msgId) {
    if (!currentRoomId || !confirm('투표를 마감할까요? 마감하면 더 이상 바꿀 수 없어요.')) return;
    try {
        await database.ref(`messages/${currentRoomId}/${msgId}`).update({ closed: true });
    } catch (e) {
        console.error('투표 마감 실패:', e);
    }
}

function openPollCreator() {
    if (!currentRoomId) return;
    const modal = document.getElementById('poll-modal');
    if (!modal) return;
    document.getElementById('poll-question').value = '';
    const list = document.getElementById('poll-options');
    list.innerHTML = '';
    addPollOption(); addPollOption();
    modal.style.display = 'flex';
}

function closePollCreator() {
    const modal = document.getElementById('poll-modal');
    if (modal) modal.style.display = 'none';
}

function addPollOption() {
    const list = document.getElementById('poll-options');
    if (!list) return;
    const n = list.querySelectorAll('input').length;
    if (n >= POLL_MAX_OPTIONS) return alert(`선택지는 ${POLL_MAX_OPTIONS}개까지 넣을 수 있어요.`);
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'field poll-option-input';
    input.maxLength = POLL_OPT_MAX;
    input.placeholder = `선택지 ${n + 1}`;
    list.appendChild(input);
    document.getElementById('poll-add-btn').style.display = n + 1 >= POLL_MAX_OPTIONS ? 'none' : 'inline-flex';
}

async function createPoll() {
    if (!currentRoomId || !currentUser) return;
    const question = (document.getElementById('poll-question').value || '').trim().slice(0, POLL_Q_MAX);
    const options = Array.from(document.querySelectorAll('#poll-options input')).map(i => i.value.trim().slice(0, POLL_OPT_MAX)).filter(Boolean);
    if (!question) return alert('무엇을 물어볼지 적어 주세요.');
    if (options.length < 2) return alert('선택지를 2개 이상 적어 주세요.');
    const roomId = currentRoomId;
    const now = Date.now();
    try {
        await database.ref(`messages/${roomId}`).push({
            senderId: currentUser.id,
            senderName: currentUser.name,
            type: 'poll',
            question,
            options,
            closed: false,
            timestamp: now
        });
        await database.ref(`rooms/${roomId}`).update({ lastMessage: roomPreview(roomId, `📊 투표: ${question}`), lastTimestamp: now, ...lastSenderFields(now) });
        closePollCreator();
    } catch (e) {
        console.error('투표 만들기 실패:', e);
        alert('투표를 만들지 못했습니다.');
    }
}

// ==========================================
// 📢 공지 (rooms/{방}/notice = {text, byId, byName, at})
// ==========================================
const NOTICE_MAX = 300;

function onRoomDataChanged(room) {
    const titleEl = document.getElementById('chat-room-title');
    if (titleEl && room) titleEl.innerText = roomDisplayName(room);
    renderNotice();
    updateChecklistViews();
    if (typeof renderEventBanner === 'function') renderEventBanner(room.schedules);
}

// ==========================================
// ⏰ 예약 메시지: scheduled/{내 아이디}/{id} = {roomId, text(1000자), sendAt, createdAt}
// 서버 기능(sendScheduledMessages)이 1분마다 시각이 된 것을 대화방에 보냄. 나만 읽고 쓸 수 있음.
// ==========================================
const SCHEDULED_TEXT_MAX = 1000;
let scheduledCache = {};
let scheduledListener = null;
function startScheduledListener() {
    if (scheduledListener || !currentUser) return;
    scheduledListener = database.ref(`scheduled/${currentUser.id}`).on('value', (snap) => {
        scheduledCache = snap.val() || {};
        renderScheduledBar();
        const modal = document.getElementById('sched-msg-modal');
        if (modal && modal.style.display === 'flex') renderScheduledList();
    }, (err) => { console.warn('예약 메시지 불러오기 실패:', err && err.code); });
}
function stopScheduledListener() {
    if (scheduledListener && currentUser) database.ref(`scheduled/${currentUser.id}`).off('value', scheduledListener);
    scheduledListener = null;
    scheduledCache = {};
}
function scheduledForRoom(roomId) {
    return Object.keys(scheduledCache).map(id => ({ id, ...(scheduledCache[id] || {}) }))
        .filter(x => x.roomId === roomId && typeof x.text === 'string' && typeof x.sendAt === 'number')
        .sort((a, b) => a.sendAt - b.sendAt);
}
function formatSendAt(ts) {
    const d = new Date(ts), now = new Date();
    const tm = formatTime(ts);
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    if (d.toDateString() === now.toDateString()) return `오늘 ${tm}`;
    if (d.toDateString() === tomorrow.toDateString()) return `내일 ${tm}`;
    return `${d.getMonth() + 1}월 ${d.getDate()}일 ${tm}`;
}
function renderScheduledBar() {
    const bar = document.getElementById('scheduled-bar');
    if (!bar) return;
    const n = currentRoomId ? scheduledForRoom(currentRoomId).length : 0;
    bar.classList.toggle('hidden', !n);
    if (n) bar.querySelector('span').innerText = `예약 메시지 ${n}개 · 다음 ${formatSendAt(scheduledForRoom(currentRoomId)[0].sendAt)}`;
}
function pad2(n) { return String(n).padStart(2, '0'); }
function openScheduledComposer() {
    if (!currentRoomId) return;
    const modal = document.getElementById('sched-msg-modal');
    if (!modal) return;
    const t = new Date(Date.now() + 60 * 60 * 1000);
    t.setMinutes(t.getMinutes() < 30 ? 30 : 60, 0, 0);
    const input = document.getElementById('chat-input-text');
    const textEl = document.getElementById('sched-msg-text');
    textEl.value = (input && input.value.trim() && !editingMsgId) ? input.value.trim().slice(0, SCHEDULED_TEXT_MAX) : '';
    document.getElementById('sched-msg-date').value = `${t.getFullYear()}-${pad2(t.getMonth() + 1)}-${pad2(t.getDate())}`;
    document.getElementById('sched-msg-time').value = `${pad2(t.getHours())}:${pad2(t.getMinutes())}`;
    renderScheduledList();
    modal.style.display = 'flex';
}
function closeScheduledComposer() {
    const modal = document.getElementById('sched-msg-modal');
    if (modal) modal.style.display = 'none';
}
function renderScheduledList() {
    const box = document.getElementById('sched-msg-list');
    if (!box) return;
    const items = currentRoomId ? scheduledForRoom(currentRoomId) : [];
    if (!items.length) { box.innerHTML = ''; return; }
    box.innerHTML = '<div class="pick-label" style="text-align:left">이 방에 예약한 메시지</div>';
    items.forEach((x) => {
        const row = document.createElement('div');
        row.className = 'sched-msg-row';
        row.innerHTML = `<div class="sched-msg-body"><div class="sched-msg-when"><i class="fa-regular fa-clock"></i> </div><div class="sched-msg-preview"></div></div>
            <button class="btn btn-secondary btn-sm">취소</button>`;
        row.querySelector('.sched-msg-when').append(formatSendAt(x.sendAt));
        row.querySelector('.sched-msg-preview').innerText = x.text.slice(0, 120);
        row.querySelector('button').onclick = () => cancelScheduledMessage(x.id);
        box.appendChild(row);
    });
}
async function saveScheduledMessage() {
    if (!currentRoomId || !currentUser) return;
    const text = (document.getElementById('sched-msg-text')?.value || '').trim().slice(0, SCHEDULED_TEXT_MAX);
    const date = document.getElementById('sched-msg-date')?.value || '';
    const time = document.getElementById('sched-msg-time')?.value || '';
    if (!text) return alert('보낼 내용을 적어 주세요.');
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date), tm = /^(\d{2}):(\d{2})$/.exec(time);
    if (!m || !tm) return alert('보낼 날짜와 시각을 골라 주세요.');
    const sendAt = new Date(+m[1], +m[2] - 1, +m[3], +tm[1], +tm[2], 0, 0).getTime();
    if (!(sendAt > Date.now() + 60 * 1000)) return alert('지금부터 1분 뒤 이후로 골라 주세요.');
    if (sendAt > Date.now() + 365 * 24 * 60 * 60 * 1000) return alert('1년 안으로 골라 주세요.');
    if (Object.keys(scheduledCache).length >= 50) return alert('예약 메시지는 50개까지 둘 수 있어요.');
    try {
        await database.ref(`scheduled/${currentUser.id}`).push({ roomId: currentRoomId, text, sendAt, createdAt: Date.now() });
        const input = document.getElementById('chat-input-text');
        if (input && input.value.trim() === text) input.value = '';
        document.getElementById('sched-msg-text').value = '';
        showToast(`${formatSendAt(sendAt)}에 보낼게요.`);
        closeScheduledComposer();
    } catch (e) {
        console.error('예약 실패:', e);
        alert('예약하지 못했습니다. (관리자가 새 보안 규칙을 게시했는지 확인해 주세요)');
    }
}
async function cancelScheduledMessage(id) {
    if (!currentUser || !confirm('이 예약 메시지를 취소할까요?')) return;
    try {
        await database.ref(`scheduled/${currentUser.id}/${id}`).remove();
    } catch (e) {
        console.error('예약 취소 실패:', e);
    }
}

// ==========================================
// 🎨 대화방 배경(이 기기에만 저장): localStorage 'wm.roomBg' = {방ID 또는 '*': 색 이름 | 'photo'}, 사진은 'wm.roomBgPhoto.{방ID 또는 *}'
// ==========================================
const ROOM_BG_COLORS = [
    { key: 'default', label: '기본' }, { key: 'sky', label: '하늘' }, { key: 'peach', label: '살구' }, { key: 'lavender', label: '보라' },
    { key: 'yellow', label: '노랑' }, { key: 'pink', label: '분홍' }, { key: 'cream', label: '크림' }, { key: 'gray', label: '회색' }
];
const ROOM_BG_KEYS = new Set(ROOM_BG_COLORS.map(c => c.key).concat(['photo']));
function readRoomBgMap() {
    try { const v = JSON.parse(localStorage.getItem('wm.roomBg') || '{}'); return (v && typeof v === 'object') ? v : {}; } catch (e) { return {}; }
}
function roomBgFor(roomId) {
    const map = readRoomBgMap();
    const own = map[roomId];
    if (own && ROOM_BG_KEYS.has(own)) return { key: own, scope: roomId };
    const all = map['*'];
    if (all && ROOM_BG_KEYS.has(all)) return { key: all, scope: '*' };
    return { key: 'default', scope: null };
}
function applyRoomBackground(roomId) {
    const view = document.getElementById('active-chat-view');
    if (!view) return;
    ROOM_BG_COLORS.forEach(c => view.classList.remove(`chatbg-${c.key}`));
    view.classList.remove('chatbg-photo');
    view.style.removeProperty('--chat-photo');
    const bg = roomBgFor(roomId);
    if (bg.key === 'photo') {
        let src = '';
        try { src = localStorage.getItem(`wm.roomBgPhoto.${bg.scope}`) || ''; } catch (e) {}
        if (src.startsWith('data:image/jpeg;base64,')) {
            view.classList.add('chatbg-photo');
            view.style.setProperty('--chat-photo', `url("${src}")`);
        }
    } else if (bg.key !== 'default') {
        view.classList.add(`chatbg-${bg.key}`);
    }
}
function saveRoomBg(key, photo) {
    if (!currentRoomId) return;
    const all = !!document.getElementById('bg-apply-all')?.checked;
    const scope = all ? '*' : currentRoomId;
    const map = readRoomBgMap();
    try {
        if (photo) localStorage.setItem(`wm.roomBgPhoto.${scope}`, photo);
        else localStorage.removeItem(`wm.roomBgPhoto.${scope}`);
        if (all) {
            // 모든 방에 적용: 방마다 따로 정한 것은 지움
            Object.keys(map).forEach(k => { if (k !== '*') { delete map[k]; try { localStorage.removeItem(`wm.roomBgPhoto.${k}`); } catch (e) {} } });
        }
        if (key === 'default' && !all) delete map[scope]; else map[scope] = key;
        localStorage.setItem('wm.roomBg', JSON.stringify(map));
    } catch (e) {
        console.error('배경 저장 실패:', e);
        return alert('이 휴대폰에 저장할 공간이 부족해서 배경 사진을 저장하지 못했어요. 다른 방의 배경 사진을 지우거나 색으로 골라 주세요.');
    }
    applyRoomBackground(currentRoomId);
    renderBackgroundPicker();
    showToast(all ? '모든 대화방 배경을 바꿨어요.' : '이 대화방 배경을 바꿨어요.');
}
function openBackgroundPicker() {
    if (!currentRoomId) return;
    const modal = document.getElementById('bg-modal');
    if (!modal) return;
    const cb = document.getElementById('bg-apply-all');
    if (cb) cb.checked = roomBgFor(currentRoomId).scope === '*';
    renderBackgroundPicker();
    modal.style.display = 'flex';
}
function closeBackgroundPicker() {
    const modal = document.getElementById('bg-modal');
    if (modal) modal.style.display = 'none';
}
function renderBackgroundPicker() {
    const box = document.getElementById('bg-swatches');
    if (!box || !currentRoomId) return;
    const cur = roomBgFor(currentRoomId).key;
    box.innerHTML = ROOM_BG_COLORS.map(c => `<button class="bg-swatch chatbg-${c.key} ${cur === c.key ? 'active' : ''}" data-key="${c.key}" aria-label="${c.label}"><span class="bg-swatch-color"></span><span class="bg-swatch-label">${c.label}</span></button>`).join('')
        + `<label for="bg-photo-input" class="bg-swatch ${cur === 'photo' ? 'active' : ''}" aria-label="사진"><span class="bg-swatch-color bg-swatch-photo"><i class="fa-regular fa-image"></i></span><span class="bg-swatch-label">사진</span></label>`;
    box.querySelectorAll('button.bg-swatch').forEach(b => b.addEventListener('click', () => saveRoomBg(b.dataset.key, null)));
}
async function onRoomBgPhotoPicked(input) {
    const file = input && input.files && input.files[0];
    input.value = '';
    if (!file) return;
    if (!file.type || !file.type.startsWith('image/')) return alert('사진 파일을 골라 주세요.');
    try {
        const img = await loadImageElement(await readFileAsDataURL(file));
        const scale = Math.min(1, 1080 / Math.max(img.naturalWidth, img.naturalHeight));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        saveRoomBg('photo', canvas.toDataURL('image/jpeg', 0.72));
    } catch (e) {
        console.error('배경 사진 읽기 실패:', e);
        alert('이 사진은 쓸 수 없습니다. 다른 사진을 골라 주세요.');
    }
}

// ==========================================
// 📋 가족 공용 체크리스트 (rooms/{방}/checklists/{id} = {title, createdBy, createdByName, createdAt, items/{id} = {text, done, by, byName, at, doneBy, doneByName}})
// 방 사람 누구나 항목 추가·체크·지우기. 방 정보 듣기(currentRoomData)로 실시간 반영.
// ==========================================
const CHECKLIST_TITLE_MAX = 50;
const CHECKLIST_ITEM_MAX = 100;
const CHECKLIST_ITEMS_LIMIT = 100;
let openChecklistId = null;
let justCreatedChecklist = null;

function roomChecklists() {
    const c = currentRoomData && currentRoomData.checklists;
    return (c && typeof c === 'object') ? c : {};
}
function checklistItems(list) {
    const it = list && list.items && typeof list.items === 'object' ? list.items : {};
    return Object.keys(it).map(id => ({ id, ...(it[id] || {}) }))
        .filter(x => typeof x.text === 'string')
        .sort((a, b) => ((a.done === true) - (b.done === true)) || ((a.at || 0) - (b.at || 0)));
}
function checklistCardInner(listId, fallbackTitle) {
    const list = roomChecklists()[listId];
    if (!currentRoomData) return `<div class="cl-head"><i class="fa-solid fa-list-check"></i> 체크리스트</div><div class="cl-title"></div><div class="cl-sub">불러오는 중…</div>`;
    if (!list) return `<div class="cl-head"><i class="fa-solid fa-list-check"></i> 체크리스트</div><div class="cl-title">${escapeHtml(String(fallbackTitle || ''))}</div><div class="cl-sub">지워진 체크리스트예요.</div>`;
    const items = checklistItems(list);
    const done = items.filter(x => x.done === true).length;
    const pct = items.length ? Math.round(done * 100 / items.length) : 0;
    const preview = items.slice(0, 4).map(x => `<li class="${x.done === true ? 'done' : ''}"><i class="fa-${x.done === true ? 'solid fa-square-check' : 'regular fa-square'}"></i><span>${escapeHtml(x.text.slice(0, CHECKLIST_ITEM_MAX))}</span></li>`).join('');
    return `<div class="cl-head"><i class="fa-solid fa-list-check"></i> 체크리스트</div>
        <div class="cl-title">${escapeHtml(String(list.title || '').slice(0, CHECKLIST_TITLE_MAX))}</div>
        <div class="cl-progress"><span style="width:${pct}%"></span></div>
        <div class="cl-sub">${items.length ? `${done} / ${items.length} 완료` : '아직 항목이 없어요'}</div>
        ${preview ? `<ul class="cl-preview">${preview}</ul>` : ''}${items.length > 4 ? `<div class="cl-sub">외 ${items.length - 4}개</div>` : ''}
        <button class="btn btn-soft btn-sm cl-open" onclick="openChecklist(${jsArg(String(listId || ''))})">열기</button>`;
}

function updateChecklistViews() {
    document.querySelectorAll('#msg-box .checklist-card').forEach(card => {
        card.innerHTML = checklistCardInner(card.dataset.list, card.querySelector('.cl-title')?.innerText);
    });
    const modal = document.getElementById('checklist-modal');
    if (modal && modal.style.display === 'flex') renderChecklistModal();
}

function openChecklist(listId) {
    if (!currentRoomId) return;
    openChecklistId = listId || null;
    const modal = document.getElementById('checklist-modal');
    if (!modal) return;
    renderChecklistModal();
    modal.style.display = 'flex';
}
function closeChecklist() {
    const modal = document.getElementById('checklist-modal');
    if (modal) modal.style.display = 'none';
    openChecklistId = null;
}

function renderChecklistModal() {
    const body = document.getElementById('checklist-body');
    const titleEl = document.getElementById('checklist-modal-title');
    const backBtn = document.getElementById('checklist-back');
    if (!body) return;
    const lists = roomChecklists();
    if (openChecklistId && !lists[openChecklistId]) {
        // 방금 만든 것은 방 정보가 따라올 때까지 잠깐 기다림
        if (justCreatedChecklist && justCreatedChecklist.id === openChecklistId && Date.now() - justCreatedChecklist.at < 5000) {
            body.innerHTML = '<div class="cl-sub">불러오는 중…</div>';
            return;
        }
        openChecklistId = null;
    }
    if (!openChecklistId) {
        titleEl.innerText = '체크리스트';
        backBtn.style.visibility = 'hidden';
        const ids = Object.keys(lists).sort((a, b) => (lists[b].createdAt || 0) - (lists[a].createdAt || 0));
        body.innerHTML = `<div class="cl-new"><input type="text" id="cl-new-title" class="field" maxlength="${CHECKLIST_TITLE_MAX}" placeholder="새 체크리스트 이름 (예: 설날 장보기)" onkeydown="if(event.key==='Enter') createChecklist()">
            <button class="btn btn-primary" onclick="createChecklist()">만들기</button></div>
            <div class="cl-list"></div>`;
        const box = body.querySelector('.cl-list');
        if (!ids.length) box.innerHTML = '<div class="empty"><i class="fa-solid fa-list-check"></i><strong>아직 체크리스트가 없어요</strong><span>장보기·준비물을 함께 적고 체크해 보세요.</span></div>';
        ids.forEach(id => {
            const items = checklistItems(lists[id]);
            const done = items.filter(x => x.done === true).length;
            const row = document.createElement('button');
            row.className = 'cl-row';
            row.innerHTML = `<i class="fa-solid fa-list-check"></i><span class="cl-row-title"></span><span class="cl-row-count">${done}/${items.length}</span><i class="fa-solid fa-chevron-right"></i>`;
            row.querySelector('.cl-row-title').innerText = String(lists[id].title || '').slice(0, CHECKLIST_TITLE_MAX);
            row.onclick = () => { openChecklistId = id; renderChecklistModal(); };
            box.appendChild(row);
        });
        return;
    }
    const list = lists[openChecklistId];
    titleEl.innerText = String(list.title || '').slice(0, CHECKLIST_TITLE_MAX);
    backBtn.style.visibility = 'visible';
    const items = checklistItems(list);
    const keepInput = document.getElementById('cl-new-item');
    const typed = keepInput ? keepInput.value : '';
    const hadFocus = keepInput && document.activeElement === keepInput;
    body.innerHTML = `<div class="cl-sub" style="margin-bottom:.5rem">${escapeHtml(String(list.createdByName || ''))} 님이 만듦 · ${items.filter(x => x.done === true).length} / ${items.length} 완료</div>
        <ul class="cl-items"></ul>
        <div class="cl-new"><input type="text" id="cl-new-item" class="field" maxlength="${CHECKLIST_ITEM_MAX}" placeholder="항목 추가 (예: 두부 2모)" onkeydown="if(event.key==='Enter') addChecklistItem()">
            <button class="btn btn-primary" onclick="addChecklistItem()" aria-label="항목 추가"><i class="fa-solid fa-plus"></i></button></div>
        <div class="cl-actions">
            <button class="btn btn-secondary btn-sm" onclick="clearDoneChecklistItems()">체크한 항목 지우기</button>
            <button class="btn btn-secondary btn-sm danger-text" onclick="deleteChecklist()">체크리스트 삭제</button>
        </div>`;
    const ul = body.querySelector('.cl-items');
    if (!items.length) ul.innerHTML = '<li class="cl-empty">아래에 항목을 적어 주세요.</li>';
    items.forEach(x => {
        const li = document.createElement('li');
        li.className = `cl-item${x.done === true ? ' done' : ''}`;
        li.innerHTML = `<button class="cl-check" aria-label="${x.done === true ? '체크 풀기' : '체크하기'}"><i class="fa-${x.done === true ? 'solid fa-square-check' : 'regular fa-square'}"></i></button>
            <div class="cl-item-body"><div class="cl-item-text"></div><div class="cl-item-by"></div></div>
            <button class="icon-btn cl-del" aria-label="항목 지우기"><i class="fa-solid fa-xmark"></i></button>`;
        li.querySelector('.cl-item-text').innerText = x.text.slice(0, CHECKLIST_ITEM_MAX);
        li.querySelector('.cl-item-by').innerText = x.done === true && x.doneByName ? `✔ ${x.doneByName}` : (x.byName || '');
        li.querySelector('.cl-check').onclick = () => toggleChecklistItem(x.id, x.done !== true);
        li.querySelector('.cl-item-body').onclick = () => toggleChecklistItem(x.id, x.done !== true);
        li.querySelector('.cl-del').onclick = () => deleteChecklistItem(x.id);
        ul.appendChild(li);
    });
    const input = document.getElementById('cl-new-item');
    if (input) { input.value = typed; if (hadFocus) input.focus(); }
}

async function createChecklist() {
    if (!currentRoomId || !currentUser) return;
    const input = document.getElementById('cl-new-title');
    const title = (input?.value || '').trim().slice(0, CHECKLIST_TITLE_MAX);
    if (!title) return alert('체크리스트 이름을 적어 주세요.');
    const roomId = currentRoomId;
    const now = Date.now();
    try {
        const ref = database.ref(`rooms/${roomId}/checklists`).push();
        justCreatedChecklist = { id: ref.key, at: now };
        await ref.set({ title, createdBy: currentUser.id, createdByName: currentUser.name, createdAt: now });
        await database.ref(`messages/${roomId}`).push({ senderId: currentUser.id, senderName: currentUser.name, type: 'checklist', listId: ref.key, title, timestamp: now });
        await database.ref(`rooms/${roomId}`).update({ lastMessage: roomPreview(roomId, `📋 체크리스트: ${title}`), lastTimestamp: now, ...lastSenderFields(now) });
        openChecklistId = ref.key;
        renderChecklistModal();
        setTimeout(() => document.getElementById('cl-new-item')?.focus(), 300);
    } catch (e) {
        console.error('체크리스트 만들기 실패:', e);
        alert('체크리스트를 만들지 못했습니다.');
    }
}

async function addChecklistItem() {
    if (!currentRoomId || !currentUser || !openChecklistId) return;
    const input = document.getElementById('cl-new-item');
    const text = (input?.value || '').trim().slice(0, CHECKLIST_ITEM_MAX);
    if (!text) return;
    if (checklistItems(roomChecklists()[openChecklistId]).length >= CHECKLIST_ITEMS_LIMIT) return alert(`항목은 ${CHECKLIST_ITEMS_LIMIT}개까지 넣을 수 있어요.`);
    try {
        input.value = '';
        await database.ref(`rooms/${currentRoomId}/checklists/${openChecklistId}/items`).push({ text, done: false, by: currentUser.id, byName: currentUser.name, at: Date.now() });
        input.focus();
    } catch (e) {
        console.error('항목 추가 실패:', e);
        alert('항목을 넣지 못했습니다.');
    }
}

async function toggleChecklistItem(itemId, done) {
    if (!currentRoomId || !currentUser || !openChecklistId) return;
    try {
        await database.ref(`rooms/${currentRoomId}/checklists/${openChecklistId}/items/${itemId}`).update(
            done ? { done: true, doneBy: currentUser.id, doneByName: currentUser.name } : { done: false, doneBy: null, doneByName: null });
    } catch (e) {
        console.error('체크 실패:', e);
    }
}

async function deleteChecklistItem(itemId) {
    if (!currentRoomId || !openChecklistId) return;
    try {
        await database.ref(`rooms/${currentRoomId}/checklists/${openChecklistId}/items/${itemId}`).remove();
    } catch (e) {
        console.error('항목 지우기 실패:', e);
    }
}

async function clearDoneChecklistItems() {
    if (!currentRoomId || !openChecklistId) return;
    const done = checklistItems(roomChecklists()[openChecklistId]).filter(x => x.done === true);
    if (!done.length) return alert('체크한 항목이 없어요.');
    if (!confirm(`체크한 항목 ${done.length}개를 지울까요?`)) return;
    const updates = {};
    done.forEach(x => { updates[`items/${x.id}`] = null; });
    try {
        await database.ref(`rooms/${currentRoomId}/checklists/${openChecklistId}`).update(updates);
    } catch (e) {
        console.error('체크한 항목 지우기 실패:', e);
    }
}

async function deleteChecklist() {
    if (!currentRoomId || !openChecklistId) return;
    const list = roomChecklists()[openChecklistId] || {};
    if (!confirm(`'${String(list.title || '')}' 체크리스트를 지울까요? 모두에게서 사라져요.`)) return;
    try {
        await database.ref(`rooms/${currentRoomId}/checklists/${openChecklistId}`).remove();
        openChecklistId = null;
        renderChecklistModal();
    } catch (e) {
        console.error('체크리스트 삭제 실패:', e);
    }
}

// 공지는 최대 10개: rooms/{방}/notices/{id} = {text, byId, byName, at}. 예전 한 개짜리 rooms/{방}/notice도 함께 보여 줌(id 'legacy').
const NOTICE_LIMIT = 10;
let noticeIndex = 0;
let shownNoticeId = null;
let newestNoticeId = null;
function noticeList(room) {
    const out = [];
    const add = (id, n) => {
        if (n && typeof n.text === 'string' && n.text.trim()) out.push({ id, text: n.text.slice(0, NOTICE_MAX), byName: typeof n.byName === 'string' ? n.byName : '', at: Number(n.at) || 0 });
    };
    if (room && room.notices && typeof room.notices === 'object') Object.keys(room.notices).forEach(k => add(k, room.notices[k]));
    if (room && room.notice) add('legacy', room.notice);
    return out.sort((x, y) => y.at - x.at).slice(0, NOTICE_LIMIT);
}

function renderNotice() {
    const bar = document.getElementById('room-notice');
    if (!bar) return;
    const list = noticeList(currentRoomData);
    bar.classList.toggle('hidden', !list.length);
    if (!list.length) { shownNoticeId = null; return; }
    // 새 공지가 올라오면 그것부터 보여 줌
    if (list[0].id !== newestNoticeId) { newestNoticeId = list[0].id; shownNoticeId = list[0].id; }
    const keep = list.findIndex(n => n.id === shownNoticeId);
    noticeIndex = keep >= 0 ? keep : Math.min(noticeIndex, list.length - 1);
    const n = list[noticeIndex];
    shownNoticeId = n.id;
    bar.querySelector('.notice-text').innerText = n.text;
    bar.querySelector('.notice-by').innerText = n.byName ? `${n.byName} 님` : '';
    const cnt = bar.querySelector('.notice-count');
    if (cnt) {
        cnt.style.display = list.length > 1 ? 'inline-flex' : 'none';
        cnt.innerText = `${noticeIndex + 1}/${list.length}`;
    }
}

function stepNotice(delta, event) {
    if (event) event.stopPropagation();
    const list = noticeList(currentRoomData);
    if (list.length < 2) return;
    noticeIndex = (noticeIndex + delta + list.length) % list.length;
    shownNoticeId = list[noticeIndex].id;
    renderNotice();
}

(function bindNoticeSwipe() {
    let sx = 0, sy = 0, swiped = false;
    document.addEventListener('touchstart', (e) => {
        if (!e.target.closest || !e.target.closest('#room-notice')) return;
        sx = e.touches[0].clientX; sy = e.touches[0].clientY; swiped = false;
    }, { passive: true });
    document.addEventListener('touchend', (e) => {
        if (!e.target.closest || !e.target.closest('#room-notice')) return;
        const t = e.changedTouches[0];
        const dx = t.clientX - sx, dy = t.clientY - sy;
        if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) { swiped = true; stepNotice(dx < 0 ? 1 : -1); }
    }, { passive: true });
    document.addEventListener('click', (e) => {
        if (swiped && e.target.closest && e.target.closest('#room-notice')) { e.stopPropagation(); swiped = false; }
    }, true);
})();

function toggleNoticeExpand() {
    document.getElementById('room-notice')?.classList.toggle('expanded');
}

function openNoticeEditor(prefill) {
    if (!currentRoomId) return;
    const modal = document.getElementById('notice-modal');
    const input = document.getElementById('notice-input');
    if (!modal || !input) return;
    input.value = (prefill !== undefined ? String(prefill) : '').slice(0, NOTICE_MAX);
    const hint = document.getElementById('notice-count-hint');
    if (hint) {
        const n = noticeList(currentRoomData).length;
        hint.innerText = n >= NOTICE_LIMIT ? `공지는 ${NOTICE_LIMIT}개까지예요. 올리면 가장 오래된 공지가 내려가요.` : `지금 공지 ${n}개 · ${NOTICE_LIMIT}개까지 올릴 수 있어요.`;
    }
    modal.style.display = 'flex';
    setTimeout(() => input.focus(), 50);
}

function closeNoticeEditor() {
    const modal = document.getElementById('notice-modal');
    if (modal) modal.style.display = 'none';
}

async function saveNotice() {
    const text = (document.getElementById('notice-input')?.value || '').trim().slice(0, NOTICE_MAX);
    if (!text) return alert('공지 내용을 적어 주세요.');
    await setRoomNotice(text);
    closeNoticeEditor();
}

async function setRoomNotice(text) {
    if (!currentRoomId || !currentUser) return;
    const roomId = currentRoomId;
    try {
        const ref = database.ref(`rooms/${roomId}/notices`).push();
        const updates = {
            [`notices/${ref.key}`]: { text: String(text).slice(0, NOTICE_MAX), byId: currentUser.id, byName: currentUser.name, at: Date.now() }
        };
        const list = noticeList(currentRoomData);
        if (list.length >= NOTICE_LIMIT) {
            list.slice(NOTICE_LIMIT - 1).forEach(n => { updates[n.id === 'legacy' ? 'notice' : `notices/${n.id}`] = null; });
        }
        await database.ref(`rooms/${roomId}`).update(updates);
        shownNoticeId = ref.key;
        noticeIndex = 0;
        await database.ref(`messages/${roomId}`).push({
            senderId: 'system',
            senderName: '📢 공지',
            text: `📢 ${currentUser.name}님이 공지를 올렸습니다.`,
            timestamp: Date.now()
        });
    } catch (e) {
        console.error('공지 저장 실패:', e);
        alert('공지를 올리지 못했습니다.');
    }
}

async function clearRoomNotice(event) {
    if (event) event.stopPropagation();
    if (!currentRoomId || !shownNoticeId) return;
    if (!confirm('이 공지를 내릴까요?')) return;
    const path = shownNoticeId === 'legacy' ? 'notice' : `notices/${shownNoticeId}`;
    try {
        await database.ref(`rooms/${currentRoomId}/${path}`).remove();
    } catch (e) {
        console.error('공지 내리기 실패:', e);
    }
}

// ==========================================
// 💬 메시지 길게 누르기(또는 ⋯) 메뉴: 답장·복사·삭제
// ==========================================
let renderedMessages = {};
let actionTargetMsgId = null;

function openMessageActions(msgId) {
    const info = renderedMessages[msgId];
    if (!info || info.isDeleted) return;
    actionTargetMsgId = msgId;

    let sheet = document.getElementById('msg-action-sheet');
    if (!sheet) {
        sheet = document.createElement('div');
        sheet.id = 'msg-action-sheet';
        sheet.className = 'sheet-overlay';
        sheet.addEventListener('click', (e) => { if (e.target === sheet) closeMessageActions(); });
        document.body.appendChild(sheet);
    }
    const preview = info.replyText.length > 60 ? info.replyText.slice(0, 60) + '…' : info.replyText;
    const reactRow = Object.keys(REACTION_EMOJI).map(k =>
        `<button class="react-btn ${info.myReaction === k ? 'mine' : ''}" data-react="${k}" aria-label="${REACTION_LABEL[k]}">${REACTION_EMOJI[k]}</button>`).join('');
    sheet.innerHTML = `
        <div class="sheet" role="menu">
            <div class="sheet-preview"><b></b><span></span></div>
            <div class="react-row">${reactRow}</div>
            <button class="sheet-btn" data-act="reply"><i class="fa-solid fa-reply"></i>답장</button>
            <button class="sheet-btn" data-act="readers"><i class="fa-regular fa-eye"></i>읽은 사람</button>
            ${info.text ? '<button class="sheet-btn" data-act="copy"><i class="fa-regular fa-copy"></i>복사</button>' : ''}
            ${info.forwardable ? '<button class="sheet-btn" data-act="forward"><i class="fa-solid fa-share"></i>전달</button>' : ''}
            ${info.memoText ? '<button class="sheet-btn" data-act="memo"><i class="fa-regular fa-note-sticky"></i>메모에 저장</button>' : ''}
            ${info.editable ? '<button class="sheet-btn" data-act="edit"><i class="fa-solid fa-pen"></i>수정</button>' : ''}
            ${info.noticeText ? '<button class="sheet-btn" data-act="notice"><i class="fa-solid fa-bullhorn"></i>공지로 올리기</button>' : ''}
            ${info.pollNotice ? '<button class="sheet-btn" data-act="notice"><i class="fa-solid fa-bullhorn"></i>공지로 올리기</button>' : ''}
            ${info.isMe ? '<button class="sheet-btn danger" data-act="delete"><i class="fa-regular fa-trash-can"></i>삭제</button>' : ''}
            <button class="sheet-btn cancel" data-act="cancel">닫기</button>
        </div>`;
    sheet.querySelector('.sheet-preview b').innerText = info.senderName;
    sheet.querySelector('.sheet-preview span').innerText = preview;
    sheet.querySelectorAll('.sheet-btn').forEach(btn => btn.addEventListener('click', () => handleMessageAction(btn.dataset.act)));
    sheet.querySelectorAll('.react-btn').forEach(btn => btn.addEventListener('click', () => {
        const id = actionTargetMsgId;
        closeMessageActions();
        toggleReaction(id, btn.dataset.react);
    }));
    sheet.style.display = 'flex';
}

function closeMessageActions() {
    const sheet = document.getElementById('msg-action-sheet');
    if (sheet) sheet.style.display = 'none';
    actionTargetMsgId = null;
}

function handleMessageAction(act) {
    const msgId = actionTargetMsgId;
    const info = renderedMessages[msgId];
    closeMessageActions();
    if (!info) return;
    if (act === 'reply') setReplyTarget(msgId, info.senderName, info.replyText);
    else if (act === 'readers') openReadReceipts(msgId);
    else if (act === 'notice') openNoticeEditor(info.noticeText || info.pollNotice);
    else if (act === 'copy') {
        try { navigator.clipboard.writeText(info.text); } catch (e) {}
    } else if (act === 'delete') deleteMessage(msgId);
    else if (act === 'edit') setEditTarget(msgId, info.text);
    else if (act === 'forward') openForwardPicker(msgId);
    else if (act === 'memo') saveMessageToMemo(msgId);
}

// ↪️ 메시지 전달: 내가 들어가 있는 다른 방 고르기 → 내 이름으로 같은 내용을 보냄
function openForwardPicker(msgId) {
    const rooms = roomListCache.filter(r => r.isJoined && r.roomId !== currentRoomId)
        .sort((a, b) => (b.room.isSelf === true) - (a.room.isSelf === true));
    const needSelf = !isSelfRoom(currentRoomId) && !rooms.some(r => r.room.isSelf === true);
    if (needSelf) rooms.unshift({ roomId: '__self__', room: { isSelf: true }, isJoined: true });
    let sheet = document.getElementById('forward-sheet');
    if (!sheet) {
        sheet = document.createElement('div');
        sheet.id = 'forward-sheet';
        sheet.className = 'sheet-overlay';
        sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.style.display = 'none'; });
        document.body.appendChild(sheet);
    }
    const nameOf = (r) => roomDisplayName(r.room);
    sheet.innerHTML = `<div class="sheet" role="menu"><div class="sheet-preview"><b>어느 방으로 보낼까요?</b></div>
        <div class="forward-list">${rooms.length ? rooms.map(r => `<button class="sheet-btn" data-room="${escapeHtml(r.roomId)}"><i class="fa-regular fa-comment"></i><span></span></button>`).join('') : '<div class="empty" style="padding:1rem"><span>보낼 수 있는 다른 대화방이 없어요.</span></div>'}</div>
        <button class="sheet-btn cancel" data-act="cancel">닫기</button></div>`;
    sheet.querySelectorAll('.forward-list .sheet-btn').forEach((btn, i) => {
        btn.querySelector('span').innerText = nameOf(rooms[i]);
        btn.addEventListener('click', async () => {
            sheet.style.display = 'none';
            let target = rooms[i].roomId;
            if (target === '__self__') {
                try { target = await ensureSelfRoom(); } catch (e) { console.error(e); target = null; }
                if (!target) return alert('나와의 채팅을 만들지 못했습니다.');
            }
            forwardMessage(msgId, target, nameOf(rooms[i]));
        });
    });
    sheet.querySelector('.cancel').addEventListener('click', () => { sheet.style.display = 'none'; });
    sheet.style.display = 'flex';
}

async function forwardMessage(msgId, targetRoomId, targetName) {
    if (!currentRoomId || !currentUser || !targetRoomId) return;
    try {
        const msg = (await database.ref(`messages/${currentRoomId}/${msgId}`).once('value')).val();
        if (!msg || msg.isDeleted) return;
        const now = Date.now();
        const out = { senderId: currentUser.id, senderName: currentUser.name, timestamp: now, forwarded: true };
        let last = '';
        if (!msg.type && typeof msg.text === 'string') { out.text = msg.text; last = msg.text; }
        else if (msg.type === 'image') {
            let full = safeUrl(msg.imageUrl || msg.content || '', true);
            if (!full && msg.mediaId) full = safeUrl(await loadMedia(currentRoomId, msg.mediaId), true);
            if (!full) return;
            const t = msg.thumb ? { thumb: safeUrl(msg.thumb, true), w: msg.w || 0, h: msg.h || 0 } : await makeThumb(full);
            out.type = 'image'; out.thumb = t.thumb; out.w = t.w; out.h = t.h;
            out.mediaId = await saveMedia(targetRoomId, 'image', full);
            last = '📷 사진을 보냈습니다.';
        } else if (msg.type === 'location') {
            const p = validLatLng(msg);
            if (!p) return;
            Object.assign(out, { type: 'location', lat: p.lat, lng: p.lng }); last = '📍 위치를 보냈습니다.';
        } else if (msg.type === 'file' && ((typeof msg.fileData === 'string' && msg.fileData.startsWith('data:')) || msg.mediaId)) {
            const data = (typeof msg.fileData === 'string' && msg.fileData.startsWith('data:')) ? msg.fileData : await loadMedia(currentRoomId, msg.mediaId);
            if (!data) return;
            Object.assign(out, { type: 'file', fileName: safeFileName(msg.fileName), fileSize: Number(msg.fileSize) || 0, mediaId: await saveMedia(targetRoomId, 'file', data) });
            last = `📎 ${safeFileName(msg.fileName)}`;
        } else if (msg.type === 'sticker' && STICKER_CODES.has(msg.sticker)) {
            Object.assign(out, { type: 'sticker', sticker: msg.sticker }); last = '😊 스티커를 보냈습니다.';
        } else return;
        await database.ref(`messages/${targetRoomId}`).push(out);
        await database.ref(`rooms/${targetRoomId}`).update({ lastMessage: roomPreview(targetRoomId, last), lastTimestamp: now, ...lastSenderFields(now) });
        showToast(`'${targetName}'에 전달했어요.`);
    } catch (e) {
        console.error('전달 실패:', e);
        alert('전달하지 못했습니다.');
    }
}

function showToast(text) {
    let t = document.getElementById('wm-toast');
    if (!t) {
        t = document.createElement('div');
        t.id = 'wm-toast';
        t.className = 'toast';
        t.setAttribute('role', 'status');
        document.body.appendChild(t);
    }
    t.innerText = text;
    t.classList.add('show');
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => t.classList.remove('show'), 2200);
}

// 길게 누르기(휴대폰)·오른쪽 클릭(컴퓨터)으로 메뉴 열기
(function bindMessageLongPress() {
    let timer = null, startX = 0, startY = 0;
    const findTarget = (el) => {
        const row = el && el.closest ? el.closest('[data-msg-id]') : null;
        if (!row || !el.closest('.bubble-target')) return null;
        return row.dataset.msgId || null;
    };
    document.addEventListener('touchstart', (e) => {
        const id = findTarget(e.target);
        if (!id) return;
        const t = e.touches[0];
        startX = t.clientX; startY = t.clientY;
        clearTimeout(timer);
        timer = setTimeout(() => { timer = null; if (navigator.vibrate) navigator.vibrate(15); openMessageActions(id); }, 450);
    }, { passive: true });
    document.addEventListener('touchmove', (e) => {
        if (!timer) return;
        const t = e.touches[0];
        if (Math.abs(t.clientX - startX) > 10 || Math.abs(t.clientY - startY) > 10) { clearTimeout(timer); timer = null; }
    }, { passive: true });
    document.addEventListener('touchend', () => { clearTimeout(timer); timer = null; });
    document.addEventListener('contextmenu', (e) => {
        const id = findTarget(e.target);
        if (!id) return;
        e.preventDefault();
        openMessageActions(id);
    });
})();

async function deleteMessage(msgId) {
    if (!currentRoomId || !msgId) return;
    if (!confirm("이 메시지를 삭제하시겠습니까?")) return;

    try {
        const msgRef = database.ref(`messages/${currentRoomId}/${msgId}`);
        
        // 📌 1. Hard Delete 대신 Soft Delete 적용 (isDeleted 플래그 세팅)
        const before = (await msgRef.once('value')).val() || {};
        await msgRef.update({
            isDeleted: true,
            text: "삭제된 메시지입니다.",
            content: null,
            imageUrl: null,
            fileData: null,
            thumb: null,
            mediaId: null
        });
        if (typeof before.mediaId === 'string' && before.mediaId) {
            database.ref(`media/${currentRoomId}/${before.mediaId}`).remove().catch((e) => console.warn('원본 지우기 실패:', e));
        }

        // 📌 2. 대화방의 lastMessage가 삭제된 메시지라면 상태 갱신
        const roomRef = database.ref(`rooms/${currentRoomId}`);
        const roomSnap = await roomRef.once('value');
        if (roomSnap.exists()) {
            await roomRef.update({
                lastMessage: "삭제된 메시지입니다."
            });
        }

        // 💡 수동 DOM 제거(document.getElementById.remove)는 
        // Firebase 실시간 리스너가 자동 처리하므로 제거했습니다.

    } catch (error) {
        console.error("메시지 삭제 오류:", error);
        alert("메시지 삭제 권한이 없거나 오류가 발생했습니다.");
    }
}

async function deleteChatRoom(roomId) {
    const targetRoomId = roomId || currentRoomId;
    if (!targetRoomId || !confirm("정말로 이 대화방을 삭제하시겠습니까?")) return;

    try {
        setTypingStatus(false);
        await database.ref(`messages/${targetRoomId}`).remove();
        await database.ref(`media/${targetRoomId}`).remove().catch((e) => console.warn('원본 지우기 실패:', e));
        await database.ref(`rooms/${targetRoomId}`).remove();
        alert("대화방이 삭제되었습니다.");
        if (currentRoomId === targetRoomId) backToRoomList();
        loadChatRooms();
    } catch (error) {
        console.error("방 삭제 오류:", error);
    }
}

async function leaveChatRoom(targetRoomId, title) {
    const roomId = (typeof targetRoomId === 'string' && targetRoomId) ? targetRoomId : currentRoomId;
    if (!roomId || !currentUser) return;
    if (!confirm(title ? `'${title}' 대화방에서 나가시겠습니까?` : "대화방에서 나가시겠습니까?")) return;
    const isOpen = roomId === currentRoomId;

    try {
        if (isOpen) setTypingStatus(false);

        await database.ref(`messages/${roomId}`).push({
            senderId: 'system',
            senderName: '시스템',
            text: `📢 [${currentUser.name}]님이 대화방에서 퇴장하셨습니다.`,
            timestamp: Date.now()
        });

        // 🛠️ [수정] 대화방 퇴장 시 멤버 정보 및 입장 시각 정보 제거
        await database.ref(`rooms/${roomId}`).update({
            [`members/${currentUser.id}`]: null,
            [`membersInfo/${currentUser.id}`]: null,
            [`membersJoinedAt/${currentUser.id}`]: null,
            [`typing/${currentUser.id}`]: null
        });

        if (isOpen) {
            database.ref(`messages/${roomId}`).off();
            if (typingListener) database.ref(`rooms/${roomId}/typing`).off('value', typingListener);
            backToRoomList();
        }
        loadChatRooms();
    } catch (error) {
        console.error("방 나가기 실패:", error);
    }
}

async function sendTextMessage() {
    const input = document.getElementById('chat-input-text');
    if (!input) return;

    const text = input.value.trim();
    if (!text || !currentRoomId || !currentUser) return;

    if (editingMsgId) {
        const id = editingMsgId;
        const info = renderedMessages[id];
        if (!info || !info.editable) { cancelReply(); return alert('이 메시지는 더 이상 고칠 수 없어요. (보낸 지 24시간 안에만 고칠 수 있어요)'); }
        try {
            const m = collectMentions(text);
            await database.ref(`messages/${currentRoomId}/${id}`).update({ text, editedAt: Date.now(), mentions: m.mentions, mentionAll: m.all || null });
            if (currentRoomData && currentRoomData.lastTimestamp === info.timestamp) {
                await database.ref(`rooms/${currentRoomId}`).update({ lastMessage: roomPreview(currentRoomId, text) });
            }
            editingMsgId = null;
            input.value = '';
            cancelReply();
            autoGrowInput();
        } catch (e) {
            console.error('메시지 수정 실패:', e);
            alert('메시지를 고치지 못했습니다.');
        }
        return;
    }

    try {
        setTypingStatus(false);
        if (typingTimeout) clearTimeout(typingTimeout);

        const now = Date.now();
        const msgPayload = {
            senderId: currentUser.id,
            senderName: currentUser.name,
            text: text,
            timestamp: now
        };

        if (replyingTo) {
            msgPayload.replyTo = { id: replyingTo.id, senderName: replyingTo.senderName, text: replyingTo.text };
        }
        const mentionInfo = collectMentions(text);
        if (mentionInfo.mentions) msgPayload.mentions = mentionInfo.mentions;
        if (mentionInfo.all) msgPayload.mentionAll = true;

        await database.ref(`messages/${currentRoomId}`).push(msgPayload);
        await database.ref(`rooms/${currentRoomId}`).update({ lastMessage: roomPreview(currentRoomId, text), lastTimestamp: now, ...lastSenderFields(now) });

        input.value = '';
        hideMentionSuggest();
        cancelReply();
        autoGrowInput();
    } catch (error) {
        console.error("메시지 전송 실패:", error);
    }
}

function triggerImageUpload() {
    document.getElementById('chat-image-input')?.click();
}

// ==========================================
// 📍 위치 보내기
// ==========================================
function validLatLng(msg) {
    const lat = Number(msg && msg.lat), lng = Number(msg && msg.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
    return { lat, lng };
}

function locationCopyText(msg) {
    const p = validLatLng(msg);
    return p ? `https://www.google.com/maps/search/?api=1&query=${p.lat.toFixed(6)},${p.lng.toFixed(6)}` : '';
}

// 작은 지도: OpenStreetMap 지도 조각(256px) 2x2개 안에서 위치가 가운데 오도록 배치
function miniMapHtml(lat, lng) {
    const z = 16, W = 240, H = 140;
    const n = Math.pow(2, z);
    const px = (lng + 180) / 360 * n * 256;
    const latRad = lat * Math.PI / 180;
    const py = (1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2 * n * 256;
    const left = px - W / 2, top = py - H / 2;
    let tiles = '';
    for (let tx = Math.floor(left / 256); tx <= Math.floor((left + W) / 256); tx++) {
        for (let ty = Math.floor(top / 256); ty <= Math.floor((top + H) / 256); ty++) {
            if (ty < 0 || ty >= n) continue;
            const wx = ((tx % n) + n) % n;
            tiles += `<img src="https://tile.openstreetmap.org/${z}/${wx}/${ty}.png" alt="" loading="lazy" onerror="this.style.visibility='hidden'" style="left:${Math.round(tx * 256 - left)}px; top:${Math.round(ty * 256 - top)}px">`;
        }
    }
    return `<div class="loc-map">${tiles}<i class="fa-solid fa-location-dot loc-pin"></i><span class="loc-credit">© OpenStreetMap</span></div>`;
}

function renderLocationBubble(msg) {
    const p = validLatLng(msg);
    if (!p) return `<div class="bubble deleted"><i class="fa-solid fa-location-dot"></i> 위치를 표시할 수 없습니다.</div>`;
    const ll = `${p.lat.toFixed(6)},${p.lng.toFixed(6)}`;
    const kakao = `https://map.kakao.com/link/map/${encodeURIComponent('보낸 위치')},${ll}`;
    const google = `https://www.google.com/maps/search/?api=1&query=${ll}`;
    const acc = Number(msg.accuracy);
    const accText = Number.isFinite(acc) && acc > 0 ? ` · 약 ${acc < 1000 ? Math.round(acc) + 'm' : (acc / 1000).toFixed(1) + 'km'} 오차` : '';
    return `
        <div class="bubble bubble-target loc-card">
            <a href="${escapeHtml(kakao)}" target="_blank" rel="noopener" class="loc-map-link" aria-label="지도에서 보기">${miniMapHtml(p.lat, p.lng)}</a>
            <div class="loc-info"><i class="fa-solid fa-location-dot"></i><span>보낸 위치${escapeHtml(accText)}</span></div>
            <div class="loc-actions">
                <a href="${escapeHtml(kakao)}" target="_blank" rel="noopener">카카오맵</a>
                <a href="${escapeHtml(google)}" target="_blank" rel="noopener">구글 지도</a>
            </div>
        </div>`;
}

function getCurrentPositionAsync() {
    return new Promise((resolve, reject) => {
        if (!('geolocation' in navigator)) return reject({ code: 'unsupported' });
        navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 });
    });
}

let sendingLocation = false;
async function sendLocationMessage() {
    if (!currentRoomId || !currentUser || sendingLocation) return;
    if (!confirm("지금 계신 위치를 이 대화방에 보낼까요?")) return;
    sendingLocation = true;
    const btn = document.getElementById('send-location-btn');
    if (btn) btn.classList.add('busy');
    try {
        let pos;
        try {
            pos = await getCurrentPositionAsync();
        } catch (e) {
            if (e && e.code === 1) {
                return alert("위치 권한이 꺼져 있습니다.\n\niPhone: 설정 → 개인정보 보호 및 보안 → 위치 서비스 → Safari 웹 사이트(또는 이 앱)에서 '앱을 사용하는 동안'으로 바꿔 주세요.\nAndroid: 주소창 왼쪽 자물쇠 → 권한 → 위치 허용.");
            }
            if (e && e.code === 'unsupported') return alert("이 기기에서는 위치를 확인할 수 없습니다.");
            return alert("위치를 찾지 못했습니다. 실내라면 창가나 바깥에서 다시 시도해 주세요.");
        }
        const roomId = currentRoomId;
        const now = Date.now();
        const payload = {
            senderId: currentUser.id,
            senderName: currentUser.name,
            type: 'location',
            lat: Math.round(pos.coords.latitude * 1e6) / 1e6,
            lng: Math.round(pos.coords.longitude * 1e6) / 1e6,
            accuracy: Math.round(pos.coords.accuracy || 0),
            timestamp: now
        };
        if (!validLatLng(payload)) return alert("위치를 찾지 못했습니다.");
        await database.ref(`messages/${roomId}`).push(payload);
        await database.ref(`rooms/${roomId}`).update({ lastMessage: "📍 위치를 보냈습니다.", lastTimestamp: now, ...lastSenderFields(now) });
    } catch (err) {
        console.error("위치 보내기 실패:", err);
        alert("위치를 보내지 못했습니다. 잠시 후 다시 시도해 주세요.");
    } finally {
        sendingLocation = false;
        if (btn) btn.classList.remove('busy');
    }
}

// 📷 사진 보내기: 여러 장을 한 번에, 큰 사진은 자동으로 줄여서(긴 변 1600px, JPEG) 보냅니다
const MAX_PHOTOS_AT_ONCE = 10;
const MAX_PHOTO_SIDE = 1600;
const MAX_PHOTO_DATA_CHARS = 2.8 * 1024 * 1024; // base64 글자 수 기준 약 2MB

function readFileAsDataURL(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = (e) => resolve(e.target.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
    });
}

function loadImageElement(src) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('image load failed'));
        img.src = src;
    });
}

async function shrinkImage(file) {
    const dataUrl = await readFileAsDataURL(file);
    if (file.type === 'image/gif') return dataUrl; // 움직이는 사진은 그대로
    const img = await loadImageElement(dataUrl);
    const w = img.naturalWidth, h = img.naturalHeight;
    const scale = Math.min(1, MAX_PHOTO_SIDE / Math.max(w, h));
    if (scale === 1 && file.size <= 500 * 1024) return dataUrl; // 이미 작은 사진
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height); // 투명 배경은 흰색으로
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.82);
}

let sendingPhotos = false;
// ==========================================
// 🗂️ 사진·파일 원본은 media/{방}/{id} = {by, kind, data, at}에 따로 두고, 메시지에는 작은 미리보기(thumb)와 mediaId만.
// 방을 열거나 안 읽은 수를 셀 때 원본을 내려받지 않아 데이터 사용량(무료 한도 월 10GB)을 크게 줄임.
// 예전 메시지(imageUrl·fileData가 메시지 안에 있는 것)는 그대로 보임.
// ==========================================
const THUMB_MAX = 480;
const mediaCache = {}; // 'room/id' → data URL
async function makeThumb(dataUrl) {
    const img = await loadImageElement(dataUrl);
    const scale = Math.min(1, THUMB_MAX / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
    canvas.height = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return { thumb: canvas.toDataURL('image/jpeg', 0.7), w: img.naturalWidth || 0, h: img.naturalHeight || 0 };
}
async function saveMedia(roomId, kind, data) {
    const ref = database.ref(`media/${roomId}`).push();
    await ref.set({ by: currentUser.id, kind, data, at: Date.now() });
    mediaCache[`${roomId}/${ref.key}`] = data;
    return ref.key;
}
async function loadMedia(roomId, mediaId) {
    const key = `${roomId}/${mediaId}`;
    if (mediaCache[key]) return mediaCache[key];
    const v = (await database.ref(`media/${roomId}/${mediaId}/data`).once('value')).val();
    if (typeof v === 'string' && v.startsWith('data:')) mediaCache[key] = v;
    return mediaCache[key] || '';
}
function msgImageSrc(msg) {
    if (!msg || msg.isDeleted) return '';
    return safeUrl(msg.thumb || msg.imageUrl || (msg.type === 'image' ? msg.content : '') || '', true);
}

async function sendImageMessage(fileInput) {
    const inputEl = (fileInput && fileInput.files) ? fileInput : document.getElementById('chat-image-input');
    if (!inputEl || !inputEl.files || !inputEl.files.length) return;
    let files = Array.from(inputEl.files).filter(f => f && f.type && f.type.startsWith('image/'));
    inputEl.value = '';
    if (!currentRoomId || !currentUser) return alert("대화방에 먼저 입장해 주세요.");
    if (!files.length) return alert("사진 파일만 보낼 수 있습니다.");
    if (sendingPhotos) return;
    if (files.length > MAX_PHOTOS_AT_ONCE) {
        alert(`사진은 한 번에 ${MAX_PHOTOS_AT_ONCE}장까지 보낼 수 있어요. 앞의 ${MAX_PHOTOS_AT_ONCE}장만 보냅니다.`);
        files = files.slice(0, MAX_PHOTOS_AT_ONCE);
    }

    sendingPhotos = true;
    const attachBtn = document.getElementById('plus-btn');
    if (attachBtn) attachBtn.classList.add('busy');
    const roomId = currentRoomId;
    let sent = 0, failed = 0, lastTs = 0;
    // 여러 장을 한 번에 보내면 같은 묶음 번호(album)를 붙여 한 말풍선에 모아 보여 줍니다.
    const album = files.length > 1 ? `al${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}` : null;
    try {
        for (const file of files) {
            try {
                const dataUrl = await shrinkImage(file);
                if (!dataUrl || dataUrl.length > MAX_PHOTO_DATA_CHARS) { failed++; continue; }
                const t = await makeThumb(dataUrl);
                const mediaId = await saveMedia(roomId, 'image', dataUrl);
                lastTs = Date.now();
                await database.ref(`messages/${roomId}`).push({
                    senderId: currentUser.id,
                    senderName: currentUser.name,
                    type: 'image',
                    thumb: t.thumb,
                    mediaId,
                    w: t.w, h: t.h,
                    timestamp: lastTs,
                    ...(album ? { album } : {})
                });
                sent++;
            } catch (err) {
                console.error("사진 전송 실패:", err);
                failed++;
            }
        }
        if (sent > 0) {
            await database.ref(`rooms/${roomId}`).update({
                lastMessage: sent > 1 ? `📷 사진 ${sent}장을 보냈습니다.` : "📷 사진을 보냈습니다.",
                lastTimestamp: lastTs, ...lastSenderFields(lastTs)
            });
        }
        if (failed > 0) alert(`사진 ${failed}장은 보내지 못했습니다. (너무 크거나 열 수 없는 파일)`);
    } finally {
        sendingPhotos = false;
        if (attachBtn) attachBtn.classList.remove('busy');
    }
}

function triggerFileUpload() {
    document.getElementById('chat-file-input')?.click();
}

// 📎 파일 보내기: 별도 저장소(Storage)가 없어 메시지 안에 글자(base64)로 넣습니다. 그래서 크기를 작게 제한합니다.
const FILE_MAX_BYTES = 2 * 1024 * 1024;
const FILE_MAX_AT_ONCE = 5;
const fileStore = {}; // 메시지 ID → {data, name} (내려받기용)

function formatBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return `${n}B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)}KB`;
    return `${(n / 1024 / 1024).toFixed(1)}MB`;
}
function fileIconClass(name) {
    const ext = String(name || '').split('.').pop().toLowerCase();
    if (ext === 'pdf') return 'fa-file-pdf';
    if (['doc', 'docx', 'hwp', 'hwpx', 'txt', 'rtf', 'odt'].includes(ext)) return 'fa-file-word';
    if (['xls', 'xlsx', 'csv', 'ods'].includes(ext)) return 'fa-file-excel';
    if (['ppt', 'pptx', 'key', 'odp'].includes(ext)) return 'fa-file-powerpoint';
    if (['zip', '7z', 'rar', 'tar', 'gz'].includes(ext)) return 'fa-file-zipper';
    if (['mp3', 'm4a', 'wav', 'aac', 'ogg'].includes(ext)) return 'fa-file-audio';
    if (['mp4', 'mov', 'avi', 'mkv', 'webm'].includes(ext)) return 'fa-file-video';
    if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic'].includes(ext)) return 'fa-file-image';
    return 'fa-file-lines';
}
function safeFileName(name) {
    const n = String(name || 'file').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().slice(0, 120);
    return n || 'file';
}

// 내려받을 때는 항상 "내려받기 전용"(application/octet-stream)으로 바꿔서, 파일이 브라우저 안에서 열려 실행되지 않게 합니다.
async function downloadFileMessage(msgId) {
    const f = fileStore[msgId];
    if (!f) return alert('파일을 열 수 없습니다.');
    if (!f.data && f.mediaId) {
        try { f.data = await loadMedia(f.roomId, f.mediaId); } catch (e) { console.error('파일 불러오기 실패:', e); }
        if (!f.data) return alert('파일을 열 수 없습니다.');
    }
    try {
        const comma = f.data.indexOf(',');
        if (!f.data.startsWith('data:') || comma < 0 || !/;base64$/i.test(f.data.slice(0, comma))) throw new Error('bad data');
        const bin = atob(f.data.slice(comma + 1));
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = safeFileName(f.name);
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (e) {
        console.error('파일 내려받기 실패:', e);
        alert('파일을 열 수 없습니다.');
    }
}

async function sendFileMessage(fileInput) {
    const inputEl = (fileInput && fileInput.files) ? fileInput : document.getElementById('chat-file-input');
    if (!inputEl || !inputEl.files || !inputEl.files.length) return;
    if (!currentRoomId || !currentUser) { inputEl.value = ''; return alert("대화방에 먼저 입장해 주세요."); }
    let files = Array.from(inputEl.files);
    inputEl.value = '';
    if (files.length > FILE_MAX_AT_ONCE) {
        alert(`파일은 한 번에 ${FILE_MAX_AT_ONCE}개까지 보낼 수 있어요. 앞의 ${FILE_MAX_AT_ONCE}개만 보냅니다.`);
        files = files.slice(0, FILE_MAX_AT_ONCE);
    }
    const tooBig = files.filter(f => f.size > FILE_MAX_BYTES);
    files = files.filter(f => f.size <= FILE_MAX_BYTES && f.size > 0);
    if (tooBig.length) alert(`2MB가 넘는 파일은 보낼 수 없어요.\n(${tooBig.map(f => f.name).join(', ')})\n\n큰 파일은 구글 드라이브 같은 곳에 올리고 링크를 보내 주세요.`);
    if (!files.length) return;

    const roomId = currentRoomId;
    const btn = document.getElementById('plus-btn');
    if (btn) btn.classList.add('busy');
    let sent = 0, lastName = '', lastTs = 0;
    try {
        for (const file of files) {
            try {
                const data = await readFileAsDataURL(file);
                const mediaId = await saveMedia(roomId, 'file', data);
                lastTs = Date.now();
                await database.ref(`messages/${roomId}`).push({
                    senderId: currentUser.id,
                    senderName: currentUser.name,
                    type: 'file',
                    fileName: safeFileName(file.name),
                    fileSize: file.size,
                    mediaId,
                    timestamp: lastTs
                });
                sent++;
                lastName = safeFileName(file.name);
            } catch (err) {
                console.error("파일 전송 실패:", err);
            }
        }
        if (sent) {
            await database.ref(`rooms/${roomId}`).update({
                lastMessage: roomPreview(roomId, sent > 1 ? `📎 파일 ${sent}개를 보냈습니다.` : `📎 ${lastName}`),
                lastTimestamp: lastTs, ...lastSenderFields(lastTs)
            });
        }
        if (sent < files.length) alert('일부 파일을 보내지 못했습니다.');
    } finally {
        if (btn) btn.classList.remove('busy');
    }
}

// ==========================================
// 📋 대화방 목록 (중복 방지 & 상단 고정 적용)
// ==========================================

async function togglePinRoom(roomId, event) {
    if (event) event.stopPropagation();
    if (!currentUser || !roomId) return;

    try {
        const pinRef = database.ref(`rooms/${roomId}/pinnedBy/${currentUser.id}`);
        const snap = await pinRef.once('value');

        if (snap.exists() && snap.val() === true) {
            await pinRef.remove();
        } else {
            await pinRef.set(true);
        }
    } catch (e) {
        console.error("상단 고정 실패:", e);
    }
}

// 📌 방 목록 듣기(하나만 유지)와 안 읽은 수 기억
let roomsListener = null;
let unreadCache = {}; // { 방ID: { key, count } }

// 안 읽은 수: 방의 마지막 메시지 시각·내가 읽은 시각·들어온 시각이 바뀌었을 때만
// 최근 100개 메시지를 읽어서 셉니다. (입력 중 표시 등 다른 변화에는 다시 읽지 않음)
async function getUnreadCount(roomId, room) {
    if (!currentUser) return 0;
    if (roomId === currentRoomId) return 0; // 지금 보고 있는 방은 읽은 것으로 봄

    const lastRead = (room.readStatus && room.readStatus[currentUser.id]) || 0;
    const joinedAt = (room.membersJoinedAt && room.membersJoinedAt[currentUser.id]) || 0;
    const since = Math.max(lastRead, joinedAt);
    const lastTs = room.lastTimestamp || 0;
    if (lastTs <= since) { if (unreadCache[roomId]) unreadCache[roomId].mention = false; return 0; }

    const key = `${lastTs}|${since}`;
    const cached = unreadCache[roomId];
    if (cached && cached.key === key) return cached.count;

    let count = 0, mention = false;
    try {
        // 내가 읽은 뒤에 온 메시지만 받음(서버의 timestamp 색인 사용) — 예전처럼 최근 100개를 통째로 받지 않음
        const msgSnap = await database.ref(`messages/${roomId}`).orderByChild('timestamp').startAt(since + 1).limitToLast(100).once('value');
        msgSnap.forEach((msgChild) => {
            const msg = msgChild.val() || {};
            if (msg.senderId !== 'system' && msg.senderId !== currentUser?.id && msg.timestamp > since) {
                count++;
                if (!msg.isDeleted && mentionsUser(msg, currentUser?.id)) mention = true;
            }
        });
    } catch (e) {
        console.error("안 읽은 수 계산 실패:", e);
    }
    unreadCache[roomId] = { key, count, mention };
    return count;
}

const EMPTY_ROOMS_HTML = `
    <div class="empty">
        <i class="fa-regular fa-comments"></i>
        <strong>아직 대화방이 없어요</strong>
        <span>오른쪽 위 연필 버튼으로 새 대화방을 만들거나, 가족 탭에서 1:1 대화를 시작해 보세요.</span>
    </div>`;

// 목록용 시간: 오늘은 시각, 어제는 "어제", 그 전은 날짜
function formatListTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    if (ts >= startOfToday) return formatTime(ts);
    if (ts >= startOfToday - 86400000) return '어제';
    if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}월 ${d.getDate()}일`;
    return `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()}.`;
}

function loadChatRooms() {
    const chatListEl = document.getElementById('chat-list');
    if (!chatListEl) return;

    // 듣기는 하나만 유지합니다. 이미 듣고 있으면 그대로 두고 화면만 다시 그리게 합니다.
    if (roomsListener) {
        database.ref('rooms').off('value', roomsListener);
        roomsListener = null;
    } else {
        chatListEl.innerHTML = '<div class="empty"><span>대화방을 불러오는 중…</span></div>';
    }

    roomsListener = database.ref('rooms').on('value', async (snapshot) => {
        const renderId = ++currentRenderId;

        if (!snapshot.exists()) {
            chatListEl.innerHTML = EMPTY_ROOMS_HTML;
            return;
        }

        const isSuperAdmin = checkIsAdmin(currentUser);
        const isAdminView = isSuperAdmin;

        const rawList = [];
        snapshot.forEach((child) => {
            rawList.push({ key: child.key, val: child.val() });
        });

        rawList.sort((a, b) => {
            const isPinnedA = a.val.pinnedBy && currentUser && a.val.pinnedBy[currentUser.id] ? 1 : 0;
            const isPinnedB = b.val.pinnedBy && currentUser && b.val.pinnedBy[currentUser.id] ? 1 : 0;

            if (isPinnedA !== isPinnedB) return isPinnedB - isPinnedA;
            return (b.val.lastTimestamp || 0) - (a.val.lastTimestamp || 0);
        });

        const roomDataPromises = rawList.map(async (item) => {
            const room = item.val;
            const roomId = item.key;

            const isMember = room.membersInfo && currentUser && room.membersInfo[currentUser.id];
            const isMemberOld = room.members && currentUser && room.members[currentUser.id];
            const isJoined = isMember || isMemberOld;

            if (!isSuperAdmin && !isJoined) return null;
            if (room.isSelf === true && !isJoined) return null; // 남의 "나와의 채팅"은 관리자에게도 보이지 않음

            const unreadCount = await getUnreadCount(roomId, room);
            return { roomId, room, unreadCount, isJoined };
        });

        const validRooms = (await Promise.all(roomDataPromises)).filter(Boolean);

        if (renderId !== currentRenderId) return;

        roomListCache = validRooms;
        renderRoomList();
        openPendingRoomFromNotification();
    });
}

// 🔔 알림을 눌러 앱이 열리면 그 대화방으로 바로 들어감
let pendingOpenRoomId = (() => {
    try { return new URLSearchParams(location.search).get('room') || null; } catch (e) { return null; }
})();
function openPendingRoomFromNotification() {
    if (!pendingOpenRoomId || !currentUser) return;
    const it = roomListCache.find(r => r.roomId === pendingOpenRoomId && r.isJoined);
    const id = pendingOpenRoomId;
    pendingOpenRoomId = null;
    try {
        const u = new URL(location.href);
        u.searchParams.delete('room');
        history.replaceState(null, '', u.pathname + u.search + u.hash);
    } catch (e) {}
    if (!it || id === currentRoomId) return;
    const t = document.getElementById(`room-item-${id}`)?.getAttribute('data-title') || it.room.title || '대화방';
    if (it.room.password) attemptEnterRoom(id, t, it.room.password); else enterChatRoom(id, t);
}
if ('serviceWorker' in navigator && navigator.serviceWorker && typeof navigator.serviceWorker.addEventListener === 'function') {
    navigator.serviceWorker.addEventListener('message', (e) => {
        const d = e.data || {};
        if (d.type === 'open-room' && typeof d.roomId === 'string') {
            pendingOpenRoomId = d.roomId;
            if (roomListCache.length) openPendingRoomFromNotification();
        }
    });
}

// 방 목록 화면 그리기(데이터는 roomListCache). 알림 끄기처럼 기기에만 저장한 설정이 바뀌면 이것만 다시 부릅니다.
let roomListCache = [];
let roomFilter = 'all';
function setRoomFilter(f) {
    roomFilter = ['all', 'unread', 'direct', 'group'].includes(f) ? f : 'all';
    document.querySelectorAll('#room-filter .chip').forEach(c => c.classList.toggle('active', c.dataset.filter === roomFilter));
    renderRoomList();
}
function renderRoomList() {
    const chatListEl = document.getElementById('chat-list');
    if (!chatListEl) return;
    const validRooms = roomListCache.filter(({ room, unreadCount }) =>
        roomFilter === 'all' || (roomFilter === 'unread' && unreadCount > 0) || (roomFilter === 'direct' && (room.isDirect || room.isSelf === true)) || (roomFilter === 'group' && !room.isDirect && room.isSelf !== true));
    const unreadTotal = roomListCache.filter(r => r.unreadCount > 0).length;
    const unreadChip = document.querySelector('#room-filter .chip[data-filter="unread"]');
    if (unreadChip) unreadChip.innerText = unreadTotal ? `안 읽음 ${unreadTotal}` : '안 읽음';
    const isAdminView = checkIsAdmin(currentUser);
        chatListEl.innerHTML = '';
        if (validRooms.length === 0) {
            chatListEl.innerHTML = (roomFilter !== 'all' && roomListCache.length) ? '<div class="empty"><i class="fa-regular fa-comments"></i><strong>해당하는 대화방이 없어요</strong></div>' : EMPTY_ROOMS_HTML;
            return;
        }

        const fragment = document.createDocumentFragment();

        validRooms.forEach(({ roomId, room, unreadCount, isJoined }) => {
            const isPinned = !!(room.pinnedBy && currentUser && room.pinnedBy[currentUser.id]);
            const isLocked = !!room.password;
            const isMuted = isRoomMuted(roomId);
            const memberCount = Object.keys(room.membersInfo || room.members || {}).length;

            let displayTitle = roomDisplayName(room);
            let partnerId = directPartnerId(room);
            const selfRoom = room.isSelf === true;
            if (selfRoom && currentUser) partnerId = currentUser.id;

            const roomDiv = document.createElement('div');
            roomDiv.className = `chat-room-item ${currentRoomId === roomId ? 'active-room' : ''}`;
            roomDiv.id = `room-item-${roomId}`;
            roomDiv.setAttribute("data-title", displayTitle);
            roomDiv.dataset.roomId = roomId;
            roomDiv.onclick = () => { if (Date.now() - roomLongPressAt < 800) return; attemptEnterRoom(roomId, displayTitle, room.password); };

            roomDiv.innerHTML = `
                ${partnerId ? avatarHtml(partnerId, displayTitle, '', false) : `<div class="avatar" style="background:${getUserAvatarColor(roomId)}">${escapeHtml(displayTitle.charAt(0))}</div>`}
                <div class="room-body">
                    <div class="room-top">
                        <span class="room-name">${selfRoom ? '<span class="me-badge">나</span>' : ''}${escapeHtml(displayTitle)}${(!room.isDirect && memberCount > 2) ? `<span class="room-count">${memberCount}</span>` : ''}<span class="room-icons">${isPinned ? '<i class="fa-solid fa-thumbtack" title="고정된 방"></i>' : ''}${isMuted ? '<i class="fa-solid fa-bell-slash" title="알림 끈 방"></i>' : ''}${isLocked ? '<i class="fa-solid fa-lock" title="잠긴 방"></i>' : ''}</span>${(isAdminView && !isJoined) ? ' <span class="tag">관리자 보기</span>' : ''}</span>
                        <span class="room-time">${escapeHtml(formatListTime(room.lastTimestamp))}</span>
                    </div>
                    <div class="room-bottom">
                        <span class="room-preview">${(() => { const ev = upcomingEvents(room.schedules, 0); return ev.length ? `<span class="room-event">${eventIcon(ev[0].s.title)} 오늘 ${escapeHtml(String(ev[0].s.title || '').slice(0, 30))}</span> ` : ''; })()}${room.lastMessage ? `<span class="room-preview-sender">${escapeHtml(previewSenderPrefix(room))}</span>` : ''}${escapeHtml(room.lastMessage || '')}</span>
                        ${(unreadCount > 0 && unreadCache[roomId] && unreadCache[roomId].mention) ? '<span class="mention-badge" title="나를 부른 메시지">@</span>' : ''}
                        ${unreadCount > 0 ? `<span class="badge${isMuted ? ' muted' : ''}">${unreadCount > 99 ? '99+' : unreadCount}</span>` : ''}
                    </div>
                </div>
                <button class="room-more" onclick="event.stopPropagation(); openRoomActions(${jsArg(roomId)})" aria-label="방 메뉴" title="방 메뉴"><i class="fa-solid fa-ellipsis-vertical"></i></button>
            `;
            fragment.appendChild(roomDiv);
        });

        chatListEl.appendChild(fragment);
        if (document.getElementById('chat-search-input')?.value) filterChatRooms();
}

// ==========================================
// 🔕 방 알림 끄기(이 기기만) + 방 길게 누르기 메뉴(고정·알림·나가기)
// ==========================================
let roomLongPressAt = 0;
function mutedRooms() {
    try { const v = JSON.parse(localStorage.getItem('wm.muted') || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; }
}
function roomMutedOnServer(roomId) {
    if (!roomId || !currentUser) return false;
    const it = roomListCache.find(r => r.roomId === roomId);
    const room = (it && it.room) || (roomId === currentRoomId ? currentRoomData : null);
    return !!(room && room.mutedBy && room.mutedBy[currentUser.id] === true);
}
function isRoomMuted(roomId) { return !!roomId && (mutedRooms().includes(roomId) || roomMutedOnServer(roomId)); }
function toggleRoomMute(roomId) {
    const nowMuted = !isRoomMuted(roomId);
    const list = mutedRooms().filter(id => id !== roomId);
    if (nowMuted) list.push(roomId);
    try { localStorage.setItem('wm.muted', JSON.stringify(list)); } catch (e) {}
    // 방 정보에도 기록: 다른 기기와 "앱이 닫혀 있을 때 알림"(서버 기능)도 따르게
    if (currentUser) {
        database.ref(`rooms/${roomId}/mutedBy/${currentUser.id}`).set(nowMuted ? true : null).catch((e) => console.warn('알림 끄기 저장 실패:', e));
        const it = roomListCache.find(r => r.roomId === roomId);
        if (it) { it.room.mutedBy = Object.assign({}, it.room.mutedBy || {}); if (nowMuted) it.room.mutedBy[currentUser.id] = true; else delete it.room.mutedBy[currentUser.id]; }
        if (roomId === currentRoomId && currentRoomData) { currentRoomData.mutedBy = Object.assign({}, currentRoomData.mutedBy || {}); if (nowMuted) currentRoomData.mutedBy[currentUser.id] = true; else delete currentRoomData.mutedBy[currentUser.id]; }
    }
    renderRoomList();
}

function openRoomActions(roomId) {
    const item = roomListCache.find(r => r.roomId === roomId);
    if (!item) return;
    const isPinned = !!(item.room.pinnedBy && currentUser && item.room.pinnedBy[currentUser.id]);
    const muted = isRoomMuted(roomId);
    const title = document.getElementById(`room-item-${roomId}`)?.getAttribute('data-title') || item.room.title || '대화방';
    let sheet = document.getElementById('room-action-sheet');
    if (!sheet) {
        sheet = document.createElement('div');
        sheet.id = 'room-action-sheet';
        sheet.className = 'sheet-overlay';
        sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.style.display = 'none'; });
        document.body.appendChild(sheet);
    }
    sheet.innerHTML = `
        <div class="sheet" role="menu">
            <div class="sheet-preview"><b></b></div>
            <button class="sheet-btn" data-act="pin"><i class="fa-solid fa-thumbtack"></i>${isPinned ? '고정 해제' : '맨 위에 고정'}</button>
            <button class="sheet-btn" data-act="mute"><i class="fa-solid ${muted ? 'fa-bell' : 'fa-bell-slash'}"></i>${muted ? '알림 켜기' : '알림 끄기 (이 기기)'}</button>
            ${item.isJoined ? '<button class="sheet-btn danger" data-act="leave"><i class="fa-solid fa-arrow-right-from-bracket"></i>나가기</button>' : ''}
            <button class="sheet-btn cancel" data-act="cancel">닫기</button>
        </div>`;
    sheet.querySelector('.sheet-preview b').innerText = title;
    sheet.querySelectorAll('.sheet-btn').forEach(btn => btn.addEventListener('click', () => {
        sheet.style.display = 'none';
        const act = btn.dataset.act;
        if (act === 'pin') togglePinRoom(roomId);
        else if (act === 'mute') toggleRoomMute(roomId);
        else if (act === 'leave') leaveChatRoom(roomId, title);
    }));
    sheet.style.display = 'flex';
}

(function bindRoomLongPress() {
    let timer = null, sx = 0, sy = 0;
    const find = (el) => { const it = el && el.closest ? el.closest('.chat-room-item') : null; return it ? it.dataset.roomId : null; };
    document.addEventListener('touchstart', (e) => {
        const id = find(e.target);
        if (!id) return;
        sx = e.touches[0].clientX; sy = e.touches[0].clientY;
        clearTimeout(timer);
        timer = setTimeout(() => { timer = null; roomLongPressAt = Date.now(); if (navigator.vibrate) navigator.vibrate(15); openRoomActions(id); }, 500);
    }, { passive: true });
    document.addEventListener('touchmove', (e) => {
        if (!timer) return;
        const t = e.touches[0];
        if (Math.abs(t.clientX - sx) > 10 || Math.abs(t.clientY - sy) > 10) { clearTimeout(timer); timer = null; }
    }, { passive: true });
    document.addEventListener('touchend', () => { clearTimeout(timer); timer = null; });
    document.addEventListener('contextmenu', (e) => {
        const id = find(e.target);
        if (!id) return;
        e.preventDefault();
        openRoomActions(id);
    });
})();

function toggleCreateRoomModal() {
    const modal = document.getElementById('create-room-modal');
    if (!modal) return;
    const isHidden = modal.style.display === 'none' || modal.style.display === '';
    modal.style.display = isHidden ? 'flex' : 'none';

    if (isHidden) {
        document.getElementById('new-room-title').value = '';
        document.getElementById('new-room-password').value = '';
        loadFriendsForCreateRoom();
    }
}

function loadFriendsForCreateRoom() {
    const listEl = document.getElementById('create-room-friends-list');
    if (!listEl) return;

    listEl.innerHTML = '<div class="empty" style="padding:1rem"><span>불러오는 중…</span></div>';

    database.ref('users').once('value').then((snapshot) => {
        listEl.innerHTML = '';
        if (!snapshot.exists()) return;

        const isSuperAdmin = checkIsAdmin(currentUser);

        snapshot.forEach((child) => {
            const user = child.val();
            if (!user || user.id === currentUser?.id) return;
            if (!isSuperAdmin && user.groupId !== currentUser.groupId) return;

            const item = document.createElement('label');
            item.innerHTML = `
                <input type="checkbox" value="${escapeHtml(user.id)}" data-name="${escapeHtml(user.name)}" class="create-room-friend-checkbox">
                ${avatarHtml(user.id, user.name, 'avatar-sm', false)}
                <span>${escapeHtml(user.name)}</span>
            `;
            listEl.appendChild(item);
        });
    });
}

async function createRoomWithFriends() {
    const titleInput = document.getElementById('new-room-title');
    const pwInput = document.getElementById('new-room-password');

    const roomTitle = titleInput?.value.trim();
    const roomPassword = pwInput?.value.trim();

    if (!roomTitle) return alert("대화방 이름을 입력해 주세요.");

    const checkedBoxes = document.querySelectorAll('.create-room-friend-checkbox:checked');
    const myId = currentUser ? currentUser.id : 'unknown';
    const myName = currentUser ? currentUser.name : '사용자';

    const now = Date.now();
    const membersObj = {};
    const membersInfoObj = {};
    const membersJoinedAtObj = {}; // 🛠️ [수정] 대화방 생성 시 참여 유저들의 입장 시각 저장

    membersObj[myId] = true;
    membersInfoObj[myId] = myName;
    membersJoinedAtObj[myId] = now;

    checkedBoxes.forEach(box => {
        const userId = box.value;
        const userName = box.getAttribute('data-name') || userId;
        membersObj[userId] = true;
        membersInfoObj[userId] = userName;
        membersJoinedAtObj[userId] = now;
    });

    try {
        const newRoomRef = database.ref('rooms').push();
        let hashedPw = roomPassword ? await sha256(roomPassword) : null;

        await newRoomRef.set({
            title: roomTitle,
            createdBy: myId,
            creatorName: myName,
            createdAt: now,
            lastMessage: "대화방이 생성되었습니다.",
            lastTimestamp: now,
            members: membersObj,
            membersInfo: membersInfoObj,
            membersJoinedAt: membersJoinedAtObj,
            password: hashedPw
        });

        await database.ref(`messages/${newRoomRef.key}`).push({
            senderId: 'system',
            senderName: '시스템',
            text: `📢 [${myName}]님이 대화방을 개설했습니다.`,
            timestamp: now
        });

        alert("새 대화방이 개설되었습니다!");
        toggleCreateRoomModal();
        loadChatRooms();
    } catch (error) {
        console.error("방 생성 실패:", error);
    }
}

function filterChatRooms() {
    const query = document.getElementById('chat-search-input')?.value.toLowerCase().trim() || '';
    document.querySelectorAll('.chat-room-item').forEach((item) => {
        const title = item.getAttribute('data-title')?.toLowerCase() || '';
        item.style.display = title.includes(query) ? 'flex' : 'none';
    });
}

// ==========================================
// 📅 공유 일정 기능 (Schedules)
// ==========================================

function toggleScheduleModal() {
    const modal = document.getElementById('schedule-modal');
    if (!currentRoomId || !modal) return;

    if (modal.classList.contains('hidden')) {
        modal.classList.remove('hidden');
        listenSharedSchedules();
    } else {
        modal.classList.add('hidden');
        if (scheduleListener) {
            database.ref(`rooms/${currentRoomId}/schedules`).off('value', scheduleListener);
            scheduleListener = null;
        }
    }
}

function listenSharedSchedules() {
    const listEl = document.getElementById('schedule-list');
    if (!listEl) return;

    scheduleListener = database.ref(`rooms/${currentRoomId}/schedules`).on('value', (snapshot) => {
        listEl.innerHTML = '';
        if (!snapshot.exists()) {
            listEl.innerHTML = '<div class="empty"><i class="fa-regular fa-calendar"></i><strong>아직 일정이 없어요</strong><span>위에서 날짜와 내용을 넣어 함께 볼 일정을 등록해 보세요.</span></div>';
            return;
        }

        const items = [];
        snapshot.forEach((child) => { items.push({ id: child.key, s: child.val() || {} }); });
        items.forEach(it => { it.info = scheduleInfo(it.s); });
        items.sort((x, y) => {
            const px = x.info && x.info.days >= 0, py = y.info && y.info.days >= 0;
            if (px !== py) return px ? -1 : 1;
            if (!x.info || !y.info) return x.info ? -1 : (y.info ? 1 : 0);
            return px ? x.info.days - y.info.days : y.info.days - x.info.days;
        });
        items.forEach(({ id: schedId, s: sched, info }) => {
            const item = document.createElement('div');
            item.className = `sched-item${info && info.days < 0 ? ' past' : ''}${info && info.days === 0 ? ' today' : ''}`;
            item.innerHTML = `
                <div class="sched-date">${escapeHtml(sched.date || '')}</div>
                <div class="sched-body">
                    <div class="sched-title">${escapeHtml(sched.title || '')}${sched.yearly === true ? ' <span class="tag">매년</span>' : ''}</div>
                    <div class="sched-by">${escapeHtml(sched.creatorName || '')} 님이 등록</div>
                </div>
                ${info ? `<span class="sched-dday">${escapeHtml(info.label)}</span>` : ''}
                <button class="icon-btn" onclick="deleteSharedSchedule(${jsArg(schedId)})" aria-label="일정 삭제"><i class="fa-regular fa-trash-can"></i></button>
            `;
            listEl.appendChild(item);
        });
    });
}

// 날짜 계산: 'YYYY-MM-DD' → 오늘부터 며칠 남았는지(매년 반복이면 다음 돌아오는 날)
function todayStart(now) {
    const t = now ? new Date(now) : new Date();
    return new Date(t.getFullYear(), t.getMonth(), t.getDate());
}
function todayKey(now) {
    const t = todayStart(now);
    return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}
function scheduleInfo(sched, now) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String((sched && sched.date) || ''));
    if (!m) return null;
    const y = +m[1], mo = +m[2], da = +m[3];
    if (mo < 1 || mo > 12 || da < 1 || da > 31) return null;
    const today = todayStart(now);
    const onYear = (yr) => {
        const last = new Date(yr, mo, 0).getDate(); // 2월 29일 → 평년엔 28일
        return new Date(yr, mo - 1, Math.min(da, last));
    };
    let target;
    if (sched.yearly === true) {
        target = onYear(today.getFullYear());
        if (target < today) target = onYear(today.getFullYear() + 1);
    } else {
        target = onYear(y);
    }
    const days = Math.round((target - today) / 86400000);
    let label = days === 0 ? '오늘' : (days > 0 ? `D-${days}` : '지난 일정');
    if (days > 0 && days === 1) label = '내일';
    return { days, label, target };
}
function upcomingEvents(schedules, withinDays, now) {
    if (!schedules || typeof schedules !== 'object') return [];
    return Object.keys(schedules)
        .map(id => ({ id, s: schedules[id] || {}, info: scheduleInfo(schedules[id] || {}, now) }))
        .filter(e => e.info && e.info.days >= 0 && e.info.days <= withinDays)
        .sort((a, b) => a.info.days - b.info.days);
}
function eventIcon(title) {
    return /생일|생신|탄생/.test(title || '') ? '🎂' : (/기념일|결혼|주년/.test(title || '') ? '💐' : '📅');
}

// 대화방 위 다가오는 일정 배너(오늘~7일 안)
function memberBirthdayEvents() {
    const out = [];
    Object.keys(currentRoomMembers || {}).forEach((uid) => {
        const u = usersCache[uid];
        if (!u || !validBirthday(u.birthday)) return;
        const info = birthdayInfo(u.birthday);
        if (info && info.days <= 7) out.push({ id: 'bday-' + uid, s: { title: `${u.name || uid}님 생일` }, info });
    });
    return out;
}
function renderEventBanner(schedules) {
    const el = document.getElementById('event-banner');
    if (!el) return;
    const ev = upcomingEvents(schedules, 7).concat(memberBirthdayEvents()).sort((a, b) => a.info.days - b.info.days);
    if (!ev.length) { el.classList.add('hidden'); return; }
    const first = ev[0];
    const title = String(first.s.title || '').slice(0, 100);
    const when = first.info.days === 0 ? '오늘' : (first.info.days === 1 ? '내일' : `D-${first.info.days}`);
    el.querySelector('.event-text').innerHTML = `${eventIcon(title)} <strong>${escapeHtml(when)}</strong> ${escapeHtml(title)}${ev.length > 1 ? ` <span class="event-more">외 ${ev.length - 1}개</span>` : ''}`;
    el.classList.toggle('today', first.info.days === 0);
    el.classList.remove('hidden');
    // 오늘 일정이 있으면 하루에 한 번 축하 효과
    if (first.info.days === 0 && currentRoomId) {
        const key = `wm.eventCelebrated.${currentRoomId}`;
        let seen = '';
        try { seen = localStorage.getItem(key) || ''; } catch (e) {}
        if (seen !== todayKey()) {
            try { localStorage.setItem(key, todayKey()); } catch (e) {}
            launchConfetti();
        }
    }
}

async function addSharedSchedule() {
    const titleInput = document.getElementById('sched-title');
    const dateInput = document.getElementById('sched-date');
    if (!titleInput || !dateInput) return;

    const title = titleInput.value.trim().slice(0, 100);
    const date = dateInput.value;
    const yearlyInput = document.getElementById('sched-yearly');
    const yearly = !!(yearlyInput && yearlyInput.checked);

    if (!title || !date) return alert('일정 제목과 날짜를 입력해 주세요.');

    try {
        await database.ref(`rooms/${currentRoomId}/schedules`).push({
            title: title,
            date: date,
            yearly: yearly,
            creatorId: currentUser.id,
            creatorName: currentUser.name,
            createdAt: Date.now()
        });

        await database.ref(`messages/${currentRoomId}`).push({
            senderId: 'system',
            senderName: '🗓️ 일정 알림',
            text: `📢 [공유 일정] ${currentUser.name}님이 일정을 등록했습니다.\n📌 ${title} (${date}${yearly ? ', 매년' : ''})`,
            timestamp: Date.now()
        });

        titleInput.value = '';
        dateInput.value = '';
        if (yearlyInput) yearlyInput.checked = false;
        toggleScheduleModal();
    } catch (error) {
        console.error("일정 등록 실패:", error);
    }
}

async function deleteSharedSchedule(schedId) {
    if (!confirm("이 일정을 삭제하시겠습니까?")) return;
    try {
        await database.ref(`rooms/${currentRoomId}/schedules/${schedId}`).remove();
    } catch (error) {
        console.error("일정 삭제 실패:", error);
    }
}

// ==========================================
// 🔲 모달 및 UI 제어 함수
// ==========================================

// ==========================================
// 🖼️ 사진 모아보기 + 크게 보기(이전·다음·저장)
// ==========================================
let viewerList = [];
let viewerIndex = 0;

function roomPhotos() {
    return Object.keys(renderedMessages)
        .map(id => ({ id, src: renderedMessages[id].imgSrc, mediaId: renderedMessages[id].mediaId || '', ts: renderedMessages[id].timestamp, by: renderedMessages[id].senderName }))
        .filter(p => p.src)
        .sort((a, b) => a.ts - b.ts);
}

function openGallery() {
    const modal = document.getElementById('gallery-modal');
    const grid = document.getElementById('gallery-grid');
    if (!modal || !grid) return;
    const photos = roomPhotos();
    document.getElementById('gallery-count').innerText = photos.length ? `${photos.length}장` : '';
    if (!photos.length) {
        grid.innerHTML = '<div class="empty"><i class="fa-regular fa-images"></i><strong>아직 사진이 없어요</strong><span>불러온 메시지 안의 사진을 모아 보여 드려요.</span></div>';
    } else {
        grid.innerHTML = '';
        photos.slice().reverse().forEach((p) => {
            const btn = document.createElement('button');
            btn.className = 'gallery-thumb';
            btn.setAttribute('aria-label', `${p.by || ''} 사진 크게 보기`);
            const img = document.createElement('img');
            img.src = p.src;
            img.alt = '';
            img.loading = 'lazy';
            btn.appendChild(img);
            btn.onclick = () => openRoomPhoto(p.id);
            grid.appendChild(btn);
        });
    }
    modal.style.display = 'flex';
}

function closeGallery() {
    const modal = document.getElementById('gallery-modal');
    if (modal) modal.style.display = 'none';
}

function openRoomPhoto(msgId) {
    const photos = roomPhotos();
    const i = photos.findIndex(p => p.id === msgId);
    if (i < 0) return;
    viewerList = photos;
    viewerIndex = i;
    showViewerPhoto();
    document.getElementById('image-viewer-modal').style.display = 'flex';
}

function openImageViewer(src) {
    viewerList = [{ id: '', src, ts: 0, by: '' }];
    viewerIndex = 0;
    showViewerPhoto();
    const modal = document.getElementById('image-viewer-modal');
    if (modal) modal.style.display = 'flex';
}

function showViewerPhoto() {
    const p = viewerList[viewerIndex];
    if (!p) return;
    const img = document.getElementById('image-viewer-img');
    const full = p.mediaId && currentRoomId ? mediaCache[`${currentRoomId}/${p.mediaId}`] : '';
    if (img) img.src = full || p.src;
    // 원본은 크게 볼 때만 내려받음(먼저 미리보기를 보여 주고 바꿔 끼움)
    if (p.mediaId && currentRoomId && !full) {
        const idx = viewerIndex, roomId = currentRoomId;
        loadMedia(roomId, p.mediaId).then((src) => {
            const s = safeUrl(src, true);
            if (!s || viewerList[viewerIndex] !== p || idx !== viewerIndex) return;
            if (img) img.src = s;
            const sv = document.getElementById('viewer-save');
            if (sv) sv.href = s;
        }).catch((e) => console.warn('원본 사진 불러오기 실패:', e));
    }
    const many = viewerList.length > 1;
    const counter = document.getElementById('viewer-counter');
    if (counter) counter.innerText = many ? `${viewerIndex + 1} / ${viewerList.length}` : '';
    const prev = document.getElementById('viewer-prev'), next = document.getElementById('viewer-next');
    if (prev) prev.style.visibility = many && viewerIndex > 0 ? 'visible' : 'hidden';
    if (next) next.style.visibility = many && viewerIndex < viewerList.length - 1 ? 'visible' : 'hidden';
    const save = document.getElementById('viewer-save');
    if (save) {
        save.href = full || p.src;
        const dt = p.ts ? new Date(p.ts) : new Date();
        const pad = (n) => String(n).padStart(2, '0');
        save.download = `photo-${dt.getFullYear()}${pad(dt.getMonth() + 1)}${pad(dt.getDate())}-${pad(dt.getHours())}${pad(dt.getMinutes())}${pad(dt.getSeconds())}.jpg`;
    }
}

function viewerStep(delta, event) {
    if (event) event.stopPropagation();
    const n = viewerIndex + delta;
    if (n < 0 || n >= viewerList.length) return;
    viewerIndex = n;
    showViewerPhoto();
}

function closeImageViewer() {
    const modal = document.getElementById('image-viewer-modal');
    if (modal) modal.style.display = 'none';
}

(function bindViewerSwipe() {
    let sx = 0, sy = 0;
    document.addEventListener('touchstart', (e) => {
        if (!e.target.closest || !e.target.closest('#image-viewer-modal')) return;
        sx = e.touches[0].clientX; sy = e.touches[0].clientY;
    }, { passive: true });
    document.addEventListener('touchend', (e) => {
        if (!e.target.closest || !e.target.closest('#image-viewer-modal')) return;
        const t = e.changedTouches[0];
        const dx = t.clientX - sx, dy = t.clientY - sy;
        if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) viewerStep(dx < 0 ? 1 : -1);
    }, { passive: true });
    document.addEventListener('keydown', (e) => {
        const modal = document.getElementById('image-viewer-modal');
        if (!modal || modal.style.display !== 'flex') return;
        if (e.key === 'ArrowLeft') viewerStep(-1);
        else if (e.key === 'ArrowRight') viewerStep(1);
        else if (e.key === 'Escape') closeImageViewer();
    });
})();

function toggleChangePwModal() {
    const modal = document.getElementById('change-pw-modal');
    if (!modal) return;
    const isHidden = modal.style.display === 'none' || modal.style.display === '';
    modal.style.display = isHidden ? 'flex' : 'none';
}

async function handleChangePassword() {
    if (!currentUser) return alert("로그인이 필요합니다.");

    const newPw = document.getElementById('new-password-input')?.value.trim();
    const confirmPw = document.getElementById('new-password-confirm')?.value.trim();

    if (!newPw || !confirmPw) return alert("새 비밀번호를 입력해 주세요.");
    if (newPw !== confirmPw) return alert("새 비밀번호가 일치하지 않습니다.");
    if (newPw.length < 4) return alert("비밀번호는 최소 4자리 이상이어야 합니다.");

    try {
        // 비밀번호는 정식 계정(Firebase 로그인)에만 있습니다
        const authUser = fbAuth && fbAuth.currentUser;
        if (!authUser || authUser.uid !== currentUser.authUid) {
            return alert("보안을 위해 로그아웃 후 다시 로그인한 다음, 바로 비밀번호를 바꿔 주세요.");
        }
        try {
            await authUser.updatePassword(authPasswordFor(newPw));
        } catch (e) {
            if (e && e.code === 'auth/requires-recent-login') {
                return alert("보안을 위해 로그아웃 후 다시 로그인한 다음, 바로 비밀번호를 바꿔 주세요.");
            }
            console.error("비밀번호 변경 오류:", e);
            return alert("비밀번호 변경 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.");
        }

        alert("비밀번호가 성공적으로 변경되었습니다!");
        toggleChangePwModal();
    } catch (error) {
        console.error("비밀번호 변경 오류:", error);
    }
}

// ==========================================
// 👑 관리자 센터
// ==========================================

function openSettingsOrAdmin() {
    if (!currentUser) return alert("로그인이 필요합니다.");
    if (checkIsAdmin(currentUser)) {
        toggleAdminModal();
    } else {
        toggleChangePwModal();
    }
}

function toggleAdminModal() {
    const modal = document.getElementById('admin-modal');
    if (!modal) return;
    const isHidden = modal.style.display === 'none' || modal.style.display === '';
    modal.style.display = isHidden ? 'flex' : 'none';

    if (isHidden) switchAdminTab('users');
}

function switchAdminTab(tabName) {
    const usersTab = document.getElementById('admin-tab-users');
    const roomsTab = document.getElementById('admin-tab-rooms');
    const usersBtn = document.getElementById('admin-tab-users-btn');
    const roomsBtn = document.getElementById('admin-tab-rooms-btn');
    const isUsers = tabName === 'users';

    if (usersTab) usersTab.style.display = isUsers ? 'block' : 'none';
    if (roomsTab) roomsTab.style.display = isUsers ? 'none' : 'block';
    if (usersBtn) usersBtn.className = isUsers ? 'btn-soft' : 'btn-secondary';
    if (roomsBtn) roomsBtn.className = isUsers ? 'btn-secondary' : 'btn-soft';
    if (isUsers) loadAdminUsersList(); else loadAdminRoomsList();
}

function loadAdminUsersList() {
    const listEl = document.getElementById('admin-tab-users');
    if (!listEl) return;

    listEl.innerHTML = '<div style="text-align:center; padding:15px; color:var(--text-muted);">회원 목록 불러오는 중...</div>';

    database.ref('users').once('value', (snapshot) => {
        listEl.innerHTML = '';
        if (!snapshot.exists()) return;

        // 🔐 보안 계정 연결 현황과 예전 비밀번호 값 정리 현황
        let total = 0, linked = 0, legacyLeft = 0;
        snapshot.forEach((child) => {
            const u = child.val() || {};
            total++;
            if (u.authUid) linked++;
            if (u.password) legacyLeft++;
        });
        const allGood = linked === total && legacyLeft === 0;
        const summary = document.createElement('div');
        summary.id = 'admin-auth-summary';
        summary.style = `margin-bottom:8px; padding:8px 10px; border-radius:8px; font-size:.8125rem; line-height:1.5; ${allGood ? 'background:var(--accent-soft); color:var(--accent-text);' : 'background:var(--warn-soft); color:var(--warn-text);'}`;
        const lines = [];
        lines.push(linked === total ? `🔐 모든 회원(${total}명)이 보안 계정에 연결되어 있습니다.` : `🔐 보안 계정 연결: ${linked}/${total}명 (연결 안 된 분은 관리자에게 문의 필요)`);
        lines.push(legacyLeft === 0 ? '🧹 예전 비밀번호 값이 모두 정리되었습니다.' : `🧹 예전 비밀번호 값이 ${legacyLeft}명 남아 있습니다. 다음 로그인 때 자동으로 지워지며, 아래 버튼으로 지금 지울 수도 있습니다.`);
        summary.innerText = lines.join('\n');
        listEl.appendChild(summary);
        if (legacyLeft > 0) {
            const btn = document.createElement('button');
            btn.id = 'admin-clean-legacy-btn';
            btn.className = 'btn btn-soft btn-sm';
            btn.style.marginBottom = '8px';
            btn.innerText = `예전 비밀번호 값 ${legacyLeft}개 지금 지우기`;
            btn.onclick = adminCleanLegacyPasswords;
            listEl.appendChild(btn);
        }

        snapshot.forEach((child) => {
            const user = child.val();
            const isMe = currentUser && user.id === currentUser.id;
            const isTargetAdmin = checkIsAdmin(user);
            const userGroup = user.groupId || 'etc';

            const item = document.createElement('div');
            item.className = 'admin-user-row';
            item.innerHTML = `
                <div class="admin-user-head">
                    <span class="admin-user-name">${isTargetAdmin ? '👑 ' : ''}${escapeHtml(user.name)}</span>
                    <span class="admin-user-id">@${escapeHtml(user.id)}</span>
                    <span class="auth-link-badge ${user.authUid ? 'ok' : 'warn'}">${user.authUid ? '🔐연결됨' : '⏳미연결'}</span>
                </div>
                <div class="admin-user-actions">
                    <select onchange="changeUserGroup(${jsArg(user.id)}, this.value)" aria-label="그룹">
                        <option value="company" ${userGroup === 'company' ? 'selected' : ''}>🏢 회사</option>
                        <option value="family" ${userGroup === 'family' ? 'selected' : ''}>🏠 가족</option>
                        <option value="friends" ${userGroup === 'friends' ? 'selected' : ''}>🎓 친구</option>
                        <option value="etc" ${userGroup === 'etc' ? 'selected' : ''}>🌐 기타</option>
                    </select>
                    <button class="admin-reset-btn admin-rename-btn" onclick="adminRenameUser(${jsArg(user.id)}, ${jsArg(user.name)})" title="이름 바꾸기">✏️ 이름</button>
                    <button class="admin-reset-btn" onclick="adminCreateResetCode(${jsArg(user.id)}, ${jsArg(user.name)})" title="비밀번호 재설정 코드 만들기">🔑 비밀번호 재설정</button>
                    ${(isMe || isTargetAdmin)
                        ? '<span class="admin-user-note">본인·관리자</span>'
                        : `<button class="admin-kick-btn" onclick="adminKickUser(${jsArg(user.id)}, ${jsArg(user.name)})">🚫 강퇴</button>`
                    }
                </div>
            `;
            listEl.appendChild(item);
        });
    });
}

// 🧹 관리자: 남아 있는 예전 비밀번호 값(users/{아이디}/password)을 한 번에 지움
async function adminCleanLegacyPasswords() {
    if (!currentUser || !checkIsAdmin(currentUser)) return alert("권한이 없습니다.");
    if (!confirm("남아 있는 예전 비밀번호 값을 모두 지울까요?\n로그인에는 영향이 없습니다.")) return;
    try {
        const snap = await database.ref('users').once('value');
        const updates = {};
        snap.forEach((child) => {
            const u = child.val() || {};
            if (u.password && isSafeKey(child.key)) updates[`users/${child.key}/password`] = null;
        });
        const count = Object.keys(updates).length;
        if (count > 0) await database.ref().update(updates);
        alert(`예전 비밀번호 값 ${count}개를 지웠습니다.`);
        loadAdminUsersList();
    } catch (e) {
        console.error("예전 비밀번호 값 정리 오류:", e);
        alert("정리 중 오류가 발생했습니다.");
    }
}

async function adminKickUser(targetUserId, targetUserName) {
    if (!confirm(`정말로 [${targetUserName}] 계정을 삭제하시겠습니까?`)) return;
    try {
        const snap = await database.ref(`users/${targetUserId}/authUid`).once('value');
        const authUid = snap.val();
        const updates = { [`users/${targetUserId}`]: null, [`profileCovers/${targetUserId}`]: null };
        if (typeof authUid === 'string' && isSafeKey(authUid)) updates[`authUsers/${authUid}`] = null;
        await database.ref().update(updates);
        alert(`[${targetUserName}] 계정이 삭제되었습니다.`);
        loadAdminUsersList();
    } catch (error) {
        console.error("계정 삭제 오류:", error);
    }
}

function loadAdminRoomsList() {
    const listEl = document.getElementById('admin-tab-rooms');
    if (!listEl) return;

    database.ref('rooms').once('value', (snapshot) => {
        listEl.innerHTML = '';
        if (!snapshot.exists()) return;

        snapshot.forEach((child) => {
            const room = child.val();
            const roomId = child.key;

            const item = document.createElement('div');
            item.style = "display:flex; justify-content:space-between; align-items:center; padding:8px; border-bottom:1px solid var(--border); font-size:12px;";
            item.innerHTML = `
                <div style="overflow:hidden; padding-right:8px;">
                    <div style="font-weight:600; color:var(--text); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(room.title || '1:1 대화방')}</div>
                </div>
                <button onclick="adminDeleteRoom(${jsArg(roomId)}, ${jsArg(room.title || '대화방')})" style="background:var(--danger-soft); color:var(--danger); border:none; padding:3px 6px; border-radius:4px; font-size:11px; cursor:pointer;">
                    🗑️ 폐쇄
                </button>
            `;
            listEl.appendChild(item);
        });
    });
}

async function adminDeleteRoom(roomId, roomTitle) {
    if (!confirm(`[${roomTitle}] 대화방을 강제로 폐쇄하시겠습니까?`)) return;
    try {
        await database.ref(`messages/${roomId}`).remove();
        await database.ref(`media/${roomId}`).remove().catch((e) => console.warn('원본 지우기 실패:', e));
        await database.ref(`rooms/${roomId}`).remove();
        alert("대화방이 강제 폐쇄되었습니다.");
        loadAdminRoomsList();
        loadChatRooms();
    } catch (error) {
        console.error("대화방 삭제 오류:", error);
    }
}

// ==========================================
// 🔔 푸시 알림 & 대화방 초대
// ==========================================

// 🔔 알림음 재생 함수
function playNotificationSound() {
  try {
    const audio = new Audio('https://assets.mixkit.co/active_storage/sfx/2869/2869-preview.mp3');
    audio.volume = 0.8;
    audio.play().catch(err => console.log('소리 재생 제한:', err));
  } catch (e) {
    console.error('알림음 오류:', e);
  }
}

let messaging = null;
try { messaging = firebase.messaging(); } catch (e) {}

async function requestPushNotificationPermission() {
    if (!messaging || !currentUser) return;
    try {
        const permission = await Notification.requestPermission();
        if (permission === 'granted') {
            const registration = await navigator.serviceWorker.register('./firebase-messaging-sw.js');
            const token = await messaging.getToken({ serviceWorkerRegistration: registration });
            if (token) {
                await database.ref(`users/${currentUser.id}/pushToken`).set(token);
            }
        }
    } catch (error) {
        console.error("푸시 알림 오류:", error);
    }
}

function toggleInviteMemberModal() {
    const modal = document.getElementById('invite-member-modal');
    if (!modal || !currentRoomId) return;

    const isHidden = modal.style.display === 'none' || modal.style.display === '';
    modal.style.display = isHidden ? 'flex' : 'none';

    if (isHidden) loadFriendsToInvite();
}

async function loadFriendsToInvite() {
    const listEl = document.getElementById('invite-friends-list');
    if (!listEl) return;
    listEl.innerHTML = '<div class="empty" style="padding:1rem"><span>불러오는 중…</span></div>';

    try {
        const roomSnap = await database.ref(`rooms/${currentRoomId}`).once('value');
        if (!roomSnap.exists()) return;
        const room = roomSnap.val();
        const currentMembers = room.membersInfo || room.members || {};

        const usersSnap = await database.ref('users').once('value');
        listEl.innerHTML = '';

        if (!usersSnap.exists()) return;

        usersSnap.forEach((child) => {
            const user = child.val();
            const isAlreadyMember = !!currentMembers[user.id];

            if (user && user.id && !isAlreadyMember) {
                const item = document.createElement('label');
                item.innerHTML = `
                    <input type="checkbox" class="invite-friend-checkbox" value="${escapeHtml(user.id)}" data-name="${escapeHtml(user.name)}">
                    ${avatarHtml(user.id, user.name, 'avatar-sm', false)}
                    <span>${escapeHtml(user.name)}</span>
                `;
                listEl.appendChild(item);
            }
        });
    } catch (err) {
        console.error("초대 목록 로딩 오류:", err);
    }
}

async function createGroupFromDirect(invited) {
    if (!currentUser || !currentRoomData) return;
    const now = Date.now();
    const people = [{ id: currentUser.id, name: currentUser.name }];
    roomMemberIdList(currentRoomData).forEach((id) => { if (id !== currentUser.id) people.push({ id, name: personName(currentRoomData, id) }); });
    invited.forEach((p) => { if (!people.some(x => x.id === p.id)) people.push(p); });
    const members = {}, membersInfo = {}, membersJoinedAt = {};
    people.forEach((p) => { members[p.id] = true; membersInfo[p.id] = p.name; membersJoinedAt[p.id] = now; });
    const title = people.map(p => p.name).join(', ').slice(0, ROOM_TITLE_MAX);
    try {
        const ref = database.ref('rooms').push();
        await ref.set({
            title, createdBy: currentUser.id, creatorName: currentUser.name, createdAt: now,
            lastMessage: '단체 대화방이 만들어졌습니다.', lastTimestamp: now,
            members, membersInfo, membersJoinedAt
        });
        await database.ref(`messages/${ref.key}`).push({
            senderId: 'system', senderName: '시스템',
            text: `📢 [${currentUser.name}]님이 [${invited.map(p => p.name).join(', ')}]님을 초대해 새 대화방을 만들었습니다.`,
            timestamp: now
        });
        toggleInviteMemberModal();
        showToast('새 단체 대화방을 만들었어요. 1:1 대화방은 그대로 있어요.');
        enterChatRoom(ref.key, title);
    } catch (e) {
        console.error('단체 대화방 만들기 실패:', e);
        alert('대화방을 만들지 못했습니다.');
    }
}

async function inviteSelectedFriends() {
    if (!currentRoomId || !currentUser) return;

    const checkedBoxes = document.querySelectorAll('.invite-friend-checkbox:checked');
    if (checkedBoxes.length === 0) return alert("초대할 분을 선택해 주세요.");

    // 1:1 방에서 초대하면 카톡처럼 새 단체방을 만들어 그리로 감(1:1 방은 그대로 남음)
    if (currentRoomData && currentRoomData.isDirect && currentRoomData.isSelf !== true) {
        return createGroupFromDirect(Array.from(checkedBoxes).map(b => ({ id: b.value, name: b.getAttribute('data-name') || b.value })));
    }

    try {
        const roomRef = database.ref(`rooms/${currentRoomId}`);
        const invitedNames = [];
        const updateMembersInfo = {};
        const now = Date.now();

        checkedBoxes.forEach(box => {
            const userId = box.value;
            const userName = box.getAttribute('data-name');
            updateMembersInfo[`membersInfo/${userId}`] = userName;
            updateMembersInfo[`members/${userId}`] = true;
            updateMembersInfo[`membersJoinedAt/${userId}`] = now; // 🛠️ [수정] 초대받은 팀원의 입장 시각 기록
            invitedNames.push(userName);
        });

        await roomRef.update(updateMembersInfo);

        const namesStr = invitedNames.join(', ');
        await database.ref(`messages/${currentRoomId}`).push({
            senderId: 'system',
            senderName: '시스템',
            text: `📢 [${currentUser.name}]님이 [${namesStr}]님을 초대했습니다.`,
            timestamp: now
        });

        alert(`${invitedNames.length}명을 초대했습니다.`);
        toggleInviteMemberModal();
    } catch (error) {
        console.error("친구 초대 실패:", error);
    }
}

// ==========================================
// 📩 팀원 초대 링크 생성 & 검증
// ==========================================

async function generateInviteLink() {
    if (!currentUser) return alert("로그인이 필요합니다.");
    if (!checkIsAdmin(currentUser)) return alert("초대 링크 생성을 위한 관리자 권한이 없습니다.");

    try {
        const selectedGroup = document.getElementById('invite-group-select')?.value || 'etc';
        const groupNames = { company: '회사', family: '가족', friends: '친구', etc: '기타' };
        const groupLabel = groupNames[selectedGroup] || '기타';

        // 맞히기 어려운 무작위 코드 (영문 대문자+숫자 10자)
        const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
        const bytes = new Uint8Array(10);
        crypto.getRandomValues(bytes);
        const randomCode = Array.from(bytes, b => chars[b % chars.length]).join('');
        const inviteCode = `INV-${randomCode}`;

        await database.ref(`invites/${inviteCode}`).set({
            code: inviteCode,
            groupId: selectedGroup,
            createdBy: currentUser.id,
            createdAt: Date.now(),
            isUsed: false
        });

        const baseUrl = window.location.origin + window.location.pathname;
        const inviteUrl = `${baseUrl}?invite=${inviteCode}`;

        await navigator.clipboard.writeText(inviteUrl);
        alert(`🎉 [${groupLabel}] 그룹 초대 링크가 복사되었습니다!\n\n📌 초대 코드: ${inviteCode}\n🏷️ 소속 그룹: ${groupLabel}\n🔗 초대 링크: ${inviteUrl}`);
    } catch (error) {
        console.error("초대 링크 생성 오류:", error);
        alert("초대 링크 생성 실패: 데이터베이스 연결을 확인해 주세요.");
    }
}

function checkInviteUrlParam() {
    const urlParams = new URLSearchParams(window.location.search);
    const inviteCode = urlParams.get('invite');

    if (inviteCode) {
        const inviteInput = document.getElementById('reg-invite-code');
        if (inviteInput) inviteInput.value = inviteCode;
        switchScreen('register-screen');
        alert(`💌 초대 코드가 자동으로 입력되었습니다! (${inviteCode})\n비밀번호와 이름을 입력해 주세요.`);
    }
}

window.addEventListener('DOMContentLoaded', checkInviteUrlParam);

async function changeUserGroup(targetUserId, newGroup) {
    if (!currentUser || !checkIsAdmin(currentUser)) return alert("권한이 없습니다.");

    try {
        await database.ref(`users/${targetUserId}`).update({ groupId: newGroup });
        const groupNames = { company: '회사', family: '가족', friends: '친구', etc: '기타' };
        alert(`✅ @${targetUserId} 님의 그룹이 [${groupNames[newGroup]}] (으)로 변경되었습니다.`);
        if (typeof loadFriendsList === 'function') loadFriendsList();
    } catch (error) {
        console.error("그룹 변경 오류:", error);
    }
}

// ==========================================
// 🔔 FCM 푸시 알림 권한 및 토큰 저장
// ==========================================

async function requestNotificationPermission(userId) {
  if (!userId) return;

  try {
    const messaging = firebase.messaging();

    const permission = await Notification.requestPermission();
    if (permission === 'granted') {
      console.log('알림 권한 허용됨');

      // 📌 [핵심] GitHub Pages 서브폴더(/team-chat/) 경로를 인식하도록 서비스 워커 수동 등록
      const registration = await navigator.serviceWorker.register('./firebase-messaging-sw.js');

      // 📌 getToken 호출 시 serviceWorkerRegistration 옵션 전달
      const token = await messaging.getToken({
        vapidKey: 'BD7trsKliH-oWHIcpBIoXI74qmoYHUNKi1n9KbPSexf0zX9CLUtrieqTwOhh4IhzD04R1zyqhxV1tk_AZsbOc-M',
        serviceWorkerRegistration: registration
      });

      if (token) {
        console.log('FCM 토큰 발급 성공:', token);
        await firebase.database().ref(`users/${userId}/fcmToken`).set(token);
        // 휴대폰·컴퓨터 등 여러 기기에서 모두 알림을 받도록 기기별 토큰도 저장(서버 기능이 둘 다 씀)
        if (!/[.#$\[\]\/]/.test(token)) {
            firebase.database().ref(`users/${userId}/fcmTokens/${token}`).set(true).catch(() => {});
        }

        // 📌 앱을 열어두었을 때 새 메시지가 오면 윈도우/모바일 팝업 알림 생성
        // (다시 로그인해도 같은 알림이 두 번 뜨지 않도록 한 번만 등록)
        if (window.__onMessageBound) return;
        window.__onMessageBound = true;
        messaging.onMessage((payload) => {
          console.log('포그라운드 메시지 수신:', payload);
          if (payload && payload.data && isRoomMuted(payload.data.roomId)) return;
          // 지금 보고 있는 방의 새 메시지는 대화 화면이 직접 알려 주므로 겹치지 않게 건너뜀
          if (payload && payload.data && payload.data.roomId && payload.data.roomId === currentRoomId) return;
          const title = payload.notification?.title || payload.data?.title || 'Web Messenger 알림';
          const options = {
            body: payload.notification?.body || payload.data?.body || '새 메시지가 도착했습니다.',
            icon: './icons/icon-192.png'
          };

          new Notification(title, options);
        });
      } else {
        console.warn('알림 권한이 거부되었거나 토큰을 가져올 수 없습니다.');
      }
    } // 👈 닫는 중괄호가 누락되어 있던 지점입니다!
  } catch (error) {
    console.error('푸시 토큰 발급 중 오류:', error);
  }
}
// ==========================================
// 📱 모바일 키보드 대응 자동 스크롤
// ==========================================
function scrollToBottom() {
  const messageBox = document.getElementById('chat-messages-container') || document.querySelector('.chat-box');
  if (messageBox) {
    messageBox.scrollTop = messageBox.scrollHeight;
  }
}

// 1. 모바일 키보드가 올라와서 화면 높이가 변할 때 맨 아래로 스크롤
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', () => {
    setTimeout(scrollToBottom, 100);
  });
}

// 2. 입력창(input)을 터치할 때 즉시 맨 아래로 스크롤
document.addEventListener('focusin', (e) => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') {
    setTimeout(scrollToBottom, 300);
  }
});
