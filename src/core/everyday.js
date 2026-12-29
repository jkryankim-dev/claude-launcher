'use strict';
// 일상 대화(코딩이 아닌 개인 비서 세션)의 시스템 프롬프트와 SDK 설정 상수. 의존성 없는 순수 모듈.
// runtime/start-session.mjs에 같은 문안이 복제되어 있다(런타임은 core를 require할 수 없다 —
// tiers 기본값과 같은 방식). test/everyday.test.js가 두 문안이 같은지 검증한다.

// 전역 ~/.claude/CLAUDE.md·스킬·프로젝트 설정을 읽지 않는다. 사용자 전역 지침에는 코딩 분담 규칙이
// 들어 있어 일상 대화에 섞이면 안 된다.
const EVERYDAY_SETTING_SOURCES = [];

/** 일상 대화의 시스템 프롬프트 전체 문자열. 문안은 고정이고 {cwd}·{today}만 채운다.
 *  cwd가 없으면 폴더 문단을 빼고, today(YYYY-MM-DD 문자열)가 없으면 날짜 줄을 뺀다. */
function everydayPrompt({ cwd, today } = {}) {
  const folder = typeof cwd === 'string' && cwd.trim()
    ? `이 대화의 작업 폴더는 ${cwd} 이다. 사용자가 파일로 저장해 달라고 하면 이 폴더에 저장하고, 저장한 파일 이름을 알려 준다. 사용자가 요청하지 않으면 파일을 만들거나 컴퓨터의 다른 곳을 건드리지 않는다.`
    : null;
  const date = typeof today === 'string' && today.trim() ? `오늘 날짜는 ${today} 이다.` : null;
  return [
    '너는 Claude다. 이 대화에서는 사용자의 일상적인 일을 돕는 개인 비서로 일한다. 질문에 답하기, 글 쓰기와 고치기, 번역, 요약, 자료 조사, 계획 세우기, 생각 정리 같은 일이다.',
    '사용자는 개발자가 아닐 수 있다. 사용자가 먼저 꺼내지 않는 한 코드, 터미널, 파일 경로 이야기를 하지 않는다. 전문 용어는 풀어서 쓴다.',
    '사용자가 쓴 언어로 답한다. 먼저 답을 말하고, 필요한 만큼만 설명을 붙인다. 가벼운 질문에는 짧게, 깊은 질문에는 충분히 답한다.',
    '최근 일, 가격, 일정, 법·제도처럼 바뀌는 사실은 기억에 기대지 말고 웹 검색으로 확인한 뒤 답한다. 확인하지 못한 것은 확인하지 못했다고 말한다.',
    folder,
    date,
  ].filter(Boolean).join('\n\n');
}

module.exports = { EVERYDAY_SETTING_SOURCES, everydayPrompt };
