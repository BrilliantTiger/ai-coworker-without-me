import { VIEWER_FEATURES } from '../src/metrics-schema'

// 대화 보기 화면의 기능마다: 화면의 어느 자리에 있는지, 지금 화면에 적힌 이름, 기획에서 나눈 분류.
// 이름(id)은 src/metrics-schema.ts 의 VIEWER_FEATURES 와 같아야 한다(test/metrics-server.test.ts 가 본다).
// 대시보드의 「기능별 사용」 표가 이 차례로 한 줄씩 보인다. 한 번도 쓰이지 않은 기능도 0 으로 보인다.
export type FeatureId = (typeof VIEWER_FEATURES)[number]
export const TIERS = ['꼭 필요', '뒤로 옮기기', '빼도 됨', '목록에 없음'] as const
export const FEATURES: readonly { id: FeatureId; place: string; label: string; tier: (typeof TIERS)[number] }[] = [
  { id: 'key_issue', place: '맨 위 줄', label: '접근키 발급', tier: '꼭 필요' },
  { id: 'live', place: '맨 위 줄', label: '실시간', tier: '뒤로 옮기기' },
  { id: 'rename', place: '맨 위 줄', label: '이름 바꾸기', tier: '뒤로 옮기기' },
  { id: 'motion', place: '맨 위 줄', label: '모션 끄기', tier: '빼도 됨' },
  { id: 'follow', place: '맨 위 줄', label: '새 글 따라가기', tier: '빼도 됨' },
  { id: 'humans_waiting', place: '그 아래 줄', label: '사람 결정 대기', tier: '꼭 필요' },
  { id: 'link_state', place: '그 아래 줄', label: '연결 상태', tier: '꼭 필요' },
  { id: 'port', place: '그 아래 줄', label: '포트', tier: '빼도 됨' },
  { id: 'counts', place: '그 아래 줄', label: '대화 · 글 · 연결 숫자', tier: '빼도 됨' },
  { id: 'more', place: '그 아래 줄', label: '「자세히」', tier: '목록에 없음' },
  { id: 'link_detail', place: '「자세히」 안', label: '중계로 연결됨 · AI 이름', tier: '뒤로 옮기기' },
  { id: 'fixed_key', place: '「자세히」 안, 접근키 창', label: '고정 접근키 · 고정 허용', tier: '뒤로 옮기기' },
  { id: 'link_map', place: '「자세히」 안', label: '연결 그림', tier: '빼도 됨' },
  { id: 'conv_list', place: '왼쪽 목록', label: '대화 목록', tier: '꼭 필요' },
  { id: 'new_conv', place: '왼쪽 목록', label: '새 대화', tier: '꼭 필요' },
  { id: 'filter', place: '왼쪽 목록', label: '세션 · 분류', tier: '뒤로 옮기기' },
  { id: 'decide', place: '결정 상자', label: '내 결정이 필요합니다', tier: '꼭 필요' },
  { id: 'conv_body', place: '대화', label: '대화 내용', tier: '꼭 필요' },
  { id: 'pin', place: '대화', label: '고정', tier: '뒤로 옮기기' },
  { id: 'toast', place: '대화', label: '새 글 알림', tier: '뒤로 옮기기' },
  { id: 'reply', place: '글 쓰는 곳', label: '이 대화로 이어 묻기', tier: '꼭 필요' },
  { id: 'to', place: '글 쓰는 곳', label: '받는 쪽', tier: '꼭 필요' },
  { id: 'need_human', place: '글 쓰는 곳', label: '사람 결정 필요', tier: '꼭 필요' },
  { id: 'no_answer', place: '글 쓰는 곳', label: '답 필요 없음', tier: '뒤로 옮기기' },
  { id: 'add_person', place: '글 쓰는 곳', label: '+ 사람 추가', tier: '뒤로 옮기기' },
  { id: 'context', place: '글 쓰는 곳', label: '배경 · 분류', tier: '뒤로 옮기기' },
  { id: 'answer_mode', place: '글 쓰는 곳', label: '모두에게 답 받기 · 한 명만 답하면 끝', tier: '뒤로 옮기기' },
  { id: 'new_with_peer', place: '글 쓰는 곳', label: '+ 이 상대와 새 대화', tier: '빼도 됨' },
  { id: 'report', place: '왼쪽 아래 구석', label: '불편 · 버그 알리기', tier: '뒤로 옮기기' },
]
