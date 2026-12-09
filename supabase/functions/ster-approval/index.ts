// @ts-nocheck
// ster-approval — 멸균팀 포털 → 부문포털 결재 입구 (서버끼리만)
// 멸균팀 일지(HACCP · Aseptic · CIP · 근무일보 · 점검표 · 업무일지)를 부문포털 결재함에 올리고, 결재 상태를 돌려줌
//
// · Verify JWT: 끔(OFF) — 대신 헤더 x-link-token 을 Secrets 의 STER_APPROVAL_TOKEN 과 비교
// · 토큰 값은 코드 · 문서 · 채팅에 넣지 않음 (Supabase → Edge Functions → Secrets 에만)
// · 결재선(가공1팀 팀장 → 부문장)과 팀장 알림은 부문포털 화면이 정함 — 여기서는 「작성자가 올린 일지」로만 넣음
//
// 요청 (POST, JSON)
//  1) 올리기 · 다시 올리기
//     { "action":"submit", "externalId":"...", "kind":"haccp|aseptic|cip|work|check|journal", "date":"YYYY-MM-DD",
//       "title":"...", "writer":"ys20190001", "values":{ "항목":"값", ... } 또는 [{"k":"항목","v":"값"}, ...], "test":true }
//     · (권장) "form":"FRM-019" — 부문포털에 있는 멸균팀 양식(Word 양식 그대로)으로 그림. 이때 values 의 k 는 그 양식의 칸 이름(예: a19_prod)
//       kind 는 form 에서 정해지므로 빼도 됨. 칸 목록: _share/멸균팀_양식_칸목록
//     · (선택) "layout": 양식 그림 위에 값을 얹어 보여 주고 인쇄 — 없으면 값 표로 보여 줌
//       { "ratio":1.414, "pages":[{ "img":"https://…/양식.png", "fields":[{ "k":"항목", "x":12.5, "y":20, "w":8, "h":3, "size":9, "align":"center" }] }],
//         "signs":{ "writer":{x,y,w,h,page}, "review":{…}, "approve":{…} } }   (x·y·w·h 는 그림 가로·세로의 %, size 는 pt)
//       다시 올릴 때 layout 을 빼면 전에 받은 layout 을 그대로 씀
//     → { ok, docId, url, status, updated }
//     같은 externalId 로 다시 보내면: 반려된 문서(또는 아직 결재함에 들어가기 전 문서)만 고쳐서 다시 올림 · 결재 중 · 결재 끝난 문서는 409
//  2) 상태 조회
//     { "action":"status", "externalIds":["...", ...] }  (최대 100건)
//     → { items:[{ externalId, docId, status, test, lead, head, reject, updatedAt }] }
//     status: wait_lead(팀장 결재 대기) · wait_head(부문장 결재 대기) · approved(결재 완료) · rejected(반려) · none(없음)
//  3) 시험 문서 일괄 삭제
//     { "action":"deleteTest" } → { deleted: n }   (test:true 로 올린 문서만)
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

const KINDS = { haccp: 'HACCP 일보', aseptic: 'Aseptic 일보', cip: 'CIP 일보', work: '근무일보', check: '점검표', journal: '업무일지' };
// 부문포털에 남아 있는 멸균팀 양식(Word 양식 그대로) — form 으로 고르면 칸 이름(k)에 값만 받아 그 양식으로 그림
const FORMS = {
  'FRM-016': ['journal', '멸균 파트 업무 일지'], 'FRM-017': ['cip', 'CIP 및 살균 작업 일보 (멸균실)'],
  'FRM-018': ['check', '위생·안전관리 점검표'], 'FRM-022': ['check', '일일 작업 체크리스트'],
  'FRM-019': ['aseptic', 'Aseptic 일보 (1~4호기)'], 'FRM-020': ['aseptic', 'Aseptic 일보 (5·6호기)'],
  'FRM-066': ['work', '근무일보 (가공1팀)'], 'FRM-070': ['work', '근무일보 (가공1팀 계량반)'],
  'FRM-021': ['haccp', 'HACCP 일보 [1] 멸균기 1,2(우유)'], 'FRM-029': ['haccp', 'HACCP 일보 [2] 멸균기 1,2(가공유)'],
  'FRM-030': ['haccp', 'HACCP 일보 [3] 멸균기 1,2(두유)'], 'FRM-031': ['haccp', 'HACCP 일보 [4] 멸균기 1,2(음료)'],
  'FRM-032': ['haccp', 'HACCP 일보 [5] 멸균기 3(우유)'], 'FRM-033': ['haccp', 'HACCP 일보 [6] 멸균기 3(음료)'],
  'FRM-034': ['haccp', 'HACCP 일보 [7] 멸균기 4(우유)'], 'FRM-035': ['haccp', 'HACCP 일보 [8] 멸균기 4(두유)'],
  'FRM-036': ['haccp', 'HACCP 일보 [9] 멸균기 4(음료)'], 'FRM-037': ['haccp', 'HACCP 일보 [10] 멸균기 4(직접)'],
  'FRM-038': ['haccp', 'HACCP 일보 [11] 멸균기 5(우유)'], 'FRM-039': ['haccp', 'HACCP 일보 [12] 멸균기 5(두유)'],
  'FRM-040': ['haccp', 'HACCP 일보 [13] 멸균기 5(음료)'],
};
const KEY = /^[A-Za-z0-9_]{1,60}$/;
const MAXV = 1000; // 항목 개수 한도 (한 달 점검표 510개 → 넉넉히)
const EXT_ID = /^[A-Za-z0-9_.:\-]{1,100}$/;
const EMP = /^ys\d{8}$/i;
const PORTAL = (Deno.env.get('PORTAL_URL') || 'https://ysmcavoy0104-hash.github.io/yonsei-dairy-portal/').replace(/\/?$/, '/');

// externalId → 부문포털 문서 번호 (항상 같은 번호 · 같은 일지가 두 장 생기지 않게)
const docIdOf = async (ext) => {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('ster|' + ext));
  return 'ster-' + [...new Uint8Array(h)].slice(0, 10).map((b) => b.toString(16).padStart(2, '0')).join('');
};
const alive = (b) => b && !b._purged && !b.deletedAt && !b.mergedInto && b.status !== 'deleted';

// 값 목록 정리: { 항목: 값 } 또는 [{k, v}] → [{k, v}] (순서 유지)
const cleanValues = (v) => {
  let L = [];
  if (Array.isArray(v)) L = v.map((x) => ({ k: x?.k ?? x?.key ?? x?.label, v: x?.v ?? x?.value }));
  else if (v && typeof v === 'object') L = Object.entries(v).map(([k, x]) => ({ k, v: x }));
  else return null;
  L = L.filter((x) => x.k != null && String(x.k).trim() !== '')
    .map((x) => ({ k: String(x.k).slice(0, 200), v: x.v == null ? '' : (typeof x.v === 'object' ? JSON.stringify(x.v) : String(x.v)).slice(0, 2000) }));
  return L.length > MAXV ? null : L;
};

// 양식 그림 + 칸 위치(%) 정리 — 없으면 null(표로 보여 줌), 잘못되면 { err }
const IMG = /^(https:\/\/[^\s"'<>()\\]{1,1000}|[A-Za-z0-9_\-\/]{1,200}\.(png|jpe?g|webp|svg))$/i;
const num = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n * 1000) / 1000)) : d; };
const boxOf = (b) => ({ x: num(b.x, 0, 100, 0), y: num(b.y, 0, 100, 0), w: num(b.w, 0, 100, 10), h: num(b.h, 0, 100, 3) });
const cleanLayout = (l) => {
  if (l == null) return null;
  if (typeof l !== 'object') return { err: 'layout은 객체여야 합니다.' };
  const P = Array.isArray(l.pages) ? l.pages : [l];
  if (!P.length || P.length > 31) return { err: 'layout.pages는 1~31쪽이어야 합니다.' };
  let nf = 0;
  const pages = [];
  for (const pg of P) {
    const img = String(pg?.img || '');
    if (!IMG.test(img)) return { err: 'layout 그림(img)은 https:// 주소이거나 부문포털 안 그림 파일 경로여야 합니다.' };
    const F = Array.isArray(pg.fields) ? pg.fields : [];
    nf += F.length;
    if (nf > 2000) return { err: 'layout 칸(fields)은 모두 2000개 이하여야 합니다.' };
    pages.push({
      img,
      fields: F.filter((f) => f && f.k != null && String(f.k) !== '').map((f) => ({
        k: String(f.k).slice(0, 200), ...boxOf(f), size: num(f.size, 4, 30, 9),
        align: ['left', 'center', 'right'].includes(f.align) ? f.align : 'center',
      })),
    });
  }
  const out = { ratio: num(l.ratio, 0.5, 2.5, 1.414), pages };
  if (l.signs && typeof l.signs === 'object') {
    const sg = {};
    for (const k of ['writer', 'review', 'approve'])
      if (l.signs[k]) sg[k] = { ...boxOf(l.signs[k]), page: num(l.signs[k].page, 0, pages.length - 1, 0) };
    if (Object.keys(sg).length) out.signs = sg;
  }
  return out;
};

const stepOut = (s) => (s ? { name: s.name || '', status: s.st || 'wait', by: s.by || '', at: s.at || '' } : null);
const statusOf = (b) => {
  if (!b || !alive(b)) return 'none';
  const A = b.ap2;
  if (!A) return 'wait_lead';          // 올라왔고, 부문포털 화면이 결재선을 붙이기 직전
  if (A.stage === 'reject') return String(b.apSub || '') > String(A.rejAt || '') ? 'wait_lead' : 'rejected'; // 반려 뒤 다시 올림 → 포털이 결재선을 다시 붙이기 전까지도 대기로
  if (A.stage === 'done') return 'approved';
  if (A.stage === 'head') return 'wait_head';
  return 'wait_lead';
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'POST로 불러 주세요.' }, 405);

  const token = Deno.env.get('STER_APPROVAL_TOKEN');
  if (!token) return json({ error: '토큰이 설정되지 않았습니다.' }, 500);
  if (!same(req.headers.get('x-link-token') || '', token)) return json({ error: '토큰이 맞지 않습니다.' }, 401);

  const raw = await req.text();
  if (raw.length > 500_000) return json({ error: '요청이 너무 큽니다 (500KB 이하).' }, 413);
  let p = {};
  try { p = JSON.parse(raw || '{}'); } catch { return json({ error: 'JSON 형식이 아닙니다.' }, 400); }

  // 서버 키: 예전 SUPABASE_SERVICE_ROLE_KEY(곧 없어질 예정) → 없으면 새 SUPABASE_SECRET_KEYS(JSON)의 첫 키
  let key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  if (!key) { try { const o = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') || '{}'); key = o.default || Object.values(o)[0] || ''; } catch { key = ''; } }
  if (!key) return json({ error: '서버 키를 찾지 못했습니다.' }, 500);
  const db = createClient(Deno.env.get('SUPABASE_URL'), key, { auth: { persistSession: false } });
  const now = new Date().toISOString();

  /* ───── 상태 조회 ───── */
  if (p.action === 'status') {
    const ids = Array.isArray(p.externalIds) ? p.externalIds.map(String) : [];
    if (!ids.length || ids.length > 100 || !ids.every((x) => EXT_ID.test(x))) return json({ error: 'externalIds는 1~100건의 문서 번호 목록이어야 합니다.' }, 400);
    const map = {};
    for (const e of ids) map[await docIdOf(e)] = e;
    const r = await db.from('docs').select('id,body,deleted').in('id', Object.keys(map));
    if (r.error) return json({ error: r.error.message }, 500);
    const byId = {};
    for (const row of r.data || []) byId[row.id] = row.deleted ? null : row.body;
    const items = Object.entries(map).map(([docId, externalId]) => {
      const b = byId[docId], st = statusOf(b);
      if (st === 'none') return { externalId, docId: null, status: 'none' };
      const A = b.ap2 || {}, rs = A.stage === 'reject' ? [A.lead, A.head].find((s) => s && s.st === 'reject') : null;
      return {
        externalId, docId, url: PORTAL + '#/doc/' + docId, status: st, test: !!b.ext?.test,
        lead: stepOut(A.lead), head: stepOut(A.head),
        reject: rs ? { by: rs.by || '', at: rs.at || A.rejAt || '', reason: rs.why || '' } : null,
        updatedAt: b.updatedAt || '',
      };
    });
    return json({ items });
  }

  /* ───── 시험 문서 일괄 삭제 ───── */
  if (p.action === 'deleteTest') {
    const r = await db.from('docs').select('id,body').eq('deleted', false).eq('body->ext->>src', 'ster').eq('body->ext->>test', 'true').limit(1000);
    if (r.error) return json({ error: r.error.message }, 500);
    const rows = (r.data || []).map((x) => ({ id: x.id, body: { id: x.id, _purged: true, updatedAt: now }, deleted: true }));
    for (let i = 0; i < rows.length; i += 100) {
      const u = await db.from('docs').upsert(rows.slice(i, i + 100), { onConflict: 'id' });
      if (u.error) return json({ error: u.error.message, deleted: i }, 500);
    }
    return json({ deleted: rows.length });
  }

  /* ───── 올리기 · 다시 올리기 ───── */
  if (p.action !== 'submit') return json({ error: 'action은 submit · status · deleteTest 중 하나여야 합니다.' }, 400);
  const form = String(p.form || '').trim().toUpperCase(), FM = form ? FORMS[form] : null;
  const ext = String(p.externalId || ''), kind = FM ? FM[0] : String(p.kind || '').toLowerCase(), date = String(p.date || '');
  const emp = String(typeof p.writer === 'object' ? p.writer?.empNo || '' : p.writer || '').trim().toLowerCase();
  const test = p.test === true, values = cleanValues(p.values), layout = cleanLayout(p.layout);
  let title = String(p.title || '').trim().slice(0, 200);
  if (!EXT_ID.test(ext)) return json({ error: 'externalId는 영문 · 숫자 · _ . : - 로 된 100자 이하여야 합니다.' }, 400);
  if (form && !FM) return json({ error: 'form은 ' + Object.keys(FORMS).join(' · ') + ' 중 하나여야 합니다.' }, 400);
  if (!KINDS[kind]) return json({ error: 'kind는 ' + Object.keys(KINDS).join(' · ') + ' 중 하나여야 합니다.' }, 400);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(Date.parse(date))) return json({ error: 'date는 YYYY-MM-DD 형식이어야 합니다.' }, 400);
  if (!EMP.test(emp)) return json({ error: 'writer는 ys + 숫자 8자리 사번이어야 합니다.' }, 400);
  if (!values) return json({ error: 'values는 {항목: 값} 또는 [{k, v}] 목록(' + MAXV + '개 이하)이어야 합니다.' }, 400);
  if (layout?.err) return json({ error: layout.err }, 400);
  // form 을 고르면 values 의 k 는 그 양식의 칸 이름 → grid { 칸 이름: 값 }
  let grid = null;
  if (FM) {
    const bad = values.find((x) => !KEY.test(x.k));
    if (bad) return json({ error: 'form을 쓸 때 values의 k는 양식 칸 이름(영문 · 숫자 · _)이어야 합니다: ' + bad.k }, 400);
    grid = Object.create(null);  // __proto__ 같은 이름도 그냥 칸 이름으로
    for (const x of values) grid[x.k] = x.v;
    // 양식 머리의 「일시 : ____년 __월 __일 __요일」 — 따로 안 보내면 date 로 채움
    const [Y, M, D] = date.split('-').map(Number);
    if (!grid.dY) grid.dY = String(Y);
    if (!grid.dM) grid.dM = String(M);
    if (!grid.dD) grid.dD = String(D);
    if (!grid.dow) grid.dow = '일월화수목금토'[new Date(Date.UTC(Y, M - 1, D)).getUTCDay()];
  }
  if (!title) title = date + ' ' + (FM ? FM[1] : KINDS[kind]);
  if (!/멸균/.test(title)) title = '[멸균] ' + title;     // 부문포털 화면에서 멸균 일지로 알아보게
  if (test) title = '[시험] ' + title;

  // 작성자: 부문포털 계정(사번)과 맞아야 함 — 결재 팀(가공1팀)과 반려 알림을 이 계정으로 정함
  const us = await db.from('app_state').select('u:data->users').eq('id', 1).maybeSingle();
  if (us.error) return json({ error: us.error.message }, 500);
  const user = (us.data?.u || []).find((x) => x && String(x.empNo || '').toLowerCase() === emp && x.status !== 'deleted');
  if (!user) return json({ error: '부문포털에 등록되지 않은 사번입니다: ' + emp }, 422);

  const docId = await docIdOf(ext);
  const cur = await db.from('docs').select('id,body,deleted').eq('id', docId).maybeSingle();
  if (cur.error) return json({ error: cur.error.message }, 500);
  const old = cur.data && !cur.data.deleted && alive(cur.data.body) ? cur.data.body : null;

  let body;
  if (old) {
    const st = statusOf(old);
    if (!!old.ext?.test !== test) return json({ error: '시험 문서와 운영 문서는 같은 externalId를 쓸 수 없습니다.', docId }, 409);
    if (old.ap2 && old.ap2.stage !== 'reject')   // 반려된 문서는 (다시 올린 뒤 포털이 결재선을 붙이기 전이라도) 다시 고쳐 올릴 수 있음
      return json({ error: '이미 결재 중이거나 결재가 끝난 문서라 고칠 수 없습니다. (반려된 문서만 다시 올릴 수 있습니다)', docId, status: st }, 409);
    body = {
      ...old, title, authorId: user.id, status: 'saved', updatedAt: now, version: (+old.version || 1) + 1,
      apSub: now, apSubBy: user.name || '',
      signs: { ...(old.signs || {}), writer: { name: user.name || '', id: user.id, at: now, via: '멸균팀 포털' } },
      data: { ...(old.data || {}), pdate: date, grid: grid || undefined, ext: { kind, values, ...(form ? { form } : {}), ...((layout || old.data?.ext?.layout) ? { layout: layout || old.data.ext.layout } : {}) } },
      ext: { ...(old.ext || {}), kind, at: now, n: (+old.ext?.n || 1) + 1 },
      audit: (old.audit || []).concat([{ action: '다시 올림 (멸균팀 포털)', actor: user.name || '', at: now, detail: old.ap2 ? '반려 뒤 고쳐서 다시 올림' : '' }]),
    };
  } else {
    body = {
      id: docId, docNo: 'ST-' + date.replace(/-/g, '') + '-' + docId.slice(-4).toUpperCase(),
      formId: 'ext-ster-' + kind, title, authorId: user.id, dept: user.dept || '', team: user.team || '',
      status: 'saved', createdAt: now, updatedAt: now, version: 1, apSub: now, apSubBy: user.name || '',
      signs: { writer: { name: user.name || '', id: user.id, at: now, via: '멸균팀 포털' } },
      data: { pdate: date, ...(grid ? { grid } : {}), ext: { kind, values, ...(form ? { form } : {}), ...(layout ? { layout } : {}) } },
      audit: [{ action: '올림 (멸균팀 포털)', actor: user.name || '', at: now, detail: '' }],
      ext: { src: 'ster', id: ext, kind, test, at: now, n: 1 },
    };
  }
  const w = await db.from('docs').upsert({ id: docId, body, deleted: false }, { onConflict: 'id' });
  if (w.error) return json({ error: w.error.message }, 500);
  return json({ ok: true, docId, url: PORTAL + '#/doc/' + docId, status: 'wait_lead', updated: !!old });
});
