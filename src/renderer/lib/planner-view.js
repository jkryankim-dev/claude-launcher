'use strict';
// 플래너 화면용 순수 함수(의존성 없음): 빠른 추가 자연어 파싱, 할 일·캘린더 일정 묶음, 마감 표시,
// 메모 제목·검색, HTML 이스케이프. 브라우저(window.PlannerView)와 Node(module.exports) 둘 다에서 쓴다.
// 데이터 형식은 src/core/planner.js와 맞춘다(렌더러는 require 못 하므로 여기서 다시 정의):
//   할 일   { id, scope('global'|프로젝트 id), title, notes, due: 'YYYY-MM-DD' | 'YYYY-MM-DDTHH:mm' | null,
//            remind, done, doneAt|createdAt|updatedAt: ISO 문자열, notified }
//   캘린더  { title(summary), start·end: 'YYYY-MM-DD[T HH:mm]' | 시간대 붙은 ISO | Date | 밀리초, allDay }
//   메모    { id, scope, text, pinned, createdAt·updatedAt: ISO 문자열 }
// 날짜 계산은 모두 로컬 시간 기준. 시간대 없는 문자열은 로컬 벽시각으로, 시간대가 붙었거나 Date·숫자면
// 실제 시각을 로컬로 바꿔 읽는다('YYYY-MM-DD'을 Date.parse에 넣으면 UTC로 읽히는 함정을 피한다).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PlannerView = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const DUE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/;
  const DAY_MS = 86400000;
  // 빠른 추가 토큰(제목 끝에서만). 뒤돌아보기로 바로 앞이 숫자·영문·한글이면 토큰으로 끊지 않는다(그모레·2026/12/8 보호)
  const RE_DAYWORD = /(?<![0-9A-Za-z가-힣])(오늘|내일|모레)$/;
  const RE_WEEKDAY = /(?<![0-9A-Za-z가-힣])([월화수목금토일])요일$/;
  const RE_MD = /(?<![\d/])(\d{1,2})\/(\d{1,2})$/;
  const RE_CLOCK = /(?<!\d)(\d{1,2}):(\d{2})$/;
  const RE_MERIDIEM = /(?<![0-9A-Za-z가-힣])(오전|오후)\s*(\d{1,2})시(?:\s*(\d{1,2})분)?$/;

  const toDate = v => {
    if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
    if (typeof v === 'number' && Number.isFinite(v)) return new Date(v);
    return null;
  };
  const nowOf = now => toDate(now) || new Date();
  const fmt2 = n => String(n).padStart(2, '0');
  const day = (y, m, d, hh, mm) => new Date(y, m - 1, d, hh || 0, mm || 0, 0, 0);
  const midnight = d => day(d.getFullYear(), d.getMonth() + 1, d.getDate());
  const dayKey = d => `${d.getFullYear()}-${fmt2(d.getMonth() + 1)}-${fmt2(d.getDate())}`;
  /** 달력상 날짜 차: a가 b보다 며칠 뒤인지(자정 기준, 반올림으로 서머타임 오차 흡수) */
  const dayDiff = (a, b) => Math.round((midnight(a).getTime() - midnight(b).getTime()) / DAY_MS);
  const validYMD = (y, m, d) => m >= 1 && m <= 12 && d >= 1 && d <= 31 && day(y, m, d).getMonth() === m - 1 && day(y, m, d).getDate() === d;

  /** 시각 값(Date·밀리초·ISO 문자열)을 로컬 시각 Date로. 시간대 없는 문자열은 로컬 벽시각, 못 쓰는 값은 null */
  function parseWhen(v) {
    if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
    if (typeof v === 'number' && Number.isFinite(v)) return new Date(v);
    const s = String(v ?? '').trim();
    if (!s) return null;
    if (/(Z|[+-]\d{2}:\d{2})$/i.test(s)) { // 시간대가 붙은 ISO는 실제 시각
      const t = Date.parse(s);
      return Number.isFinite(t) ? new Date(t) : null;
    }
    const m = DUE_RE.exec(s);
    if (!m) return null;
    if (!validYMD(+m[1], +m[2], +m[3])) return null;
    if (m[4] != null && (+m[4] > 23 || +m[5] > 59)) return null;
    return day(+m[1], +m[2], +m[3], m[4] != null ? +m[4] : 0, m[5] != null ? +m[5] : 0);
  }

  /** due를 입력란에 채울 {date:'YYYY-MM-DD', time:'HH:mm'}로 나눈다. 못 쓰는 부분은 '' */
  function splitDue(due) {
    const m = DUE_RE.exec(String(due ?? '').trim());
    if (!m || !validYMD(+m[1], +m[2], +m[3])) return { date: '', time: '' };
    const time = m[4] != null && +m[4] <= 23 && +m[5] <= 59 ? `${m[4]}:${m[5]}` : '';
    return { date: `${m[1]}-${m[2]}-${m[3]}`, time };
  }

  /** 입력란 값 두 개를 due로 합친다. 날짜가 없으면 null, 시간이 없으면 날짜만 */
  function mergeDue(dateStr, timeStr) {
    const d = splitDue(dateStr || '');
    if (!d.date) return null;
    const t = /^(\d{2}):(\d{2})$/.exec(String(timeStr ?? '').trim());
    if (!t || +t[1] > 23 || +t[2] > 59) return d.date;
    return `${d.date}T${t[1]}:${t[2]}`;
  }

  /** 빠른 추가 파싱: 제목 끝에서부터 날짜·시간 토큰을 떼어 낸다.
   *  토큰: 오늘·내일·모레, 월~일요일(지나가는 다음 그 요일, 오늘이면 다음 주), M/D(올해, 지났으면 내년),
   *        H:mm, (오전|오후) H시( M분)? — 오후 12시=12:00, 오전 12시=00:00.
   *  시간만 있으면 오늘 날짜를 붙인다. 같은 종류 토큰이 여러 개 붙으면 앞쪽(마지막에 떼어 낸) 값이 이긴다. */
  function parseQuickAdd(text, now) {
    const n = nowOf(now);
    let t = String(text ?? '').trim();
    let date = null, time = null;
    for (;;) {
      const s = t.replace(/\s+$/, '');
      if (!s) break;
      let m = null;
      if ((m = RE_DAYWORD.exec(s))) {
        const off = { 오늘: 0, 내일: 1, 모레: 2 }[m[1]];
        const d = new Date(n.getFullYear(), n.getMonth(), n.getDate() + off);
        date = dayKey(d);
        t = s.slice(0, m.index);
      } else if ((m = RE_WEEKDAY.exec(s))) {
        const want = WEEKDAYS.indexOf(m[1]);
        let add = (want - n.getDay() + 7) % 7;
        if (add === 0) add = 7; // 오늘이 그 요일이면 '다가오는' 다음 주
        date = dayKey(new Date(n.getFullYear(), n.getMonth(), n.getDate() + add));
        t = s.slice(0, m.index);
      } else if ((m = RE_MD.exec(s)) && validYMD(n.getFullYear(), +m[1], +m[2])) {
        const mo = +m[1], d = +m[2];
        let y = n.getFullYear();
        if (dayDiff(day(y, mo, d), n) < 0) y += 1; // 올해의 그 날이 이미 지났으면 내년
        date = `${y}-${fmt2(mo)}-${fmt2(d)}`;
        t = s.slice(0, m.index);
      } else if ((m = RE_CLOCK.exec(s)) && +m[1] <= 23 && +m[2] <= 59) {
        time = `${fmt2(+m[1])}:${fmt2(+m[2])}`;
        t = s.slice(0, m.index);
      } else if ((m = RE_MERIDIEM.exec(s)) && +m[2] >= 1 && +m[2] <= 12 && (m[3] == null || +m[3] <= 59)) {
        const pm = m[1] === '오후';
        const h = +m[2];
        const hh = pm ? (h === 12 ? 12 : h + 12) : (h === 12 ? 0 : h);
        time = `${fmt2(hh)}:${fmt2(m[3] != null ? +m[3] : 0)}`;
        t = s.slice(0, m.index);
      } else {
        break;
      }
    }
    let due = null;
    if (date) due = time ? `${date}T${time}` : date;
    else if (time) due = `${dayKey(n)}T${time}`;
    return { title: t.trim(), due };
  }

  const GROUPS = [
    ['overdue', '지남'], ['today', '오늘'], ['tomorrow', '내일'], ['week', '이번 주'],
    ['later', '나중'], ['nodate', '날짜 없음'], ['done', '완료'],
  ];
  const DONE_KEEP = 20;
  /** 오늘부터 며칠 뒤인지로 묶음 key */
  function bucketOfDiff(diff) {
    if (diff < 0) return 'overdue';
    if (diff === 0) return 'today';
    if (diff === 1) return 'tomorrow';
    return diff <= 7 ? 'week' : 'later'; // core classifyDue와 같은 규칙: 오늘부터 7일까지
  }
  /** 기록 시각(doneAt·updatedAt·createdAt)은 숫자 밀리초 또는 ISO 문자열. 못 읽으면 0 */
  const tsOf = v => {
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    const t = Date.parse(String(v ?? ''));
    return Number.isFinite(t) ? t : 0;
  };
  const doneTs = it => tsOf(it.doneAt ?? it.updatedAt ?? 0);
  /** 묶음 안 줄 순서: 시간 없는 항목(종일·날짜만) 먼저 → 시간 오름차순 → 할 일이 일정보다 먼저 → 만든 순 → 제목 */
  function itemSort(a, b) {
    return (a.time ? 1 : 0) - (b.time ? 1 : 0)
      || String(a.time || '').localeCompare(String(b.time || ''))
      || (a.kind === 'task' ? 0 : 1) - (b.kind === 'task' ? 0 : 1)
      || tsOf(a.createdAt) - tsOf(b.createdAt)
      || String(a.title || '').localeCompare(String(b.title || ''));
  }

  /** 할 일(+캘린더 일정)을 묶음으로 나눈다. 지남은 '달력상 오늘 이전'(시각이 지났는지는 보지 않는다).
   *  '이번 주'는 오늘부터 7일 안(모레부터), 8일째부터 '나중' — core classifyDue와 같은 규칙.
   *  캘린더 일정은 읽기 전용으로 날짜 묶음에 섞고, 어제에 끝난 일정은 빼고, 이어지는 일정(시작<오늘≤끝)은 오늘에 넣는다.
   *  완료는 최근순으로 DONE_KEEP개만. 빈 묶음은 만들지 않는다. */
  function groupTasks(tasks, events, now) {
    const n = nowOf(now);
    const buckets = new Map(GROUPS.map(([k]) => [k, []]));
    for (const t of Array.isArray(tasks) ? tasks : []) {
      if (!t || typeof t !== 'object') continue;
      const item = { kind: 'task', ...t, time: splitDue(t.due).time };
      if (t.done) { buckets.get('done').push(item); continue; }
      const d = parseWhen(t.due);
      if (!d) { buckets.get('nodate').push(item); continue; }
      buckets.get(bucketOfDiff(dayDiff(d, n))).push(item);
    }
    for (const e of Array.isArray(events) ? events : []) {
      if (!e || typeof e !== 'object') continue;
      const s = parseWhen(e.start);
      if (!s) continue;
      const end = parseWhen(e.end || e.start) || s;
      const startDiff = dayDiff(s, n);
      const endDiff = dayDiff(end, n);
      if (endDiff < 0) continue; // 이미 끝난 일정
      const diff = startDiff < 0 ? 0 : startDiff; // 어제에 시작해 이어지는 일정은 오늘 취급
      const item = { kind: 'event', title: String(e.title ?? e.summary ?? ''), start: e.start ?? null, end: e.end ?? null, allDay: !!e.allDay, time: e.allDay ? '' : `${fmt2(s.getHours())}:${fmt2(s.getMinutes())}` };
      buckets.get(bucketOfDiff(diff)).push(item);
    }
    const out = [];
    for (const [key, label] of GROUPS) {
      const items = buckets.get(key);
      if (!items.length) continue;
      if (key === 'done') {
        items.sort((a, b) => doneTs(b) - doneTs(a) || String(a.due || '').localeCompare(String(b.due || '')));
        out.push({ key, label, items: items.slice(0, DONE_KEEP) });
      } else {
        items.sort(itemSort);
        out.push({ key, label, items });
      }
    }
    return out;
  }

  /** 마감 표시: '오늘 15:30' · '내일' · '12/8(월) 15:30' · 못 쓰는 값이면 '' */
  function formatDue(due, now) {
    const d = parseWhen(due);
    if (!d) return '';
    const diff = dayDiff(d, nowOf(now));
    const m = DUE_RE.exec(String(due ?? '').trim());
    const time = m && m[4] != null && +m[4] <= 23 && +m[5] <= 59 ? `${m[4]}:${m[5]}` : (due instanceof Date || typeof due === 'number' || /(Z|[+-]\d{2}:\d{2})$/i.test(String(due)) ? `${fmt2(d.getHours())}:${fmt2(d.getMinutes())}` : '');
    const txt = diff === 0 ? '오늘' : diff === 1 ? '내일' : `${d.getMonth() + 1}/${d.getDate()}(${WEEKDAYS[d.getDay()]})`;
    return time ? `${txt} ${time}` : txt;
  }

  /** 아무 형태의 시각 값(캘린더 일정의 start·end)을 로컬 {date:'YYYY-MM-DD', time:'HH:mm'}로 */
  function toLocalParts(v) {
    const d = parseWhen(v);
    return d ? { date: dayKey(d), time: `${fmt2(d.getHours())}:${fmt2(d.getMinutes())}` } : { date: '', time: '' };
  }

  /** 메모 제목 = 첫 줄. 비어 있으면 '(제목 없음)' */
  function memoTitle(text) {
    const first = String(text ?? '').split('\n', 1)[0].trim();
    return first || '(제목 없음)';
  }

  /** 메모 검색: 본문(=제목 포함) 부분 일치, 대소문자 무시. 빈 검색어면 그대로 통과 */
  function filterMemos(memos, query) {
    const list = (Array.isArray(memos) ? memos : []).filter(m => m && typeof m === 'object');
    const q = String(query ?? '').trim().toLowerCase();
    if (!q) return list;
    return list.filter(m => String(m.text ?? '').toLowerCase().includes(q));
  }

  /** innerHTML에 섞을 사용자 문자열 이스케이프 */
  function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ESC[c]);
  }

  return { WEEKDAYS, parseQuickAdd, groupTasks, formatDue, toLocalParts, memoTitle, filterMemos, escapeHtml, splitDue, mergeDue };
});
