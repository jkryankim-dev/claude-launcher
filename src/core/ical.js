'use strict';
// iCal(.ics) 파서·반복 확장: 구글 캘린더 비공개 iCal 주소 응답을 일정 목록으로 바꾼다(Electron 의존 없음).
// - parseICS: 줄 접기(CRLF+공백/탭)·텍스트 이스케이프(\n \, \; \\)·파라미터(VALUE=DATE·TZID)·UTC(Z)를 풀어
//   VEVENT만 뽑는다. VTIMEZONE·VALARM 등 다른 블록과 VEVENT 안의 중첩 블록은 건너뛰고 STATUS:CANCELLED는 뺀다.
// - 시간대는 VTIMEZONE 정의를 믿지 않고 Intl.DateTimeFormat으로 TZID의 실제 오프셋을 계산해 정확한 순간을 만든다
//   (모르는 TZID·floating 시각은 이 PC의 로컬 시간대로 해석).
// - expandEvents: 범위와 겹치는 발생을 start 순으로. RRULE FREQ=DAILY/WEEKLY/MONTHLY/YEARLY·INTERVAL·COUNT·UNTIL·
//   BYDAY(주별 MO,WE · 월별 2TU·-1FR) 지원, EXDATE 제외, RECURRENCE-ID 수정본은 같은 uid의 그 발생을 대체한다.
//   지원 못 하는 규칙은 첫 발생만 낸다. 무한 반복 방지로 이벤트 하나의 발생 수는 1000까지.
const MAX_OCCURRENCES = 1000;

// ── 줄 단위 ──

/** 줄 접기 풀기: 이어붙이기 문자(공백/탭 1글자)를 떼고 앞 줄에 붙인다. */
function unfold(text) {
  const out = [];
  for (const l of String(text ?? '').split(/\r\n|\n|\r/)) {
    if ((l.startsWith(' ') || l.startsWith('\t')) && out.length) out[out.length - 1] += l.slice(1);
    else out.push(l);
  }
  return out;
}

/** 속성 한 줄 → {name, params, value}. 큰따옴표 안의 ':'·';'은 구분자가 아니다. 형식이 아니면 null. */
function parseProp(line) {
  let ci = -1, inQ = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') inQ = !inQ;
    else if (c === ':' && !inQ) { ci = i; break; }
  }
  if (ci <= 0) return null;
  const head = [];
  let start = 0;
  inQ = false;
  for (let i = 0; i < ci; i++) {
    const c = line[i];
    if (c === '"') inQ = !inQ;
    else if (c === ';' && !inQ) { head.push(line.slice(start, i)); start = i + 1; }
  }
  head.push(line.slice(start, ci));
  const name = head[0].trim().toUpperCase();
  if (!name) return null;
  const params = {};
  for (const seg of head.slice(1)) {
    const eq = seg.indexOf('=');
    if (eq < 0) continue;
    const k = seg.slice(0, eq).trim().toUpperCase();
    let v = seg.slice(eq + 1).trim();
    if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
    params[k] = v;
  }
  return { name, params, value: line.slice(ci + 1) };
}

/** 텍스트 값 이스케이프 풀기: \n·\N은 줄바꿈, \, \; \\는 글자, 그 밖의 백슬래시는 떼고 글자는 보존. */
function unescapeText(v) {
  let out = '';
  for (let i = 0; i < v.length; i++) {
    const c = v[i];
    if (c === '\\' && i + 1 < v.length) {
      const n = v[++i];
      out += n === 'n' || n === 'N' ? '\n' : n;
    } else out += c;
  }
  return out;
}

// ── 시간대 ──

const zoneFmtCache = new Map();
function tzFmt(tz) {
  let f = zoneFmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    zoneFmtCache.set(tz, f);
  }
  return f;
}

/** TZID가 Intl 시간대로 쓸 수 있는지. 못 쓰면 null(로컬 해석). */
const zoneCache = new Map();
function resolveTZ(tzid) {
  const key = String(tzid || '').trim();
  if (!key) return null;
  if (zoneCache.has(key)) return zoneCache.get(key);
  let ok = null;
  try { tzFmt(key); ok = key; } catch { ok = null; }
  zoneCache.set(key, ok);
  return ok;
}

/** 그 시간대의 그 순간의 UTC 오프셋(ms). */
function tzOffsetMs(tz, date) {
  const p = {};
  for (const x of tzFmt(tz).formatToParts(date)) p[x.type] = x.value;
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - date.getTime();
}

/** 그 시간대의 벽시각 → 순간(UTC ms). 오프셋을 두 번 계산해 서머타임 경계도 맞춘다. */
function zonedToUTC(tz, y, mo, d, h, mi, s) {
  const wall = Date.UTC(y, mo - 1, d, h, mi, s);
  let ts = wall - tzOffsetMs(tz, new Date(wall));
  ts = wall - tzOffsetMs(tz, new Date(ts));
  return ts;
}

/** zone({mode:'utc'|'local'|'tz'})의 벽시각(사람 달) → 순간(ms). */
function civilToMs(zone, y, mo, d, h, mi, s) {
  if (zone.mode === 'utc') return Date.UTC(y, mo - 1, d, h, mi, s);
  if (zone.mode === 'local') return new Date(y, mo - 1, d, h, mi, s).getTime();
  return zonedToUTC(zone.tz, y, mo, d, h, mi, s);
}

// ── 날짜·시간 값 ──

const daysInMonth = (y, mo) => new Date(Date.UTC(y, mo, 0)).getUTCDate(); // 그 달의 마지막 날(다음 달의 0일)

/** 속성값 하나 → {ms, allDay, zone, civil}. 형식이 틀리면 null. */
function parseWhen(params, value) {
  const v = String(value ?? '').trim();
  const isDate = (params.VALUE || '').toUpperCase() === 'DATE' || /^\d{8}$/.test(v);
  const m = isDate ? /^(\d{4})(\d{2})(\d{2})$/.exec(v) : /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(v);
  if (!m) return null;
  const y = +m[1], mo = +m[2], d = +m[3];
  if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) return null;
  let civil, zone;
  if (isDate) {
    civil = { y, mo, d, h: 0, mi: 0, s: 0 };            // 종일: 로컬 자정
    zone = { mode: 'local' };
  } else {
    const h = +m[4], mi = +m[5], s = +m[6];
    if (h > 23 || mi > 59 || s > 60) return null;
    civil = { y, mo, d, h, mi, s: Math.min(s, 59) };
    if (m[7] === 'Z') zone = { mode: 'utc' };
    else {
      const tz = params.TZID ? resolveTZ(params.TZID) : null;
      zone = tz ? { mode: 'tz', tz } : { mode: 'local' }; // 모르는 TZID·floating → 로컬
    }
  }
  return { ms: civilToMs(zone, civil.y, civil.mo, civil.d, civil.h, civil.mi, civil.s), allDay: isDate, zone, civil };
}

// ── RRULE ──

const DOWS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

/** BYDAY 값 → [{ord, dow}] (dow는 일요일=0). 못 알아보면 null. */
function parseByDay(v) {
  const out = [];
  for (const tok of String(v || '').split(',')) {
    const m = /^([+-]?\d{1,2})?(MO|TU|WE|TH|FR|SA|SU)$/.exec(tok.trim().toUpperCase());
    if (!m) return null;
    out.push({ ord: m[1] ? parseInt(m[1], 10) : 0, dow: DOWS.indexOf(m[2]) });
  }
  return out.length ? out : null;
}

/** UNTIL 값 → {mode:'date', key} 또는 {mode:'dt', ms}. 못 알아보면 {invalid:true}. */
function parseUntil(v) {
  const s = String(v || '').trim();
  let m = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (m) return { mode: 'date', key: +m[1] * 10000 + +m[2] * 100 + +m[3] };
  m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(s);
  if (!m) return { invalid: true };
  const ms = m[7] === 'Z'
    ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])
    : new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
  return { mode: 'dt', ms };
}

/** RRULE 값 → {freq, interval, count, until, byday, unsupported}. 지원 밖 규칙은 unsupported=true. */
function parseRRule(value) {
  const r = { freq: null, interval: 1, count: null, until: null, byday: null, unsupported: false };
  for (const part of String(value || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim().toUpperCase();
    const v = part.slice(i + 1).trim();
    if (k === 'FREQ') r.freq = v.toUpperCase();
    else if (k === 'INTERVAL') { const n = parseInt(v, 10); r.interval = Number.isInteger(n) && n >= 1 ? n : 1; }
    else if (k === 'COUNT') { const n = parseInt(v, 10); r.count = Number.isInteger(n) && n >= 1 ? n : null; if (r.count == null) r.unsupported = true; }
    else if (k === 'UNTIL') { r.until = parseUntil(v); if (r.until.invalid) { r.until = null; r.unsupported = true; } }
    else if (k === 'BYDAY') { r.byday = parseByDay(v); if (!r.byday) r.unsupported = true; }
    else if (k !== 'WKST') r.unsupported = true; // BYMONTH·BYSETPOS 등은 지원 밖(WKST는 월요일 기준으로 무시)
  }
  if (!['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(r.freq)) r.unsupported = true;
  if (r.byday) {
    if (r.freq !== 'WEEKLY' && r.freq !== 'MONTHLY') r.unsupported = true;          // DAILY·YEARLY의 BYDAY
    if (r.freq === 'WEEKLY' && r.byday.some(b => b.ord !== 0)) r.unsupported = true; // 주별에 순서 접두는 없다
    if (r.freq === 'MONTHLY' && r.byday.some(b => b.ord === 0)) r.unsupported = true; // 월별 '매주 화요일'은 지원 밖
  }
  return r;
}

function untilOk(until, ms, civil) {
  if (!until) return true;
  if (until.mode === 'date') return civil.y * 10000 + civil.mo * 100 + civil.d <= until.key; // 그 날짜까지(포함)
  return ms <= until.ms;
}

// ── 달력 산술(벽시각 조각끼리만: 어느 시간대든 같은 날짜는 같은 요일이다) ──

const dayIndexOf = c => Date.UTC(c.y, c.mo - 1, c.d) / 86400000; // 1970-01-01(목) = 0
const dowOfIndex = i => (i + 4) % 7;                              // 일요일=0
function civilOfIndex(i) {
  const d = new Date(i * 86400000);
  return { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate() };
}
const stepMonths = (y, mo, k) => { const t = y * 12 + (mo - 1) + k; return [Math.floor(t / 12), (t % 12) + 1]; };

/** 그 달의 ord번째 요일(양수: 앞에서, 음수: 뒤에서). 없으면 null. */
function nthWeekdayOfMonth(y, mo, ord, dow) {
  const dim = daysInMonth(y, mo);
  if (ord > 0) {
    const first = dowOfIndex(dayIndexOf({ y, mo, d: 1 }));
    const d = 1 + ((dow - first + 7) % 7) + (ord - 1) * 7;
    return d <= dim ? d : null;
  }
  const last = dowOfIndex(dayIndexOf({ y, mo, d: dim }));
  const d = dim - ((last - dow + 7) % 7) + (ord + 1) * 7;
  return d >= 1 ? d : null;
}

/** DTSTART의 벽시각(c0)에서 시작해 올라가는 후보 발생 날짜(무한 제너레이터, 호출쪽에서 끊는다). */
function* ruleCandidates(r, c0) {
  const i0 = dayIndexOf(c0);
  if (r.freq === 'DAILY') {
    for (let k = 0; ; k += r.interval) yield civilOfIndex(i0 + k);
  } else if (r.freq === 'WEEKLY') {
    if (!r.byday) { for (let k = 0; ; k += 7 * r.interval) yield civilOfIndex(i0 + k); return; }
    const dows = new Set(r.byday.map(b => b.dow));
    const weekAnchor = i0 - ((dowOfIndex(i0) + 6) % 7); // DTSTART 주의 월요일
    for (let i = i0; ; i++) {
      const wk = i - ((dowOfIndex(i) + 6) % 7);
      if (((wk - weekAnchor) / 7) % r.interval === 0 && dows.has(dowOfIndex(i))) yield civilOfIndex(i);
    }
  } else if (r.freq === 'MONTHLY') {
    if (!r.byday) {
      for (let k = 0; ; k += r.interval) {
        const [y, mo] = stepMonths(c0.y, c0.mo, k);
        if (c0.d <= daysInMonth(y, mo)) yield { y, mo, d: c0.d }; // 짧은 달(31일 시작의 2월 등)은 건너뛴다
      }
    } else {
      for (let k = 0; ; k += r.interval) {
        const [y, mo] = stepMonths(c0.y, c0.mo, k);
        const days = [...new Set(r.byday.map(b => nthWeekdayOfMonth(y, mo, b.ord, b.dow)).filter(d => d != null && (k > 0 || d >= c0.d)))].sort((a, b) => a - b);
        for (const d of days) yield { y, mo, d };
      }
    }
  } else { // YEARLY
    for (let k = 0; ; k += r.interval) {
      const y = c0.y + k;
      if (c0.mo === 2 && c0.d === 29 && daysInMonth(y, 2) !== 29) continue; // 2월 29일 해마다 있는 건 아니다
      yield { y, mo: c0.mo, d: c0.d };
    }
  }
}

// ── parseICS ──

// DTSTART의 시간대·벽시각: 반복 확장은 이 벽시각을 기준으로 벌인다. 출력 형식에는 안 넣는다(WeakMap 보관).
const startZones = new WeakMap();

function buildEvent(props) {
  const ev = { uid: '', summary: '', location: '', description: '', start: null, end: null, allDay: false, rrule: null, exdates: [], recurrenceId: null, status: null };
  let startZone = null, startCivil = null;
  for (const p of props) {
    switch (p.name) {
      case 'UID': ev.uid = p.value.trim(); break;
      case 'SUMMARY': ev.summary = unescapeText(p.value); break;
      case 'LOCATION': ev.location = unescapeText(p.value); break;
      case 'DESCRIPTION': ev.description = unescapeText(p.value); break;
      case 'STATUS': ev.status = p.value.trim().toUpperCase() || null; break;
      case 'DTSTART': {
        const w = parseWhen(p.params, p.value);
        if (w) { ev.start = new Date(w.ms); ev.allDay = w.allDay; startZone = w.zone; startCivil = w.civil; }
        break;
      }
      case 'DTEND': { const w = parseWhen(p.params, p.value); if (w) ev.end = new Date(w.ms); break; }
      case 'RRULE': if (!ev.rrule) ev.rrule = parseRRule(p.value); break;
      case 'EXDATE':
        for (const v of p.value.split(',')) { const w = parseWhen(p.params, v); if (w) ev.exdates.push(new Date(w.ms)); }
        break;
      case 'RECURRENCE-ID': { const w = parseWhen(p.params, p.value); if (w) ev.recurrenceId = new Date(w.ms); break; }
      default: break; // 나머지 속성은 안 쓴다
    }
  }
  if (!ev.start || ev.status === 'CANCELLED') return null; // 시작 없음·취소는 결과에서 뺀다
  if (!ev.end) ev.end = ev.allDay ? new Date(ev.start.getTime() + 86400000) : ev.start; // DTEND 없는 종일은 하루
  if (startZone) startZones.set(ev, { zone: startZone, civil: startCivil });
  return ev;
}

/** .ics 텍스트 → 이벤트 목록. VEVENT만 읽고 VTIMEZONE·VALARM 등 다른 블록은 건너뛴다. */
function parseICS(text) {
  const events = [];
  let props = null, depth = 0; // depth: VEVENT 안의 중첩 블록(VALARM 등) 깊이
  for (const line of unfold(text)) {
    const u = line.trim().toUpperCase();
    if (!u) continue;
    if (props === null) {
      if (u === 'BEGIN:VEVENT') { props = []; depth = 0; }
      continue;
    }
    if (depth === 0 && u === 'END:VEVENT') {
      const ev = buildEvent(props);
      if (ev) events.push(ev);
      props = null;
      continue;
    }
    if (u.startsWith('BEGIN:')) { depth++; continue; }
    if (u.startsWith('END:')) { depth = Math.max(0, depth - 1); continue; }
    if (depth > 0) continue; // 중첩 블록 안은 버린다
    const p = parseProp(line);
    if (p) props.push(p);
  }
  return events;
}

// ── expandEvents ──

/** 반복 확장의 기준이 될 DTSTART 시간대·벽시각. WeakMap 밖(직렬화를 거친) 이벤트는
 *  시작 순간의 UTC 벽시각을 로컬로 해석해 근사한다. */
function zoneOfEvent(ev) {
  const z = startZones.get(ev);
  if (z) return z;
  const d = ev.start;
  return { zone: { mode: 'local' }, civil: { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds() } };
}

/** 이벤트 하나의 발생(시작 순간)을 오름차순으로 낸다. COUNT·UNTIL·범위 끝·1000 상한으로 끊는다. */
function* occurrencesOf(ev, rangeEndMs) {
  const { zone, civil } = zoneOfEvent(ev);
  const t = { h: civil.h, mi: civil.mi, s: civil.s };
  const durMs = (ev.end ? ev.end.getTime() : ev.start.getTime()) - ev.start.getTime();
  const r = ev.rrule;
  if (!r || r.unsupported || !r.freq) { yield { ms: ev.start.getTime(), durMs }; return; } // 지원 못 하는 규칙은 첫 발생만
  let produced = 0;
  for (const c of ruleCandidates(r, civil)) {
    const ms = civilToMs(zone, c.y, c.mo, c.d, t.h, t.mi, t.s);
    if (!untilOk(r.until, ms, c)) return;
    if (++produced > MAX_OCCURRENCES) return;
    yield { ms, durMs };
    if (r.count != null && produced >= r.count) return;
    if (ms >= rangeEndMs) return;
  }
}

const msOf = d => (d instanceof Date ? d.getTime() : typeof d === 'number' ? d : Date.parse(d));

/** 파싱된 이벤트 → [rangeStart, rangeEnd)와 겹치는 발생 목록(start 순). */
function expandEvents(events, rangeStart, rangeEnd) {
  const rs = msOf(rangeStart), re = msOf(rangeEnd);
  if (!Number.isFinite(rs) || !Number.isFinite(re) || re <= rs || !Array.isArray(events)) return [];
  // RECURRENCE-ID 수정본: 같은 uid의 그 발생(start가 일치)을 대체한다(수정본 자체는 아래에서 따로 나온다)
  const overrides = new Map();
  for (const ev of events) if (ev && ev.uid && ev.recurrenceId instanceof Date) overrides.set(`${ev.uid}|${ev.recurrenceId.getTime()}`, ev);
  const out = [];
  const push = (ev, startMs, endMs) => {
    if (!(endMs > rs && startMs < re)) return;
    out.push({ uid: ev.uid || '', summary: ev.summary || '', location: ev.location || '', start: new Date(startMs), end: new Date(endMs), allDay: ev.allDay === true });
  };
  for (const ev of events) {
    if (!ev || !(ev.start instanceof Date) || Number.isNaN(ev.start.getTime())) continue;
    if (ev.recurrenceId instanceof Date) { // 수정본: 이동한 시각 그대로 한 발생
      push(ev, ev.start.getTime(), (ev.end instanceof Date ? ev.end.getTime() : ev.start.getTime()));
      continue;
    }
    for (const occ of occurrencesOf(ev, re)) {
      if (ev.uid && overrides.has(`${ev.uid}|${occ.ms}`)) continue;
      if (ev.exdates.some(x => x instanceof Date && x.getTime() === occ.ms)) continue;
      push(ev, occ.ms, occ.ms + occ.durMs);
    }
  }
  out.sort((a, b) => a.start - b.start || (a.uid < b.uid ? -1 : a.uid > b.uid ? 1 : 0));
  return out;
}

module.exports = { parseICS, expandEvents, _internal: { unfold, parseProp, unescapeText, resolveTZ, zonedToUTC, nthWeekdayOfMonth, parseRRule } };
