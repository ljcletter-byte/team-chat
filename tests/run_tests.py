"""가족메신저 화면 시험 (가짜 Firebase 사용, 실제 서버 접속 없음)

실행: python3 -I tests/run_tests.py
필요: pip install playwright && python3 -m playwright install chromium
"""
import hashlib
import json
import mimetypes
import pathlib
import subprocess
import sys
import time

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
TESTS = ROOT / "tests"
BASE = "https://app.test/team-chat/"
FAKE_FB = (TESTS / "rules-engine.js").read_text(encoding="utf-8") + "\n" + (TESTS / "fake-firebase.js").read_text(encoding="utf-8")
TINY_PNG = bytes.fromhex("89504e470d0a1a0a0000000d4948445200000001000000010806000000"
                         "1f15c4890000000d49444154789c6360f8cf00000301010018dd8db00000000049454e44ae426082")
RULES = json.loads((ROOT / "database.rules.json").read_text(encoding="utf-8"))
PW = "test1234"
PW_HASH = hashlib.sha256(PW.encode()).hexdigest()
NOW = int(time.time() * 1000)

# ---- 가짜 데이터 (실제 사람·대화 아님) ----
def seed():
    """가짜 가족 데이터. 지금 실제처럼 모두 정식 계정에 연결되어 있고, 예전 비밀번호 값(password)도 아직 남아 있는 상태"""
    db = raw_seed()
    db["authUsers"] = {}
    for uid_name, u in db["users"].items():
        u["authUid"] = "uid" + uid_name
        db["authUsers"]["uid" + uid_name] = uid_name
    return db


def raw_seed():
    def user(uid, name, group, role="member"):
        return {"id": uid, "name": name, "password": PW_HASH, "role": role, "groupId": group, "createdAt": NOW - 9_000_000}
    return {
        "users": {
            "tester1": user("tester1", "가짜엄마", "family"),
            "tester2": user("tester2", "가짜아빠", "family"),
            "tester3": user("tester3", "가짜동생", "family"),
            "boss": user("boss", "가짜관리자", "family", role="admin"),
        },
        "rooms": {
            "-Room0001": {
                "title": "가짜 가족방", "createdBy": "tester2", "creatorName": "가짜아빠",
                "createdAt": NOW - 8_000_000, "lastMessage": "안녕", "lastTimestamp": NOW - 1000,
                "members": {"tester1": True, "tester2": True, "tester3": True},
                "membersInfo": {"tester1": "가짜엄마", "tester2": "가짜아빠", "tester3": "가짜동생"},
                # tester3은 나중에 들어와서 그 전 메시지는 보지 못합니다
                "membersJoinedAt": {"tester1": NOW - 8_000_000, "tester2": NOW - 8_000_000, "tester3": NOW - 2500},
                "readStatus": {"tester1": NOW - 7_000_000},
            },
        },
        "messages": {
            "-Room0001": {
                "-A0001": {"senderId": "tester2", "senderName": "가짜아빠", "text": "옛날 메시지", "timestamp": NOW - 5_000_000},
                "-A0002": {"senderId": "tester2", "senderName": "가짜아빠", "text": "안녕", "timestamp": NOW - 1000},
            }
        },
    }


INIT_SCRIPT = """
window.__alerts = [];
window.alert = (m) => { window.__alerts.push(String(m)); };
window.confirm = () => true;
window.__notifications = [];
class FakeNotification { constructor(t, o) { window.__notifications.push(t); } }
FakeNotification.permission = 'granted';
FakeNotification.requestPermission = () => Promise.resolve('granted');
window.Notification = FakeNotification;
try {
  const fakeReg = { showNotification: (t) => { window.__notifications.push(t); return Promise.resolve(); } };
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: {
    register: () => Promise.resolve(fakeReg), ready: Promise.resolve(fakeReg) } });
} catch (e) {}
window.Audio = function () { return { play: () => Promise.resolve(), volume: 1 }; };
window.__geoFail = 0;
try {
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: {
    getCurrentPosition: (ok, fail) => setTimeout(() => window.__geoFail
      ? fail({ code: window.__geoFail, message: 'fake' })
      : ok({ coords: { latitude: 37.5665123, longitude: 126.9780456, accuracy: 25 } }), 0) } });
} catch (e) {}
try { navigator.clipboard.writeText = () => Promise.resolve(); } catch (e) {}
"""

results = []
outside_requests = []


def check(name, ok, detail=""):
    results.append((name, bool(ok), detail))
    print(("  통과  " if ok else "  실패  ") + name + (f"  ({detail})" if detail and not ok else ""))


def auth_email(uid_name):
    return "u" + hashlib.sha256(("wm-id:" + uid_name).encode()).hexdigest()[:40] + "@my-team-chat-2712e.firebaseapp.com"


def accounts_for(db):
    """db에서 정식 계정에 연결된 사람마다 가짜 정식 계정(비밀번호 PW)을 만듭니다"""
    return {auth_email(k): {"uid": u["authUid"], "password": "wm1:" + PW}
            for k, u in db.get("users", {}).items() if u.get("authUid")}


def linked_seed():
    db = seed()
    return db, accounts_for(db)


def new_page(browser, db=None, rules=False, accounts=None):
    ctx = browser.new_context(service_workers="block", viewport={"width": 1000, "height": 720})
    if db is None:
        db = seed()
    if accounts is None:
        accounts = accounts_for(db)
    db_json = json.dumps(db, ensure_ascii=False)
    extra = ""
    if rules:
        extra += f"\nwindow.__FAKE_RULES__ = {json.dumps(RULES)};"
    if accounts:
        extra += f"\nwindow.__FAKE_AUTH__ = {json.dumps(accounts)};"
    ctx.add_init_script(INIT_SCRIPT + f"\nwindow.__FAKE_DB__ = {db_json};" + extra)

    def handle(route):
        url = route.request.url
        if url.startswith("https://www.gstatic.com/firebasejs/8.10.1/"):
            body = FAKE_FB if url.endswith("firebase-app.js") else "/* fake */"
            return route.fulfill(status=200, body=body, content_type="application/javascript")
        if url.startswith(BASE):
            rel = url[len(BASE):].split("?")[0].split("#")[0] or "index.html"
            f = (ROOT / rel).resolve()
            if ROOT in f.parents and f.is_file():
                ctype = mimetypes.guess_type(str(f))[0] or "application/octet-stream"
                return route.fulfill(status=200, body=f.read_bytes(), content_type=ctype)
            return route.fulfill(status=404, body="not found")
        if url.startswith("https://fonts.gstatic.com/s/e/notoemoji/latest/"):
            # 움직이는 이모지 대신 1x1 그림 (바깥 접속 없음)
            return route.fulfill(status=200, body=TINY_PNG, content_type="image/png")
        if url.startswith("data:"):
            return route.continue_()
        outside_requests.append(url)
        return route.abort()

    ctx.route("**/*", handle)
    page = ctx.new_page()
    page.__errors = []
    page.on("pageerror", lambda e: page.__errors.append(str(e)))
    return ctx, page


def login(page, uid, url=BASE):
    page.goto(url)
    page.fill("#login-id", uid)
    page.fill("#login-pw", PW)
    page.evaluate("handleLogin()")
    page.wait_for_selector("#main-layout", state="visible")
    page.wait_for_timeout(300)


def enter_room(page, room_id="-Room0001"):
    page.click(f"#room-item-{room_id}")
    page.wait_for_selector("#active-chat-view", state="visible")
    page.wait_for_timeout(300)


def send(page, text):
    page.fill("#chat-input-text", text)
    page.evaluate("sendTextMessage()")
    page.wait_for_timeout(200)


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch()

        print("[1] 로그인과 대화")
        ctx, page = new_page(browser)
        page.goto(BASE)
        page.fill("#login-id", "tester1"); page.fill("#login-pw", "wrong")
        page.evaluate("handleLogin()"); page.wait_for_timeout(200)
        check("틀린 비밀번호는 거절", any("맞지 않" in a for a in page.evaluate("window.__alerts")))
        login(page, "tester1")
        check("로그인 후 이름 표시", "가짜엄마" in page.inner_text("#current-user-display"))
        check("방 목록에 가족방 표시", page.locator("#room-item--Room0001").count() == 1)
        badge = page.inner_text("#room-item--Room0001")
        check("안 읽은 수 2 표시", page.inner_text('#room-item--Room0001 .badge') == "2", badge)
        page.evaluate("database.ref('messages/-Room0001').push({senderId:'tester2', senderName:'가짜아빠', text:'하나 더', timestamp: Date.now()}).then(()=>database.ref('rooms/-Room0001').update({lastMessage:'하나 더', lastTimestamp: Date.now()}))")
        page.wait_for_timeout(400)
        badge = page.inner_text("#room-item--Room0001")
        check("새 메시지가 오면 안 읽은 수 3으로 늘어남", page.inner_text('#room-item--Room0001 .badge') == "3", badge)
        enter_room(page)
        check("메시지 보임", "안녕" in page.inner_text("#msg-box"))
        check("방에 들어가면 안 읽은 수가 사라짐",
              page.locator('#room-item--Room0001 .badge').count() == 0)
        page.evaluate("""database.ref('messages/-Room0001').push({senderId:'tester2', senderName:'가짜아빠', type:'image',
            imageUrl:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
            timestamp: Date.now()})""")
        page.wait_for_timeout(300)
        page.locator("#msg-box img").last.click()
        page.wait_for_timeout(100)
        check("사진을 누르면 크게 보기", page.evaluate("getComputedStyle(document.getElementById('image-viewer-modal')).display") != "none")
        page.evaluate("closeImageViewer()")
        send(page, "가짜 테스트 메시지")
        check("보낸 메시지 보임", "가짜 테스트 메시지" in page.inner_text("#msg-box"))
        db = page.evaluate("__fakeDump()")
        check("방의 마지막 메시지 갱신", db["rooms"]["-Room0001"]["lastMessage"] == "가짜 테스트 메시지")
        check("화면 오류 없음", not page.__errors, "; ".join(page.__errors))
        ctx.close()

        print("[1-1] 앱 이름 통일 (Web Messenger)")
        manifest = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))
        html = (ROOT / "index.html").read_text(encoding="utf-8")
        check("설치 이름이 Web Messenger", manifest["name"] == "Web Messenger" and manifest["short_name"] == "Web Messenger")
        check("페이지 제목·화면 제목·iPhone 홈 화면 이름이 Web Messenger",
              "<title>Web Messenger</title>" in html and ">Web Messenger</h1>" in html
              and 'apple-mobile-web-app-title" content="Web Messenger"' in html)
        old_names = [n for n in ("팀 메신저", "팀채팅", "Team Chat")
                     for f in ("index.html", "app.js", "firebase-messaging-sw.js", "manifest.json")
                     if n in (ROOT / f).read_text(encoding="utf-8")]
        check("예전 이름이 남아 있지 않음", not old_names, str(old_names))

        print("[2] 위험한 글자가 든 메시지·이름")
        evil = seed()
        evil["users"]["tester2"]["name"] = "아빠');window.__pwned='name';//"
        evil["messages"]["-Room0001"]["-A0003"] = {
            "senderId": "tester2", "senderName": "아빠');window.__pwned='name2';//",
            "text": "'); window.__pwned='text'; //", "timestamp": NOW - 500}
        evil["messages"]["-Room0001"]["-A0004"] = {
            "senderId": "tester2", "senderName": "가짜아빠", "type": "file", "fileName": "a.txt",
            "fileData": "javascript:void(window.__pwned='file')", "timestamp": NOW - 400}
        evil["messages"]["-Room0001"]["-A0005"] = {
            "senderId": "tester2", "senderName": "가짜아빠", "type": "image",
            "imageUrl": "x\" onerror=\"window.__pwned='img'", "timestamp": NOW - 300}
        evil["rooms"]["-Room0001"]["title"] = "방'); window.__pwned='room'; //"
        ctx, page = new_page(browser, evil)
        page.on("dialog", lambda d: d.accept())
        login(page, "tester1")
        enter_room(page)
        page.wait_for_timeout(300)
        check("사진 주소로 코드가 실행되지 않음", page.evaluate("window.__pwned") is None, str(page.evaluate("window.__pwned")))
        for mid in page.evaluate("Array.from(document.querySelectorAll('#msg-box .msg-row[data-msg-id]')).map(r => r.dataset.msgId)"):
            page.evaluate(f"openMessageActions({json.dumps(mid)})")
            if page.locator("#msg-action-sheet .sheet-btn[data-act=reply]").count():
                page.click("#msg-action-sheet .sheet-btn[data-act=reply]")
        page.wait_for_timeout(200)
        links = page.locator("#msg-box a[download]")
        hrefs = [links.nth(i).get_attribute("href") or "" for i in range(links.count())]
        if links.count():
            links.first.click()
            page.wait_for_timeout(200)
        check("답장·파일 버튼을 눌러도 코드가 실행되지 않음", page.evaluate("window.__pwned") is None, str(page.evaluate("window.__pwned")))
        check("파일 링크에 javascript: 주소가 들어가지 않음", not any(h.strip().lower().startswith("javascript") for h in hrefs), str(hrefs))
        page.evaluate("openMessageActions('-A0003')"); page.click("#msg-action-sheet .sheet-btn[data-act=reply]")
        page.wait_for_timeout(100)
        reply = page.evaluate("document.getElementById('reply-preview-text') && document.getElementById('reply-preview-text').innerText")
        check("답장 미리보기에 원래 글자가 그대로 보임", reply and "window.__pwned='text'" in reply, str(reply))
        # 관리자 화면의 강퇴·폐쇄 버튼
        ctx.close()
        ctx, page = new_page(browser, evil)
        login(page, "boss")
        page.evaluate("toggleAdminModal()"); page.wait_for_timeout(300)
        page.evaluate("window.confirm = () => false")
        for btn in page.locator("#admin-tab-users button").all():
            btn.click()
        page.evaluate("switchAdminTab('rooms')"); page.wait_for_timeout(300)
        for btn in page.locator("#admin-tab-rooms button").all():
            btn.click()
        page.evaluate("toggleAdminModal()")
        page.evaluate("switchSidebarTab('friends')"); page.wait_for_timeout(300)
        for btn in page.locator("#friends-list button").all():
            btn.click(); page.wait_for_timeout(150)
            page.evaluate("backToRoomList(); switchSidebarTab('friends')"); page.wait_for_timeout(150)
        page.evaluate("window.confirm = () => false")
        check("관리자 화면·가족 목록에서도 실행되지 않음", page.evaluate("window.__pwned") is None, str(page.evaluate("window.__pwned")))
        check("화면 오류 없음", not page.__errors, "; ".join(page.__errors))
        ctx.close()

        print("[3] 방 목록 읽기 횟수")
        ctx, page = new_page(browser)
        login(page, "tester1")
        for _ in range(3):
            page.evaluate("switchSidebarTab('friends')"); page.wait_for_timeout(100)
            page.evaluate("switchSidebarTab('chats')"); page.wait_for_timeout(200)
        enter_room(page)
        page.wait_for_timeout(300)
        before = page.evaluate("window.__fakeStats.reads['once:messages/*'] || 0")
        # 다른 사람이 글자를 입력 중이라는 표시가 10번 바뀜
        for i in range(10):
            page.evaluate("database.ref('rooms/-Room0001/typing/tester2').set(" + ("'가짜아빠'" if i % 2 == 0 else "null") + ")")
            page.wait_for_timeout(30)
        page.wait_for_timeout(300)
        after = page.evaluate("window.__fakeStats.reads['once:messages/*'] || 0")
        check("입력 중 표시만 바뀔 때 메시지 전체를 다시 읽지 않음", after - before == 0, f"{after - before}번 더 읽음")
        listeners = page.evaluate("window.__fakeStats.listeners")
        check("탭을 여러 번 바꿔도 듣기가 쌓이지 않음 (방 목록·회원·메시지·입력 중·방 정보·예약 메시지 = 6개 이하)", listeners <= 6, f"듣기 {listeners}개")
        before = page.evaluate("window.__fakeStats.reads['once:messages/*'] || 0")
        page.evaluate("database.ref('messages/-Room0001').push({senderId:'tester2', senderName:'가짜아빠', text:'새 글', timestamp: Date.now()}).then(()=>database.ref('rooms/-Room0001').update({lastMessage:'새 글', lastTimestamp: Date.now()}))")
        page.wait_for_timeout(500)
        check("새 메시지는 방 목록에 반영", "새 글" in page.inner_text("#chat-list"))
        check("새 메시지가 오면 알림", len(page.evaluate("window.__notifications")) >= 1)
        check("화면 오류 없음", not page.__errors, "; ".join(page.__errors))
        ctx.close()

        print("[4] 나중에 들어온 사람")
        ctx, page = new_page(browser)
        login(page, "tester3")
        item = page.inner_text("#room-item--Room0001")
        red = page.locator('#room-item--Room0001 .badge')
        check("들어오기 전 메시지는 안 읽은 수에 넣지 않음", red.count() == 1 and red.inner_text() == "1", item)
        enter_room(page)
        box = page.inner_text("#msg-box")
        check("들어오기 전 메시지는 보이지 않음", "옛날 메시지" not in box and "안녕" in box, box)
        ctx.close()

        print("[5] 초대 링크로 가입")
        db = seed()
        db["invites"] = {"INV-FAKE0001": {"code": "INV-FAKE0001", "groupId": "friends", "createdBy": "boss", "createdAt": NOW, "isUsed": False}}
        ctx, page = new_page(browser, db)
        page.goto(BASE + "?invite=INV-FAKE0001")
        page.wait_for_selector("#register-screen", state="visible")
        check("초대 코드 자동 입력", page.input_value("#reg-invite-code") == "INV-FAKE0001")
        page.fill("#reg-id", "newbie"); page.fill("#reg-pw", PW); page.fill("#reg-name", "가짜새친구")
        page.evaluate("handleRegisterWithCode()"); page.wait_for_timeout(300)
        d = page.evaluate("__fakeDump()")
        check("가입 + 그룹 지정", d["users"].get("newbie", {}).get("groupId") == "friends")
        check("초대 코드 사용 처리", d["invites"]["INV-FAKE0001"].get("isUsed") is True)
        page.evaluate("handleRegisterWithCode()"); page.wait_for_timeout(200)
        check("같은 아이디로 다시 가입 안 됨", "이미 존재" in page.evaluate("window.__alerts")[-1])
        ctx.close()

        print("[6] 가입 보안")
        app_js = (ROOT / "app.js").read_text(encoding="utf-8")
        check("코드 안에 공용 가입 코드가 없음", "SYSTEM_INVITE_CODE" not in app_js)

        def try_register(uid, code, name="가짜가입자"):
            db = seed()
            db["invites"] = {"INV-FAKE0002": {"code": "INV-FAKE0002", "groupId": "etc", "createdBy": "boss", "createdAt": NOW, "isUsed": False},
                             "INV-USED0003": {"code": "INV-USED0003", "groupId": "etc", "createdBy": "boss", "createdAt": NOW, "isUsed": True}}
            ctx, page = new_page(browser, db)
            page.goto(BASE)
            page.evaluate("switchScreen('register-screen')")
            page.fill("#reg-id", uid); page.fill("#reg-pw", PW); page.fill("#reg-name", name); page.fill("#reg-invite-code", code)
            page.evaluate("handleRegisterWithCode()"); page.wait_for_timeout(300)
            users = page.evaluate("__fakeDump()").get("users", {})
            alerts = page.evaluate("window.__alerts")
            ctx.close()
            return users, alerts

        users, _ = try_register("stranger", "ANYCODE")
        check("없는 초대 코드로는 가입 안 됨", "stranger" not in users)
        users, _ = try_register("stranger", "INV-USED0003")
        check("이미 쓴 초대 코드로는 가입 안 됨", "stranger" not in users)
        users, alerts = try_register("myadmin", "INV-FAKE0002")
        check("'admin'이 든 아이디는 가입 안 됨", "myadmin" not in users, str(alerts))
        users, _ = try_register("SuperAdmin1", "INV-FAKE0002")
        check("대문자 'Admin'도 가입 안 됨", "SuperAdmin1" not in users)
        users, _ = try_register("boss/password", "INV-FAKE0002")
        check("'/'가 든 아이디로 다른 사람 정보를 덮어쓰지 못함",
              users.get("boss", {}).get("password") == PW_HASH and "boss/password" not in users)
        users, _ = try_register("가짜사촌_1", "INV-FAKE0002")
        check("한글 아이디는 정상 가입", "가짜사촌_1" in users)

        # 예전부터 있던 'admin' 아이디 관리자 계정은 그대로 관리자
        db = seed()
        db["users"]["familyadmin"] = {"id": "familyadmin", "name": "가짜옛관리자", "password": PW_HASH, "groupId": "family", "createdAt": NOW, "authUid": "uidfamilyadmin"}
        db["authUsers"]["uidfamilyadmin"] = "familyadmin"
        ctx, page = new_page(browser, db)
        login(page, "familyadmin")
        page.evaluate("openSettingsOrAdmin()"); page.wait_for_timeout(300)
        check("기존 'admin' 아이디 계정은 계속 관리자", page.is_visible("#admin-modal"))
        page.evaluate("generateInviteLink()"); page.wait_for_timeout(300)
        codes = [k for k in page.evaluate("__fakeDump()").get("invites", {})]
        check("관리자가 초대 코드를 만들 수 있음", len(codes) == 1 and codes[0].startswith("INV-") and len(codes[0]) == 14, str(codes))
        ctx.close()

        print("[8] 보안 3단계: 정식 계정으로만 로그인, 예전 비밀번호 값 정리")

        def fresh_login(page, uid, pw=PW, remember=False):
            page.fill("#login-id", uid); page.fill("#login-pw", pw)
            if remember: page.check("#remember-me")
            else: page.uncheck("#remember-me")
            page.evaluate("handleLogin()")
            page.wait_for_timeout(400)

        def logout(page):
            page.evaluate("window.confirm = () => true; handleLogout()"); page.wait_for_timeout(300)

        def acc_pw(page, uid_name):
            return page.evaluate("__fakeAuthAccounts()")[auth_email(uid_name)]["password"]

        ctx, page = new_page(browser)
        page.goto(BASE); page.wait_for_timeout(300)
        check("처음엔 서버에 예전 비밀번호 값이 있음(시험 준비 확인)", page.evaluate("__fakeDump()")["users"]["tester1"].get("password") == PW_HASH)
        fresh_login(page, "tester1", remember=True)
        check("정식 계정으로 로그인됨", page.is_visible("#main-layout"))
        page.wait_for_timeout(200)
        d = page.evaluate("__fakeDump()")
        check("로그인하면 그 사람의 예전 비밀번호 값이 지워짐", "password" not in d["users"]["tester1"] and d["users"]["tester2"].get("password") == PW_HASH)
        check("기존 정보·연결은 그대로", d["users"]["tester1"]["name"] == "가짜엄마" and d["users"]["tester1"]["authUid"] == "uidtester1")
        ls = page.evaluate("JSON.stringify(Object.keys(localStorage).filter(k => !k.startsWith('__fake')).map(k => [k, localStorage.getItem(k)]))")
        check("이 기기에 비밀번호 값을 저장하지 않음", PW_HASH not in ls and PW not in ls)
        page.reload(); page.wait_for_timeout(800)
        check("체크했으면 앱을 다시 열 때 자동 로그인", page.is_visible("#main-layout") and "가짜엄마" in page.inner_text("#current-user-display"))
        logout(page)
        page.reload(); page.wait_for_timeout(800)
        check("로그아웃하면 자동 로그인 해제", page.is_visible("#login-screen") and not page.is_visible("#main-layout"))
        fresh_login(page, "tester1")
        page.reload(); page.wait_for_timeout(800)
        check("체크하지 않으면 새로고침 때 다시 로그인 필요", page.is_visible("#login-screen"))
        fresh_login(page, "tester1", pw="wrongpw")
        check("틀린 비밀번호는 거절", page.is_visible("#login-screen") and "맞지 않" in page.evaluate("window.__alerts")[-1]
              and page.evaluate("firebase.auth().currentUser") is None)
        fresh_login(page, "nobody", pw="whatever")
        check("없는 아이디도 같은 안내", page.is_visible("#login-screen") and "맞지 않" in page.evaluate("window.__alerts")[-1])
        # 비밀번호 변경: 정식 계정만 바뀌고 데이터베이스에는 저장 안 함
        fresh_login(page, "tester1")
        page.evaluate("toggleChangePwModal()")
        page.fill("#new-password-input", "newpass99"); page.fill("#new-password-confirm", "newpass99")
        page.evaluate("handleChangePassword()"); page.wait_for_timeout(300)
        check("비밀번호 변경: 정식 계정 비밀번호가 바뀜", acc_pw(page, "tester1") == "wm1:newpass99")
        check("비밀번호 변경: 데이터베이스에는 비밀번호 값을 저장하지 않음", "password" not in page.evaluate("__fakeDump()")["users"]["tester1"])
        logout(page)
        fresh_login(page, "tester1", pw=PW)
        check("예전 비밀번호로는 로그인 안 됨", page.is_visible("#login-screen"))
        fresh_login(page, "tester1", pw="newpass99")
        check("새 비밀번호로 로그인됨", page.is_visible("#main-layout"))
        page.evaluate("window.__FAKE_AUTH_REQUIRE_RECENT__ = true; toggleChangePwModal()")
        page.fill("#new-password-input", "another77"); page.fill("#new-password-confirm", "another77")
        page.evaluate("handleChangePassword()"); page.wait_for_timeout(300)
        check("다시 로그인이 필요하면 안내하고 비밀번호를 바꾸지 않음",
              "다시 로그인" in page.evaluate("window.__alerts")[-1] and acc_pw(page, "tester1") == "wm1:newpass99")
        check("화면 오류 없음", not page.__errors, "; ".join(page.__errors))
        ctx.close()

        # 예전 방식으로 "로그인 상태 유지"를 해 둔 기기 → 한 번만 다시 입력
        ctx, page = new_page(browser)
        page.goto(BASE)
        page.evaluate(f"localStorage.setItem('teamchat.rememberLogin', JSON.stringify({{id:'tester2', h:'{PW_HASH}'}}))")
        page.reload(); page.wait_for_timeout(800)
        notice = page.evaluate("document.getElementById('login-notice') && document.getElementById('login-notice').innerText") or ""
        check("예전 자동 로그인 기기: 한 번만 다시 로그인 안내", page.is_visible("#login-screen") and "다시 입력" in notice, notice)
        check("예전 기기: 아이디는 미리 채워 두고 저장된 값은 삭제",
              page.input_value("#login-id") == "tester2" and page.evaluate("localStorage.getItem('teamchat.rememberLogin')") is None)
        page.fill("#login-pw", PW); page.evaluate("handleLogin()"); page.wait_for_timeout(400)
        page.reload(); page.wait_for_timeout(800)
        check("예전 기기: 다시 로그인하면 그다음부터 자동 로그인", page.is_visible("#main-layout"))
        ctx.close()

        # 연결 안 된 계정·정식 로그인이 막힌 경우
        db = seed()
        db["users"]["oldie"] = {"id": "oldie", "name": "가짜옛회원", "password": PW_HASH, "role": "member", "groupId": "family", "createdAt": NOW}
        ctx, page = new_page(browser, db)
        page.goto(BASE); page.wait_for_timeout(300)
        fresh_login(page, "oldie")
        check("연결 안 된 계정은 예전 비밀번호로 로그인 안 됨", page.is_visible("#login-screen"))
        page.evaluate("window.__FAKE_AUTH_DISABLED__ = true")
        fresh_login(page, "tester1")
        check("정식 로그인이 막히면 로그인 안 됨(예전 방식으로 우회 없음)", page.is_visible("#login-screen"))
        ctx.close()

        # 새 가입은 비밀번호 값 없이 + 관리자 화면 현황 + 일괄 정리 + 강퇴
        db = seed()
        db["invites"] = {"INV-FAKE0009": {"code": "INV-FAKE0009", "groupId": "family", "createdBy": "boss", "createdAt": NOW, "isUsed": False}}
        ctx, page = new_page(browser, db)
        page.goto(BASE); page.evaluate("switchScreen('register-screen')")
        page.fill("#reg-id", "가짜조카"); page.fill("#reg-pw", "abcd"); page.fill("#reg-name", "가짜조카"); page.fill("#reg-invite-code", "INV-FAKE0009")
        page.evaluate("handleRegisterWithCode()"); page.wait_for_timeout(400)
        d = page.evaluate("__fakeDump()")
        nu = d["users"].get("가짜조카", {})
        check("새 가입: 정식 계정에 연결되고 비밀번호 값은 저장 안 함",
              bool(nu.get("authUid")) and d.get("authUsers", {}).get(nu.get("authUid")) == "가짜조카" and "password" not in nu, str(nu))
        page.evaluate("switchScreen('login-screen')")
        fresh_login(page, "가짜조카", pw="abcd")
        check("새 가입자 로그인", page.is_visible("#main-layout"))
        logout(page)
        fresh_login(page, "boss")
        page.evaluate("toggleAdminModal()"); page.wait_for_timeout(400)
        summary = page.inner_text("#admin-auth-summary")
        check("관리자 화면: 연결 현황과 남은 예전 비밀번호 수", "모든 회원(5명)" in summary and "3명 남아" in summary, summary)
        check("관리자 화면: 회원마다 연결 표시", page.locator("#admin-tab-users .auth-link-badge", has_text="연결됨").count() == 5)
        page.evaluate("window.confirm = () => true"); page.click("#admin-clean-legacy-btn"); page.wait_for_timeout(500)
        d = page.evaluate("__fakeDump()")
        check("관리자 버튼으로 남은 예전 비밀번호 값 모두 정리", not any("password" in u for u in d["users"].values()))
        check("정리 뒤 관리자 화면에 '모두 정리' 표시", "모두 정리" in page.inner_text("#admin-auth-summary"))
        page.evaluate("adminKickUser('가짜조카', '가짜조카')"); page.wait_for_timeout(300)
        d = page.evaluate("__fakeDump()")
        check("강퇴하면 연결 정보도 지움", "가짜조카" not in d["users"] and nu.get("authUid") not in d.get("authUsers", {}))
        check("화면 오류 없음", not page.__errors, "; ".join(page.__errors))
        ctx.close()

        print("[9] 새 디자인: 휴대폰 화면·설정·메뉴·길게 누르기")
        db = seed()
        for i, t in enumerate(["첫째 줄", "둘째 줄", "셋째 줄"]):
            db["messages"]["-Room0001"][f"-A02{i}"] = {"senderId": "tester2", "senderName": "가짜아빠", "text": t, "timestamp": (NOW // 60000) * 60000 - 120000 + i}
        db["messages"]["-Room0001"]["-A030"] = {"senderId": "tester1", "senderName": "가짜엄마", "text": "내 메시지", "timestamp": NOW - 50}
        ctx, page = new_page(browser, db)
        page.set_viewport_size({"width": 390, "height": 800})
        login(page, "tester1")
        sb = page.evaluate("(() => { const r = document.getElementById('main-sidebar').getBoundingClientRect(); return [r.width, getComputedStyle(document.getElementById('main-chat-content')).display]; })()")
        check("휴대폰: 목록이 화면 전체 폭", sb[0] >= 389 and sb[1] == "none", str(sb))
        check("휴대폰: 아래쪽 탭(대화·가족·설정) 보임", page.is_visible("#tab-btn-chats") and page.is_visible("#tab-btn-friends") and page.is_visible("#tab-btn-settings"))
        enter_room(page)
        check("휴대폰: 방에 들어가면 대화 화면만 보임", not page.is_visible("#main-sidebar") and page.is_visible("#msg-box") and page.is_visible(".back-btn"))
        check("방 제목 아래 인원 수", page.inner_text("#chat-room-sub") == "3명", page.inner_text("#chat-room-sub"))
        times = page.locator("#msg-box .msg-row.other .msg-time").count()
        names = page.locator("#msg-box .msg-name").all_inner_texts()
        check("같은 분에 연달아 보낸 메시지는 시간을 한 번만", page.locator("#msg--A022 .msg-time").count() == 1
              and page.locator("#msg--A020 .msg-time").count() == 0 and page.locator("#msg--A021 .msg-time").count() == 0)
        check("연달아 보낸 메시지는 이름도 한 번만", page.locator("#msg--A021 .msg-name").count() == 0 and page.locator("#msg--A020 .msg-name").count() + page.locator("#msg--A0001 .msg-name").count() >= 1)
        # 길게 누르기(오른쪽 클릭) 메뉴
        page.dispatch_event("#msg--A030 .bubble", "contextmenu")
        page.wait_for_timeout(100)
        check("내 메시지를 길게 누르면 답장·복사·삭제 메뉴", page.is_visible("#msg-action-sheet")
              and page.locator("#msg-action-sheet .sheet-btn[data-act=delete]").count() == 1
              and page.locator("#msg-action-sheet .sheet-btn[data-act=copy]").count() == 1)
        page.click("#msg-action-sheet .sheet-btn[data-act=cancel]")
        page.dispatch_event("#msg--A020 .bubble", "contextmenu"); page.wait_for_timeout(100)
        check("남의 메시지 메뉴에는 삭제가 없음", page.locator("#msg-action-sheet .sheet-btn[data-act=delete]").count() == 0)
        page.click("#msg-action-sheet .sheet-btn[data-act=reply]")
        check("메뉴에서 답장 누르면 답장 표시", page.is_visible("#reply-preview-bar") and "첫째 줄" in page.inner_text("#reply-preview-bar"))
        send(page, "답장 보내기")
        d = page.evaluate("__fakeDump()")
        replied = [m for m in d["messages"]["-Room0001"].values() if m.get("text") == "답장 보내기"]
        check("답장이 원래 메시지와 연결되어 저장", bool(replied) and replied[0].get("replyTo", {}).get("id") == "-A020")
        page.evaluate("window.confirm = () => true")
        page.dispatch_event("#msg--A030 .bubble", "contextmenu"); page.click("#msg-action-sheet .sheet-btn[data-act=delete]")
        page.wait_for_timeout(300)
        check("메뉴에서 삭제하면 '삭제된 메시지'로 바뀜", "삭제된 메시지" in page.inner_text("#msg--A030"))
        # ⋯ 메뉴
        page.click("#chat-header-actions button[aria-label='메뉴']")
        check("⋯ 메뉴에 초대·일정·나가기", page.is_visible("#chat-menu") and "대화상대 초대" in page.inner_text("#chat-menu") and "나가기" in page.inner_text("#chat-menu"))
        page.click("#msg-box", position={"x": 50, "y": 50})
        check("메뉴 밖을 누르면 닫힘", not page.is_visible("#chat-menu"))
        page.click("#chat-header-actions button[aria-label='일정']")
        check("일정 버튼으로 일정 화면 열림", page.is_visible("#schedule-modal"))
        page.evaluate("toggleScheduleModal()")
        page.click(".back-btn"); page.wait_for_timeout(200)
        check("← 누르면 목록으로", page.is_visible("#main-sidebar") and not page.is_visible("#msg-box"))
        # 설정 탭
        page.click("#tab-btn-settings"); page.wait_for_timeout(200)
        check("설정에 내 이름·아이디", page.inner_text("#settings-name") == "가짜엄마" and page.inner_text("#settings-id") == "@tester1")
        check("일반 회원은 설정에 관리자 센터 없음", not page.is_visible("#settings-admin-row"))
        base_fs = page.evaluate("parseFloat(getComputedStyle(document.querySelector('#settings-name')).fontSize)")
        page.click("#font-size-control .seg-btn[data-font=large]"); page.wait_for_timeout(100)
        big_fs = page.evaluate("parseFloat(getComputedStyle(document.querySelector('#settings-name')).fontSize)")
        check("글자 크게: 글자가 커짐", big_fs > base_fs, f"{base_fs} -> {big_fs}")
        page.click("#theme-control .seg-btn[data-theme=dark]"); page.wait_for_timeout(100)
        bg = page.evaluate("getComputedStyle(document.getElementById('main-sidebar')).backgroundColor")
        check("어둡게: 배경이 어두워짐", bg == "rgb(25, 29, 26)", bg)
        page.reload(); page.wait_for_timeout(500)
        check("글자 크기·밝기 설정은 다시 열어도 유지",
              page.evaluate("document.documentElement.getAttribute('data-font')") == "large"
              and page.evaluate("document.documentElement.getAttribute('data-theme')") == "dark")
        check("화면 오류 없음", not page.__errors, "; ".join(page.__errors))
        ctx.close()

        ctx, page = new_page(browser)
        page.set_viewport_size({"width": 390, "height": 800})
        login(page, "boss")
        page.click("#tab-btn-settings"); page.wait_for_timeout(200)
        check("관리자는 설정에 관리자 센터 보임", page.is_visible("#settings-admin-row"))
        page.click("#settings-admin-row"); page.wait_for_timeout(300)
        check("설정에서 관리자 센터 열림", page.is_visible("#admin-modal"))
        page.evaluate("toggleAdminModal()")
        page.click("#tab-btn-friends"); page.wait_for_timeout(300)
        check("가족 탭: 사람 목록과 대화 버튼", page.locator("#friends-list .person-item").count() == 3)
        page.locator("#friends-list .person-item", has_text="가짜아빠").locator("button").click(); page.wait_for_timeout(400)
        check("가족 탭에서 대화 누르면 1:1 대화방 열림", page.is_visible("#msg-box") and page.inner_text("#chat-room-title") == "가짜아빠")
        ctx.close()

        # 넓은 화면(컴퓨터)에서는 목록과 대화가 나란히
        ctx, page = new_page(browser)
        page.set_viewport_size({"width": 1280, "height": 800})
        login(page, "tester1")
        enter_room(page)
        check("컴퓨터: 목록과 대화가 나란히 보임", page.is_visible("#main-sidebar") and page.is_visible("#msg-box"))
        ctx.close()

        print("[10] 보안 2단계: 규칙으로 잠근 뒤")

        def rules_db():
            db, acc = linked_seed()
            db["rooms"]["-Room0003"] = {
                "title": "가짜 둘만의 방", "createdBy": "tester1", "creatorName": "가짜엄마", "createdAt": NOW - 9000,
                "lastMessage": "비밀", "lastTimestamp": NOW - 9000,
                "members": {"tester1": True, "tester2": True}, "membersInfo": {"tester1": "가짜엄마", "tester2": "가짜아빠"},
                "membersJoinedAt": {"tester1": NOW - 9000, "tester2": NOW - 9000}}
            db["messages"]["-Room0003"] = {"-A0001": {"senderId": "tester1", "senderName": "가짜엄마", "text": "비밀 이야기", "timestamp": NOW - 9000}}
            db["users"]["oldie"] = {"id": "oldie", "name": "가짜옛회원", "password": PW_HASH, "role": "member", "groupId": "family", "createdAt": NOW}
            db["invites"] = {
                "INV-RULES0001": {"code": "INV-RULES0001", "groupId": "family", "createdBy": "boss", "createdAt": NOW, "isUsed": False},
                "INV-RULES0002": {"code": "INV-RULES0002", "groupId": "family", "createdBy": "boss", "createdAt": NOW, "isUsed": True, "usedBy": "tester3"}}
            return db, acc

        TRY = """async (code) => { try { await (new Function('return (async () => {' + code + '})()'))(); return 'ok'; }
                 catch (e) { return (e && e.code) || String(e); } }"""

        def attempt(page, code):
            return page.evaluate(TRY, code)

        # --- 가족의 평소 사용 ---
        db, acc = rules_db()
        ctx, page = new_page(browser, db, rules=True, accounts=acc)
        page.on("dialog", lambda d: d.accept())
        login(page, "tester1")
        check("잠근 뒤: 연결된 회원은 로그인", page.is_visible("#main-layout"))
        page.wait_for_timeout(300)
        check("잠근 뒤: 방 목록 보임", page.locator("#room-item--Room0001").count() == 1 and page.locator("#room-item--Room0003").count() == 1)
        enter_room(page)
        check("잠근 뒤: 메시지 보임", "안녕" in page.inner_text("#msg-box"))
        send(page, "잠근 뒤 보낸 메시지")
        check("잠근 뒤: 메시지 보내기", "잠근 뒤 보낸 메시지" in page.inner_text("#msg-box")
              and page.evaluate("__fakeDump()")["rooms"]["-Room0001"]["lastMessage"] == "잠근 뒤 보낸 메시지")
        page.dispatch_event("#msg--A0002 .bubble", "contextmenu"); page.click("#msg-action-sheet .sheet-btn[data-act=reply]")
        send(page, "잠근 뒤 답장")
        msgs = page.evaluate("__fakeDump()")["messages"]["-Room0001"]
        mine = [k for k, m in msgs.items() if m.get("text") == "잠근 뒤 보낸 메시지"][0]
        check("잠근 뒤: 답장", any(m.get("replyTo", {}).get("id") == "-A0002" for m in msgs.values()))
        page.evaluate("window.confirm = () => true")
        page.dispatch_event(f"#msg-{mine} .bubble", "contextmenu"); page.click("#msg-action-sheet .sheet-btn[data-act=delete]")
        page.wait_for_timeout(300)
        check("잠근 뒤: 내 메시지 삭제", page.evaluate("__fakeDump()")["messages"]["-Room0001"][mine].get("isDeleted") is True)
        page.click("#chat-header-actions button[aria-label='일정']")
        page.fill("#sched-title", "가짜 생일 저녁"); page.fill("#sched-date", "2026-12-24")
        page.evaluate("addSharedSchedule()"); page.wait_for_timeout(300)
        sch = page.evaluate("__fakeDump()")["rooms"]["-Room0001"].get("schedules", {})
        check("잠근 뒤: 일정 등록", any(v.get("title") == "가짜 생일 저녁" for v in sch.values()))
        page.evaluate("backToRoomList()"); page.wait_for_timeout(200)
        page.dispatch_event("#room-item--Room0001", "contextmenu"); page.click("#room-action-sheet .sheet-btn[data-act=pin]"); page.wait_for_timeout(300)
        check("잠근 뒤: 방 고정", page.evaluate("__fakeDump()")["rooms"]["-Room0001"].get("pinnedBy", {}).get("tester1") is True)
        # 새 방 만들기 + 초대
        page.evaluate("toggleCreateRoomModal()"); page.wait_for_timeout(300)
        page.fill("#new-room-title", "가짜 새 방")
        page.locator("#create-room-friends-list label", has_text="가짜아빠").locator("input").check()
        page.evaluate("createRoomWithFriends()"); page.wait_for_timeout(500)
        rooms = page.evaluate("__fakeDump()")["rooms"]
        new_id = [k for k, r in rooms.items() if r.get("title") == "가짜 새 방"]
        check("잠근 뒤: 새 대화방 만들기", len(new_id) == 1 and bool(page.evaluate("__fakeDump()")["messages"].get(new_id[0])))
        if new_id:
            page.click(f"#room-item-{new_id[0]}"); page.wait_for_timeout(400)
            page.evaluate("toggleInviteMemberModal()"); page.wait_for_timeout(300)
            page.locator("#invite-friends-list label", has_text="가짜동생").locator("input").check()
            page.evaluate("inviteSelectedFriends()"); page.wait_for_timeout(400)
            check("잠근 뒤: 대화상대 초대", page.evaluate("__fakeDump()")["rooms"][new_id[0]]["members"].get("tester3") is True)
            page.evaluate("deleteChatRoom()"); page.wait_for_timeout(400)
            d = page.evaluate("__fakeDump()")
            check("잠근 뒤: 내가 만든 방 삭제", new_id[0] not in d["rooms"] and new_id[0] not in d["messages"])
        # 1:1 대화
        page.evaluate("switchSidebarTab('friends')"); page.wait_for_timeout(300)
        page.locator("#friends-list .person-item", has_text="가짜동생").locator("button").click(); page.wait_for_timeout(500)
        check("잠근 뒤: 1:1 대화 시작", page.inner_text("#chat-room-title") == "가짜동생")
        # 방 나가기
        page.evaluate("backToRoomList(); switchSidebarTab('chats')"); page.wait_for_timeout(300)
        enter_room(page, "-Room0001")
        page.evaluate("leaveChatRoom()"); page.wait_for_timeout(500)
        r1 = page.evaluate("__fakeDump()")["rooms"]["-Room0001"]
        check("잠근 뒤: 방 나가기", "tester1" not in r1.get("members", {}) and "tester1" not in r1.get("membersInfo", {}))
        # 비밀번호 변경
        page.evaluate("toggleChangePwModal()")
        page.fill("#new-password-input", "newpass99"); page.fill("#new-password-confirm", "newpass99")
        page.evaluate("handleChangePassword()"); page.wait_for_timeout(300)
        check("잠근 뒤: 비밀번호 변경", page.evaluate("__fakeAuthAccounts()")[auth_email("tester1")]["password"] == "wm1:newpass99")
        check("잠근 뒤: 로그인하면 예전 비밀번호 값 정리", "password" not in page.evaluate("__fakeDump()")["users"]["tester1"])
        denied = [x for x in page.evaluate("window.__fakeStats.denied") if not x.endswith("/typing/tester1")]
        check("평소 사용 중 거절된 읽기·쓰기 없음", not denied, str(denied))
        check("화면 오류 없음", not page.__errors, "; ".join(page.__errors))
        ctx.close()

        # --- 관리자 ---
        db, acc = rules_db()
        ctx, page = new_page(browser, db, rules=True, accounts=acc)
        page.on("dialog", lambda d: d.accept())
        login(page, "boss")
        page.wait_for_timeout(300)
        check("잠근 뒤 관리자: 모든 방 보임", page.locator("#room-item--Room0003").count() == 1)
        enter_room(page, "-Room0003")
        check("잠근 뒤 관리자: 참여하지 않은 방도 볼 수 있음", "비밀 이야기" in page.inner_text("#msg-box"))
        page.evaluate("backToRoomList()")
        page.evaluate("toggleAdminModal()"); page.wait_for_timeout(300)
        page.evaluate("changeUserGroup('tester3', 'friends')"); page.wait_for_timeout(300)
        check("잠근 뒤 관리자: 회원 그룹 변경", page.evaluate("__fakeDump()")["users"]["tester3"]["groupId"] == "friends")
        page.evaluate("generateInviteLink()"); page.wait_for_timeout(300)
        check("잠근 뒤 관리자: 초대 링크 만들기", len(page.evaluate("__fakeDump()")["invites"]) == 3)
        page.evaluate("window.confirm = () => true; adminKickUser('oldie', '가짜옛회원')"); page.wait_for_timeout(300)
        check("잠근 뒤 관리자: 강퇴", "oldie" not in page.evaluate("__fakeDump()")["users"])
        page.evaluate("adminDeleteRoom('-Room0003', '가짜 둘만의 방')"); page.wait_for_timeout(300)
        check("잠근 뒤 관리자: 방 폐쇄", "-Room0003" not in page.evaluate("__fakeDump()")["rooms"])
        check("관리자 작업 중 거절 없음", not page.evaluate("window.__fakeStats.denied"), str(page.evaluate("window.__fakeStats.denied")))
        ctx.close()

        # --- 잠근 뒤 새 가입 ---
        db, acc = rules_db()
        ctx, page = new_page(browser, db, rules=True, accounts=acc)
        page.goto(BASE + "?invite=INV-RULES0001"); page.wait_for_timeout(300)
        page.fill("#reg-id", "가짜사촌"); page.fill("#reg-pw", "abcd"); page.fill("#reg-name", "가짜사촌")
        page.evaluate("handleRegisterWithCode()"); page.wait_for_timeout(500)
        d = page.evaluate("__fakeDump()")
        nu = d["users"].get("가짜사촌", {})
        check("잠근 뒤: 초대 링크로 가입", bool(nu.get("authUid")) and nu.get("groupId") == "family" and d["invites"]["INV-RULES0001"]["isUsed"] is True, str(nu))
        page.evaluate("switchScreen('login-screen')")
        page.fill("#login-id", "가짜사촌"); page.fill("#login-pw", "abcd"); page.evaluate("handleLogin()"); page.wait_for_timeout(500)
        check("잠근 뒤: 새 가입자 로그인", page.is_visible("#main-layout"))
        page.evaluate("window.confirm = () => true; handleLogout()"); page.wait_for_timeout(300)
        page.evaluate("switchScreen('register-screen')")
        page.fill("#reg-id", "가짜사촌2"); page.fill("#reg-pw", "abcd"); page.fill("#reg-name", "가짜사촌2"); page.fill("#reg-invite-code", "INV-RULES0001")
        page.evaluate("handleRegisterWithCode()"); page.wait_for_timeout(400)
        check("잠근 뒤: 이미 쓴 초대 코드로는 가입 안 됨", "가짜사촌2" not in page.evaluate("__fakeDump()")["users"])
        # 가입 중간에 멈춘 경우(정식 계정만 만들어짐) 다시 가입하면 이어서 됨
        page.evaluate("authEmailFor('가짜조카').then(e => firebase.auth().createUserWithEmailAndPassword(e, 'wm1:abcd')).then(() => firebase.auth().signOut())")
        page.wait_for_timeout(200)
        db2 = page.evaluate("__fakeDump()")
        page.evaluate("""database.ref('invites/INV-RULES0009').once('value')""")
        page.evaluate("switchScreen('register-screen')")
        # 관리자 없이 새 초대 코드를 만들 수 없으므로, 남은 초대 코드가 없음 → 첫 번째 시도는 실패해야 정상
        page.fill("#reg-id", "가짜조카"); page.fill("#reg-pw", "abcd"); page.fill("#reg-name", "가짜조카"); page.fill("#reg-invite-code", "INV-RULES0001")
        page.evaluate("handleRegisterWithCode()"); page.wait_for_timeout(300)
        check("잠근 뒤: 초대 코드가 없으면 정식 계정만 남아도 가입 안 됨", "가짜조카" not in page.evaluate("__fakeDump()")["users"])
        ctx.close()

        # --- 막혀야 하는 시도들 ---
        db, acc = rules_db()
        db["invites"]["INV-RULES0003"] = {"code": "INV-RULES0003", "groupId": "family", "createdBy": "boss", "createdAt": NOW, "isUsed": False}
        ctx, page = new_page(browser, db, rules=True, accounts=acc)
        page.goto(BASE); page.wait_for_timeout(300)
        check("로그인 안 한 사람: 회원 목록 못 읽음", attempt(page, "await database.ref('users').once('value')") == "PERMISSION_DENIED")
        check("로그인 안 한 사람: 대화 못 읽음", attempt(page, "await database.ref('messages/-Room0001').once('value')") == "PERMISSION_DENIED")
        check("로그인 안 한 사람: 방 목록 못 읽음", attempt(page, "await database.ref('rooms').once('value')") == "PERMISSION_DENIED")
        check("로그인 안 한 사람: 아무것도 못 씀", attempt(page, "await database.ref('rooms/-Room0001/title').set('x')") == "PERMISSION_DENIED")
        check("로그인 안 한 사람: 예전 노드(kakao_style 등)도 못 씀", attempt(page, "await database.ref('kakao_style/x').set(1)") == "PERMISSION_DENIED")
        # 아무나 만든 정식 계정(가족 아님)
        attempt(page, "await firebase.auth().createUserWithEmailAndPassword('stranger@example.com', 'wm1:zzzzzz')")
        check("모르는 정식 계정: 회원 목록 못 읽음", attempt(page, "await database.ref('users').once('value')") == "PERMISSION_DENIED")
        check("모르는 정식 계정: 대화 못 읽음", attempt(page, "await database.ref('messages/-Room0001').once('value')") == "PERMISSION_DENIED")
        check("모르는 정식 계정: 남의 아이디에 연결 못 함", attempt(page, "await database.ref('authUsers/' + firebase.auth().currentUser.uid).set('tester1')") == "PERMISSION_DENIED")
        check("모르는 정식 계정: 초대 코드 없이 회원 등록 못 함", attempt(page, """const u = firebase.auth().currentUser.uid;
              await database.ref().update({ ['users/nobody']: {id:'nobody', name:'x', role:'member', groupId:'family', authUid:u, inviteCode:'INV-NONE'}, ['authUsers/' + u]: 'nobody' })""") == "PERMISSION_DENIED")
        check("모르는 정식 계정: 'admin' 아이디로 등록 못 함", attempt(page, """const u = firebase.auth().currentUser.uid;
              await database.ref().update({ ['users/xadmin']: {id:'xadmin', name:'x', role:'member', groupId:'family', authUid:u, inviteCode:'INV-RULES0003'},
                ['authUsers/' + u]: 'xadmin', ['invites/INV-RULES0003/isUsed']: true, ['invites/INV-RULES0003/usedBy']: 'xadmin' })""") == "PERMISSION_DENIED")
        check("모르는 정식 계정: 관리자 역할로 등록 못 함", attempt(page, """const u = firebase.auth().currentUser.uid;
              await database.ref().update({ ['users/sneaky']: {id:'sneaky', name:'x', role:'admin', groupId:'family', authUid:u, inviteCode:'INV-RULES0003'},
                ['authUsers/' + u]: 'sneaky', ['invites/INV-RULES0003/isUsed']: true, ['invites/INV-RULES0003/usedBy']: 'sneaky' })""") == "PERMISSION_DENIED")
        check("모르는 정식 계정: 다른 그룹으로 등록 못 함", attempt(page, """const u = firebase.auth().currentUser.uid;
              await database.ref().update({ ['users/sneaky']: {id:'sneaky', name:'x', role:'member', groupId:'company', authUid:u, inviteCode:'INV-RULES0003'},
                ['authUsers/' + u]: 'sneaky', ['invites/INV-RULES0003/isUsed']: true, ['invites/INV-RULES0003/usedBy']: 'sneaky' })""") == "PERMISSION_DENIED")
        check("모르는 정식 계정: 기존 회원 덮어쓰기 못 함", attempt(page, """const u = firebase.auth().currentUser.uid;
              await database.ref().update({ ['users/tester2']: {id:'tester2', name:'x', role:'member', groupId:'family', authUid:u, inviteCode:'INV-RULES0003'},
                ['authUsers/' + u]: 'tester2', ['invites/INV-RULES0003/isUsed']: true, ['invites/INV-RULES0003/usedBy']: 'tester2' })""") == "PERMISSION_DENIED")
        check("모르는 정식 계정: 초대 코드로는 정상 등록됨(대조 시험)", attempt(page, """const u = firebase.auth().currentUser.uid;
              await database.ref().update({ ['users/okay']: {id:'okay', name:'x', role:'member', groupId:'family', authUid:u, inviteCode:'INV-RULES0003', createdAt: 1},
                ['authUsers/' + u]: 'okay', ['invites/INV-RULES0003/isUsed']: true, ['invites/INV-RULES0003/usedBy']: 'okay' })""") == "ok")
        attempt(page, "await firebase.auth().signOut()")
        # 가족이지만 남의 것은 못 건드림 (tester3로 로그인)
        login(page, "tester3")
        check("가족: 스스로 관리자가 되지 못함", attempt(page, "await database.ref('users/tester3/role').set('admin')") == "PERMISSION_DENIED")
        check("가족: 남의 비밀번호를 못 바꿈", attempt(page, "await database.ref('users/tester2/password').set('x')") == "PERMISSION_DENIED")
        check("가족: 남의 그룹을 못 바꿈", attempt(page, "await database.ref('users/tester2/groupId').set('etc')") == "PERMISSION_DENIED")
        check("가족: 남을 강퇴 못 함", attempt(page, "await database.ref('users/tester2').remove()") == "PERMISSION_DENIED")
        check("가족: 참여하지 않은 방의 대화는 못 읽음", attempt(page, "await database.ref('messages/-Room0003').once('value')") == "PERMISSION_DENIED")
        check("가족: 참여하지 않은 방에 글을 못 씀", attempt(page, "await database.ref('messages/-Room0003').push({senderId:'tester3', text:'x', timestamp:1})") == "PERMISSION_DENIED")
        check("가족: 참여하지 않은 방을 못 바꿈", attempt(page, "await database.ref('rooms/-Room0003/title').set('x')") == "PERMISSION_DENIED")
        check("가족: 남의 이름으로 글을 못 씀", attempt(page, "await database.ref('messages/-Room0001').push({senderId:'tester2', senderName:'가짜아빠', text:'가짜', timestamp:1})") == "PERMISSION_DENIED")
        check("가족: 남의 메시지를 못 고침", attempt(page, "await database.ref('messages/-Room0001/-A0002').update({text:'바꿈'})") == "PERMISSION_DENIED")
        check("가족: 방 대화를 통째로 못 지움(만든 사람 아님)", attempt(page, "await database.ref('messages/-Room0001').remove()") == "PERMISSION_DENIED")
        check("가족: 남이 만든 방을 못 지움", attempt(page, "await database.ref('rooms/-Room0001').remove()") == "PERMISSION_DENIED")
        check("가족: 초대 코드를 못 만듦", attempt(page, "await database.ref('invites/INV-MINE').set({code:'INV-MINE', groupId:'family', isUsed:false})") == "PERMISSION_DENIED")
        check("가족: 초대 코드 목록을 못 봄", attempt(page, "await database.ref('invites').once('value')") == "PERMISSION_DENIED")
        check("가족: 연결 목록(authUsers) 전체를 못 봄", attempt(page, "await database.ref('authUsers').once('value')") == "PERMISSION_DENIED")
        check("가족: 내 방에는 글을 씀(대조 시험)", attempt(page, "await database.ref('messages/-Room0001').push({senderId:'tester3', senderName:'가짜동생', text:'됨', timestamp:1})") == "ok")
        ctx.close()

        # 아직 연결 안 된 예전 계정은 잠근 뒤 로그인 못 함 (안내 문구)
        db, acc = rules_db()
        ctx, page = new_page(browser, db, rules=True, accounts=acc)
        login_ok = True
        page.goto(BASE); page.wait_for_timeout(300)
        page.fill("#login-id", "oldie"); page.fill("#login-pw", PW); page.evaluate("handleLogin()"); page.wait_for_timeout(500)
        alerts = page.evaluate("window.__alerts")
        check("연결 안 된 예전 계정: 잠근 뒤엔 로그인 대신 안내", page.is_visible("#login-screen") and any("관리자" in a or "맞지 않" in a for a in alerts), str(alerts))
        page.fill("#login-id", "tester2"); page.fill("#login-pw", "wrongpw"); page.evaluate("handleLogin()"); page.wait_for_timeout(400)
        check("잠근 뒤: 틀린 비밀번호는 '맞지 않습니다' 안내", "맞지 않" in page.evaluate("window.__alerts")[-1], page.evaluate("window.__alerts")[-1])
        ctx.close()

        print("[11] 위치 보내기")
        db = seed()
        db["messages"]["-Room0001"]["-A0090"] = {"senderId": "tester2", "senderName": "가짜아빠", "type": "location",
            "lat": "\"><img src=x onerror=window.__pwned='loc'>", "lng": "1", "timestamp": NOW - 100}
        ctx, page = new_page(browser, db)
        page.set_viewport_size({"width": 390, "height": 800})
        login(page, "tester1")
        enter_room(page)
        page.wait_for_timeout(200)
        check("이상한 위치 값은 '표시할 수 없음'으로, 코드 실행 없음",
              "위치를 표시할 수 없습니다" in page.inner_text("#msg--A0090") and page.evaluate("window.__pwned") is None)
        page.click("#plus-btn"); check("＋ 메뉴에 위치 버튼", page.is_visible("#send-location-btn")); page.click("#plus-btn")
        page.evaluate("window.confirm = () => false"); page.click("#plus-btn"); page.click("#send-location-btn"); page.wait_for_timeout(300)
        locs = lambda: [m for m in page.evaluate("__fakeDump()")["messages"]["-Room0001"].values() if m.get("type") == "location" and m.get("senderId") == "tester1"]
        check("확인에서 취소하면 보내지 않음", len(locs()) == 0)
        page.evaluate("window.confirm = () => true; window.__geoFail = 1"); page.click("#plus-btn"); page.click("#send-location-btn"); page.wait_for_timeout(300)
        check("위치 권한이 꺼져 있으면 켜는 방법 안내, 보내지 않음", "위치 권한" in page.evaluate("window.__alerts")[-1] and len(locs()) == 0)
        page.evaluate("window.__geoFail = 0"); page.click("#plus-btn"); page.click("#send-location-btn"); page.wait_for_timeout(500)
        l = locs()
        check("위치 보내기: 위도·경도·오차 저장", len(l) == 1 and l[0]["lat"] == 37.566512 and l[0]["lng"] == 126.978046 and l[0]["accuracy"] == 25, str(l))
        check("방 목록 미리보기는 '📍 위치를 보냈습니다.'", page.evaluate("__fakeDump()")["rooms"]["-Room0001"]["lastMessage"] == "📍 위치를 보냈습니다.")
        card = page.locator("#msg-box .msg-row.me .loc-card").last
        hrefs = [a.get_attribute("href") for a in card.locator(".loc-actions a").all()]
        check("위치 카드에 카카오맵·구글 지도 링크", len(hrefs) == 2 and "map.kakao.com/link/map/" in hrefs[0] and "37.566512,126.978046" in hrefs[0]
              and "google.com/maps/search/?api=1&query=37.566512,126.978046" in hrefs[1], str(hrefs))
        tiles = [i.get_attribute("src") for i in card.locator(".loc-map img").all()]
        check("위치 카드에 작은 지도(OpenStreetMap 조각 1~4개)", 1 <= len(tiles) <= 4 and all(t.startswith("https://tile.openstreetmap.org/16/") for t in tiles), str(tiles))
        check("지도 출처 표시", "OpenStreetMap" in card.inner_text())
        mid = page.locator("#msg-box .msg-row.me").last.get_attribute("data-msg-id")
        page.evaluate(f"openMessageActions({json.dumps(mid)})")
        page.click("#msg-action-sheet .sheet-btn[data-act=reply]")
        check("위치 메시지에도 답장 가능(미리보기 '📍 위치')", "📍 위치" in page.inner_text("#reply-preview-bar"))
        check("화면 오류 없음", not page.__errors, "; ".join(page.__errors))
        ctx.close()

        db, acc = linked_seed()
        ctx, page = new_page(browser, db, rules=True, accounts=acc)
        page.on("dialog", lambda d: d.accept())
        login(page, "tester1"); enter_room(page)
        page.evaluate("window.confirm = () => true"); page.click("#plus-btn"); page.click("#send-location-btn"); page.wait_for_timeout(500)
        ok = [m for m in page.evaluate("__fakeDump()")["messages"]["-Room0001"].values() if m.get("type") == "location"]
        check("잠근 뒤에도 위치 보내기 됨", len(ok) == 1 and not page.evaluate("window.__fakeStats.denied"), str(page.evaluate("window.__fakeStats.denied")))
        ctx.close()

        print("[12] 비밀번호 재설정 코드")

        def admin_make_code(page, uid_name, name):
            page.evaluate("window.confirm = () => true")
            page.evaluate(f"adminCreateResetCode({json.dumps(uid_name)}, {json.dumps(name)})")
            page.wait_for_timeout(300)
            codes = [c for c, r in page.evaluate("__fakeDump()").get("resets", {}).items() if r.get("userId") == uid_name and r.get("used") is False]
            return codes[-1] if codes else None

        def do_reset(page, uid_name, code, pw):
            page.evaluate("switchScreen('login-screen')")
            if not page.is_visible("#find-account-modal"):
                page.click("text=비밀번호를 잊으셨나요?")
            page.fill("#reset-id", uid_name); page.fill("#reset-code", code)
            page.fill("#reset-pw", pw); page.fill("#reset-pw2", pw)
            page.evaluate("handlePasswordReset()"); page.wait_for_timeout(600)
            return page.evaluate("window.__alerts")[-1] if page.evaluate("window.__alerts") else ""

        def try_login(page, uid_name, pw):
            page.evaluate("if (document.getElementById('find-account-modal').style.display === 'flex') toggleFindAccountModal(); switchScreen('login-screen')")
            page.fill("#login-id", uid_name); page.fill("#login-pw", pw); page.uncheck("#remember-me")
            page.evaluate("handleLogin()"); page.wait_for_timeout(500)
            ok = page.is_visible("#main-layout")
            if ok:
                page.evaluate("window.confirm = () => true; handleLogout()"); page.wait_for_timeout(300)
            return ok

        for mode in ("open", "rules"):
            label = "잠근 뒤" if mode == "rules" else "기본"
            db, acc = linked_seed()
            db["resets"] = {"RST-OLDCODE1": {"code": "RST-OLDCODE1", "userId": "tester3", "oldUid": "uidtester3", "h": hashlib.sha256(b"wm-id:tester3").hexdigest()[:40],
                                             "createdBy": "boss", "createdAt": NOW - 2 * 86400000, "used": False}}
            ctx, page = new_page(browser, db, rules=(mode == "rules"), accounts=acc)
            login(page, "boss")
            page.evaluate("toggleAdminModal()"); page.wait_for_timeout(300)
            check(f"[{label}] 관리자 회원 목록에 재설정 버튼", page.locator("#admin-tab-users .admin-reset-btn:not(.admin-rename-btn)").count() == 4 and page.locator("#admin-tab-users .admin-rename-btn").count() == 4)
            code = admin_make_code(page, "tester2", "가짜아빠")
            rec = page.evaluate("__fakeDump()")["resets"].get(code or "", {})
            check(f"[{label}] 관리자가 재설정 코드 만들기", bool(code) and code.startswith("RST-") and rec.get("oldUid") == "uidtester2"
                  and rec.get("h") == hashlib.sha256(b"wm-id:tester2").hexdigest()[:40] and code in page.evaluate("window.__alerts")[-1], str(rec))
            page.evaluate("toggleAdminModal(); window.confirm = () => true; handleLogout()"); page.wait_for_timeout(300)

            msg = do_reset(page, "tester3", code, "newpw11")
            check(f"[{label}] 다른 사람 아이디로는 코드가 안 먹힘", "맞지 않" in msg and page.evaluate("__fakeDump()")["users"]["tester3"]["authUid"] == "uidtester3", msg)
            msg = do_reset(page, "tester3", "RST-OLDCODE1", "newpw11")
            check(f"[{label}] 24시간 지난 코드는 안 됨", "기한" in msg and page.evaluate("__fakeDump()")["users"]["tester3"]["authUid"] == "uidtester3", msg)
            msg = do_reset(page, "tester2", code, "newpw22")
            d = page.evaluate("__fakeDump()")
            new_uid = d["users"]["tester2"]["authUid"]
            check(f"[{label}] 재설정 성공 안내", "새 비밀번호로 로그인" in msg, msg)
            check(f"[{label}] 새 정식 계정으로 다시 연결, 예전 연결은 지움", new_uid != "uidtester2" and d["authUsers"].get(new_uid) == "tester2" and "uidtester2" not in d["authUsers"])
            check(f"[{label}] 코드는 사용 처리, 계정 버전 1", d["resets"][code]["used"] is True
                  and d["loginVer"][hashlib.sha256(b"wm-id:tester2").hexdigest()[:40]]["v"] == 1)
            check(f"[{label}] 이름·그룹 등 기존 정보 그대로", d["users"]["tester2"]["name"] == "가짜아빠" and d["users"]["tester2"]["groupId"] == "family")
            check(f"[{label}] 재설정 후 로그아웃 상태, 아이디는 미리 채움", page.evaluate("firebase.auth().currentUser") is None and page.input_value("#login-id") == "tester2")
            check(f"[{label}] 새 비밀번호로 로그인", try_login(page, "tester2", "newpw22"))
            check(f"[{label}] 예전 비밀번호로는 로그인 안 됨", not try_login(page, "tester2", PW))
            msg = do_reset(page, "tester2", code, "again33")
            check(f"[{label}] 같은 코드는 두 번 못 씀", "맞지 않" in msg and page.evaluate("__fakeDump()")["users"]["tester2"]["authUid"] == new_uid, msg)
            # 두 번째 재설정 (버전 2)
            login(page, "boss"); page.evaluate("toggleAdminModal()"); page.wait_for_timeout(300)
            code2 = admin_make_code(page, "tester2", "가짜아빠")
            page.evaluate("toggleAdminModal(); window.confirm = () => true; handleLogout()"); page.wait_for_timeout(300)
            do_reset(page, "tester2", code2, "third44")
            d = page.evaluate("__fakeDump()")
            check(f"[{label}] 두 번째 재설정도 됨(버전 2)", d["loginVer"][hashlib.sha256(b"wm-id:tester2").hexdigest()[:40]]["v"] == 2 and try_login(page, "tester2", "third44"))
            # 재설정한 계정에서 비밀번호 변경
            page.fill("#login-id", "tester2"); page.fill("#login-pw", "third44"); page.evaluate("handleLogin()"); page.wait_for_timeout(500)
            page.evaluate("toggleChangePwModal()")
            page.fill("#new-password-input", "fourth55"); page.fill("#new-password-confirm", "fourth55")
            page.evaluate("handleChangePassword()"); page.wait_for_timeout(300)
            page.evaluate("window.confirm = () => true; handleLogout()"); page.wait_for_timeout(300)
            check(f"[{label}] 재설정한 뒤 비밀번호 변경도 됨", try_login(page, "tester2", "fourth55"))
            if mode == "rules":
                denied = [x for x in page.evaluate("window.__fakeStats.denied") if "/typing/" not in x]
                check("[잠근 뒤] 재설정 과정에서 거절된 읽기·쓰기 없음", not denied, str(denied))
            check(f"[{label}] 화면 오류 없음", not page.__errors, "; ".join(page.__errors))
            ctx.close()

        # 잠근 뒤: 코드 없이 남의 계정을 가로채려는 시도
        db, acc = linked_seed()
        h2 = hashlib.sha256(b"wm-id:tester2").hexdigest()[:40]
        db["resets"] = {"RST-FORT3333": {"code": "RST-FORT3333", "userId": "tester3", "oldUid": "uidtester3", "h": hashlib.sha256(b"wm-id:tester3").hexdigest()[:40],
                                         "createdBy": "boss", "createdAt": NOW, "used": False}}
        ctx, page = new_page(browser, db, rules=True, accounts=acc)
        page.goto(BASE); page.wait_for_timeout(300)
        attempt(page, "await firebase.auth().createUserWithEmailAndPassword('evil@example.com', 'wm1:evilpw')")
        relink = """const u = firebase.auth().currentUser.uid;
            await database.ref().update({ ['users/tester2/authUid']: u, ['users/tester2/resetCode']: 'RST-NONE', ['authUsers/' + u]: 'tester2' })"""
        check("잠근 뒤: 코드 없이 남의 계정 다시 연결 못 함", attempt(page, relink) == "PERMISSION_DENIED")
        relink3 = """const u = firebase.auth().currentUser.uid;
            await database.ref().update({ ['users/tester2/authUid']: u, ['users/tester2/resetCode']: 'RST-FORT3333', ['authUsers/' + u]: 'tester2',
              ['resets/RST-FORT3333/used']: true, ['resets/RST-FORT3333/usedBy']: u })"""
        check("잠근 뒤: 다른 사람용 코드로 남의 계정 못 바꿈", attempt(page, relink3) == "PERMISSION_DENIED")
        check("잠근 뒤: 계정 버전을 함부로 못 올림", attempt(page, f"await database.ref('loginVer/{h2}').set({{v: 5, code: 'RST-NONE'}})") == "PERMISSION_DENIED")
        check("잠근 뒤: 남의 연결(authUsers)을 못 지움", attempt(page, "await database.ref('authUsers/uidtester2').remove()") == "PERMISSION_DENIED")
        check("잠근 뒤: 코드를 함부로 사용 처리 못 함", attempt(page, "await database.ref('resets/RST-FORT3333/used').set(true)") == "PERMISSION_DENIED")
        check("잠근 뒤: 재설정 코드 목록은 못 봄", attempt(page, "await database.ref('resets').once('value')") == "PERMISSION_DENIED")
        check("잠근 뒤: 계정 버전은 누구나 읽기만 가능", attempt(page, f"await database.ref('loginVer/{h2}').once('value')") == "ok")
        attempt(page, "await firebase.auth().signOut()")
        login(page, "tester1")
        check("잠근 뒤: 일반 회원은 재설정 코드를 못 만듦", attempt(page, "await database.ref('resets/RST-MINE0001').set({code:'RST-MINE0001', userId:'tester2', createdAt: Date.now(), used:false})") == "PERMISSION_DENIED")
        ctx.close()

        print("[13] 작은 개선: 탭 이름·사진 여러 장·대화 검색")
        import base64

        def make_png(page, name, w, h, noise=False):
            """시험용 사진을 브라우저 캔버스로 그려 파일처럼 만듭니다 (noise=True면 크기가 큰 사진)"""
            b64 = page.evaluate("""([w, h, noise]) => { const c = document.createElement('canvas'); c.width = w; c.height = h;
                const x = c.getContext('2d');
                if (noise) { const d = x.createImageData(w, h); for (let i = 0; i < d.data.length; i++) d.data[i] = (Math.random() * 256) | 0; x.putImageData(d, 0, 0); }
                else { x.fillStyle = '#c87828'; x.fillRect(0, 0, w, h); }
                return c.toDataURL('image/png').split(',')[1]; }""", [w, h, noise])
            return {"name": name, "mimeType": "image/png", "buffer": base64.b64decode(b64)}
        db = seed()
        db["users"]["worker1"] = {"id": "worker1", "name": "가짜동료", "role": "member", "groupId": "company", "createdAt": NOW, "authUid": "uidworker1"}
        db["users"]["worker2"] = {"id": "worker2", "name": "가짜팀장", "role": "member", "groupId": "company", "createdAt": NOW, "authUid": "uidworker2"}
        db["authUsers"]["uidworker1"] = "worker1"; db["authUsers"]["uidworker2"] = "worker2"
        db["messages"]["-Room0001"]["-A0050"] = {"senderId": "tester2", "senderName": "가짜아빠", "text": "내일 <b>장보기</b> 같이 가요", "timestamp": NOW - 300}
        db["messages"]["-Room0001"]["-A0051"] = {"senderId": "tester3", "senderName": "가짜동생", "text": "장보기 목록: 두부, 계란", "timestamp": NOW - 200}
        ctx, page = new_page(browser, db)
        login(page, "tester1")
        check("두 번째 탭 이름이 내 그룹(가족)", page.inner_text("#tab-btn-friends").strip() == "가족")
        page.evaluate("window.confirm = () => true; handleLogout()"); page.wait_for_timeout(300)
        page.fill("#login-id", "worker1"); page.fill("#login-pw", PW); page.evaluate("handleLogin()"); page.wait_for_timeout(500)
        check("회사 그룹이면 탭 이름이 '회사'", page.inner_text("#tab-btn-friends").strip() == "회사")
        page.click("#tab-btn-friends"); page.wait_for_timeout(300)
        check("회사 그룹은 회사 사람만 보임", page.inner_text("#side-title") == "회사" and page.locator("#friends-list .person-item").count() == 1
              and "가짜팀장" in page.inner_text("#friends-list") and "회사 1명" in page.inner_text("#friends-list"))
        page.evaluate("window.confirm = () => true; handleLogout()"); page.wait_for_timeout(300)
        page.fill("#login-id", "boss"); page.fill("#login-pw", PW); page.evaluate("handleLogin()"); page.wait_for_timeout(500)
        check("관리자는 탭 이름이 '전체'", page.inner_text("#tab-btn-friends").strip() == "전체")
        page.click("#tab-btn-friends"); page.wait_for_timeout(300)
        labels = page.locator("#friends-list .section-label").all_inner_texts()
        check("관리자는 그룹별로 나뉜 목록", labels == ["가족 3명", "회사 2명"], str(labels))
        page.evaluate("window.confirm = () => true; handleLogout()"); page.wait_for_timeout(300)
        page.fill("#login-id", "tester1"); page.fill("#login-pw", PW); page.evaluate("handleLogin()"); page.wait_for_timeout(500)
        enter_room(page)
        # 사진 여러 장
        big_png = make_png(page, "big.png", 3000, 2000, noise=True)
        check("시험 준비: 큰 사진은 2MB 넘음", len(big_png["buffer"]) > 2 * 1024 * 1024, str(len(big_png["buffer"])))
        page.set_input_files("#chat-image-input", [big_png, make_png(page, "small.png", 60, 40),
                                                   {"name": "note.txt", "mimeType": "text/plain", "buffer": b"hello"}])
        page.wait_for_timeout(2500)
        imgs = [m for m in page.evaluate("__fakeDump()")["messages"]["-Room0001"].values() if m.get("type") == "image"]
        check("사진 여러 장을 한 번에 보냄(사진 아닌 파일은 빼고)", len(imgs) == 2, str(len(imgs)))
        check("방 목록 미리보기 '사진 2장'", page.evaluate("__fakeDump()")["rooms"]["-Room0001"]["lastMessage"] == "📷 사진 2장을 보냈습니다.")
        check("사진을 두 번 저장하지 않음(content 없음)", all("content" not in m for m in imgs))
        media = page.evaluate("__fakeDump()").get("media", {}).get("-Room0001", {})
        fulls = [media[m["mediaId"]]["data"] for m in imgs if m.get("mediaId") in media]
        big = [f for f in fulls if f.startswith("data:image/jpeg")]
        dims = page.evaluate("""(src) => new Promise(r => { const i = new Image(); i.onload = () => r([i.naturalWidth, i.naturalHeight]); i.src = src; })""", big[0]) if big else None
        check("큰 사진은 자동으로 줄여서(긴 변 1600px) 원본 칸에 따로 저장", bool(big) and dims == [1600, 1067] and len(big[0]) < 2.8 * 1024 * 1024, str(dims))
        tdims = [page.evaluate("""(src) => new Promise(r => { const i = new Image(); i.onload = () => r(Math.max(i.naturalWidth, i.naturalHeight)); i.src = src; })""", m["thumb"]) for m in imgs]
        check("메시지에는 작은 미리보기만(긴 변 480px 이하·원본 없음)", all(m.get("thumb", "").startswith("data:image/jpeg") and "imageUrl" not in m for m in imgs)
              and all(x <= 480 for x in tdims) and max(len(m["thumb"]) for m in imgs) < 120000, str(tdims))
        check("사진이 화면에 보임(한 번에 보낸 2장은 한 묶음)", page.locator("#msg-box .msg-album .album-tile img").count() == 2)
        page.set_input_files("#chat-image-input", [make_png(page, f"p{i}.png", 30, 30) for i in range(11)])
        page.wait_for_timeout(2500)
        imgs2 = [m for m in page.evaluate("__fakeDump()")["messages"]["-Room0001"].values() if m.get("type") == "image"]
        check("11장 고르면 안내 후 10장만 보냄", len(imgs2) == 12 and "10장" in page.evaluate("window.__alerts")[-1], str(len(imgs2)))
        # 대화 검색
        page.click("#chat-header-actions button[aria-label='메뉴']")
        page.click("#chat-menu .menu-item:has-text('대화 검색')")
        check("⋯ 메뉴에서 대화 검색 열기", page.is_visible("#msg-search-bar"))
        page.fill("#msg-search-input", "장보기"); page.wait_for_timeout(200)
        visible_rows = page.evaluate("Array.from(document.querySelectorAll('#msg-box .msg-row')).filter(r => r.offsetParent !== null).map(r => r.id)")
        check("검색어가 든 메시지만 보임", sorted(visible_rows) == ["msg--A0050", "msg--A0051"], str(visible_rows))
        check("찾은 개수 표시", page.inner_text("#msg-search-count") == "2개")
        check("찾은 글자에 형광펜 표시", page.locator("#msg--A0051 mark").count() == 1 and page.inner_text("#msg--A0051 mark") == "장보기")
        check("메시지 속 <b> 같은 글자는 글자 그대로(코드 아님)", "<b>장보기</b>" in page.inner_text("#msg--A0050 .bubble-text") and page.locator("#msg--A0050 .bubble-text b").count() == 0)
        page.fill("#msg-search-input", "<img src=x onerror=window.__pwned='search'>"); page.wait_for_timeout(200)
        check("없는 검색어는 '찾는 내용이 없어요'", "찾는 내용이 없어요" in page.inner_text("#msg-box") and page.evaluate("window.__pwned") is None)
        page.click("#msg-search-bar button[aria-label='검색 닫기']"); page.wait_for_timeout(200)
        all_rows = page.evaluate("Array.from(document.querySelectorAll('#msg-box .msg-row')).filter(r => r.offsetParent !== null).length")
        check("검색을 닫으면 모든 메시지가 다시 보임", all_rows >= 6 and page.locator("#msg-box mark").count() == 0, str(all_rows))
        page.evaluate("openMessageSearch()"); page.fill("#msg-search-input", "장보기")
        page.evaluate("database.ref('messages/-Room0001').push({senderId:'tester2', senderName:'가짜아빠', text:'장보기 끝!', timestamp: Date.now()})"); page.wait_for_timeout(400)
        check("검색 중 새 메시지가 와도 검색 결과 유지", page.inner_text("#msg-search-count") == "3개")
        page.evaluate("backToRoomList()"); enter_room(page)
        check("다른 방으로 가면 검색 닫힘", not page.is_visible("#msg-search-bar"))
        check("화면 오류 없음", not page.__errors, "; ".join(page.__errors))
        ctx.close()

        db, acc = linked_seed()
        ctx, page = new_page(browser, db, rules=True, accounts=acc)
        login(page, "tester1"); enter_room(page)
        page.set_input_files("#chat-image-input", [make_png(page, "small.png", 60, 40)]); page.wait_for_timeout(1000)
        ok = [m for m in page.evaluate("__fakeDump()")["messages"]["-Room0001"].values() if m.get("type") == "image"]
        check("잠근 뒤에도 사진 보내기 됨", len(ok) == 1 and not page.evaluate("window.__fakeStats.denied"))
        ctx.close()

        print("[14] 큰 이모지·스티커·공감·축하 효과")
        db = seed()
        msgs14 = {"-A0060": "😂", "-A0061": "👍🎉", "-A0062": "안녕 😂", "-A0063": "🧩",
                  "-A0064": "생일 축하해 🎂"}
        for k, t in msgs14.items():
            db["messages"]["-Room0001"][k] = {"senderId": "tester2", "senderName": "가짜아빠", "text": t, "timestamp": NOW - 500 + int(k[-1])}
        db["messages"]["-Room0001"]["-A0065"] = {"senderId": "tester2", "senderName": "가짜아빠", "type": "sticker", "sticker": "../../evil", "timestamp": NOW - 400}
        db["messages"]["-Room0001"]["-A0066"] = {"senderId": "tester2", "senderName": "가짜아빠", "text": "공감 받을 글", "timestamp": NOW - 300,
                                                 "reactions": {"tester3": "heart", "tester2": "evil<script>"}}
        ctx, page = new_page(browser, db)
        login(page, "tester1"); enter_room(page)
        page.wait_for_timeout(300)
        src = page.get_attribute("#msg--A0060 .sticker img", "src") if page.locator("#msg--A0060 .sticker img").count() else ""
        check("이모지 하나(😂)는 말풍선 없이 움직이는 이모지로", src == "https://fonts.gstatic.com/s/e/notoemoji/latest/1f602/512.webp"
              and page.locator("#msg--A0060 .bubble").count() == 0, src)
        sz = page.evaluate("[document.querySelector('#msg--A0060 .sticker').getBoundingClientRect().width, parseFloat(getComputedStyle(document.querySelector('#msg--A0061 .big-emoji')).fontSize)]")
        check("이모티콘 크기 20% 줄임(스티커 96px, 이모지 2개 33px)", abs(sz[0] - 96) < 1 and abs(sz[1] - 33.28) < 0.5, str(sz))
        check("이모지 두세 개는 말풍선 없이 크게", page.locator("#msg--A0061 .big-emoji.n2").count() == 1 and page.locator("#msg--A0061 .bubble").count() == 0)
        check("글자와 섞이면 보통 말풍선", page.locator("#msg--A0062 .bubble").count() == 1 and page.locator("#msg--A0062 .big-emoji").count() == 0)
        check("움직이는 버전이 없는 이모지는 크게만", page.locator("#msg--A0063 .big-emoji.n1").count() == 1)
        check("예전 축하 메시지는 들어갈 때 효과 안 터짐", page.locator("#confetti-layer").count() == 0)
        check("이상한 스티커 값은 그림 대신 '스티커'", page.locator("#msg--A0065 img").count() == 0 and "스티커" in page.inner_text("#msg--A0065"))
        chips = page.locator("#msg--A0066 .react-chip").all_inner_texts()
        check("공감 표시(이상한 값은 무시)", ["".join(c.split()) for c in chips] == ["❤️1"], str(chips))
        # 공감하기
        page.dispatch_event("#msg--A0066 .bubble", "contextmenu"); page.wait_for_timeout(100)
        check("길게 누르면 공감 5가지", page.locator("#msg-action-sheet .react-btn").count() == 5)
        page.click("#msg-action-sheet .react-btn[data-react=heart]"); page.wait_for_timeout(300)
        r = page.evaluate("__fakeDump()")["messages"]["-Room0001"]["-A0066"]["reactions"]
        check("공감 누르면 저장, 숫자 2", r.get("tester1") == "heart" and "2" in page.inner_text("#msg--A0066 .react-chip.mine"))
        page.click("#msg--A0066 .react-chip.mine"); page.wait_for_timeout(300)
        r = page.evaluate("__fakeDump()")["messages"]["-Room0001"]["-A0066"]["reactions"]
        check("내 공감을 다시 누르면 취소", "tester1" not in r and page.locator("#msg--A0066 .react-chip.mine").count() == 0)
        page.dispatch_event("#msg--A0066 .bubble", "contextmenu"); page.click("#msg-action-sheet .react-btn[data-react=laugh]"); page.wait_for_timeout(300)
        page.dispatch_event("#msg--A0066 .bubble", "contextmenu"); page.wait_for_timeout(100)
        check("공감 창에 내 공감이 표시됨", page.locator("#msg-action-sheet .react-btn.mine[data-react=laugh]").count() == 1)
        page.click("#msg-action-sheet .react-btn[data-react=wow]"); page.wait_for_timeout(300)
        r = page.evaluate("__fakeDump()")["messages"]["-Room0001"]["-A0066"]["reactions"]
        check("다른 공감을 누르면 바뀜(한 사람 하나)", r.get("tester1") == "wow")
        # 스티커
        page.click("#sticker-btn")
        check("😊 버튼으로 스티커 창 열림", page.is_visible("#sticker-panel") and page.locator("#sticker-panel .sticker-grid[data-grid='0'] .sticker-pick").count() == 22
              and "CC BY 4.0" in page.inner_text("#sticker-panel"))
        page.click("#sticker-panel .sticker-tab[data-tab='3']")
        check("스티커 창 탭 바꾸기", page.locator("#sticker-panel .sticker-grid[data-grid='3'] .sticker-pick").first.is_visible())
        page.click("#sticker-panel .sticker-pick[data-code='1f44d']"); page.wait_for_timeout(400)
        st = [m for m in page.evaluate("__fakeDump()")["messages"]["-Room0001"].values() if m.get("type") == "sticker" and m.get("senderId") == "tester1"]
        check("스티커 보내기", len(st) == 1 and st[0]["sticker"] == "1f44d"
              and page.evaluate("__fakeDump()")["rooms"]["-Room0001"]["lastMessage"] == "👍 스티커")
        check("보낸 스티커가 움직이는 이모지로 보임", page.locator("#msg-box .msg-row.me .sticker img[src$='1f44d/512.webp']").count() == 1)
        page.click("#sticker-btn")
        check("다시 누르면 스티커 창 닫힘", not page.is_visible("#sticker-panel"))
        # 축하 효과
        page.evaluate("database.ref('messages/-Room0001').push({senderId:'tester2', senderName:'가짜아빠', text:'엄마 생일 축하해요!', timestamp: Date.now()})")
        page.wait_for_timeout(400)
        check("새 축하 메시지가 오면 꽃가루", page.locator("#confetti-layer .confetti").count() == 70)
        page.wait_for_timeout(3700)
        check("꽃가루는 잠시 뒤 사라짐", page.locator("#confetti-layer").count() == 0)
        page.evaluate("setEffects(false)")
        send(page, "축하합니다")
        page.wait_for_timeout(300)
        check("설정에서 축하 효과를 끄면 안 터짐", page.locator("#confetti-layer").count() == 0)
        page.evaluate("backToRoomList(); switchSidebarTab('settings')"); page.wait_for_timeout(200)
        check("설정에 축하 효과 켜기/끄기", page.locator("#effects-control .seg-btn.active[data-effects=off]").count() == 1)
        check("화면 오류 없음", not page.__errors, "; ".join(page.__errors))
        ctx.close()

        # 잠근 뒤: 공감·스티커
        db, acc = linked_seed()
        db["rooms"]["-Room0003"] = {"title": "가짜 둘만의 방", "createdBy": "tester1", "createdAt": NOW, "lastTimestamp": NOW,
                                     "members": {"tester1": True, "tester2": True}, "membersInfo": {"tester1": "가짜엄마", "tester2": "가짜아빠"}}
        db["messages"]["-Room0003"] = {"-A0001": {"senderId": "tester1", "senderName": "가짜엄마", "text": "비밀", "timestamp": NOW}}
        ctx, page = new_page(browser, db, rules=True, accounts=acc)
        login(page, "tester1"); enter_room(page)
        page.dispatch_event("#msg--A0002 .bubble", "contextmenu"); page.click("#msg-action-sheet .react-btn[data-react=like]"); page.wait_for_timeout(300)
        page.click("#sticker-btn"); page.click("#sticker-panel .sticker-pick[data-code='1f600']"); page.wait_for_timeout(300)
        d = page.evaluate("__fakeDump()")
        check("잠근 뒤: 남의 메시지에 공감·스티커 보내기 됨", d["messages"]["-Room0001"]["-A0002"].get("reactions", {}).get("tester1") == "like"
              and any(m.get("type") == "sticker" for m in d["messages"]["-Room0001"].values()) and not page.evaluate("window.__fakeStats.denied"),
              str(page.evaluate("window.__fakeStats.denied")))
        page.evaluate("backToRoomList()")
        ctx.close()
        ctx, page = new_page(browser, db, rules=True, accounts=acc)
        login(page, "tester3")
        check("잠근 뒤: 남의 이름으로 공감 못 함", attempt(page, "await database.ref('messages/-Room0001/-A0002/reactions/tester1').set('heart')") == "PERMISSION_DENIED")
        check("잠근 뒤: 정해진 5가지 말고는 못 넣음", attempt(page, "await database.ref('messages/-Room0001/-A0002/reactions/tester3').set('<b>x</b>')") == "PERMISSION_DENIED")
        check("잠근 뒤: 참여 안 한 방 메시지엔 공감 못 함", attempt(page, "await database.ref('messages/-Room0003/-A0001/reactions/tester3').set('heart')") == "PERMISSION_DENIED")
        check("잠근 뒤: 공감으로 없는 메시지를 만들지 못함", attempt(page, "await database.ref('messages/-Room0001/-NOPE/reactions/tester3').set('heart')") == "PERMISSION_DENIED")
        check("잠근 뒤: 공감하면서 글 내용을 바꾸지 못함", attempt(page, "await database.ref('messages/-Room0001/-A0002').update({text: '바뀜', 'reactions/tester3': 'heart'})") == "PERMISSION_DENIED")
        check("잠근 뒤: 내 공감은 됨(대조 시험)", attempt(page, "await database.ref('messages/-Room0001/-A0002/reactions/tester3').set('sad')") == "ok")
        ctx.close()

        print("[15] 프로필 사진·상태 메시지")
        db = seed()
        db["users"]["tester2"]["status"] = "오늘은 등산 중 ⛰️"
        db["users"]["tester3"]["status"] = "<img src=x onerror=window.__pwned='status'>"
        db["users"]["tester3"]["photo"] = "javascript:window.__pwned='photo'"
        ctx, page = new_page(browser, db)
        page.set_viewport_size({"width": 390, "height": 800})
        login(page, "tester1")
        page.click("#tab-btn-settings"); page.wait_for_timeout(200)
        check("설정 위쪽에 내 프로필과 '상태 메시지를 적어 보세요'", "상태 메시지를 적어 보세요" in page.inner_text("#settings-me-card"))
        page.click("#settings-me-card"); page.wait_for_timeout(200)
        check("내 프로필을 누르면 편집 창", page.is_visible("#profile-modal") and not page.is_visible("#profile-photo-remove"))
        pic = make_png(page, "me.png", 800, 600)
        page.set_input_files("#profile-photo-input", [pic]); page.wait_for_timeout(500)
        check("사진을 고르면 미리보기", page.locator("#profile-preview img").count() == 1 and page.is_visible("#profile-photo-remove"))
        page.fill("#profile-status-input", "가족 여행 준비 중 ✈️")
        page.click("#profile-modal .btn-primary"); page.wait_for_timeout(400)
        me = page.evaluate("__fakeDump()")["users"]["tester1"]
        dims = page.evaluate("""(src) => new Promise(r => { const i = new Image(); i.onload = () => r([i.naturalWidth, i.naturalHeight]); i.src = src; })""", me.get("photo", ""))
        check("저장: 사진은 정사각 256px JPEG, 상태 메시지 저장", me.get("photo", "").startswith("data:image/jpeg;base64,") and dims == [256, 256]
              and len(me["photo"]) < 150000 and me.get("status") == "가족 여행 준비 중 ✈️", str(dims))
        check("설정에 내 사진·상태 바로 보임", page.locator("#settings-avatar img").count() == 1 and "가족 여행 준비 중" in page.inner_text("#settings-status"))
        page.click("#tab-btn-friends"); page.wait_for_timeout(300)
        row2 = page.locator("#friends-list .person-item", has_text="가짜아빠")
        check("가족 목록에 상태 메시지", "오늘은 등산 중" in row2.inner_text())
        row3 = page.locator("#friends-list .person-item", has_text="가짜동생")
        check("이상한 사진·상태 값은 코드로 실행되지 않음", row3.locator(".avatar img").count() == 0 and "<img" in row3.inner_text()
              and page.evaluate("window.__pwned") is None)
        page.evaluate("database.ref('users/tester2/photo').set(arguments[0])".replace("arguments[0]", json.dumps(me["photo"])))
        page.wait_for_timeout(300)
        check("다른 사람이 사진을 바꾸면 목록에 바로 반영", row2.locator(".avatar img").count() == 1)
        row2.locator(".person-body").click(); page.wait_for_timeout(200)
        check("사람을 누르면 프로필 카드(사진·이름·상태)", page.is_visible("#profile-view-modal") and page.locator("#profile-view-avatar-holder img").count() == 1
              and "가짜아빠" in page.inner_text("#profile-view-name") and "등산" in page.inner_text("#profile-view-status")
              and page.is_visible("#profile-view-chat") and not page.is_visible("#profile-view-edit"))
        page.click("#profile-view-chat"); page.wait_for_timeout(500)
        check("프로필 카드에서 1:1 대화 열기", page.is_visible("#msg-box") and page.inner_text("#chat-room-title") == "가짜아빠")
        check("1:1 대화방 위쪽에 상대 상태 메시지", "오늘은 등산 중" in page.inner_text("#chat-room-sub"))
        page.evaluate("backToRoomList(); switchSidebarTab('chats')"); page.wait_for_timeout(300)
        dm = [k for k, r in page.evaluate("__fakeDump()")["rooms"].items() if r.get("isDirect")]
        check("대화 목록의 1:1 방에 상대 사진", bool(dm) and page.locator(f"#room-item-{dm[0]} .avatar img").count() == 1)
        enter_room(page)
        check("대화방 말풍선 옆에 사진", page.locator("#msg-box .msg-row.other .avatar[data-uid='tester2'] img").count() >= 1)
        page.locator("#msg-box .msg-row.other .avatar[data-uid='tester2']").first.click(); page.wait_for_timeout(200)
        check("말풍선 옆 사진을 누르면 프로필 카드", page.is_visible("#profile-view-modal") and "가짜아빠" in page.inner_text("#profile-view-name"))
        page.evaluate("closeProfileView(); backToRoomList(); switchSidebarTab('settings'); openProfileEditor()")
        page.click("#profile-photo-remove"); page.fill("#profile-status-input", "")
        page.click("#profile-modal .btn-primary"); page.wait_for_timeout(300)
        me = page.evaluate("__fakeDump()")["users"]["tester1"]
        check("사진 지우기·상태 비우기", "photo" not in me and "status" not in me and page.locator("#settings-avatar img").count() == 0)
        check("화면 오류 없음", not page.__errors, "; ".join(page.__errors))
        ctx.close()

        db, acc = linked_seed()
        ctx, page = new_page(browser, db, rules=True, accounts=acc)
        login(page, "tester1")
        page.evaluate("switchSidebarTab('settings'); openProfileEditor()")
        page.set_input_files("#profile-photo-input", [make_png(page, "me.png", 300, 300)]); page.wait_for_timeout(400)
        page.fill("#profile-status-input", "잠근 뒤 상태"); page.click("#profile-modal .btn-primary"); page.wait_for_timeout(400)
        me = page.evaluate("__fakeDump()")["users"]["tester1"]
        check("잠근 뒤: 내 프로필 저장 됨", me.get("status") == "잠근 뒤 상태" and me.get("photo", "").startswith("data:image/jpeg") and not page.evaluate("window.__fakeStats.denied"))
        check("잠근 뒤: 남의 상태 메시지는 못 바꿈", attempt(page, "await database.ref('users/tester2/status').set('해킹')") == "PERMISSION_DENIED")
        check("잠근 뒤: 남의 사진은 못 바꿈", attempt(page, "await database.ref('users/tester2/photo').set('data:image/jpeg;base64,AAAA')") == "PERMISSION_DENIED")
        check("잠근 뒤: 상태 메시지 60자 넘으면 거절", attempt(page, "await database.ref('users/tester1/status').set('가'.repeat(61))") == "PERMISSION_DENIED")
        check("잠근 뒤: JPEG 사진이 아니면 거절", attempt(page, "await database.ref('users/tester1/photo').set('javascript:alert(1)')") == "PERMISSION_DENIED")
        check("잠근 뒤: 너무 큰 사진은 거절", attempt(page, "await database.ref('users/tester1/photo').set('data:image/jpeg;base64,' + 'A'.repeat(160000))") == "PERMISSION_DENIED")
        check("잠근 뒤: 프로필 저장 김에 역할을 바꾸지 못함", attempt(page, "await database.ref('users/tester1').update({status: 'x', role: 'admin'})") == "PERMISSION_DENIED")
        ctx.close()

        print("[16] 읽은 사람 보기")
        db = seed()
        db["rooms"]["-Room0001"]["readStatus"] = {"tester1": NOW - 7_000_000, "tester3": NOW}
        db["messages"]["-Room0001"]["-A0070"] = {"senderId": "tester1", "senderName": "가짜엄마", "text": "다들 읽었어요?", "timestamp": NOW - 100}
        ctx, page = new_page(browser, db)
        login(page, "tester1"); enter_room(page); page.wait_for_timeout(300)
        check("안 읽은 사람 수 1(가짜동생은 읽음)", page.inner_text("#msg--A0070 .msg-unread") == "1")
        page.click("#msg--A0070 .msg-unread"); page.wait_for_timeout(200)
        sheet = page.inner_text("#read-receipts-sheet")
        check("숫자를 누르면 읽은/안 읽은 사람 이름", page.is_visible("#read-receipts-sheet") and "안 읽음 1" in " ".join(sheet.split())
              and "가짜아빠" in sheet.split("읽음")[1] and "가짜동생" in sheet.split("읽음")[-1], sheet)
        page.click("#read-receipts-sheet .sheet-btn.cancel")
        page.evaluate("database.ref('rooms/-Room0001/readStatus/tester2').set(Date.now())"); page.wait_for_timeout(400)
        check("다른 사람이 읽으면 숫자가 바로 사라짐(실시간)", page.locator("#msg--A0070 .msg-unread").count() == 0)
        page.dispatch_event("#msg--A0070 .bubble", "contextmenu"); page.click("#msg-action-sheet .sheet-btn[data-act=readers]"); page.wait_for_timeout(200)
        check("길게 누르기 메뉴의 '읽은 사람'", "모두 읽었어요" in page.inner_text("#read-receipts-sheet"))
        page.click("#read-receipts-sheet .sheet-btn.cancel")
        page.evaluate("backToRoomList()"); page.wait_for_timeout(200)
        page.evaluate("database.ref('rooms/-Room0001/readStatus/tester3').set(1)"); page.wait_for_timeout(200)
        check("방을 나오면 방 듣기도 멈춤", page.evaluate("window.__fakeStats.listeners") <= 3, str(page.evaluate("window.__fakeStats.listeners")))
        check("화면 오류 없음", not page.__errors, "; ".join(page.__errors))
        ctx.close()

        print("[17] 공지")
        db = seed()
        db["messages"]["-Room0001"]["-A0071"] = {"senderId": "tester2", "senderName": "가짜아빠", "text": "설날 모임 1월 28일 낮 12시, 할머니 댁", "timestamp": NOW - 100}
        ctx, page = new_page(browser, db)
        login(page, "tester1"); enter_room(page); page.wait_for_timeout(300)
        check("공지가 없으면 배너 없음", not page.is_visible("#room-notice"))
        page.dispatch_event("#msg--A0071 .bubble", "contextmenu"); page.click("#msg-action-sheet .sheet-btn[data-act=notice]"); page.wait_for_timeout(200)
        check("길게 누르기 → 공지로 올리기: 내용이 채워진 공지 창", page.is_visible("#notice-modal") and "설날 모임" in page.input_value("#notice-input"))
        page.click("#notice-modal .btn-primary"); page.wait_for_timeout(400)
        ns = list((page.evaluate("__fakeDump()")["rooms"]["-Room0001"].get("notices") or {}).values())
        n = ns[0] if ns else {}
        check("공지 저장(누가 올렸는지 포함)", len(ns) == 1 and n.get("text", "").startswith("설날 모임") and n.get("byId") == "tester1")
        check("대화방 위에 공지 배너", page.is_visible("#room-notice") and "설날 모임" in page.inner_text("#room-notice .notice-text") and "가짜엄마" in page.inner_text("#room-notice"))
        check("공지를 올렸다는 안내 메시지", "공지를 올렸습니다" in page.inner_text("#msg-box"))
        page.click("#room-notice .notice-text")
        check("공지를 누르면 펼쳐짐", "expanded" in (page.get_attribute("#room-notice", "class") or ""))
        page.evaluate("database.ref('rooms/-Room0001/notices/-N9').set({text: '<img src=x onerror=window.__pwned=1> 새 공지', byId: 'tester2', byName: '가짜아빠', at: Date.now()})")
        page.wait_for_timeout(300)
        check("다른 사람이 공지를 올리면 바로 반영(글자 그대로)", "새 공지" in page.inner_text("#room-notice") and page.evaluate("window.__pwned") is None)
        check("공지가 2개면 '1/2' 표시", page.is_visible("#room-notice .notice-count") and page.inner_text("#room-notice .notice-count") == "1/2")
        page.click("#room-notice .notice-count")
        check("눌러서 다음 공지로", "설날 모임" in page.inner_text("#room-notice .notice-text") and page.inner_text("#room-notice .notice-count") == "2/2")
        page.click("#chat-header-actions button[aria-label='메뉴']"); page.click("#chat-menu .menu-item:has-text('공지 쓰기')")
        page.fill("#notice-input", "직접 쓴 공지"); page.click("#notice-modal .btn-primary"); page.wait_for_timeout(300)
        check("⋯ 메뉴 → 공지 쓰기(새 공지가 먼저, 3개)", "직접 쓴 공지" in page.inner_text("#room-notice") and page.inner_text("#room-notice .notice-count") == "1/3")
        page.evaluate("window.confirm = () => true"); page.click("#room-notice .notice-close"); page.wait_for_timeout(300)
        left = [x["text"] for x in (page.evaluate("__fakeDump()")["rooms"]["-Room0001"].get("notices") or {}).values()]
        check("✕ 로 보고 있는 공지만 내리기", len(left) == 2 and "직접 쓴 공지" not in left and page.inner_text("#room-notice .notice-count") == "1/2")
        page.evaluate("database.ref('rooms/-Room0001/notice').set({text: '예전 방식 공지', byId: 'tester2', byName: '가짜아빠', at: 1})"); page.wait_for_timeout(300)
        check("예전 한 개짜리 공지도 함께 보임", page.inner_text("#room-notice .notice-count") == "1/3")
        for k in range(9):
            page.evaluate(f"setRoomNotice('공지 {k}')"); page.wait_for_timeout(150)
        r = page.evaluate("__fakeDump()")["rooms"]["-Room0001"]
        check("공지는 10개까지(가장 오래된 것부터 내려감)", len(r.get("notices") or {}) + (1 if r.get("notice") else 0) == 10 and not r.get("notice")
              and page.inner_text("#room-notice .notice-count") == "1/10" and "공지 8" in page.inner_text("#room-notice .notice-text"))
        check("화면 오류 없음", not page.__errors, "; ".join(page.__errors))
        ctx.close()
        db, acc = linked_seed()
        ctx, page = new_page(browser, db, rules=True, accounts=acc)
        login(page, "tester1"); enter_room(page)
        page.evaluate("openNoticeEditor('잠근 뒤 공지')"); page.click("#notice-modal .btn-primary"); page.wait_for_timeout(300)
        check("잠근 뒤: 공지 올리기 됨", page.is_visible("#room-notice") and not page.evaluate("window.__fakeStats.denied"))
        ctx.close()

        print("[18] 투표")
        db = seed()
        ctx, page = new_page(browser, db)
        login(page, "tester1"); enter_room(page)
        page.click("#chat-header-actions button[aria-label='메뉴']"); page.click("#chat-menu .menu-item:has-text('투표 만들기')")
        check("⋯ 메뉴 → 투표 만들기 창(선택지 2칸)", page.is_visible("#poll-modal") and page.locator("#poll-options input").count() == 2)
        page.fill("#poll-question", "저녁 메뉴 뭐 먹을까요?")
        page.locator("#poll-options input").nth(0).fill("짜장면"); page.locator("#poll-options input").nth(1).fill("<b>삼겹살</b>")
        page.click("#poll-add-btn"); page.locator("#poll-options input").nth(2).fill("피자")
        for _ in range(4): page.click("#poll-add-btn") if page.is_visible("#poll-add-btn") else None
        check("선택지는 6개까지", page.locator("#poll-options input").count() == 6 and not page.is_visible("#poll-add-btn"))
        page.click("#poll-modal .btn-primary"); page.wait_for_timeout(400)
        polls = {k: m for k, m in page.evaluate("__fakeDump()")["messages"]["-Room0001"].items() if m.get("type") == "poll"}
        pid = list(polls)[0] if polls else ""
        check("투표 만들기(빈 선택지는 빼고 3개)", len(polls) == 1 and polls[pid]["options"] == ["짜장면", "<b>삼겹살</b>", "피자"]
              and page.evaluate("__fakeDump()")["rooms"]["-Room0001"]["lastMessage"] == "📊 투표: 저녁 메뉴 뭐 먹을까요?")
        card = f"#msg-{pid} .poll-card"
        check("투표 카드 표시(선택지 글자 그대로)", page.locator(f"{card} .poll-opt").count() == 3 and "<b>삼겹살</b>" in page.inner_text(card))
        page.locator(f"{card} .poll-opt").nth(1).click(); page.wait_for_timeout(300)
        check("선택지 누르면 투표(내 표시·1명 참여·이름)", page.evaluate("__fakeDump()")["messages"]["-Room0001"][pid].get("votes", {}).get("tester1") == 1
              and page.locator(f"{card} .poll-opt.mine").count() == 1 and "1명 참여" in page.inner_text(card) and "가짜엄마" in page.inner_text(card))
        page.evaluate(f"database.ref('messages/-Room0001/{pid}/votes/tester2').set(1); database.ref('messages/-Room0001/{pid}/votes/tester3').set(2)")
        page.wait_for_timeout(300)
        check("다른 사람 표도 바로 반영(3명 참여)", "3명 참여" in page.inner_text(card) and "2" in page.locator(f"{card} .poll-opt").nth(1).locator(".poll-count").inner_text())
        page.locator(f"{card} .poll-opt").nth(0).click(); page.wait_for_timeout(300)
        check("다른 선택지를 누르면 표가 옮겨짐", page.evaluate("__fakeDump()")["messages"]["-Room0001"][pid]["votes"]["tester1"] == 0)
        page.locator(f"{card} .poll-opt").nth(0).click(); page.wait_for_timeout(300)
        check("같은 선택지를 다시 누르면 취소", "tester1" not in page.evaluate("__fakeDump()")["messages"]["-Room0001"][pid]["votes"])
        page.evaluate("window.confirm = () => true"); page.click(f"{card} .poll-close"); page.wait_for_timeout(300)
        check("만든 사람이 마감하면 더 못 누름", page.evaluate("__fakeDump()")["messages"]["-Room0001"][pid].get("closed") is True
              and page.locator(f"{card} .poll-opt[disabled]").count() == 3 and "마감" in page.inner_text(card))
        check("화면 오류 없음", not page.__errors, "; ".join(page.__errors))
        ctx.close()

        db, acc = linked_seed()
        db["messages"]["-Room0001"]["-A0080"] = {"senderId": "tester2", "senderName": "가짜아빠", "type": "poll", "question": "가짜 투표", "options": ["가", "나"], "closed": False, "timestamp": NOW - 100}
        db["messages"]["-Room0001"]["-A0081"] = {"senderId": "tester2", "senderName": "가짜아빠", "type": "poll", "question": "마감된 투표", "options": ["가", "나"], "closed": True, "timestamp": NOW - 50}
        ctx, page = new_page(browser, db, rules=True, accounts=acc)
        login(page, "tester1"); enter_room(page)
        page.locator("#msg--A0080 .poll-opt").nth(1).click(); page.wait_for_timeout(300)
        check("잠근 뒤: 남이 만든 투표에 투표 됨", page.evaluate("__fakeDump()")["messages"]["-Room0001"]["-A0080"].get("votes", {}).get("tester1") == 1
              and not page.evaluate("window.__fakeStats.denied"))
        page.evaluate("openPollCreator()"); page.fill("#poll-question", "잠근 뒤 투표")
        page.locator("#poll-options input").nth(0).fill("예"); page.locator("#poll-options input").nth(1).fill("아니오")
        page.click("#poll-modal .btn-primary"); page.wait_for_timeout(300)
        check("잠근 뒤: 투표 만들기 됨", any(m.get("question") == "잠근 뒤 투표" for m in page.evaluate("__fakeDump()")["messages"]["-Room0001"].values()))
        check("잠근 뒤: 남 이름으로 투표 못 함", attempt(page, "await database.ref('messages/-Room0001/-A0080/votes/tester3').set(0)") == "PERMISSION_DENIED")
        check("잠근 뒤: 마감된 투표엔 투표 못 함", attempt(page, "await database.ref('messages/-Room0001/-A0081/votes/tester1').set(0)") == "PERMISSION_DENIED")
        check("잠근 뒤: 이상한 값으로 투표 못 함", attempt(page, "await database.ref('messages/-Room0001/-A0080/votes/tester1').set('<b>')") == "PERMISSION_DENIED")
        check("잠근 뒤: 투표가 아닌 메시지엔 투표 못 함", attempt(page, "await database.ref('messages/-Room0001/-A0002/votes/tester1').set(0)") == "PERMISSION_DENIED")
        check("잠근 뒤: 남이 만든 투표를 마감 못 함", attempt(page, "await database.ref('messages/-Room0001/-A0080').update({closed: true})") == "PERMISSION_DENIED")
        ctx.close()

        print("[19] 사진 모아보기")
        db = seed()
        ctx, page = new_page(browser, db)
        login(page, "tester1"); enter_room(page)
        page.click("#chat-header-actions button[aria-label='메뉴']"); page.click("#chat-menu .menu-item:has-text('사진 모아보기')")
        check("사진이 없으면 안내", page.is_visible("#gallery-modal") and "아직 사진이 없어요" in page.inner_text("#gallery-grid"))
        page.click("#gallery-modal .icon-btn")
        page.set_input_files("#chat-image-input", [make_png(page, f"g{i}.png", 40 + i, 40) for i in range(3)]); page.wait_for_timeout(1500)
        page.evaluate("database.ref('messages/-Room0001').push({senderId:'tester2', senderName:'가짜아빠', type:'image', imageUrl:'javascript:alert(1)', timestamp: Date.now()})"); page.wait_for_timeout(300)
        page.evaluate("openGallery()"); page.wait_for_timeout(200)
        check("사진 모아보기: 3장(이상한 주소는 뺌)", page.locator("#gallery-grid .gallery-thumb").count() == 3 and "3장" in page.inner_text("#gallery-count"))
        page.locator("#gallery-grid .gallery-thumb").first.click(); page.wait_for_timeout(200)
        check("사진을 누르면 크게 보기(가장 최근 사진, 3/3)", page.is_visible("#image-viewer-modal") and page.inner_text("#viewer-counter") == "3 / 3"
              and not page.is_visible("#viewer-next") and page.is_visible("#viewer-prev"))
        src3 = page.get_attribute("#image-viewer-img", "src")
        page.click("#viewer-prev"); page.wait_for_timeout(100)
        check("이전 버튼으로 앞 사진", page.inner_text("#viewer-counter") == "2 / 3" and page.get_attribute("#image-viewer-img", "src") != src3)
        page.keyboard.press("ArrowLeft"); page.wait_for_timeout(100)
        check("왼쪽 화살표 키로도 넘김", page.inner_text("#viewer-counter") == "1 / 3")
        save = page.locator("#viewer-save")
        check("저장 버튼(사진 파일로 내려받기)", (save.get_attribute("href") or "").startswith("data:image/") and (save.get_attribute("download") or "").startswith("photo-"))
        page.click("#image-viewer-modal .viewer-top button[aria-label='닫기']")
        page.evaluate("closeGallery()")
        page.locator("#msg-box .album-tile").nth(1).click(); page.wait_for_timeout(200)
        check("대화 중 사진을 눌러도 앞뒤로 넘겨 보기", page.inner_text("#viewer-counter") == "2 / 3")
        check("화면 오류 없음", not page.__errors, "; ".join(page.__errors))
        ctx.close()

        print("[20] 기념일·다가오는 일정")
        db = seed()
        import datetime as _dt
        _today = _dt.date.today()
        def _d(days, year=None):
            x = _today + _dt.timedelta(days=days)
            return f"{year or x.year:04d}-{x.month:02d}-{x.day:02d}"
        db["rooms"]["-Room0001"]["schedules"] = {
            "-S1": {"title": "가짜 할머니 생신", "date": _d(0, 1950), "yearly": True, "creatorId": "tester2", "creatorName": "가짜아빠", "createdAt": NOW},
            "-S2": {"title": "가짜 소풍", "date": _d(3), "creatorId": "tester2", "creatorName": "가짜아빠", "createdAt": NOW},
            "-S3": {"title": "지난 모임", "date": _d(-5), "creatorId": "tester2", "creatorName": "가짜아빠", "createdAt": NOW},
            "-S4": {"title": "<b>먼 일정</b>", "date": _d(40), "creatorId": "tester2", "creatorName": "가짜아빠", "createdAt": NOW},
        }
        ctx, page = new_page(browser, db)
        login(page, "tester1")
        page.wait_for_timeout(300)
        check("방 목록에 오늘 일정 표시", "오늘 가짜 할머니 생신" in page.inner_text("#room-item--Room0001"))
        enter_room(page); page.wait_for_timeout(300)
        check("대화방 위 배너: 오늘 생신(매년, 태어난 해와 무관) 외 1개", page.is_visible("#event-banner") and "오늘" in page.inner_text("#event-banner")
              and "가짜 할머니 생신" in page.inner_text("#event-banner") and "외 1개" in page.inner_text("#event-banner") and "🎂" in page.inner_text("#event-banner"))
        check("오늘 일정이면 축하 꽃가루(하루 한 번)", page.locator("#confetti-layer").count() == 1)
        page.evaluate("document.getElementById('confetti-layer') && document.getElementById('confetti-layer').remove(); backToRoomList()"); page.wait_for_timeout(200)
        enter_room(page); page.wait_for_timeout(300)
        check("같은 날 다시 들어오면 꽃가루 없음", page.locator("#confetti-layer").count() == 0)
        page.click("#event-banner"); page.wait_for_timeout(300)
        rows = [r.strip() for r in page.locator("#schedule-list .sched-item .sched-title").all_inner_texts()]
        check("배너를 누르면 일정 목록(가까운 순, 지난 일정은 맨 뒤)", rows[:2] == ["가짜 할머니 생신 매년", "가짜 소풍"] and rows[-1] == "지난 모임", str(rows))
        ddays = page.locator("#schedule-list .sched-dday").all_inner_texts()
        check("D-day 표시(오늘·D-3·D-40·지난 일정)", ddays == ["오늘", "D-3", "D-40", "지난 일정"], str(ddays))
        check("일정 제목 글자 그대로", "<b>먼 일정</b>" in page.inner_text("#schedule-list"))
        page.fill("#sched-title", "가짜 결혼기념일"); page.fill("#sched-date", _d(1, 2000)); page.check("#sched-yearly")
        page.click("#schedule-modal .btn-primary"); page.wait_for_timeout(400)
        saved = [s for s in page.evaluate("__fakeDump()")["rooms"]["-Room0001"]["schedules"].values() if s["title"] == "가짜 결혼기념일"]
        check("매년 반복 일정 등록", len(saved) == 1 and saved[0].get("yearly") is True)
        check("배너에 가장 가까운 일정 유지(오늘 외 2개)", "외 2개" in page.inner_text("#event-banner"))
        r = page.evaluate("""() => [scheduleInfo({date:'2000-02-29', yearly:true}, new Date(2027,1,20)).days,
                                    scheduleInfo({date:'2026-12-31', yearly:true}, new Date(2027,0,2)).label,
                                    scheduleInfo({date:'nope'}), scheduleInfo({date:'2027-01-03'}, new Date(2027,0,2)).label]""")
        check("날짜 계산(윤일→평년 2/28, 해 넘김, 이상한 날짜, 내일)", r == [8, "D-363", None, "내일"], str(r))
        check("화면 오류 없음", not page.__errors, "; ".join(page.__errors))
        ctx.close()

        print("[21] 카톡식 입력창·방 메뉴·알림 끄기")
        db = seed()
        ctx, page = new_page(browser, db)
        login(page, "tester1")
        check("방 사진은 둥근 네모", page.evaluate("getComputedStyle(document.querySelector('#room-item--Room0001 .avatar')).borderRadius") not in ("50%", "9999px"))
        page.dispatch_event("#room-item--Room0001", "contextmenu"); page.wait_for_timeout(200)
        check("방을 길게 누르면(오른쪽 클릭) 방 메뉴", page.is_visible("#room-action-sheet") and page.locator("#room-action-sheet .sheet-btn").count() == 4)
        page.click("#room-action-sheet .sheet-btn[data-act=mute]"); page.wait_for_timeout(200)
        check("알림 끄기 → 방 목록에 종 아이콘·회색 숫자", page.locator("#room-item--Room0001 .fa-bell-slash").count() == 1 and page.locator("#room-item--Room0001 .badge.muted").count() == 1
              and page.evaluate("JSON.parse(localStorage.getItem('wm.muted'))") == ["-Room0001"])
        page.dispatch_event("#room-item--Room0001", "contextmenu"); page.click("#room-action-sheet .sheet-btn[data-act=pin]"); page.wait_for_timeout(300)
        check("맨 위에 고정 → 압정 표시", page.locator("#room-item--Room0001 .room-icons .fa-thumbtack").count() == 1)
        enter_room(page)
        page.evaluate("window.__sounds = 0; playNotificationSound = () => { window.__sounds++; }; 0")
        page.evaluate("database.ref('messages/-Room0001').push({senderId:'tester2', senderName:'가짜아빠', text:'조용히', timestamp: Date.now()})"); page.wait_for_timeout(300)
        check("알림 끈 방은 새 메시지 소리 없음", page.evaluate("window.__sounds") == 0)
        page.evaluate("toggleRoomMute('-Room0001')")
        page.evaluate("database.ref('messages/-Room0001').push({senderId:'tester2', senderName:'가짜아빠', text:'다시 알림', timestamp: Date.now()})"); page.wait_for_timeout(300)
        check("알림을 켜면 다시 소리", page.evaluate("window.__sounds") == 1)
        check("입력칸: ＋ 버튼, 스티커 버튼은 입력칸 안", page.is_visible("#plus-btn") and page.locator(".input-wrap #sticker-btn").count() == 1 and not page.is_visible("#plus-panel"))
        page.click("#plus-btn")
        items = [x.strip() for x in page.locator("#plus-panel .plus-item").all_inner_texts()]
        check("＋ 메뉴: 앨범·카메라·파일·위치·체크리스트·예약 메시지·투표·일정·공지·사진 모음", items == ["앨범", "카메라", "파일", "위치", "체크리스트", "예약 메시지", "투표", "일정", "공지", "사진 모음"], str(items))
        page.click("#sticker-btn")
        check("스티커를 열면 ＋ 메뉴는 닫힘", page.is_visible("#sticker-panel") and not page.is_visible("#plus-panel"))
        page.click("#plus-btn")
        check("＋를 열면 스티커 창은 닫힘", page.is_visible("#plus-panel") and not page.is_visible("#sticker-panel"))
        page.click("#plus-panel .plus-item:has-text('투표')")
        check("＋ → 투표 만들기 창", page.is_visible("#poll-modal") and not page.is_visible("#plus-panel"))
        page.evaluate("closePollCreator()")
        page.set_input_files("#chat-camera-input", [make_png(page, "cam.png", 30, 30)]); page.wait_for_timeout(800)
        check("카메라로 찍은 사진 보내기", any(m.get("type") == "image" for m in page.evaluate("__fakeDump()")["messages"]["-Room0001"].values()))
        page.evaluate("backToRoomList()"); page.wait_for_timeout(200)
        page.evaluate("window.confirm = () => true")
        page.dispatch_event("#room-item--Room0001", "contextmenu"); page.click("#room-action-sheet .sheet-btn[data-act=leave]"); page.wait_for_timeout(500)
        r = page.evaluate("__fakeDump()")["rooms"]["-Room0001"]
        check("방 목록에서 바로 나가기", "tester1" not in (r.get("members") or {}) and "tester1" not in (r.get("membersInfo") or {}))
        check("화면 오류 없음", not page.__errors, "; ".join(page.__errors))
        ctx.close()

        print("[22] 가족 탭·생일·프로필 배경")
        import datetime as _dt2
        _t = _dt2.date.today()
        _md = lambda days: (lambda x: f"{x.month:02d}-{x.day:02d}")(_t + _dt2.timedelta(days=days))
        db = seed()
        db["users"]["tester2"]["birthday"] = _md(0)
        db["users"]["tester3"]["birthday"] = _md(3)
        ctx, page = new_page(browser, db)
        login(page, "tester1")
        page.click("#tab-btn-friends"); page.wait_for_timeout(300)
        check("가족 탭 맨 위에 내 프로필", page.locator("#friends-list .me-row").count() == 1 and "가짜엄마" in page.inner_text("#friends-list .me-row"))
        check("상태 메시지 없으면 아이디 대신 빈칸", "@tester" not in page.inner_text("#friends-list"))
        bd = page.locator("#friends-list .bday-item")
        check("생일인 가족: 오늘·D-3 (가까운 순)", bd.count() == 2 and "가짜아빠" in bd.nth(0).inner_text() and "오늘" in bd.nth(0).inner_text()
              and "D-3" in bd.nth(1).inner_text() and "축하하기" in bd.nth(0).inner_text())
        check("사람 목록 수는 그대로(3명)", page.locator("#friends-list .person-item").count() == 3)
        bd.nth(0).locator(".person-body").click(); page.wait_for_timeout(300)
        check("프로필 카드에 생일", page.is_visible("#profile-view-bday") and "오늘 생일" in page.inner_text("#profile-view-bday"))
        page.evaluate("closeProfileView(); switchSidebarTab('chats')")
        enter_room(page); page.wait_for_timeout(300)
        check("대화방 배너에 방 사람 생일", "가짜아빠님 생일" in page.inner_text("#event-banner") and "오늘" in page.inner_text("#event-banner"))
        page.evaluate("backToRoomList(); switchSidebarTab('settings'); openProfileEditor()"); page.wait_for_timeout(300)
        page.select_option("#profile-bday-month", "02"); page.click("#profile-modal .btn-primary"); page.wait_for_timeout(200)
        check("생일 월만 고르면 저장 안 함", page.is_visible("#profile-modal") and "birthday" not in page.evaluate("__fakeDump()")["users"]["tester1"])
        page.select_option("#profile-bday-day", "30"); page.click("#profile-modal .btn-primary"); page.wait_for_timeout(200)
        check("없는 날짜(2월 30일)는 저장 안 함", page.is_visible("#profile-modal") and "birthday" not in page.evaluate("__fakeDump()")["users"]["tester1"])
        page.select_option("#profile-bday-day", "14")
        page.set_input_files("#profile-cover-input", [make_png(page, "cover.png", 1200, 700)]); page.wait_for_timeout(500)
        check("배경 사진 미리보기", page.evaluate("document.getElementById('profile-cover-preview').classList.contains('has-cover')"))
        page.click("#profile-modal .btn-primary"); page.wait_for_timeout(400)
        dump = page.evaluate("__fakeDump()")
        cover = (dump.get("profileCovers") or {}).get("tester1", "")
        dims = page.evaluate("""(src) => new Promise(r => { const i = new Image(); i.onload = () => r([i.naturalWidth, i.naturalHeight]); i.onerror = () => r(null); i.src = src; })""", cover)
        check("생일(02-14)·배경(세로 600x800 JPEG, 따로 저장) 저장", dump["users"]["tester1"].get("birthday") == "02-14" and cover.startswith("data:image/jpeg;base64,")
              and dims == [600, 800] and len(cover) < 250000 and "cover" not in dump["users"]["tester1"], str(dims))
        page.evaluate("openProfileView('tester1')"); page.wait_for_timeout(300)
        check("프로필 카드에 배경 사진·생일 2월 14일", page.evaluate("document.querySelector('#profile-view-modal .profile-card').classList.contains('has-cover')")
              and "2월 14일" in page.inner_text("#profile-view-bday"))
        page.evaluate("closeProfileView(); openProfileEditor()"); page.wait_for_timeout(300)
        page.click("#profile-cover-remove"); page.select_option("#profile-bday-month", ""); page.select_option("#profile-bday-day", "")
        page.click("#profile-modal .btn-primary"); page.wait_for_timeout(300)
        dump = page.evaluate("__fakeDump()")
        check("생일·배경 지우기", "birthday" not in dump["users"]["tester1"] and not (dump.get("profileCovers") or {}).get("tester1"))
        page.evaluate("database.ref('users/tester3/birthday').set('<img src=x onerror=window.__pwned=1>')"); page.wait_for_timeout(300)
        page.click("#tab-btn-friends"); page.wait_for_timeout(300)
        check("이상한 생일 값은 무시", page.locator("#friends-list .bday-item").count() == 1 and page.evaluate("window.__pwned") is None)
        check("화면 오류 없음", not page.__errors, "; ".join(page.__errors))
        ctx.close()

        db, acc = linked_seed()
        db["profileCovers"] = {"tester2": "data:image/jpeg;base64,AAAA"}
        ctx, page = new_page(browser, db, rules=True, accounts=acc)
        login(page, "tester1")
        page.evaluate("switchSidebarTab('settings'); openProfileEditor()"); page.wait_for_timeout(200)
        page.select_option("#profile-bday-month", "05"); page.select_option("#profile-bday-day", "05")
        page.set_input_files("#profile-cover-input", [make_png(page, "c.png", 500, 500)]); page.wait_for_timeout(400)
        page.click("#profile-modal .btn-primary"); page.wait_for_timeout(400)
        dump = page.evaluate("__fakeDump()")
        check("잠근 뒤: 내 생일·배경 저장 됨", dump["users"]["tester1"].get("birthday") == "05-05" and dump["profileCovers"].get("tester1", "").startswith("data:image/jpeg")
              and not page.evaluate("window.__fakeStats.denied"))
        check("잠근 뒤: 남의 배경 사진 읽기(카드)", page.evaluate("getCover('tester2', true)") == "data:image/jpeg;base64,AAAA")
        check("잠근 뒤: 남의 생일은 못 바꿈", attempt(page, "await database.ref('users/tester2/birthday').set('01-01')") == "PERMISSION_DENIED")
        check("잠근 뒤: 이상한 생일 값 거절", attempt(page, "await database.ref('users/tester1/birthday').set('13-40')") == "PERMISSION_DENIED")
        check("잠근 뒤: 남의 배경 사진은 못 바꿈", attempt(page, "await database.ref('profileCovers/tester2').set('data:image/jpeg;base64,AAAA')") == "PERMISSION_DENIED")
        check("잠근 뒤: JPEG 아닌 배경 거절", attempt(page, "await database.ref('profileCovers/tester1').set('javascript:alert(1)')") == "PERMISSION_DENIED")
        check("잠근 뒤: 너무 큰 배경 거절", attempt(page, "await database.ref('profileCovers/tester1').set('data:image/jpeg;base64,' + 'A'.repeat(260000))") == "PERMISSION_DENIED")
        page.evaluate("handleLogout()"); page.wait_for_timeout(300)
        check("로그아웃 상태: 배경 사진 못 읽음", attempt(page, "await database.ref('profileCovers/tester2').once('value')") == "PERMISSION_DENIED")
        ctx.close()

        print("[23] 메시지 수정·링크·전달")
        def two_rooms(db):
            db["rooms"]["-Room0002"] = {"title": "가짜 둘째방", "createdBy": "tester1", "creatorName": "가짜엄마", "createdAt": NOW - 9_000_000,
                                        "lastMessage": "", "lastTimestamp": NOW - 9_000_000, "members": {"tester1": True, "tester2": True},
                                        "membersInfo": {"tester1": "가짜엄마", "tester2": "가짜아빠"}, "membersJoinedAt": {"tester1": NOW - 9_000_000, "tester2": NOW - 9_000_000}}
            db["messages"]["-Room0002"] = {"-A0001": {"senderId": "system", "senderName": "시스템", "text": "방이 만들어졌어요", "timestamp": NOW - 9_000_000}}
            db["rooms"]["-Room0001"]["membersJoinedAt"]["tester1"] = NOW - 100_000_000
            db["messages"]["-Room0001"]["-A0090"] = {"senderId": "tester1", "senderName": "가짜엄마", "text": "어제 보낸 글", "timestamp": NOW - 90_000_000}
            return db
        db = two_rooms(seed())
        ctx, page = new_page(browser, db)
        login(page, "tester1"); enter_room(page)
        send(page, "저녁 7시에 봐요"); page.wait_for_timeout(300)
        mine = [k for k, m in page.evaluate("__fakeDump()")["messages"]["-Room0001"].items() if m.get("text") == "저녁 7시에 봐요"][0]
        page.dispatch_event(f"#msg-{mine} .bubble", "contextmenu")
        check("내 글 메뉴에 수정·전달", page.locator("#msg-action-sheet .sheet-btn[data-act=edit]").count() == 1 and page.locator("#msg-action-sheet .sheet-btn[data-act=forward]").count() == 1)
        page.click("#msg-action-sheet .sheet-btn[data-act=edit]")
        check("수정: 입력칸에 원래 글·'메시지 수정' 표시", page.input_value("#chat-input-text") == "저녁 7시에 봐요" and "메시지 수정" in page.inner_text("#reply-preview-bar"))
        page.fill("#chat-input-text", "저녁 8시에 봐요"); page.evaluate("sendTextMessage()"); page.wait_for_timeout(400)
        dump = page.evaluate("__fakeDump()")
        m = dump["messages"]["-Room0001"][mine]
        check("수정 저장(새 메시지 안 생김, 수정 시각)", m["text"] == "저녁 8시에 봐요" and m.get("editedAt") and len([x for x in dump["messages"]["-Room0001"].values() if "봐요" in str(x.get("text"))]) == 1)
        check("말풍선에 '수정됨'·방 목록 미리보기도 바뀜", "수정됨" in page.inner_text(f"#msg-{mine}") and dump["rooms"]["-Room0001"]["lastMessage"] == "저녁 8시에 봐요")
        check("수정 후 입력칸·표시 줄 정리", page.input_value("#chat-input-text") == "" and not page.is_visible("#reply-preview-bar"))
        page.dispatch_event("#msg--A0090 .bubble", "contextmenu")
        check("24시간 지난 글은 수정 없음", page.locator("#msg-action-sheet .sheet-btn[data-act=edit]").count() == 0)
        page.evaluate("closeMessageActions()")
        page.dispatch_event("#msg--A0002 .bubble", "contextmenu")
        check("남의 글은 수정 없음(전달은 있음)", page.locator("#msg-action-sheet .sheet-btn[data-act=edit]").count() == 0 and page.locator("#msg-action-sheet .sheet-btn[data-act=forward]").count() == 1)
        page.evaluate("closeMessageActions()")
        send(page, "여기 보세요 https://example.com/a?b=1&c=2. 그리고 javascript:alert(1) <b>굵게</b>"); page.wait_for_timeout(300)
        link = page.locator("#msg-box a.msg-link").last
        check("주소는 눌러서 열리는 링크(새 창)", link.get_attribute("href") == "https://example.com/a?b=1&c=2" and link.get_attribute("target") == "_blank"
              and "noopener" in (link.get_attribute("rel") or ""))
        check("javascript:·태그는 링크·코드가 안 됨", page.locator("#msg-box a.msg-link").count() == 1 and "<b>굵게</b>" in page.inner_text("#msg-box"))
        page.dispatch_event("#msg--A0002 .bubble", "contextmenu"); page.click("#msg-action-sheet .sheet-btn[data-act=forward]"); page.wait_for_timeout(200)
        check("전달: 내가 있는 다른 방 목록(+ 나와의 채팅)", page.is_visible("#forward-sheet") and page.locator("#forward-sheet .forward-list .sheet-btn").count() == 2
              and "가짜 둘째방" in page.inner_text("#forward-sheet"))
        page.click("#forward-sheet .forward-list .sheet-btn:has-text('가짜 둘째방')"); page.wait_for_timeout(400)
        dump = page.evaluate("__fakeDump()")
        fw = [x for x in dump["messages"]["-Room0002"].values() if x.get("forwarded")]
        check("전달됨: 내 이름으로 같은 글, 방 목록 갱신, 안내", len(fw) == 1 and fw[0]["text"] == "안녕" and fw[0]["senderId"] == "tester1"
              and dump["rooms"]["-Room0002"]["lastMessage"] == "안녕" and "전달했어요" in page.inner_text("#wm-toast"))
        page.set_input_files("#chat-image-input", [make_png(page, "f.png", 40, 40)]); page.wait_for_timeout(800)
        img = [k for k, x in page.evaluate("__fakeDump()")["messages"]["-Room0001"].items() if x.get("type") == "image"][0]
        page.dispatch_event(f"#msg-{img} img", "contextmenu"); page.click("#msg-action-sheet .sheet-btn[data-act=forward]")
        page.click("#forward-sheet .forward-list .sheet-btn:has-text('가짜 둘째방')"); page.wait_for_timeout(400)
        fw = [x for x in page.evaluate("__fakeDump()")["messages"]["-Room0002"].values() if x.get("type") == "image"]
        md2 = page.evaluate("__fakeDump()").get("media", {}).get("-Room0002", {})
        check("사진도 전달(받는 방에 원본 복사)", len(fw) == 1 and fw[0].get("thumb", "").startswith("data:image/") and fw[0].get("mediaId") in md2
              and md2[fw[0]["mediaId"]]["data"].startswith("data:image/"))
        check("화면 오류 없음", not page.__errors, "; ".join(page.__errors))
        ctx.close()

        db, acc = linked_seed(); db = two_rooms(db)
        ctx, page = new_page(browser, db, rules=True, accounts=acc)
        login(page, "tester1"); enter_room(page)
        send(page, "잠근 뒤 글"); page.wait_for_timeout(300)
        mine = [k for k, m in page.evaluate("__fakeDump()")["messages"]["-Room0001"].items() if m.get("text") == "잠근 뒤 글"][0]
        page.dispatch_event(f"#msg-{mine} .bubble", "contextmenu"); page.click("#msg-action-sheet .sheet-btn[data-act=edit]")
        page.fill("#chat-input-text", "잠근 뒤 고친 글"); page.evaluate("sendTextMessage()"); page.wait_for_timeout(400)
        check("잠근 뒤: 내 글 수정 됨", page.evaluate("__fakeDump()")["messages"]["-Room0001"][mine]["text"] == "잠근 뒤 고친 글" and not page.evaluate("window.__fakeStats.denied"))
        page.dispatch_event("#msg--A0002 .bubble", "contextmenu"); page.click("#msg-action-sheet .sheet-btn[data-act=forward]")
        page.click("#forward-sheet .forward-list .sheet-btn:has-text('가짜 둘째방')"); page.wait_for_timeout(400)
        check("잠근 뒤: 전달 됨", any(x.get("forwarded") for x in page.evaluate("__fakeDump()")["messages"]["-Room0002"].values()) and not page.evaluate("window.__fakeStats.denied"))
        check("잠근 뒤: 남의 글은 못 고침", attempt(page, "await database.ref('messages/-Room0001/-A0002').update({text: '바꿈'})") == "PERMISSION_DENIED")
        ctx.close()

        print("[24] 대화 목록 분류·사진 묶음")
        db = seed()
        db["rooms"]["-Room0002"] = {"title": "가짜엄마-가짜아빠", "isDirect": True, "createdBy": "tester1", "createdAt": NOW - 9_000_000,
                                    "lastMessage": "1:1 글", "lastTimestamp": NOW - 9_000_000, "members": {"tester1": True, "tester2": True},
                                    "membersInfo": {"tester1": "가짜엄마", "tester2": "가짜아빠"}, "membersJoinedAt": {"tester1": NOW - 9_000_000, "tester2": NOW - 9_000_000},
                                    "readStatus": {"tester1": NOW}}
        db["messages"]["-Room0002"] = {"-A0001": {"senderId": "tester2", "senderName": "가짜아빠", "text": "1:1 글", "timestamp": NOW - 9_000_000}}
        ctx, page = new_page(browser, db)
        login(page, "tester1")
        rooms = lambda: page.locator("#chat-list .chat-room-item").count()
        check("분류 단추: 전체·안 읽음·1:1·단체방, 처음엔 전체(2개)", page.locator("#room-filter .chip").count() == 4 and rooms() == 2)
        page.click("#room-filter .chip[data-filter=unread]"); page.wait_for_timeout(200)
        check("안 읽음: 안 읽은 방만(숫자 표시)", rooms() == 1 and page.locator("#room-item--Room0001").count() == 1 and page.inner_text("#room-filter .chip[data-filter=unread]") == "안 읽음 1")
        page.click("#room-filter .chip[data-filter=direct]"); page.wait_for_timeout(200)
        check("1:1: 1:1 방만", rooms() == 1 and page.locator("#room-item--Room0002").count() == 1)
        page.click("#room-filter .chip[data-filter=group]"); page.wait_for_timeout(200)
        check("단체방: 단체방만", rooms() == 1 and page.locator("#room-item--Room0001").count() == 1)
        page.click("#room-filter .chip[data-filter=all]"); page.wait_for_timeout(200)
        enter_room(page)
        page.set_input_files("#chat-image-input", [make_png(page, f"al{i}.png", 30 + i, 30) for i in range(4)]); page.wait_for_timeout(1800)
        msgs = page.evaluate("__fakeDump()")["messages"]["-Room0001"]
        imgs = [k for k, m in msgs.items() if m.get("type") == "image"]
        albums = {m.get("album") for m in msgs.values() if m.get("type") == "image"}
        check("여러 장은 같은 묶음 번호로 저장(메시지는 사진마다)", len(imgs) == 4 and len(albums) == 1 and None not in albums)
        check("한 말풍선에 바둑판(4칸)", page.locator("#msg-box .msg-album").count() == 1 and page.locator("#msg-box .msg-album .album-tile").count() == 4
              and page.locator("#msg-box img.msg-image").count() == 0)
        page.locator("#msg-box .album-tile").nth(2).click(); page.wait_for_timeout(200)
        check("묶음 사진을 누르면 그 사진부터 크게(3/4)", page.inner_text("#viewer-counter") == "3 / 4")
        page.evaluate("closeImageViewer()")
        page.evaluate("window.confirm = () => true")
        page.dispatch_event("#msg-box .album-tile >> nth=1", "contextmenu"); page.click("#msg-action-sheet .sheet-btn[data-act=delete]"); page.wait_for_timeout(400)
        check("묶음 안 한 장만 지우기 → 3칸", page.locator("#msg-box .msg-album .album-tile").count() == 3)
        page.set_input_files("#chat-image-input", [make_png(page, "one.png", 30, 30)]); page.wait_for_timeout(800)
        check("한 장만 보내면 묶음 없이 보통 사진", page.locator("#msg-box img.msg-image").count() == 1 and not any(
            m.get("album") for m in page.evaluate("__fakeDump()")["messages"]["-Room0001"].values() if m.get("type") == "image" and m.get("timestamp", 0) == max(x.get("timestamp", 0) for x in page.evaluate("__fakeDump()")["messages"]["-Room0001"].values())))
        page.evaluate("openGallery()"); page.wait_for_timeout(200)
        check("사진 모아보기에는 묶음 사진도 모두(4장)", page.locator("#gallery-grid .gallery-thumb").count() == 4)
        check("화면 오류 없음", not page.__errors, "; ".join(page.__errors))
        ctx.close()

        print("[25] 파일 보내기·메모·나와의 채팅")
        db = seed()
        ctx, page = new_page(browser, db)
        login(page, "tester1"); enter_room(page)
        page.click("#plus-btn")
        check("＋ 메뉴에 파일", page.is_visible("#plus-panel .plus-item:has-text('파일')"))
        page.click("#plus-btn")
        html_payload = b"<script>window.__pwned='file'</script>"
        page.set_input_files("#chat-file-input", [
            {"name": "가족 여행 일정.pdf", "mimeType": "application/pdf", "buffer": b"%PDF-1.4 fake pdf"},
            {"name": "<img src=x onerror=window.__pwned=1>.html", "mimeType": "text/html", "buffer": html_payload},
            {"name": "big.zip", "mimeType": "application/zip", "buffer": b"0" * (2 * 1024 * 1024 + 10)}])
        page.wait_for_timeout(800)
        files = [m for m in page.evaluate("__fakeDump()")["messages"]["-Room0001"].values() if m.get("type") == "file"]
        check("파일 2개 보냄(2MB 넘는 것은 빼고 안내)", len(files) == 2 and "2MB" in page.evaluate("window.__alerts")[-1]
              and page.evaluate("__fakeDump()")["rooms"]["-Room0001"]["lastMessage"] == "📎 파일 2개를 보냈습니다.")
        check("파일 말풍선: 이름·크기·내려받기 단추(이름은 글자 그대로)", page.locator("#msg-box .msg-file").count() == 2
              and "가족 여행 일정.pdf" in page.inner_text("#msg-box") and "img src=x onerror" in page.inner_text("#msg-box")
              and page.locator("#msg-box .msg-file .file-dl").count() == 2 and page.evaluate("window.__pwned") is None)
        with page.expect_download() as dl:
            page.locator("#msg-box .msg-file .file-dl").nth(1).click()
        d = dl.value
        body = open(d.path(), "rb").read()
        check("내려받기: 원래 내용 그대로, 실행되지 않음", body == html_payload and page.evaluate("window.__pwned") is None and "/" not in d.suggested_filename)
        fid = [k for k, m in page.evaluate("__fakeDump()")["messages"]["-Room0001"].items() if m.get("fileName") == "가족 여행 일정.pdf"][0]
        page.dispatch_event(f"#msg-{fid} .bubble", "contextmenu")
        check("파일도 전달 가능(나와의 채팅이 맨 위)", page.locator("#msg-action-sheet .sheet-btn[data-act=forward]").count() == 1)
        page.click("#msg-action-sheet .sheet-btn[data-act=forward]"); page.wait_for_timeout(200)
        first = page.locator("#forward-sheet .forward-list .sheet-btn").first.inner_text()
        check("전달 목록 맨 위에 '나와의 채팅'(아직 없어도)", "나와의 채팅" in first)
        page.locator("#forward-sheet .forward-list .sheet-btn").first.click(); page.wait_for_timeout(600)
        dump = page.evaluate("__fakeDump()")
        selfs = [k for k, r in dump["rooms"].items() if r.get("isSelf")]
        check("나와의 채팅을 만들고 파일 전달(나 혼자, 미리보기엔 내용 없음)", len(selfs) == 1 and list(dump["rooms"][selfs[0]]["members"]) == ["tester1"]
              and any(m.get("fileName") == "가족 여행 일정.pdf" for m in dump["messages"][selfs[0]].values())
              and dump["rooms"][selfs[0]]["lastMessage"] == "📝 나에게 보낸 메시지")
        sid = selfs[0]
        # 메모에 저장
        page.dispatch_event("#msg--A0002 .bubble", "contextmenu"); page.click("#msg-action-sheet .sheet-btn[data-act=memo]"); page.wait_for_timeout(300)
        memos = list((page.evaluate("__fakeDump()").get("memos") or {}).get("tester1", {}).values())
        check("메시지 → 메모에 저장(보낸 사람·방 이름 함께)", len(memos) == 1 and memos[0]["text"].startswith("안녕") and "가짜아빠" in memos[0]["text"]
              and "메모에 저장했어요" in page.inner_text("#wm-toast"))
        page.evaluate("backToRoomList()"); page.wait_for_timeout(200)
        page.click("#room-filter .chip[data-filter=direct]"); page.wait_for_timeout(200)
        check("대화 목록: '나와의 채팅'(나 표시, 1:1 분류에 포함)", page.locator(f"#room-item-{sid}").count() == 1 and "나와의 채팅" in page.inner_text(f"#room-item-{sid}")
              and page.locator(f"#room-item-{sid} .me-badge").count() == 1)
        page.click("#room-filter .chip[data-filter=all]")
        page.click("#tab-btn-friends"); page.wait_for_timeout(200)
        page.click("#friends-list .me-row .self-chat-btn"); page.wait_for_timeout(500)
        check("가족 탭 내 줄 → 같은 나와의 채팅으로(새로 안 만듦)", page.evaluate("currentRoomId") == sid and len([r for r in page.evaluate("__fakeDump()")["rooms"].values() if r.get("isSelf")]) == 1
              and page.inner_text("#chat-room-title") == "나와의 채팅" and "나만 보는" in page.inner_text("#chat-room-sub"))
        page.click("#chat-header-actions button[aria-label='메뉴']")
        check("나와의 채팅 메뉴엔 '대화상대 초대' 없음", page.locator("#chat-menu .menu-item:has-text('대화상대 초대')").count() == 0)
        page.evaluate("closeChatMenu()")
        send(page, "비밀 메모: 우유 사기"); page.wait_for_timeout(300)
        check("나와의 채팅 글은 방 미리보기에 내용 안 남김", page.evaluate("__fakeDump()")["rooms"][sid]["lastMessage"] == "📝 나에게 보낸 메시지")
        page.evaluate("openProfileView('tester1')")
        check("내 프로필 카드: '나와의 채팅' 단추", "나와의 채팅" in page.inner_text("#profile-view-chat") and page.is_visible("#profile-view-chat"))
        page.evaluate("closeProfileView(); backToRoomList()")
        # 메모 탭
        page.click("#tab-btn-memo"); page.wait_for_timeout(300)
        check("메모 탭(아래 탭 4개)", page.locator(".tab-btn").count() == 4 and page.inner_text("#side-title") == "메모" and page.locator("#memo-list .memo-item").count() == 1)
        page.click("#memo-new-btn"); page.fill("#memo-input", "장보기 목록\n두부, 대파, <b>계란</b>")
        page.click("#memo-modal .btn-primary"); page.wait_for_timeout(300)
        items = page.locator("#memo-list .memo-item")
        check("새 메모 저장 → 맨 위(첫 줄이 제목, 글자 그대로)", items.count() == 2 and "장보기 목록" in items.nth(0).locator(".memo-title").inner_text()
              and "<b>계란</b>" in items.nth(0).inner_text())
        page.click("#memo-new-btn"); page.click("#memo-modal .btn-primary"); page.wait_for_timeout(200)
        check("빈 새 메모는 저장 안 함", page.locator("#memo-list .memo-item").count() == 2)
        page.locator("#memo-list .memo-item").nth(1).click(); page.wait_for_timeout(100)
        page.click("#memo-pin-btn"); page.wait_for_timeout(200)
        page.fill("#memo-input", "고친 메모"); page.evaluate("closeMemoEditor()"); page.wait_for_timeout(300)
        check("고정·수정 → 고정 메모가 맨 위", "고친 메모" in page.locator("#memo-list .memo-item").nth(0).inner_text()
              and page.locator("#memo-list .memo-item").nth(0).locator(".fa-thumbtack").count() == 1)
        page.fill("#memo-search-input", "대파"); page.wait_for_timeout(100)
        check("메모 검색", page.locator("#memo-list .memo-item").count() == 1 and "장보기" in page.inner_text("#memo-list"))
        page.fill("#memo-search-input", "")
        page.evaluate("window.confirm = () => true")
        page.locator("#memo-list .memo-item").nth(0).click(); page.click("#memo-delete-btn"); page.wait_for_timeout(300)
        check("메모 지우기", page.locator("#memo-list .memo-item").count() == 1 and len(page.evaluate("__fakeDump()")["memos"]["tester1"]) == 1)
        check("화면 오류 없음", not page.__errors, "; ".join(page.__errors))
        ctx.close()

        db, acc = linked_seed()
        db["memos"] = {"tester2": {"-M1": {"text": "아빠 비밀 메모", "createdAt": NOW, "updatedAt": NOW, "pinned": False}}}
        db["rooms"]["-Self2"] = {"title": "나와의 채팅", "isSelf": True, "createdBy": "tester2", "createdAt": NOW, "lastMessage": "📝 나에게 보낸 메시지", "lastTimestamp": NOW,
                                 "members": {"tester2": True}, "membersInfo": {"tester2": "가짜아빠"}, "membersJoinedAt": {"tester2": NOW}}
        db["messages"]["-Self2"] = {"-A0001": {"senderId": "tester2", "senderName": "가짜아빠", "text": "아빠 혼자 보는 글", "timestamp": NOW}}
        ctx, page = new_page(browser, db, rules=True, accounts=acc)
        login(page, "tester1")
        page.click("#tab-btn-memo"); page.wait_for_timeout(300)
        page.click("#memo-new-btn"); page.fill("#memo-input", "잠근 뒤 메모"); page.click("#memo-modal .btn-primary"); page.wait_for_timeout(300)
        check("잠근 뒤: 내 메모 쓰기·읽기 됨", page.locator("#memo-list .memo-item").count() == 1 and not page.evaluate("window.__fakeStats.denied"))
        check("잠근 뒤: 남의 메모 못 읽음", attempt(page, "await database.ref('memos/tester2').once('value')") == "PERMISSION_DENIED")
        check("잠근 뒤: 남의 메모에 못 씀", attempt(page, "await database.ref('memos/tester2/-X').set({text:'x', createdAt: 1, updatedAt: 1})") == "PERMISSION_DENIED")
        check("잠근 뒤: 너무 긴 메모 거절", attempt(page, "await database.ref('memos/tester1/-X').set({text:'가'.repeat(5001), createdAt: 1, updatedAt: 1})") == "PERMISSION_DENIED")
        check("잠근 뒤: 남의 나와의 채팅 글 못 읽음", attempt(page, "await database.ref('messages/-Self2').once('value')") == "PERMISSION_DENIED")
        page.evaluate("openSelfChat()"); page.wait_for_timeout(600)
        send(page, "잠근 뒤 나에게"); page.wait_for_timeout(300)
        sid = [k for k, r in page.evaluate("__fakeDump()")["rooms"].items() if r.get("isSelf") and r.get("createdBy") == "tester1"]
        check("잠근 뒤: 나와의 채팅 만들고 글 쓰기 됨", len(sid) == 1 and any(m.get("text") == "잠근 뒤 나에게" for m in page.evaluate("__fakeDump()")["messages"][sid[0]].values()))
        page.evaluate("backToRoomList()")
        ctx.close()
        ctx, page = new_page(browser, db, rules=True, accounts=acc)
        login(page, "boss"); page.wait_for_timeout(400)
        check("잠근 뒤: 관리자도 남의 나와의 채팅은 목록에 없고 글도 못 읽음", page.locator("#room-item--Self2").count() == 0
              and attempt(page, "await database.ref('messages/-Self2').once('value')") == "PERMISSION_DENIED"
              and attempt(page, "await database.ref('memos/tester2').once('value')") == "PERMISSION_DENIED")
        check("잠근 뒤: 관리자는 다른 방 글은 그대로 읽음", attempt(page, "await database.ref('messages/-Room0001').once('value')") == "ok")
        ctx.close()

        print("[26] 이전 대화 더 보기·스티커 늘림")
        db = seed()
        db["rooms"]["-Room0009"] = {"title": "가짜 긴방", "createdBy": "tester2", "createdAt": NOW - 99_000_000, "lastMessage": "글 249", "lastTimestamp": NOW - 1000,
                                    "members": {"tester1": True, "tester2": True}, "membersInfo": {"tester1": "가짜엄마", "tester2": "가짜아빠"},
                                    "membersJoinedAt": {"tester1": NOW - 99_000_000, "tester2": NOW - 99_000_000}, "readStatus": {"tester1": NOW}}
        db["messages"]["-Room0009"] = {f"-B{i:04d}": {"senderId": "tester2" if i % 2 else "tester1", "senderName": "가짜아빠" if i % 2 else "가짜엄마",
                                                       "text": f"글 {i}", "timestamp": NOW - 9_000_000 + i * 30_000} for i in range(250)}
        ctx, page = new_page(browser, db)
        login(page, "tester1")
        page.click("#room-item--Room0009"); page.wait_for_timeout(600)
        rows = lambda: page.locator("#msg-box .msg-row").count()
        check("처음엔 최근 100개 + '이전 대화 더 보기'", rows() == 100 and page.is_visible("#load-older-btn") and "글 150" in page.inner_text("#msg-box")
              and "글 149" not in page.inner_text("#msg-box"))
        check("처음엔 맨 아래가 보임", page.evaluate("(() => { const b = document.getElementById('msg-box'); return b.scrollHeight - b.scrollTop - b.clientHeight < 5; })()"))
        page.click("#load-older-btn"); page.wait_for_timeout(500)
        check("누르면 100개 더(200개), 보던 자리 유지", rows() == 200 and "글 50" in page.inner_text("#msg-box")
              and page.evaluate("document.getElementById('msg-box').scrollTop") > 100)
        page.evaluate("document.getElementById('msg-box').scrollTop = 0"); page.wait_for_timeout(600)
        check("맨 위로 올리면 자동으로 더 불러옴 → 처음까지(250개, '대화의 처음')", rows() == 250 and not page.is_visible("#load-older-btn")
              and "대화의 처음" in page.inner_text("#msg-box") and "글 0" in page.inner_text("#msg-box"))
        page.evaluate("document.getElementById('msg-box').scrollTop = 300"); top = page.evaluate("document.getElementById('msg-box').scrollTop")
        page.evaluate("database.ref('messages/-Room0009').push({senderId:'tester2', senderName:'가짜아빠', text:'새 글', timestamp: Date.now()})"); page.wait_for_timeout(400)
        check("예전 글을 보는 중에 새 글이 와도 보던 자리 유지", abs(page.evaluate("document.getElementById('msg-box').scrollTop") - top) < 5 and "새 글" in page.inner_text("#msg-box"))
        send(page, "내가 보낸 글"); page.wait_for_timeout(300)
        page.evaluate("backToRoomList()"); page.click("#room-item--Room0009"); page.wait_for_timeout(500)
        check("방에 다시 들어오면 다시 최근 100개부터", rows() == 100)
        page.click("#sticker-btn")
        check("스티커 탭 6개(동물·생활 추가), 모두 147개", page.locator("#sticker-panel .sticker-tab").count() == 6
              and page.locator("#sticker-panel .sticker-pick").count() == 147)
        page.click("#sticker-panel .sticker-tab[data-tab='4']"); page.locator("#sticker-panel .sticker-grid[data-grid='4'] .sticker-pick").first.click(); page.wait_for_timeout(300)
        st = [m for m in page.evaluate("__fakeDump()")["messages"]["-Room0009"].values() if m.get("type") == "sticker"]
        check("동물 스티커 보내기", len(st) == 1 and st[0]["sticker"] == "1f415")
        check("화면 오류 없음", not page.__errors, "; ".join(page.__errors))
        ctx.close()

        print("[27] 가족 공용 체크리스트")
        db = seed()
        ctx, page = new_page(browser, db)
        login(page, "tester1"); enter_room(page)
        page.click("#plus-btn"); page.click("#plus-panel .plus-item:has-text('체크리스트')")
        check("＋ → 체크리스트 창(아직 없음)", page.is_visible("#checklist-modal") and "아직 체크리스트가 없어요" in page.inner_text("#checklist-body"))
        page.fill("#cl-new-title", "<b>설날</b> 장보기"); page.click("#checklist-body .cl-new .btn-primary"); page.wait_for_timeout(400)
        dump = page.evaluate("__fakeDump()")
        lists = dump["rooms"]["-Room0001"].get("checklists") or {}
        lid = list(lists)[0] if lists else ""
        check("만들기 → 방에 저장·대화에 카드·미리보기", len(lists) == 1 and lists[lid]["title"] == "<b>설날</b> 장보기"
              and any(m.get("type") == "checklist" and m.get("listId") == lid for m in dump["messages"]["-Room0001"].values())
              and dump["rooms"]["-Room0001"]["lastMessage"] == "📋 체크리스트: <b>설날</b> 장보기")
        check("만든 뒤 바로 항목 쓰기 화면", page.is_visible("#cl-new-item") and page.inner_text("#checklist-modal-title") == "<b>설날</b> 장보기")
        for x in ["두부 2모", "대파", "<img src=x onerror=window.__pwned=1>"]:
            page.fill("#cl-new-item", x); page.keyboard.press("Enter"); page.wait_for_timeout(250)
        check("항목 3개 추가(글자 그대로)", page.locator("#checklist-body .cl-item").count() == 3 and "<img src=x" in page.inner_text("#checklist-body")
              and page.evaluate("window.__pwned") is None)
        page.locator("#checklist-body .cl-item").first.locator(".cl-check").click(); page.wait_for_timeout(300)
        items = (page.evaluate("__fakeDump()")["rooms"]["-Room0001"]["checklists"][lid].get("items") or {}).values()
        check("체크하면 누가 했는지 저장·체크한 항목은 아래로", any(i["text"] == "두부 2모" and i["done"] and i["doneByName"] == "가짜엄마" for i in items)
              and "두부 2모" in page.locator("#checklist-body .cl-item").last.inner_text() and page.locator("#checklist-body .cl-item.done").count() == 1)
        page.evaluate("closeChecklist()")
        card = page.locator("#msg-box .checklist-card")
        check("대화 속 카드: 진행 1/3·항목 미리보기", card.count() == 1 and "1 / 3 완료" in card.inner_text() and "대파" in card.inner_text())
        page.evaluate(f"database.ref('rooms/-Room0001/checklists/{lid}/items').push({{text:'아빠가 넣은 귤', done:false, by:'tester2', byName:'가짜아빠', at: Date.now()}})"); page.wait_for_timeout(400)
        check("다른 사람이 넣은 항목도 카드에 바로", "1 / 4 완료" in card.inner_text())
        card.locator(".cl-open").click(); page.wait_for_timeout(200)
        check("카드 '열기' → 그 체크리스트", page.is_visible("#checklist-modal") and "아빠가 넣은 귤" in page.inner_text("#checklist-body"))
        page.evaluate("window.confirm = () => true")
        page.click("#checklist-body .cl-actions .btn:has-text('체크한 항목 지우기')"); page.wait_for_timeout(300)
        check("체크한 항목 지우기", page.locator("#checklist-body .cl-item").count() == 3 and "두부 2모" not in page.inner_text("#checklist-body"))
        page.locator("#checklist-body .cl-item").first.locator(".cl-del").click(); page.wait_for_timeout(300)
        check("항목 하나 지우기", page.locator("#checklist-body .cl-item").count() == 2)
        page.click("#checklist-back"); page.wait_for_timeout(100)
        check("뒤로 → 목록(진행 0/2)", page.locator("#checklist-body .cl-row").count() == 1 and "0/2" in page.inner_text("#checklist-body .cl-row"))
        page.locator("#checklist-body .cl-row").click(); page.click("#checklist-body .cl-actions .btn:has-text('체크리스트 삭제')"); page.wait_for_timeout(300)
        check("체크리스트 삭제 → 카드는 '지워진 체크리스트'", not (page.evaluate("__fakeDump()")["rooms"]["-Room0001"].get("checklists") or {})
              and "지워진 체크리스트" in page.inner_text("#msg-box .checklist-card"))
        check("화면 오류 없음", not page.__errors, "; ".join(page.__errors))
        ctx.close()

        db, acc = linked_seed()
        ctx, page = new_page(browser, db, rules=True, accounts=acc)
        login(page, "tester1"); enter_room(page)
        page.evaluate("openChecklist()"); page.fill("#cl-new-title", "잠근 뒤 목록"); page.click("#checklist-body .cl-new .btn-primary"); page.wait_for_timeout(400)
        page.fill("#cl-new-item", "우유"); page.keyboard.press("Enter"); page.wait_for_timeout(300)
        page.locator("#checklist-body .cl-item .cl-check").first.click(); page.wait_for_timeout(300)
        r = page.evaluate("__fakeDump()")["rooms"]["-Room0001"].get("checklists") or {}
        check("잠근 뒤: 체크리스트 만들기·항목·체크 됨", len(r) == 1 and any(i.get("done") for l in r.values() for i in (l.get("items") or {}).values())
              and not page.evaluate("window.__fakeStats.denied"))
        ctx.close()

        print("[28] @이름 부르기")
        db = seed()
        ctx, page = new_page(browser, db)
        login(page, "tester1"); enter_room(page)
        page.click("#chat-input-text"); page.keyboard.type("저녁 같이 먹어요 @")
        opts = page.locator("#mention-suggest .mention-option")
        check("@ 를 치면 방 사람 목록(나 빼고 + 모두)", page.is_visible("#mention-suggest") and opts.count() == 3
              and "가짜아빠" in page.inner_text("#mention-suggest") and "가짜엄마" not in page.inner_text("#mention-suggest") and "모두에게" in page.inner_text("#mention-suggest"))
        page.keyboard.type("가짜아")
        check("글자를 더 치면 좁혀짐", opts.count() == 1 and "가짜아빠" in opts.first.inner_text())
        opts.first.click()
        check("고르면 '@가짜아빠 ' 들어감", page.input_value("#chat-input-text") == "저녁 같이 먹어요 @가짜아빠 " and not page.is_visible("#mention-suggest"))
        page.keyboard.type("https://example.com/@가짜아빠 확인")
        page.keyboard.press("Enter"); page.wait_for_timeout(400)
        m = [x for x in page.evaluate("__fakeDump()")["messages"]["-Room0001"].values() if "저녁 같이" in str(x.get("text"))][0]
        check("보낸 글에 부른 사람 저장", m.get("mentions") == {"tester2": True} and not m.get("mentionAll"))
        row = page.locator("#msg-box .msg-row").last
        check("말풍선에서 @이름 강조, 주소 링크는 그대로", row.locator(".mention").count() >= 1 and row.locator("a.msg-link").count() == 1
              and row.locator("a.msg-link").get_attribute("href").startswith("https://example.com/"))
        page.evaluate("database.ref('messages/-Room0001').push({senderId:'tester2', senderName:'가짜아빠', text:'@가짜엄마 <b>전화</b> 줘요', mentions:{tester1:true}, timestamp: Date.now()})")
        page.wait_for_timeout(400)
        last = page.locator("#msg-box .msg-row").last
        check("나를 부른 글은 테두리 강조·글자 그대로", "mention-me" in (last.get_attribute("class") or "") and last.locator(".mention.me").count() == 1
              and "<b>전화</b>" in last.inner_text())
        page.evaluate("toggleRoomMute('-Room0001'); window.__sounds = 0; playNotificationSound = () => { window.__sounds++; }; 0")
        page.evaluate("database.ref('messages/-Room0001').push({senderId:'tester2', senderName:'가짜아빠', text:'그냥 글', timestamp: Date.now()})"); page.wait_for_timeout(300)
        page.evaluate("database.ref('messages/-Room0001').push({senderId:'tester2', senderName:'가짜아빠', text:'@모두 모여요', mentionAll: true, timestamp: Date.now()})"); page.wait_for_timeout(300)
        check("알림 끈 방이어도 나를 부르면(@모두 포함) 알림", page.evaluate("window.__sounds") == 1)
        page.evaluate("toggleRoomMute('-Room0001'); backToRoomList()"); page.wait_for_timeout(200)
        page.evaluate("database.ref('rooms/-Room0001/readStatus/tester1').set(Date.now() - 1); database.ref('messages/-Room0001').push({senderId:'tester3', senderName:'가짜동생', text:'@가짜엄마 숙제 봐 주세요', mentions:{tester1:true}, timestamp: Date.now() + 5}); database.ref('rooms/-Room0001').update({lastTimestamp: Date.now() + 5})")
        page.wait_for_timeout(600)
        check("대화 목록: 나를 부른 안 읽은 글이 있으면 @ 표시", page.locator("#room-item--Room0001 .mention-badge").count() == 1)
        check("화면 오류 없음", not page.__errors, "; ".join(page.__errors))
        ctx.close()

        print("[29] 대화방 배경")
        db = seed()
        db["rooms"]["-Room0002"] = {"title": "가짜 둘째방", "createdBy": "tester1", "createdAt": NOW - 9_000_000, "lastMessage": "", "lastTimestamp": NOW - 9_000_000,
                                    "members": {"tester1": True, "tester2": True}, "membersInfo": {"tester1": "가짜엄마", "tester2": "가짜아빠"},
                                    "membersJoinedAt": {"tester1": NOW - 9_000_000, "tester2": NOW - 9_000_000}}
        ctx, page = new_page(browser, db)
        login(page, "tester1"); enter_room(page)
        bgc = lambda: page.evaluate("getComputedStyle(document.getElementById('msg-box')).backgroundColor")
        default_bg = bgc()
        page.click("#chat-header-actions button[aria-label='메뉴']"); page.click("#chat-menu .menu-item:has-text('배경 바꾸기')")
        check("⋯ → 배경 바꾸기 창(색 8개 + 사진)", page.is_visible("#bg-modal") and page.locator("#bg-swatches .bg-swatch").count() == 9
              and page.locator("#bg-swatches .bg-swatch.active").first.get_attribute("data-key") == "default")
        page.click("#bg-swatches .bg-swatch[data-key=sky]"); page.wait_for_timeout(100)
        check("하늘색으로 바뀜(이 방만, 기기에 저장)", bgc() != default_bg and page.evaluate("JSON.parse(localStorage.getItem('wm.roomBg'))") == {"-Room0001": "sky"})
        page.evaluate("closeBackgroundPicker(); backToRoomList()"); page.click("#room-item--Room0002"); page.wait_for_timeout(400)
        check("다른 방은 그대로", bgc() == default_bg)
        page.evaluate("openBackgroundPicker()"); page.check("#bg-apply-all")
        page.set_input_files("#bg-photo-input", [make_png(page, "bg.png", 600, 900)]); page.wait_for_timeout(600)
        img = page.evaluate("getComputedStyle(document.getElementById('msg-box')).backgroundImage")
        check("사진 배경 + 모든 방에 적용", img.startswith('url("data:image/jpeg') and page.evaluate("JSON.parse(localStorage.getItem('wm.roomBg'))") == {"*": "photo"})
        page.evaluate("closeBackgroundPicker(); backToRoomList()"); enter_room(page)
        check("모든 방 적용이면 처음 방도 사진(방마다 정한 것은 지움)", page.evaluate("getComputedStyle(document.getElementById('msg-box')).backgroundImage").startswith('url("data:image/jpeg'))
        page.evaluate("openBackgroundPicker()"); page.click("#bg-swatches .bg-swatch[data-key=default]"); page.wait_for_timeout(100)
        check("기본으로 되돌리기", bgc() == default_bg and page.evaluate("getComputedStyle(document.getElementById('msg-box')).backgroundImage") == "none")
        page.evaluate("closeBackgroundPicker()")
        page.evaluate("document.documentElement.setAttribute('data-theme', 'dark')"); page.evaluate("openBackgroundPicker(); document.getElementById('bg-apply-all').checked = false")
        page.click("#bg-swatches .bg-swatch[data-key=peach]")
        check("어두운 화면에선 어두운 살구색", page.evaluate("getComputedStyle(document.getElementById('msg-box')).backgroundColor") == "rgb(31, 22, 17)")
        check("화면 오류 없음", not page.__errors, "; ".join(page.__errors))
        ctx.close()

        print("[30] 예약 메시지·알림 연결")
        db = seed()
        ctx, page = new_page(browser, db)
        login(page, "tester1"); enter_room(page)
        page.fill("#chat-input-text", "할머니 생신 축하드려요")
        page.click("#plus-btn"); page.click("#plus-panel .plus-item:has-text('예약 메시지')")
        check("＋ → 예약 메시지 창(입력하던 글이 들어감, 날짜·시각 미리 채움)", page.is_visible("#sched-msg-modal")
              and page.input_value("#sched-msg-text") == "할머니 생신 축하드려요" and page.input_value("#sched-msg-date") != "" and page.input_value("#sched-msg-time") != "")
        page.evaluate("""() => { const t = new Date(Date.now() - 3600e3); const p = n => String(n).padStart(2, '0');
            document.getElementById('sched-msg-date').value = `${t.getFullYear()}-${p(t.getMonth()+1)}-${p(t.getDate())}`;
            document.getElementById('sched-msg-time').value = `${p(t.getHours())}:${p(t.getMinutes())}`; }""")
        page.click("#sched-msg-modal .btn-primary"); page.wait_for_timeout(200)
        check("지난 시각은 안 됨", "1분 뒤 이후" in page.evaluate("window.__alerts")[-1] and not page.evaluate("__fakeDump()").get("scheduled"))
        page.evaluate("""() => { const t = new Date(Date.now() + 2 * 86400e3); const p = n => String(n).padStart(2, '0');
            document.getElementById('sched-msg-date').value = `${t.getFullYear()}-${p(t.getMonth()+1)}-${p(t.getDate())}`;
            document.getElementById('sched-msg-time').value = '09:00'; }""")
        page.click("#sched-msg-modal .btn-primary"); page.wait_for_timeout(400)
        sc = list(((page.evaluate("__fakeDump()").get("scheduled") or {}).get("tester1") or {}).values())
        check("예약 저장(방·글·보낼 시각), 입력칸 비움, 안내", len(sc) == 1 and sc[0]["roomId"] == "-Room0001" and sc[0]["text"] == "할머니 생신 축하드려요"
              and sc[0]["sendAt"] > page.evaluate("Date.now()") and page.input_value("#chat-input-text") == "" and "보낼게요" in page.inner_text("#wm-toast"))
        check("대화방 아래에 '예약 메시지 1개' 표시", page.is_visible("#scheduled-bar") and "예약 메시지 1개" in page.inner_text("#scheduled-bar"))
        page.click("#scheduled-bar")
        check("눌러서 예약 목록 보기", page.locator("#sched-msg-list .sched-msg-row").count() == 1 and "할머니 생신" in page.inner_text("#sched-msg-list"))
        page.evaluate("window.confirm = () => true"); page.click("#sched-msg-list .sched-msg-row button"); page.wait_for_timeout(300)
        check("예약 취소", not ((page.evaluate("__fakeDump()").get("scheduled") or {}).get("tester1")) and not page.is_visible("#scheduled-bar"))
        page.evaluate("closeScheduledComposer(); backToRoomList()")
        page.dispatch_event("#room-item--Room0001", "contextmenu"); page.click("#room-action-sheet .sheet-btn[data-act=mute]"); page.wait_for_timeout(300)
        check("알림 끄기가 방 정보에도 기록(다른 기기·서버 알림용)", page.evaluate("__fakeDump()")["rooms"]["-Room0001"].get("mutedBy") == {"tester1": True})
        page.evaluate("localStorage.removeItem('wm.muted')"); page.wait_for_timeout(100)
        check("다른 기기처럼 기기 기록이 없어도 '알림 끔'으로 보임", page.evaluate("isRoomMuted('-Room0001')"))
        page.dispatch_event("#room-item--Room0001", "contextmenu"); page.click("#room-action-sheet .sheet-btn[data-act=mute]"); page.wait_for_timeout(300)
        check("다시 켜면 방 정보에서도 지움", not page.evaluate("__fakeDump()")["rooms"]["-Room0001"].get("mutedBy") and not page.evaluate("isRoomMuted('-Room0001')"))
        check("푸시 토큰을 기기별로도 저장", "fake-token-for-test" in (page.evaluate("__fakeDump()")["users"]["tester1"].get("fcmTokens") or {}))
        check("화면 오류 없음", not page.__errors, "; ".join(page.__errors))
        ctx.close()

        ctx, page = new_page(browser, seed())
        login(page, "tester1", url=BASE + "?room=-Room0001"); page.wait_for_timeout(800)
        check("알림을 눌러 ?room= 으로 열면 그 방으로 바로", page.evaluate("currentRoomId") == "-Room0001" and "room=" not in page.url)
        ctx.close()

        db, acc = linked_seed()
        db["rooms"]["-Room0002"] = {"title": "남의 방", "createdBy": "tester2", "createdAt": NOW, "lastMessage": "", "lastTimestamp": NOW,
                                    "members": {"tester2": True, "tester3": True}, "membersInfo": {"tester2": "가짜아빠", "tester3": "가짜동생"}}
        ctx, page = new_page(browser, db, rules=True, accounts=acc)
        login(page, "tester1"); enter_room(page)
        page.evaluate("openScheduledComposer()"); page.fill("#sched-msg-text", "잠근 뒤 예약")
        page.click("#sched-msg-modal .btn-primary"); page.wait_for_timeout(400)
        check("잠근 뒤: 내 예약 메시지 저장 됨", len((page.evaluate("__fakeDump()").get("scheduled") or {}).get("tester1") or {}) == 1)
        check("잠근 뒤: 남의 예약함은 못 읽음", attempt(page, "await database.ref('scheduled/tester2').once('value')") == "PERMISSION_DENIED")
        check("잠근 뒤: 남 이름으로 예약 못 함", attempt(page, "await database.ref('scheduled/tester2/-X').set({roomId:'-Room0001', text:'x', sendAt: Date.now() + 99999, createdAt: Date.now()})") == "PERMISSION_DENIED")
        check("잠근 뒤: 내가 없는 방엔 예약 못 함", attempt(page, "await database.ref('scheduled/tester1/-X').set({roomId:'-Room0002', text:'x', sendAt: Date.now() + 99999, createdAt: Date.now()})") == "PERMISSION_DENIED")
        check("잠근 뒤: 지난 시각·빈 글은 거절", attempt(page, "await database.ref('scheduled/tester1/-X').set({roomId:'-Room0001', text:'x', sendAt: Date.now() - 1000, createdAt: Date.now()})") == "PERMISSION_DENIED"
              and attempt(page, "await database.ref('scheduled/tester1/-Y').set({roomId:'-Room0001', text:'', sendAt: Date.now() + 99999, createdAt: Date.now()})") == "PERMISSION_DENIED")
        check("잠근 뒤: 내 기기 토큰 저장 됨, 남의 것은 못 씀", "fake-token-for-test" in (page.evaluate("__fakeDump()")["users"]["tester1"].get("fcmTokens") or {})
              and attempt(page, "await database.ref('users/tester2/fcmTokens/abc').set(true)") == "PERMISSION_DENIED")
        check("잠근 뒤: 방 알림 끄기 기록 됨", attempt(page, "await database.ref('rooms/-Room0001/mutedBy/tester1').set(true)") == "ok")
        ctx.close()

        print("[32] 방 이름 표시·바꾸기")
        db = seed()
        mk = lambda title, members, direct: {"title": title, "isDirect": direct, "createdBy": "tester1", "createdAt": NOW - 9_000_000, "lastMessage": "글", "lastTimestamp": NOW - 9_000_000,
                                             "members": {m: True for m in members}, "membersInfo": {m: db["users"][m]["name"] if m in db["users"] else m for m in members},
                                             "membersJoinedAt": {m: NOW - 9_000_000 for m in members}}
        db["rooms"]["-D1"] = mk("가짜엄마, 가짜아빠", ["tester1", "tester2"], True)
        db["rooms"]["-D2"] = mk("가짜엄마, 가짜아빠", ["tester1", "tester2", "tester3"], True)
        db["rooms"]["-D3"] = mk("가짜아빠, 가짜동생", ["tester2", "tester3"], True)
        db["rooms"]["-D1"]["membersInfo"]["tester2"] = "예전이름"
        for r in ["-D1", "-D2", "-D3"]: db["messages"][r] = {"-A0001": {"senderId": "system", "senderName": "시스템", "text": "방", "timestamp": NOW - 9_000_000}}
        ctx, page = new_page(browser, db)
        login(page, "tester1"); page.wait_for_timeout(500)
        name = lambda rid: page.locator(f"#room-item-{rid} .room-name").inner_text().strip()
        check("1:1 방은 상대의 지금 이름(예전 이름 아님)", name("-D1").startswith("가짜아빠"))
        check("1:1 방에 사람을 더 초대했으면 이름들을 이어서", name("-D2").startswith("가짜아빠, 가짜동생") or name("-D2").startswith("가짜동생, 가짜아빠"))
        page.click("#room-item--Room0001"); page.wait_for_timeout(400)
        page.click("#chat-header-actions button[aria-label='메뉴']"); page.click("#chat-menu .menu-item:has-text('방 이름 바꾸기')")
        check("⋯ → 방 이름 바꾸기(지금 이름이 채워짐, 단체방은 '모두에게'도)", page.is_visible("#rename-modal") and page.input_value("#rename-input") == "가짜 가족방"
              and page.is_visible("#rename-all-btn") and not page.is_visible("#rename-reset-btn"))
        page.fill("#rename-input", "<b>우리집</b>"); page.click("#rename-modal .btn-primary"); page.wait_for_timeout(400)
        r = page.evaluate("__fakeDump()")["rooms"]["-Room0001"]
        check("나에게만: 내 이름표만 저장(방 제목 그대로), 위쪽 제목 바뀜(글자 그대로)", r.get("customTitles") == {"tester1": "<b>우리집</b>"} and r["title"] == "가짜 가족방"
              and page.inner_text("#chat-room-title") == "<b>우리집</b>")
        page.evaluate("backToRoomList()"); page.wait_for_timeout(300)
        check("대화 목록에도 내 이름표", name("-Room0001").startswith("<b>우리집</b>"))
        page.click("#room-item--Room0001"); page.wait_for_timeout(300)
        page.evaluate("openRenameRoom()")
        check("내 이름표가 있으면 '원래 이름으로'", page.is_visible("#rename-reset-btn"))
        page.click("#rename-reset-btn"); page.wait_for_timeout(300)
        check("원래 이름으로 되돌리기", page.inner_text("#chat-room-title") == "가짜 가족방" and not page.evaluate("__fakeDump()")["rooms"]["-Room0001"].get("customTitles"))
        page.evaluate("openRenameRoom()"); page.fill("#rename-input", "새 가족방"); page.click("#rename-all-btn"); page.wait_for_timeout(400)
        dump = page.evaluate("__fakeDump()")
        check("모두에게: 방 제목 바뀜 + 안내 메시지", dump["rooms"]["-Room0001"]["title"] == "새 가족방" and page.inner_text("#chat-room-title") == "새 가족방"
              and any("방 이름을 '새 가족방'" in str(m.get("text")) for m in dump["messages"]["-Room0001"].values()))
        page.evaluate("backToRoomList()"); page.click("#room-item--D1"); page.wait_for_timeout(400)
        page.evaluate("openRenameRoom()")
        check("1:1 방은 '나에게만'만", not page.is_visible("#rename-all-btn") and "내 화면에서만" in page.inner_text("#rename-hint"))
        page.evaluate("closeRenameRoom()")
        check("화면 오류 없음", not page.__errors, "; ".join(page.__errors))
        ctx.close()

        ctx, page = new_page(browser, db)
        login(page, "boss"); page.wait_for_timeout(500)
        check("관리자 보기: 남의 1:1 방은 두 사람 이름", page.locator("#room-item--D3 .room-name").inner_text().strip().startswith(("가짜아빠, 가짜동생", "가짜동생, 가짜아빠")))
        ctx.close()

        print("[33] 내 이름 바꾸기")
        db = seed()
        db["rooms"]["-D1"] = {"title": "가짜엄마, 가짜아빠", "isDirect": True, "createdBy": "tester1", "createdAt": NOW - 9_000_000, "lastMessage": "글", "lastTimestamp": NOW - 9_000_000,
                              "members": {"tester1": True, "tester2": True}, "membersInfo": {"tester1": "가짜엄마", "tester2": "가짜아빠"},
                              "membersJoinedAt": {"tester1": NOW - 9_000_000, "tester2": NOW - 9_000_000}}
        db["messages"]["-D1"] = {"-A0001": {"senderId": "tester2", "senderName": "가짜아빠", "text": "1:1 글", "timestamp": NOW - 9_000_000}}
        ctx, page = new_page(browser, db)
        login(page, "tester1"); enter_room(page)
        send(page, "이름 바꾸기 전 글"); page.wait_for_timeout(200)
        page.evaluate("switchSidebarTab('settings'); openProfileEditor()"); page.wait_for_timeout(200)
        check("프로필 편집에 이름 칸(지금 이름)", page.input_value("#profile-name-input") == "가짜엄마")
        page.fill("#profile-name-input", "   "); page.click("#profile-modal .btn-primary"); page.wait_for_timeout(200)
        check("빈 이름은 저장 안 함", page.is_visible("#profile-modal") and page.evaluate("__fakeDump()")["users"]["tester1"]["name"] == "가짜엄마")
        page.fill("#profile-name-input", "  <b>엄마</b>  "); page.click("#profile-modal .btn-primary"); page.wait_for_timeout(500)
        dump = page.evaluate("__fakeDump()")
        check("이름 저장(앞뒤 빈칸 정리)·내 방들의 이름표도", dump["users"]["tester1"]["name"] == "<b>엄마</b>"
              and dump["rooms"]["-Room0001"]["membersInfo"]["tester1"] == "<b>엄마</b>" and dump["rooms"]["-D1"]["membersInfo"]["tester1"] == "<b>엄마</b>"
              and "이름을" in page.inner_text("#wm-toast"))
        check("설정 내 카드에 새 이름", "<b>엄마</b>" in page.inner_text("#settings-me-card"))
        ctx.close()
        ctx, page = new_page(browser, dump)
        login(page, "tester2"); page.wait_for_timeout(500)
        check("다른 가족 화면: 1:1 방 이름이 새 이름", page.locator("#room-item--D1 .room-name").inner_text().strip().startswith("<b>엄마</b>"))
        enter_room(page); page.wait_for_timeout(300)
        names = page.locator("#msg-box .msg-name").all_inner_texts()
        check("다른 가족 화면: 예전 메시지도 새 이름으로", "<b>엄마</b>" in names and "가짜엄마" not in names, str(names))
        page.evaluate("database.ref('users/tester3/name').set('막내')"); page.wait_for_timeout(400)
        check("화면 오류 없음", not page.__errors, "; ".join(page.__errors))
        ctx.close()

        db, acc = linked_seed()
        ctx, page = new_page(browser, db, rules=True, accounts=acc)
        login(page, "tester1")
        page.evaluate("switchSidebarTab('settings'); openProfileEditor()"); page.fill("#profile-name-input", "잠근뒤엄마"); page.click("#profile-modal .btn-primary"); page.wait_for_timeout(500)
        dump = page.evaluate("__fakeDump()")
        check("잠근 뒤: 내 이름 바꾸기·방 이름표 됨", dump["users"]["tester1"]["name"] == "잠근뒤엄마" and dump["rooms"]["-Room0001"]["membersInfo"]["tester1"] == "잠근뒤엄마"
              and not page.evaluate("window.__fakeStats.denied"))
        check("잠근 뒤: 남의 이름은 못 바꿈", attempt(page, "await database.ref('users/tester2/name').set('x')") == "PERMISSION_DENIED")
        check("잠근 뒤: 너무 긴 이름·빈 이름 거절", attempt(page, "await database.ref('users/tester1/name').set('가'.repeat(21))") == "PERMISSION_DENIED"
              and attempt(page, "await database.ref('users/tester1/name').set('')") == "PERMISSION_DENIED")
        ctx.close()
        ctx, page = new_page(browser, db, rules=True, accounts=acc)
        login(page, "boss"); page.wait_for_timeout(300)
        page.evaluate("window.prompt = () => '할머니'; adminRenameUser('tester3', '가짜동생')"); page.wait_for_timeout(600)
        dump = page.evaluate("__fakeDump()")
        check("잠근 뒤: 관리자가 가족 이름 바꾸기(방 이름표도)", dump["users"]["tester3"]["name"] == "할머니" and dump["rooms"]["-Room0001"]["membersInfo"]["tester3"] == "할머니")
        ctx.close()

        print("[34] 세 명 방에서 1:1 대화 · 1:1 방에서 초대")
        def direct_seed(db):
            mk = lambda members: {"title": "x", "isDirect": True, "createdBy": "tester1", "createdAt": NOW - 9_000_000, "lastMessage": "글", "lastTimestamp": NOW - 9_000_000,
                                  "members": {m: True for m in members}, "membersInfo": {m: db["users"][m]["name"] for m in members},
                                  "membersJoinedAt": {m: NOW - 9_000_000 for m in members}}
            db["rooms"]["-D2"] = mk(["tester1", "tester2", "tester3"])
            db["rooms"]["-D3"] = mk(["tester1", "tester3"])
            for r in ["-D2", "-D3"]: db["messages"][r] = {"-A0001": {"senderId": "system", "senderName": "시스템", "text": "방", "timestamp": NOW - 9_000_000}}
            return db
        for mode in ("open", "rules"):
            label = "기본" if mode == "open" else "잠근 뒤"
            if mode == "open":
                db = direct_seed(seed()); acc = None
            else:
                db, acc = linked_seed(); db = direct_seed(db)
            ctx, page = new_page(browser, db, rules=(mode == "rules"), accounts=acc)
            login(page, "tester1"); page.wait_for_timeout(400)
            page.evaluate("startDirectChat('tester2', '가짜아빠')"); page.wait_for_timeout(600)
            rid = page.evaluate("currentRoomId")
            room = page.evaluate("__fakeDump()")["rooms"].get(rid) or {}
            check(f"[{label}] 세 명이 된 예전 1:1 방이 있어도 1:1을 누르면 두 사람만의 새 방", rid not in ("-D2", "-Room0001") and room.get("isDirect")
                  and sorted(room.get("members", {})) == ["tester1", "tester2"] and page.inner_text("#chat-room-title") == "가짜아빠")
            page.evaluate("backToRoomList()"); page.evaluate("startDirectChat('tester2', '가짜아빠')"); page.wait_for_timeout(500)
            check(f"[{label}] 다시 누르면 그 1:1 방으로(새로 안 만듦)", page.evaluate("currentRoomId") == rid
                  and len([r for r in page.evaluate("__fakeDump()")["rooms"].values() if r.get("isDirect") and sorted(r.get("members", {})) == ["tester1", "tester2"]]) == 1)
            page.evaluate("backToRoomList()"); page.click("#room-item--D3"); page.wait_for_timeout(500)
            page.evaluate("toggleInviteMemberModal()"); page.wait_for_timeout(400)
            page.locator(".invite-friend-checkbox[value='tester2']").check()
            page.evaluate("inviteSelectedFriends()"); page.wait_for_timeout(700)
            dump = page.evaluate("__fakeDump()")
            nid = page.evaluate("currentRoomId")
            nroom = dump["rooms"].get(nid) or {}
            check(f"[{label}] 1:1 방에서 초대하면 새 단체방(세 명)으로, 1:1 방은 그대로", nid != "-D3" and not nroom.get("isDirect")
                  and sorted(nroom.get("members", {})) == ["tester1", "tester2", "tester3"] and sorted(dump["rooms"]["-D3"]["members"]) == ["tester1", "tester3"]
                  and any("새 대화방" in str(m.get("text")) for m in (dump["messages"].get(nid) or {}).values()))
            check(f"[{label}] 화면 오류 없음", not page.__errors, "; ".join(page.__errors))
            ctx.close()

        print("[35] 사진·파일 원본 따로 두기·안 읽은 수는 새 글만")
        for mode in ("open", "rules"):
            label = "기본" if mode == "open" else "잠근 뒤"
            if mode == "open":
                db = seed(); acc = None
            else:
                db, acc = linked_seed()
            db["rooms"]["-Room0002"] = {"title": "남의 방", "createdBy": "tester2", "createdAt": NOW, "lastMessage": "", "lastTimestamp": NOW,
                                        "members": {"tester2": True, "tester3": True}, "membersInfo": {"tester2": "가짜아빠", "tester3": "가짜동생"}}
            db["media"] = {"-Room0002": {"-M1": {"by": "tester2", "kind": "image", "data": "data:image/jpeg;base64,AAAA", "at": NOW}}}
            ctx, page = new_page(browser, db, rules=(mode == "rules"), accounts=acc)
            login(page, "tester1"); enter_room(page)
            page.set_input_files("#chat-image-input", [make_png(page, "v.png", 2000, 1200, noise=True)]); page.wait_for_timeout(1500)
            dump = page.evaluate("__fakeDump()")
            mid, m = [(k, x) for k, x in dump["messages"]["-Room0001"].items() if x.get("type") == "image"][0]
            full = dump["media"]["-Room0001"][m["mediaId"]]["data"]
            check(f"[{label}] 원본은 media에, 메시지는 미리보기만(원본보다 훨씬 작음)", len(m["thumb"]) * 4 < len(full) and dump["media"]["-Room0001"][m["mediaId"]]["by"] == "tester1")
            page.evaluate("Object.keys(mediaCache).forEach(k => delete mediaCache[k])")
            page.locator(f"#msg-{mid} img.msg-image").click(); page.wait_for_timeout(600)
            check(f"[{label}] 크게 보면 원본을 불러와 바꿔 끼움·저장도 원본", page.get_attribute("#image-viewer-img", "src") == full and page.get_attribute("#viewer-save", "href") == full)
            page.evaluate("closeImageViewer()")
            page.evaluate("window.confirm = () => true")
            page.dispatch_event(f"#msg-{mid} img.msg-image", "contextmenu"); page.click("#msg-action-sheet .sheet-btn[data-act=delete]"); page.wait_for_timeout(500)
            dump = page.evaluate("__fakeDump()")
            check(f"[{label}] 사진을 지우면 원본도 지움", m["mediaId"] not in (dump.get("media", {}).get("-Room0001") or {}) and "thumb" not in dump["messages"]["-Room0001"][mid])
            if mode == "rules":
                check("잠근 뒤: 내가 없는 방의 원본은 못 읽음", attempt(page, "await database.ref('media/-Room0002/-M1').once('value')") == "PERMISSION_DENIED")
                check("잠근 뒤: 남 이름으로 원본 못 씀", attempt(page, "await database.ref('media/-Room0001/-X').set({by:'tester2', kind:'image', data:'data:image/jpeg;base64,AA', at: 1})") == "PERMISSION_DENIED")
                check("잠근 뒤: 이상한 원본(종류·주소) 거절", attempt(page, "await database.ref('media/-Room0001/-Y').set({by:'tester1', kind:'html', data:'javascript:1', at: 1})") == "PERMISSION_DENIED")
                page.evaluate("database.ref('media/-Room0001/-Z').set({by:'tester1', kind:'image', data:'data:image/jpeg;base64,AA', at: 1})"); page.wait_for_timeout(200)
                check("잠근 뒤: 이미 있는 원본은 덮어쓰지 못함", attempt(page, "await database.ref('media/-Room0001/-Z').set({by:'tester1', kind:'image', data:'data:image/jpeg;base64,BB', at: 2})") == "PERMISSION_DENIED")
            # 안 읽은 수: 읽은 뒤의 글만 받기 (남 이름으로 글을 쓸 수 없는 잠근 모드에서는 건너뜀)
            if mode == "rules":
                check(f"[{label}] 화면 오류 없음", not page.__errors, "; ".join(page.__errors))
                ctx.close()
                continue
            page.evaluate("backToRoomList()"); page.wait_for_timeout(200)
            page.evaluate("database.ref('rooms/-Room0001/readStatus/tester1').set(Date.now() - 50)")
            page.evaluate("database.ref('messages/-Room0001').push({senderId:'tester2', senderName:'가짜아빠', text:'새 글 1', timestamp: Date.now()}); database.ref('messages/-Room0001').push({senderId:'tester2', senderName:'가짜아빠', text:'새 글 2', timestamp: Date.now() + 1}); database.ref('rooms/-Room0001').update({lastTimestamp: Date.now() + 1})")
            page.wait_for_timeout(700)
            q = page.evaluate("window.__fakeStats.lastQuery")
            badge = page.locator("#room-item--Room0001 .badge")
            check(f"[{label}] 안 읽은 수는 읽은 뒤의 글만 받아서 셈(2)", badge.count() == 1 and badge.inner_text().strip() == "2"
                  and q and q["opts"] and q["opts"].get("orderBy") == "timestamp" and q["opts"].get("startAt"), str(q) + " | " + page.inner_text("#chat-list")[:150].replace(chr(10), " "))
            check(f"[{label}] 화면 오류 없음", not page.__errors, "; ".join(page.__errors))
            ctx.close()

        print("[36] 여러 줄 입력")
        db = seed()
        ctx, page = new_page(browser, db)
        login(page, "tester1"); enter_room(page)
        check("입력칸이 여러 줄 칸(textarea)", page.evaluate("document.getElementById('chat-input-text').tagName") == "TEXTAREA")
        h1 = page.evaluate("document.getElementById('chat-input-text').offsetHeight")
        page.click("#chat-input-text"); page.keyboard.type("첫째 줄"); page.keyboard.press("Shift+Enter"); page.keyboard.type("둘째 줄"); page.keyboard.press("Shift+Enter"); page.keyboard.type("셋째 줄")
        h3 = page.evaluate("document.getElementById('chat-input-text').offsetHeight")
        check("컴퓨터: Shift+Enter는 줄바꿈, 칸이 늘어남", page.input_value("#chat-input-text") == "첫째 줄\n둘째 줄\n셋째 줄" and h3 > h1, f"{h1}->{h3}")
        page.keyboard.press("Enter"); page.wait_for_timeout(400)
        msgs = [m.get("text") for m in page.evaluate("__fakeDump()")["messages"]["-Room0001"].values()]
        check("Enter로 보내면 줄바꿈 그대로 저장·표시, 칸은 다시 한 줄", "첫째 줄\n둘째 줄\n셋째 줄" in msgs
              and page.locator("#msg-box .bubble-text").last.inner_text() == "첫째 줄\n둘째 줄\n셋째 줄"
              and page.evaluate("document.getElementById('chat-input-text').offsetHeight") <= h1 + 2 and page.input_value("#chat-input-text") == "")
        page.evaluate("document.getElementById('chat-input-text').value = Array.from({length: 12}, (_, i) => '줄 ' + i).join('\\n'); autoGrowInput()")
        hmax = page.evaluate("document.getElementById('chat-input-text').offsetHeight")
        check("아주 긴 글은 5줄 높이까지만 늘고 스크롤", hmax < h1 * 4.5 and page.evaluate("getComputedStyle(document.getElementById('chat-input-text')).overflowY") == "auto", str(hmax))
        page.evaluate("document.getElementById('chat-input-text').value = ''; autoGrowInput()")
        check("화면 오류 없음", not page.__errors, "; ".join(page.__errors))
        ctx.close()

        print("[37] 답장 인용 누르면 원래 메시지로")
        db = seed()
        db["rooms"]["-Room0009"] = {"title": "가짜 긴방", "createdBy": "tester2", "createdAt": NOW - 99_000_000, "lastMessage": "답", "lastTimestamp": NOW - 1000,
                                    "members": {"tester1": True, "tester2": True}, "membersInfo": {"tester1": "가짜엄마", "tester2": "가짜아빠"},
                                    "membersJoinedAt": {"tester1": NOW - 99_000_000, "tester2": NOW - 99_000_000}, "readStatus": {"tester1": NOW}}
        msgs9 = {f"-B{i:04d}": {"senderId": "tester2" if i % 2 else "tester1", "senderName": "가짜아빠" if i % 2 else "가짜엄마",
                                "text": f"글 {i}", "timestamp": NOW - 9_000_000 + i * 30_000} for i in range(250)}
        msgs9["-B0248"]["replyTo"] = {"id": "-B0200", "senderName": "가짜엄마", "text": "글 200"}
        msgs9["-B0249"]["replyTo"] = {"id": "-B0010", "senderName": "가짜엄마", "text": "글 10"}
        msgs9["-B0247"]["replyTo"] = {"id": "-Bnone", "senderName": "가짜엄마", "text": "지운 글"}
        db["messages"]["-Room0009"] = msgs9
        ctx, page = new_page(browser, db)
        login(page, "tester1")
        page.click("#room-item--Room0009"); page.wait_for_timeout(600)
        flash = lambda mid: page.evaluate(f"(() => {{ const r = findMessageRow('{mid}'); return !!r && r.classList.contains('msg-flash'); }})()")
        page.locator(".msg-row[data-msg-id='-B0248'] .reply-quote").click(); page.wait_for_timeout(900)
        check("불러온 메시지면 바로 그 자리로 이동·반짝", flash("-B0200")
              and page.evaluate("(() => { const b = document.getElementById('msg-box').getBoundingClientRect(); const r = findMessageRow('-B0200').getBoundingClientRect(); return r.top >= b.top - 2 && r.bottom <= b.bottom + 2; })()"))
        page.wait_for_timeout(1900)
        page.locator(".msg-row[data-msg-id='-B0249'] .reply-quote").click(); page.wait_for_timeout(1500)
        check("예전 메시지면 이전 대화를 더 불러와서 찾음", flash("-B0010") and page.locator("#msg-box .msg-row").count() >= 240)
        page.locator(".msg-row[data-msg-id='-B0247'] .reply-quote").click(); page.wait_for_timeout(1500)
        check("없는 메시지면 안내", "찾을 수 없어요" in page.inner_text("#wm-toast"))
        check("인용을 눌러도 길게 누르기 시트는 안 열림", not page.is_visible("#msg-action-sheet") if page.locator("#msg-action-sheet").count() else True)
        check("화면 오류 없음", not page.__errors, "; ".join(page.__errors))
        ctx.close()

        print("[38] 대화 목록 미리보기에 보낸 사람")
        db = seed()
        db["rooms"]["-Room0001"]["lastMessage"] = "예전 글"
        db["rooms"]["-Room0001"].pop("lastSenderId", None)
        db["rooms"]["-Room0002"] = {"title": "", "isDirect": True, "createdBy": "tester1", "createdAt": NOW - 9_000_000, "lastMessage": "둘만 글", "lastTimestamp": NOW - 5000,
                                    "lastSenderId": "tester2", "lastSenderAt": NOW - 5000,
                                    "members": {"tester1": True, "tester2": True}, "membersInfo": {"tester1": "가짜엄마", "tester2": "가짜아빠"},
                                    "membersJoinedAt": {"tester1": NOW - 9_000_000, "tester2": NOW - 9_000_000}}
        ctx, page = new_page(browser, db)
        login(page, "tester1")
        pv = lambda rid: page.inner_text(f"#room-item-{rid} .room-preview")
        check("예전 방(보낸 사람 정보 없음)은 글만", pv("-Room0001").strip() == "예전 글", pv("-Room0001"))
        check("1:1 방은 보낸 사람 없이 글만", pv("-Room0002").strip() == "둘만 글", pv("-Room0002"))
        enter_room(page); send(page, "내가 보낸 글")
        r = page.evaluate("__fakeDump()")["rooms"]["-Room0001"]
        check("보내면 방에 보낸 사람·시각 저장", r.get("lastSenderId") == "tester1" and r.get("lastSenderAt") == r.get("lastTimestamp"))
        page.wait_for_timeout(300)
        check("단체방에서 내가 보낸 글은 '나: '", pv("-Room0001").strip() == "나: 내가 보낸 글", pv("-Room0001"))
        page.evaluate("database.ref('messages/-Room0001').push({senderId: 'tester2', senderName: '가짜아빠', text: '저녁 먹자', timestamp: Date.now()}); database.ref('rooms/-Room0001').update({lastMessage: '저녁 먹자', lastTimestamp: Date.now() + 5, lastSenderId: 'tester2', lastSenderAt: Date.now() + 5})")
        page.wait_for_timeout(400)
        nm = page.evaluate("displayNameOf('tester2', '')")
        check("남이 보낸 글은 '이름: '(지금 이름)", pv("-Room0001").strip() == f"{nm}: 저녁 먹자", pv("-Room0001"))
        page.evaluate("database.ref('rooms/-Room0001').update({lastMessage: '가짜삼촌님이 나갔습니다.', lastTimestamp: Date.now() + 50})")
        page.wait_for_timeout(400)
        check("안내(시스템) 글로 바뀌면 보낸 사람 안 붙음", pv("-Room0001").strip() == "가짜삼촌님이 나갔습니다.", pv("-Room0001"))
        check("화면 오류 없음", not page.__errors, "; ".join(page.__errors))
        ctx.close()

        # 일반 회원은 관리자 아님
        ctx, page = new_page(browser)
        login(page, "tester1")
        page.evaluate("openSettingsOrAdmin()"); page.wait_for_timeout(200)
        check("일반 회원은 관리자 화면이 안 열림", not page.is_visible("#admin-modal"))
        ctx.close()

        browser.close()

    print("[31] 서버 기능 계산 (알림·예약 메시지)")
    out = subprocess.run(["node", str(TESTS / "functions_test.js"), str(ROOT / "functions" / "lib.js")], capture_output=True, text=True)
    for line in out.stdout.strip().splitlines():
        name, _, status = line.rpartition(" ")
        check(name, status == "OK", out.stderr.strip()[:300])
    if out.returncode != 0 or not out.stdout.strip():
        check("서버 기능 시험 실행", out.returncode == 0 and bool(out.stdout.strip()), out.stderr.strip()[:300])

    print("[7] 알림을 눌렀을 때 (서비스 워커)")
    out = subprocess.run(["node", str(TESTS / "sw_test.js"), str(ROOT / "firebase-messaging-sw.js")], capture_output=True, text=True)
    for line in out.stdout.strip().splitlines():
        name, _, status = line.rpartition(" ")
        check(name, status == "OK", out.stderr.strip()[:300])
    if out.returncode != 0 and not out.stdout.strip():
        check("서비스 워커 시험 실행", False, out.stderr.strip()[:300])

    check("앱 밖(실제 서버 등)으로 나간 요청 없음 — 모두 차단됨",
          not any("firebaseio" in u or "googleapis" in u for u in outside_requests),
          ", ".join(sorted(set(outside_requests))[:5]))

    failed = [r for r in results if not r[1]]
    print(f"\n결과: {len(results) - len(failed)}/{len(results)} 통과")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
