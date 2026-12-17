// 서버 기능(functions/lib.js) 시험: 가짜 데이터로 계산만 확인합니다(실제 서버·Firebase 없이).
// 실행: node tests/functions_test.js functions/lib.js
'use strict';
const lib = require(require('path').resolve(process.argv[2]));
const report = (name, ok) => console.log(`${name} ${ok ? 'OK' : 'FAIL'}`);

const room = { title: '가짜 가족방', members: { a: true, b: true, c: true }, membersInfo: { a: '가짜엄마', b: '가짜아빠', c: '가짜동생' } };
const msg = { senderId: 'a', senderName: '가짜엄마', text: '저녁 먹자', timestamp: 1 };

report('서버 알림: 보낸 사람 빼고 방 사람 모두', JSON.stringify(lib.pushRecipients(room, msg).sort()) === '["b","c"]');
report('서버 알림: 나와의 채팅·시스템·지운 글은 안 보냄',
  lib.pushRecipients({ ...room, isSelf: true }, msg).length === 0
  && lib.pushRecipients(room, { ...msg, senderId: 'system' }).length === 0
  && lib.pushRecipients(room, { ...msg, isDeleted: true }).length === 0);
const muted = { ...room, mutedBy: { b: true } };
report('서버 알림: 알림 끈 사람은 빼고, 부르면(@) 보냄',
  JSON.stringify(lib.pushRecipients(muted, msg)) === '["c"]'
  && lib.pushRecipients(muted, { ...msg, mentions: { b: true } }).includes('b')
  && lib.pushRecipients(muted, { ...msg, mentionAll: true }).includes('b'));
const t1 = lib.notificationText(msg, room, 'b');
const t2 = lib.notificationText({ ...msg, mentions: { b: true } }, room, 'b');
const t3 = lib.notificationText({ ...msg, type: 'image' }, { ...room, isDirect: true }, 'b');
report('서버 알림 문구: 보낸 사람·방 이름, 부르면 "나를 불렀어요", 사진', t1.title === '가짜엄마 · 가짜 가족방' && t1.body === '저녁 먹자'
  && t2.title.startsWith('가짜엄마님이 나를 불렀어요') && t3.title === '가짜엄마' && t3.body.includes('사진'));
report('서버 알림 문구: 긴 글은 잘림', lib.notificationText({ ...msg, text: '가'.repeat(500) }, room, 'b').body.length <= 100);
const tok = 'x'.repeat(40), tok2 = 'y'.repeat(40);
report('푸시 토큰: 예전 한 개 + 기기별, 중복 없이', JSON.stringify(lib.tokensOf({ fcmToken: tok, fcmTokens: { [tok]: true, [tok2]: true, short: true } }).sort()) === JSON.stringify([tok, tok2]));

const tree = { a: { s1: { roomId: 'r', text: '나중', sendAt: 5000 }, s2: { roomId: 'r', text: '지금', sendAt: 1000 } }, b: { s3: { roomId: 'r', text: 'x', sendAt: 9000 } } };
const due = lib.dueScheduled(tree, 6000);
report('예약 메시지: 시각이 된 것만, 빠른 순', due.length === 2 && due[0].id === 's2' && due[1].id === 's1');
const users = { a: { name: '가짜엄마' } };
const built = lib.buildScheduledMessage('a', { roomId: 'r', text: '  생신 축하드려요  ' }, users.a, room, 7000);
report('예약 메시지: 내 이름으로, 글 정리, 미리보기', built && built.msg.senderId === 'a' && built.msg.senderName === '가짜엄마'
  && built.msg.text === '생신 축하드려요' && built.msg.timestamp === 7000 && built.msg.scheduled === true && built.preview === '생신 축하드려요');
report('예약 메시지: 방에서 나갔거나 빈 글이면 안 보냄', lib.buildScheduledMessage('z', { roomId: 'r', text: 'x' }, { name: 'z' }, room, 1) === null
  && lib.buildScheduledMessage('a', { roomId: 'r', text: '   ' }, users.a, room, 1) === null
  && lib.buildScheduledMessage('a', { roomId: 'r', text: 'x' }, null, room, 1) === null);
report('예약 메시지: 나와의 채팅은 미리보기 숨김', lib.buildScheduledMessage('a', { roomId: 'r', text: '약 먹기' }, users.a, { ...room, isSelf: true }, 1).preview === '📝 나에게 보낸 메시지');
