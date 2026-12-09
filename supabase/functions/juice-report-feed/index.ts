// @ts-nocheck
// juice-report-feed — 착즙팀 포털이 부르는 읽기 전용 함수
// 착즙공정일보(FRM-009) 「가. 작업 현황」 칸 값을 날짜별로 내보냄 (착즙실 현황판의 가동 · 일시정지 · 종료 표시용)
//
// · Verify JWT: 끔(OFF) — 대신 헤더 x-link-token 을 Secrets 의 JUICE_REPORT_TOKEN 과 비교
// · 토큰 값은 코드 · 채팅에 넣지 않음 (Supabase → Edge Functions → Secrets 에만)
// · 읽기만 함 (docs 표를 바꾸지 않음)
//
// 요청: POST { "kind": "juice-report", "date": "YYYY-MM-DD" }
// 응답: { date, updated_at, docs, grid }   · 그날 일보가 없으면 { date, grid: null }
import { createClient } from 'jsr:@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, x-link-token',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (b, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8' } });

// 길이가 같으면 끝까지 비교 (시간 차로 토큰을 알아내지 못하게)
const same = (a, b) => {
  const x = new TextEncoder().encode(a || ''), y = new TextEncoder().encode(b || '');
  if (x.length !== y.length) return false;
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
  return d === 0;
};

// 보내는 칸: 작업 현황 시간 칸 · 빈쿠커 · WT · 멸균 호기 · 품명
const KEEP = /^(ax[1-4]_\d{1,2}|bk[1-4]|wt[1-4]|ms[1-4]|nm[1-4])$/;
const pad = (n) => String(+n).padStart(2, '0');

// 일지 날짜: 작성일(pdate) → 없으면 양식의 년 · 월 · 일 칸
const dateOf = (d) => {
  const p = d?.data?.pdate;
  if (p) return String(p).slice(0, 10);
  const g = d?.data?.grid || {};
  return g.dY && g.dM && g.dD ? `${g.dY}-${pad(g.dM)}-${pad(g.dD)}` : '';
};
// 휴지통 · 완전삭제 · 합쳐서 정리된 사본은 빼기
const alive = (b) => b && !b._purged && !b.deletedAt && !b.mergedInto;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'POST로 불러 주세요.' }, 405);

  const token = Deno.env.get('JUICE_REPORT_TOKEN');
  if (!token) return json({ error: '토큰이 설정되지 않았습니다.' }, 500);
  if (!same(req.headers.get('x-link-token') || '', token)) return json({ error: '토큰이 맞지 않습니다.' }, 401);

  const { date } = await req.json().catch(() => ({}));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return json({ error: 'date는 YYYY-MM-DD 형식이어야 합니다.' }, 400);

  const db = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });
  const formId = Deno.env.get('JUICE_FORM_ID') || 'f9';

  // 그 날짜(pdate) 일보를 바로 찾음 — 지난 날짜를 물어도 빠지지 않게
  const q1 = await db.from('docs').select('body,deleted,srv_at')
    .eq('body->>formId', formId).eq('deleted', false).eq('body->data->>pdate', date).limit(50);
  if (q1.error) return json({ error: q1.error.message }, 500);
  let rows = q1.data || [];

  // 작성일(pdate)이 비어 있는 예전 일지: 최근 것에서 년 · 월 · 일 칸으로 찾음
  if (!rows.length) {
    const q2 = await db.from('docs').select('body,deleted,srv_at')
      .eq('body->>formId', formId).eq('deleted', false).order('srv_at', { ascending: false }).limit(300);
    if (q2.error) return json({ error: q2.error.message }, 500);
    rows = (q2.data || []).filter((r) => !r.body?.data?.pdate);
  }

  // 오전 · 오후 근무조 여러 장이면 칸마다 합침 (같은 칸은 나중에 저장한 값)
  const docs = rows.map((r) => r.body).filter((b) => alive(b) && dateOf(b) === date)
    .sort((a, b) => String(a.updatedAt || '').localeCompare(String(b.updatedAt || '')));
  if (!docs.length) return json({ date, grid: null });

  const grid = {};
  for (const d of docs) {
    for (const [k, v] of Object.entries(d.data?.grid || {})) {
      if (KEEP.test(k) && v != null && String(v).trim() !== '') grid[k] = String(v).trim();
    }
  }
  return json({ date, updated_at: docs[docs.length - 1].updatedAt || null, docs: docs.length, grid });
});
