'use strict';
// 가족메신저 서버 기능 (Firebase Cloud Functions, 2세대)
// 1) pushOnNewMessage: 새 메시지가 저장되면 방 사람들 휴대폰으로 알림(앱이 닫혀 있어도)
// 2) sendScheduledMessages: 1분마다 예약 시각이 된 메시지를 대화방에 보냄
const { onValueCreated } = require('firebase-functions/v2/database');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { setGlobalOptions, logger } = require('firebase-functions/v2');
const admin = require('firebase-admin');
const lib = require('./lib');

admin.initializeApp();
// 데이터베이스가 미국 중부(us-central1)에 있어서 같은 곳에서 실행합니다. 한 번에 여러 개가 돌지 않게 제한(요금 보호).
setGlobalOptions({ region: 'us-central1', maxInstances: 2, memory: '256MiB' });

const db = () => admin.database();

async function sendPush(roomId, msgId, msg) {
  const roomSnap = await db().ref(`rooms/${roomId}`).once('value');
  const room = roomSnap.val();
  const recipients = lib.pushRecipients(room, msg);
  if (!recipients.length) return;
  for (const uid of recipients) {
    const user = (await db().ref(`users/${uid}`).once('value')).val();
    const tokens = lib.tokensOf(user);
    if (!tokens.length) continue;
    const { title, body } = lib.notificationText(msg, room, uid);
    const res = await admin.messaging().sendEachForMulticast({
      tokens,
      data: { title, body, roomId: String(roomId), msgId: String(msgId) },
      webpush: { headers: { Urgency: 'high', TTL: '86400' } }
    });
    // 더 이상 쓰지 않는 토큰은 지움
    const cleanups = {};
    res.responses.forEach((r, i) => {
      const code = r.error && r.error.code;
      if (code === 'messaging/registration-token-not-registered' || code === 'messaging/invalid-registration-token') {
        const t = tokens[i];
        if (user.fcmToken === t) cleanups[`users/${uid}/fcmToken`] = null;
        cleanups[`users/${uid}/fcmTokens/${t}`] = null;
      }
    });
    if (Object.keys(cleanups).length) await db().ref().update(cleanups);
  }
}

exports.pushOnNewMessage = onValueCreated('/messages/{roomId}/{msgId}', async (event) => {
  const msg = event.data.val();
  if (!msg || typeof msg !== 'object') return;
  try {
    await sendPush(event.params.roomId, event.params.msgId, msg);
  } catch (e) {
    logger.error('알림 보내기 실패', e);
  }
});

exports.sendScheduledMessages = onSchedule({ schedule: 'every 1 minutes', timeZone: 'Asia/Seoul' }, async () => {
  const now = Date.now();
  const tree = (await db().ref('scheduled').once('value')).val();
  const due = lib.dueScheduled(tree, now + 15000);
  for (const { uid, id, item } of due) {
    // 먼저 "가져가기"(지우기)를 성공한 경우에만 보냄 → 두 번 보내지지 않게
    // (처음엔 서버 값을 모르고 null로 불릴 수 있어서, 마지막으로 불린 값을 씀)
    let claimed = null;
    let committed = false;
    try {
      const res = await db().ref(`scheduled/${uid}/${id}`).transaction((cur) => { claimed = cur; return null; });
      committed = res.committed;
    } catch (e) {
      logger.error('예약 메시지 가져가기 실패', e);
    }
    if (!committed || !claimed) continue;
    try {
      const user = (await db().ref(`users/${uid}`).once('value')).val();
      const room = (await db().ref(`rooms/${claimed.roomId}`).once('value')).val();
      const built = lib.buildScheduledMessage(uid, claimed, user, room, Date.now());
      if (!built) continue;
      await db().ref(`messages/${claimed.roomId}`).push(built.msg);
      await db().ref(`rooms/${claimed.roomId}`).update({ lastMessage: built.preview, lastTimestamp: built.msg.timestamp, lastSenderId: uid, lastSenderAt: built.msg.timestamp });
    } catch (e) {
      logger.error('예약 메시지 보내기 실패', e);
    }
  }
});
