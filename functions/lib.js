'use strict';
// 서버 기능에서 쓰는 순수 계산(데이터베이스·Firebase 없이 시험할 수 있게 따로 둠)

const MAX_BODY = 100;
const SCHEDULE_TEXT_MAX = 1000;

function memberIds(room) {
  const ids = new Set();
  if (room && room.members && typeof room.members === 'object') Object.keys(room.members).forEach((k) => ids.add(k));
  if (room && room.membersInfo && typeof room.membersInfo === 'object') Object.keys(room.membersInfo).forEach((k) => ids.add(k));
  return [...ids];
}

function isMember(room, uid) {
  return !!uid && memberIds(room).includes(uid);
}

function mentionsUser(msg, uid) {
  if (!msg || !uid || msg.senderId === uid) return false;
  return msg.mentionAll === true || !!(msg.mentions && typeof msg.mentions === 'object' && msg.mentions[uid] === true);
}

function cut(s, n) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

// 알림 제목·내용
function notificationText(msg, room, uid) {
  const sender = cut(msg.senderName || '새 메시지', 20);
  const roomTitle = room && !room.isDirect ? cut(room.title || '', 20) : '';
  let body;
  switch (msg.type) {
    case 'image': body = '📷 사진을 보냈습니다.'; break;
    case 'file': body = `📎 ${cut(msg.fileName || '파일', 40)}`; break;
    case 'location': body = '📍 위치를 보냈습니다.'; break;
    case 'sticker': body = '😊 스티커를 보냈습니다.'; break;
    case 'poll': body = `📊 투표: ${cut(msg.question || '', 60)}`; break;
    case 'checklist': body = `📋 체크리스트: ${cut(msg.title || '', 60)}`; break;
    default: body = cut(msg.text || '새 메시지가 도착했습니다.', MAX_BODY);
  }
  const title = mentionsUser(msg, uid)
    ? `${sender}님이 나를 불렀어요${roomTitle ? ` · ${roomTitle}` : ''}`
    : (roomTitle ? `${sender} · ${roomTitle}` : sender);
  return { title, body };
}

// 누구에게 보낼지: 방 사람 중 보낸 사람 빼고, 나와의 채팅은 없음, 알림 끈 사람은 나를 부른 경우만
function pushRecipients(room, msg) {
  if (!room || !msg || room.isSelf === true) return [];
  if (msg.senderId === 'system' || msg.isDeleted) return [];
  const muted = (room.mutedBy && typeof room.mutedBy === 'object') ? room.mutedBy : {};
  return memberIds(room).filter((uid) => uid !== msg.senderId && (muted[uid] !== true || mentionsUser(msg, uid)));
}

// 한 사람의 푸시 토큰들(예전 fcmToken 한 개 + 기기별 fcmTokens)
function tokensOf(user) {
  const out = new Set();
  if (!user || typeof user !== 'object') return [];
  if (typeof user.fcmToken === 'string' && user.fcmToken.length > 20) out.add(user.fcmToken);
  if (user.fcmTokens && typeof user.fcmTokens === 'object') {
    Object.keys(user.fcmTokens).forEach((t) => { if (user.fcmTokens[t] === true && t.length > 20) out.add(t); });
  }
  return [...out];
}

// 예약 메시지: scheduled/{아이디}/{id} = {roomId, text, sendAt, createdAt}
function dueScheduled(tree, now) {
  const out = [];
  if (!tree || typeof tree !== 'object') return out;
  Object.keys(tree).forEach((uid) => {
    const items = tree[uid];
    if (!items || typeof items !== 'object') return;
    Object.keys(items).forEach((id) => {
      const it = items[id];
      if (it && typeof it.sendAt === 'number' && it.sendAt <= now) out.push({ uid, id, item: it });
    });
  });
  return out.sort((a, b) => a.item.sendAt - b.item.sendAt);
}

// 보내도 되는지 확인하고 메시지 모양을 만듦(보내면 안 되면 null)
function buildScheduledMessage(uid, item, user, room, now) {
  if (!item || typeof item.text !== 'string' || typeof item.roomId !== 'string') return null;
  const text = item.text.trim().slice(0, SCHEDULE_TEXT_MAX);
  if (!text) return null;
  if (!user || typeof user !== 'object' || !room || !isMember(room, uid)) return null;
  const msg = { senderId: uid, senderName: String(user.name || uid), text, timestamp: now, scheduled: true };
  const preview = room.isSelf === true ? '📝 나에게 보낸 메시지' : text;
  return { msg, preview };
}

module.exports = { memberIds, isMember, mentionsUser, notificationText, pushRecipients, tokensOf, dueScheduled, buildScheduledMessage, SCHEDULE_TEXT_MAX };
