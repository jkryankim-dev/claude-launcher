'use strict';
// src/core/ical.js 테스트: 실제 구글 캘린더 형식 샘플(VCALENDAR + VTIMEZONE + 종일 + TZID + UTC + 접힌 줄 +
// 이스케이프 + 매주 반복 BYDAY + COUNT + UNTIL + EXDATE + RECURRENCE-ID 수정본 + CANCELLED)을 문자열로 만들어 검증한다.
// 시각 검증은 toISOString() 비교로 PC 시간대와 무관하게 한다(종일은 로컬 자정 성분 비교).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const ical = require('../src/core/ical');
const { parseICS, expandEvents, _internal } = ical;

const ICS = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//Google Inc//Google Calendar 70.9054//EN',
  'CALSCALE:GREGORIAN',
  'METHOD:PUBLISH',
  'X-WR-CALNAME:내 캘린더',
  'X-WR-TIMEZONE:Asia/Seoul',
  'BEGIN:VTIMEZONE',
  'TZID:Asia/Seoul',
  'X-LIC-LOCATION:Asia/Seoul',
  'BEGIN:STANDARD',
  'TZOFFSETFROM:+0900',
  'TZOFFSETTO:+0900',
  'TZNAME:KST',
  'DTSTART:19700101T000000',
  'END:STANDARD',
  'END:VTIMEZONE',
  'BEGIN:VTIMEZONE',
  'TZID:America/New_York',
  'X-LIC-LOCATION:America/New_York',
  'BEGIN:DAYLIGHT',
  'TZOFFSETFROM:-0500',
  'TZOFFSETTO:-0400',
  'TZNAME:EDT',
  'DTSTART:19700308T020000',
  'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU',
  'END:DAYLIGHT',
  'BEGIN:STANDARD',
  'TZOFFSETFROM:-0400',
  'TZOFFSETTO:-0500',
  'TZNAME:EST',
  'DTSTART:19701101T020000',
  'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU',
  'END:STANDARD',
  'END:VTIMEZONE',
  // 1) 종일 일정 + 접힌 제목
  'BEGIN:VEVENT',
  'DTSTART;VALUE=DATE:20261224',
  'DTEND;VALUE=DATE:20261225',
  'DTSTAMP:20261120T000000Z',
  'UID:allday-1@google.com',
  'CREATED:20261120T000000Z',
  'DESCRIPTION:하루 종일\\, 종일이야',
  'LAST-MODIFIED:20261120T000000Z',
  'SEQUENCE:0',
  'STATUS:CONFIRMED',
  'SUMMARY:크리스',
  ' 마스 이브', // 접힌 줄(공백 이어붙이기)
  'TRANSP:TRANSPARENT',
  'END:VEVENT',
  // 2) TZID(서울) 일정 + 이스케이프
  'BEGIN:VEVENT',
  'DTSTART;TZID=Asia/Seoul:20261208T090000',
  'DTEND;TZID=Asia/Seoul:20261208T103000',
  'DTSTAMP:20261120T000000Z',
  'UID:seoul-1@google.com',
  'SUMMARY:아침 회의\\, 주간\\; 계획',
  'DESCRIPTION:첫째 줄\\n둘째 줄은 백슬래시 \\\\ 를 보여준다',
  'LOCATION:회의실 3층\\, 서울',
  'STATUS:CONFIRMED',
  'END:VEVENT',
  // 3) UTC 일정 + 이벤트 안 VALARM(중첩 블록 건너뛰기) + 탭 접힘
  'BEGIN:VEVENT',
  'DTSTART:20261210T010000Z',
  'DTEND:20261210T020000Z',
  'DTSTAMP:20261120T000000Z',
  'UID:utc-1@google.com',
  'SUMMARY:세계 시간 기준 회의',
  'BEGIN:VALARM',
  'ACTION:DISPLAY',
  'DESCRIPTION:This is an event reminder',
  'TRIGGER:-P0DT0H30M0S',
  'END:VALARM',
  'LOCATION:줄이 탭으로',
  '\t접혀 있는 장소',
  'STATUS:CONFIRMED',
  'END:VEVENT',
  // 4) 매주 반복(뉴욕) BYDAY + COUNT — 서머타일 경계를 지난다
  'BEGIN:VEVENT',
  'DTSTART;TZID=America/New_York:20260301T090000',
  'DTEND;TZID=America/New_York:20260301T100000',
  'RRULE:FREQ=WEEKLY;BYDAY=SU;COUNT=4',
  'DTSTAMP:20260220T000000Z',
  'UID:weekly-ny-1@google.com',
  'SUMMARY:뉴욕 주간 회의',
  'CREATED:20260220T000000Z',
  'END:VEVENT',
  // 5) 매일 반복 UNTIL(포함)
  'BEGIN:VEVENT',
  'DTSTART:20261201T100000Z',
  'DTEND:20261201T110000Z',
  'RRULE:FREQ=DAILY;UNTIL=20261204T100000Z',
  'DTSTAMP:20261120T000000Z',
  'UID:daily-until-1@google.com',
  'SUMMARY:데일리 스탠드업',
  'END:VEVENT',
  // 6) 월·수 반복 + EXDATE
  'BEGIN:VEVENT',
  'DTSTART;TZID=Asia/Seoul:20261130T090000',
  'DTEND;TZID=Asia/Seoul:20261130T093000',
  'RRULE:FREQ=WEEKLY;BYDAY=MO,WE',
  'EXDATE;TZID=Asia/Seoul:20261202T090000',
  'DTSTAMP:20261120T000000Z',
  'UID:weekly-mowe-1@google.com',
  'SUMMARY:아침 회의',
  'END:VEVENT',
  // 7) 6)의 2026-12-07 회를 옮긴 수정본(RECURRENCE-ID)
  'BEGIN:VEVENT',
  'DTSTART;TZID=Asia/Seoul:20261209T110000',
  'DTEND;TZID=Asia/Seoul:20261209T113000',
  'RECURRENCE-ID;TZID=Asia/Seoul:20261207T090000',
  'DTSTAMP:20261201T000000Z',
  'UID:weekly-mowe-1@google.com',
  'SUMMARY:아침 회의(옮김)',
  'END:VEVENT',
  // 8) 취소된 일정 — 결과에서 빠진다
  'BEGIN:VEVENT',
  'DTSTART;TZID=Asia/Seoul:20261211T130000',
  'DTEND;TZID=Asia/Seoul:20261211T140000',
  'DTSTAMP:20261120T000000Z',
  'UID:cancelled-1@google.com',
  'SUMMARY:취소된 약속',
  'STATUS:CANCELLED',
  'END:VEVENT',
  // 9) 월별 2번째 화요일
  'BEGIN:VEVENT',
  'DTSTART;TZID=Asia/Seoul:20261208T140000',
  'DTEND;TZID=Asia/Seoul:20261208T150000',
  'RRULE:FREQ=MONTHLY;BYDAY=2TU;COUNT=3',
  'DTSTAMP:20261120T000000Z',
  'UID:monthly-2tu-1@google.com',
  'SUMMARY:월간 리뷰',
  'END:VEVENT',
  // 10) 월별 마지막 금요일
  'BEGIN:VEVENT',
  'DTSTART;TZID=Asia/Seoul:20261127T180000',
  'DTEND;TZID=Asia/Seoul:20261127T190000',
  'RRULE:FREQ=MONTHLY;BYDAY=-1FR;COUNT=2',
  'DTSTAMP:20261120T000000Z',
  'UID:monthly-lastfr-1@google.com',
  'SUMMARY:월말 마감',
  'END:VEVENT',
  // 11) 매년 반복 종일(생일)
  'BEGIN:VEVENT',
  'DTSTART;VALUE=DATE:19900105',
  'DTEND;VALUE=DATE:19900106',
  'RRULE:FREQ=YEARLY',
  'DTSTAMP:20261120T000000Z',
  'UID:yearly-bday-1@google.com',
  'SUMMARY:생일',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

const by = (evs, uid) => evs.find(e => e.uid === uid);
const Z = s => new Date(s).toISOString();
const localMidnight = (y, mo, d) => { const x = new Date(y, mo - 1, d); return [x.getTime(), x]; };

test('parseICS: VEVENT만·CANCELLED 제외·기본 필드', () => {
  const evs = parseICS(ICS);
  assert.deepEqual(evs.map(e => e.uid), [
    'allday-1@google.com', 'seoul-1@google.com', 'utc-1@google.com', 'weekly-ny-1@google.com',
    'daily-until-1@google.com', 'weekly-mowe-1@google.com', 'weekly-mowe-1@google.com',
    'monthly-2tu-1@google.com', 'monthly-lastfr-1@google.com', 'yearly-bday-1@google.com',
  ]);
  const allday = by(evs, 'allday-1@google.com');
  assert.equal(allday.allDay, true);
  assert.equal(allday.summary, '크리스마스 이브', '접힌 줄 이어붙기');
  assert.deepEqual(Object.keys(allday), ['uid', 'summary', 'location', 'description', 'start', 'end', 'allDay', 'rrule', 'exdates', 'recurrenceId', 'status']);
  const [ms, d] = localMidnight(2026, 12, 24);
  assert.equal(allday.start.getTime(), ms, '종일은 로컬 자정');
  assert.equal(allday.start.getFullYear(), 2026); assert.equal(allday.start.getMonth(), 11); assert.equal(allday.start.getDate(), 24);
  assert.equal(allday.end.getTime(), localMidnight(2026, 12, 25)[0], '명시된 DTEND 사용');
  assert.equal(allday.rrule, null);
  assert.equal(allday.status, 'CONFIRMED');
  assert.equal(by(evs, 'cancelled-1@google.com'), undefined, 'STATUS:CANCELLED는 빠진다');
  assert.equal(evs.filter(e => e.uid === 'cancelled-1@google.com').length, 0);
});

test('parseICS: 이스케이프(\\n \\, \\; \\\\)·접힌 줄·탭 접힘·빈 값', () => {
  const evs = parseICS(ICS);
  const seoul = by(evs, 'seoul-1@google.com');
  assert.equal(seoul.summary, '아침 회의, 주간; 계획');
  assert.equal(seoul.description, '첫째 줄\n둘째 줄은 백슬래시 \\ 를 보여준다');
  assert.equal(seoul.location, '회의실 3층, 서울');
  const utc = by(evs, 'utc-1@google.com');
  assert.equal(utc.location, '줄이 탭으로접혀 있는 장소');
  assert.equal(utc.description, '', '없는 필드는 빈 문자열');
  assert.equal(utc.status, 'CONFIRMED');
  assert.equal(_internal.unescapeText('a\\\\b\\nc\\,d\\;e\\Nf\\xg'), 'a\\b\nc,d;e\nfxg');
});

test('parseICS: TZID·UTC 순간(Intl 오프셋 계산, PC 시간대 무관)', () => {
  const evs = parseICS(ICS);
  const seoul = by(evs, 'seoul-1@google.com');
  assert.equal(seoul.start.toISOString(), '2026-12-08T00:00:00.000Z', '서울 09:00 = UTC+9');
  assert.equal(seoul.end.toISOString(), '2026-12-08T01:30:00.000Z');
  assert.equal(seoul.allDay, false);
  const utc = by(evs, 'utc-1@google.com');
  assert.equal(utc.start.toISOString(), '2026-12-10T01:00:00.000Z');
  assert.equal(utc.end.toISOString(), '2026-12-10T02:00:00.000Z');
  // 서머타일 경계의 정확한 오프셋: 3월 1일 EST(-5), 3월 8일 EDT(-4)
  assert.equal(_internal.zonedToUTC('America/New_York', 2026, 3, 1, 9, 0, 0), Date.UTC(2026, 2, 1, 14, 0, 0));
  assert.equal(_internal.zonedToUTC('America/New_York', 2026, 3, 8, 9, 0, 0), Date.UTC(2026, 2, 8, 13, 0, 0));
  assert.equal(_internal.resolveTZ('Not/AZone'), null, '모르는 TZID');
  assert.equal(_internal.resolveTZ('Asia/Seoul'), 'Asia/Seoul');
  assert.equal(_internal.resolveTZ('"/mobio.com/calendar/Pacific/Auckland"'), null, '따옴표·구글 비표준 TZID');
});

test('parseICS: RRULE·EXDATE·RECURRENCE-ID 파싱', () => {
  const evs = parseICS(ICS);
  const r = by(evs, 'weekly-ny-1@google.com').rrule;
  assert.deepEqual(r, { freq: 'WEEKLY', interval: 1, count: 4, until: null, byday: [{ ord: 0, dow: 0 }], unsupported: false });
  const mowe = by(evs, 'weekly-mowe-1@google.com');
  assert.equal(mowe.exdates.length, 1);
  assert.equal(mowe.exdates[0].toISOString(), '2026-12-02T00:00:00.000Z');
  const moved = evs.filter(e => e.uid === 'weekly-mowe-1@google.com')[1];
  assert.equal(moved.recurrenceId.toISOString(), '2026-12-07T00:00:00.000Z');
  assert.equal(moved.start.toISOString(), '2026-12-09T02:00:00.000Z');
  const u = by(evs, 'daily-until-1@google.com').rrule;
  assert.deepEqual([u.freq, u.until], ['DAILY', { mode: 'dt', ms: Date.UTC(2026, 11, 4, 10, 0, 0) }]);
});

test('parseICS: 빈 입력·쓰레기·DTSTART 없음·LF 개행', () => {
  assert.deepEqual(parseICS(''), []);
  assert.deepEqual(parseICS('그냥 텍스트\n여러 줄'), []);
  assert.deepEqual(parseICS('BEGIN:VCALENDAR\nEND:VCALENDAR'), []);
  const noStart = ['BEGIN:VEVENT', 'UID:x-1', 'SUMMARY:시작 없음', 'END:VEVENT'].join('\r\n');
  assert.deepEqual(parseICS(noStart), []);
  const lf = ['BEGIN:VEVENT', 'DTSTART:20261210T010000Z', 'DTEND:20261210T020000Z', 'UID:lf-1', 'SUMMARY:LF 줄', 'END:VEVENT', 'END:VCALENDAR'].join('\n');
  assert.equal(parseICS(lf)[0].start.toISOString(), '2026-12-10T01:00:00.000Z');
  const dtendOnly = ['BEGIN:VEVENT', 'DTSTART;VALUE=DATE:20261224', 'UID:dt-1', 'SUMMARY:끝 없는 종일', 'END:VEVENT'].join('\r\n');
  const ev = parseICS(dtendOnly)[0];
  assert.equal(ev.end.getTime(), localMidnight(2026, 12, 25)[0], 'DTEND 없는 종일은 하루');
});

test('expandEvents: 11–12월 범위 — 반복·EXDATE·수정본 대체·정렬', () => {
  const evs = parseICS(ICS);
  const occ = expandEvents(evs, new Date('2026-11-01T00:00:00Z'), new Date('2026-12-31T23:59:59Z'));
  const timed = occ.filter(o => !o.allDay);
  assert.deepEqual(timed.map(o => `${o.uid} ${o.start.toISOString()}`), [
    'monthly-lastfr-1@google.com 2026-11-27T09:00:00.000Z', // 월말 마감 11월(첫 발생)
    'weekly-mowe-1@google.com 2026-11-30T00:00:00.000Z',   // 월·수 첫 발생
    'daily-until-1@google.com 2026-12-01T10:00:00.000Z',   // UNTIL 포함 4회
    'daily-until-1@google.com 2026-12-02T10:00:00.000Z',
    'daily-until-1@google.com 2026-12-03T10:00:00.000Z',
    'daily-until-1@google.com 2026-12-04T10:00:00.000Z',
    'seoul-1@google.com 2026-12-08T00:00:00.000Z',         // 단발
    'monthly-2tu-1@google.com 2026-12-08T05:00:00.000Z',   // 둘째 화요일 12월
    'weekly-mowe-1@google.com 2026-12-09T00:00:00.000Z',   // 12-02는 EXDATE, 12-07은 수정본이 대체
    'weekly-mowe-1@google.com 2026-12-09T02:00:00.000Z',   // 옮겨진 수정본 자체
    'utc-1@google.com 2026-12-10T01:00:00.000Z',           // UTC 단발
    'weekly-mowe-1@google.com 2026-12-14T00:00:00.000Z',
    'weekly-mowe-1@google.com 2026-12-16T00:00:00.000Z',
    'weekly-mowe-1@google.com 2026-12-21T00:00:00.000Z',
    'weekly-mowe-1@google.com 2026-12-23T00:00:00.000Z',
    'monthly-lastfr-1@google.com 2026-12-25T09:00:00.000Z',// 월말 마감 12월(마지막 금요일)
    'weekly-mowe-1@google.com 2026-12-28T00:00:00.000Z',
    'weekly-mowe-1@google.com 2026-12-30T00:00:00.000Z',
  ]);
  assert.ok(!occ.some(o => o.start.toISOString() === '2026-12-02T00:00:00.000Z' && o.uid === 'weekly-mowe-1@google.com'), 'EXDATE 제외');
  assert.ok(!occ.some(o => o.start.toISOString() === '2026-12-07T00:00:00.000Z'), '원 슬롯은 수정본이 대체');
  assert.ok(!occ.some(o => o.uid === 'cancelled-1@google.com'), '취소는 expand에도 없음');
  assert.ok(!occ.some(o => o.uid === 'weekly-ny-1@google.com'), '3월 일정은 이 범위에 없음');
  assert.ok(!occ.some(o => o.start.toISOString() >= '2026-12-05T00:00:00Z' && o.uid === 'daily-until-1@google.com'), 'UNTIL 이후 없음');
  // 종일: 크리스마스 이브 + 생일(1월이라 이 범위 밖)
  const allday = occ.filter(o => o.allDay);
  assert.equal(allday.length, 1);
  assert.equal(allday[0].uid, 'allday-1@google.com');
  assert.equal(allday[0].start.getTime(), localMidnight(2026, 12, 24)[0]);
  assert.deepEqual(Object.keys(allday[0]), ['uid', 'summary', 'location', 'start', 'end', 'allDay']);
});

test('expandEvents: 서머타일 경계의 매주 반복(뉴욕) BYDAY + COUNT', () => {
  const evs = parseICS(ICS);
  const occ = expandEvents(evs, new Date('2026-03-01T00:00:00Z'), new Date('2026-04-01T00:00:00Z'));
  assert.deepEqual(occ.filter(o => o.uid === 'weekly-ny-1@google.com').map(o => o.start.toISOString()), [
    '2026-03-01T14:00:00.000Z', // EST(-5)
    '2026-03-08T13:00:00.000Z', // EDT(-4) — 서머타일 시작 다음 발생
    '2026-03-15T13:00:00.000Z',
    '2026-03-22T13:00:00.000Z', // COUNT=4에서 끝
  ]);
  assert.ok(!occ.some(o => o.uid === 'weekly-ny-1@google.com' && o.start.toISOString() === '2026-03-29T13:00:00.000Z'), 'COUNT 이후 없음');
});

test('expandEvents: 월별 2TU·-1FR의 다음 해 발생(범위 밖 COUNT)', () => {
  const evs = parseICS(ICS);
  const occ = expandEvents(evs, new Date('2026-12-01T00:00:00Z'), new Date('2027-03-01T00:00:00Z'));
  assert.deepEqual(occ.filter(o => o.uid === 'monthly-2tu-1@google.com').map(o => o.start.toISOString()), [
    '2026-12-08T05:00:00.000Z', '2027-01-12T05:00:00.000Z', '2027-02-09T05:00:00.000Z',
  ]);
  assert.deepEqual(occ.filter(o => o.uid === 'monthly-lastfr-1@google.com').map(o => o.start.toISOString()), [
    '2026-12-25T09:00:00.000Z', // COUNT=2로 2027-01는 없다
  ]);
  // 매년 종일: 2027년 생일
  const occ27 = expandEvents(evs, new Date('2027-01-01T00:00:00Z'), new Date('2027-12-31T00:00:00Z'));
  const bday = occ27.filter(o => o.uid === 'yearly-bday-1@google.com');
  assert.equal(bday.length, 1);
  assert.equal(bday[0].allDay, true);
  assert.equal(bday[0].start.getTime(), localMidnight(2027, 1, 5)[0]);
  assert.equal(bday[0].end.getTime(), localMidnight(2027, 1, 6)[0]);
});

test('expandEvents: 겹침 경계(끝==범위 시작, 시작==범위 끝, 중간 겹침)', () => {
  const evs = parseICS(ICS);
  const seoul = expandEvents(evs, new Date('2026-12-08T00:00:00Z'), new Date('2026-12-08T01:30:00.000Z'));
  assert.ok(seoul.some(o => o.uid === 'seoul-1@google.com'), '범위 시작==이벤트 시작');
  const after = expandEvents(evs, new Date('2026-12-08T01:30:00.000Z'), new Date('2026-12-09T00:00:00Z'));
  assert.ok(!after.some(o => o.uid === 'seoul-1@google.com'), '끝==범위 시작이면 겹치지 않는다');
  const before = expandEvents(evs, new Date('2026-12-07T00:00:00Z'), new Date('2026-12-08T00:00:00Z'));
  assert.ok(!before.some(o => o.uid === 'seoul-1@google.com'), '시작==범위 끝이면 겹치지 않는다');
  const mid = expandEvents(evs, new Date('2026-12-08T00:30:00Z'), new Date('2026-12-08T01:00:00Z'));
  assert.ok(mid.some(o => o.uid === 'seoul-1@google.com'), '중간 겹침');
  assert.equal(mid.find(o => o.uid === 'seoul-1@google.com').end.toISOString(), '2026-12-08T01:30:00.000Z');
});

test('expandEvents: INTERVAL·지원 밖 규칙은 첫 발생만·빈 입력', () => {
  const mk = rrule => parseICS(['BEGIN:VEVENT', 'DTSTART:20261201T100000Z', 'DTEND:20261201T110000Z', 'UID:x-1', `RRULE:${rrule}`, 'END:VEVENT'].join('\r\n'));
  const every3 = expandEvents(mk('FREQ=DAILY;INTERVAL=3;COUNT=3'), new Date('2026-11-01T00:00:00Z'), new Date('2027-01-01T00:00:00Z'));
  assert.deepEqual(every3.map(o => o.start.toISOString()), ['2026-12-01T10:00:00.000Z', '2026-12-04T10:00:00.000Z', '2026-12-07T10:00:00.000Z']);
  for (const bad of ['FREQ=HOURLY', 'FREQ=MONTHLY;BYMONTH=3', 'FREQ=WEEKLY;BYDAY=1MO', 'FREQ=MINUTELY;INTERVAL=30', 'FREQ=MONTHLY;BYDAY=TU', 'FREQ=DAILY;BYDAY=MO,WE'])
    assert.deepEqual(expandEvents(mk(bad), new Date('2026-11-01T00:00:00Z'), new Date('2027-01-01T00:00:00Z')).map(o => o.start.toISOString()), ['2026-12-01T10:00:00.000Z'], `지원 밖: ${bad}`);
  const noRrule = parseICS(['BEGIN:VEVENT', 'DTSTART:20261201T100000Z', 'UID:x-1', 'END:VEVENT'].join('\r\n'));
  assert.equal(expandEvents(noRrule, new Date('2026-11-01T00:00:00Z'), new Date('2027-01-01T00:00:00Z'))[0].end.getTime(), noRrule[0].start.getTime(), 'DTEND 없는 시간 일정은 끝==시작');
  assert.deepEqual(expandEvents([], new Date(0), new Date(1)), []);
  assert.deepEqual(expandEvents(parseICS(ICS), null, new Date()), []);
  assert.deepEqual(expandEvents(parseICS(ICS), new Date('2026-11-01T00:00:00Z'), null), []);
  assert.deepEqual(expandEvents('x', new Date(0), new Date(1)), []);
});

test('expandEvents: 오래 시작된 반복도 상한 1000 안에서 범위를 채운다', () => {
  const old = parseICS(['BEGIN:VEVENT', 'DTSTART:20260101T120000Z', 'DTEND:20260101T130000Z', 'UID:old-1', 'RRULE:FREQ=DAILY', 'END:VEVENT'].join('\r\n'));
  const occ = expandEvents(old, new Date('2026-12-01T00:00:00Z'), new Date('2026-12-31T00:00:00Z'));
  assert.equal(occ.length, 30, '매일 반복의 12월 발생');
  assert.equal(occ[0].start.toISOString(), '2026-12-01T12:00:00.000Z');
  assert.equal(occ.at(-1).start.toISOString(), '2026-12-30T12:00:00.000Z');
  // 1000 상한: 2020년부터 매일이면 2026년에 도달하기 전에 끊긴다(무한 반복 방지)
  const ancient = parseICS(['BEGIN:VEVENT', 'DTSTART:20200101T120000Z', 'UID:anc-1', 'RRULE:FREQ=DAILY', 'END:VEVENT'].join('\r\n'));
  const none = expandEvents(ancient, new Date('2026-12-01T00:00:00Z'), new Date('2026-12-31T00:00:00Z'));
  assert.deepEqual(none, [], '1000발생 상한 이후는 내지 않는다');
  const capped = expandEvents(ancient, new Date('2020-01-01T00:00:00Z'), new Date('2030-01-01T00:00:00Z'));
  assert.equal(capped.length, 1000);
  assert.equal(capped.at(-1).start.toISOString(), '2022-09-26T12:00:00.000Z'); // 2020-01-01 + 999일
});
