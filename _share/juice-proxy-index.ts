// @ts-nocheck
// 착즙팀 업무포털 착즙실 현황판 읽기 전용 중계 (Supabase Edge Function: juice-proxy)
// 부문포털에 로그인한 직원만 → 착즙팀 board-feed 를 대신 불러 돌려줌
// 착즙팀 토큰은 이 함수의 Secret 에만 보관 (포털 코드 · 깃허브 · 채팅에는 넣지 않음)
// 필요한 Edge Function Secrets: JUICE_FEED_TOKEN (착즙팀에서 받은 토큰), (선택) JUICE_FEED_URL
// SUPABASE_URL · SUPABASE_ANON_KEY 는 Supabase가 자동으로 넣어 줍니다.
// 2026-12-01 지연 기록(kind:'delay') 추가 — 부문포털 「지연 사유 대시보드」가 착즙팀 포털 지연 기록을 받음
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
function json(o, s = 200, extra = {}) { return new Response(JSON.stringify(o), { status: s, headers: { ...CORS, 'Content-Type': 'application/json', ...extra } }); }
const CACHE = new Map();             // 같은 날짜는 60초 동안 다시 부르지 않음 (여러 직원이 대시보드를 열어도 착즙 서버에는 1분에 1번)
const TTL = 60 * 1000;
const ymd = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const KINDS = ['maintenance', 'yield', 'delay'];   // 넘겨 줄 수 있는 자료 종류 (그 밖의 값은 현황판으로)

export async function handler(req, env) {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'POST만 받습니다' }, 405);
  const URL_ = env('SUPABASE_URL'), ANON = env('SUPABASE_ANON_KEY');
  const TOKEN = String(env('JUICE_FEED_TOKEN') || '').replace(/[\s​-‍﻿"'`]+/g, '');   // 붙여 넣을 때 섞인 공백 · 줄바꿈 · 따옴표 제거
  const FEED = String(env('JUICE_FEED_URL') || '').trim() || 'https://qehezkmwoyshqybnsvdz.supabase.co/functions/v1/board-feed';
  if (!TOKEN) return json({ error: 'JUICE_FEED_TOKEN Secret이 없습니다' }, 500);
  // 1) 부문포털에 로그인한 직원만
  const tok = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const who = await fetch(`${URL_}/auth/v1/user`, { headers: { apikey: ANON, Authorization: `Bearer ${tok}` } });
  if (!tok || !who.ok) return json({ error: '로그인이 필요합니다' }, 401);
  // 2) 정해진 값만 받아서 중계 (임의 주소 호출 막음) — 현황판 {date} · 정비기록 {kind:'maintenance', from, to} · 수율 {kind:'yield', from, to} · 지연 기록 {kind:'delay', from, to}
  let m = {}; try { m = await req.json(); } catch (_) {}
  const date = ymd(m.date) ? m.date : '';
  const kind = KINDS.includes(m.kind) ? m.kind : '';   // 2026-11-17 수율(yield) · 2026-12-01 지연 기록(delay) 추가
  const from = ymd(m.from) ? m.from : '', to = ymd(m.to) ? m.to : '';
  const out = kind ? Object.assign({ kind }, from ? { from } : {}, to ? { to } : {}) : (date ? { date } : {});
  const key = kind ? kind + '|' + from + '|' + to : (date || 'today');
  const hit = CACHE.get(key);
  if (hit && Date.now() - hit.at < TTL) return json(hit.body, 200, { 'x-cache': 'hit' });
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 45000);   // 착즙팀 함수가 처음 깨어날 때 느릴 수 있어 45초까지 기다림
  try {
    const r = await fetch(FEED, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-link-token': TOKEN }, body: JSON.stringify(out), signal: ctl.signal });
    const txt = await r.text(); clearTimeout(t);
    if (!r.ok) return json({ error: '착즙팀 포털 응답 ' + r.status, detail: txt.slice(0, 200) }, 502);
    let body; try { body = JSON.parse(txt); } catch (_) { return json({ error: '착즙팀 포털 응답을 읽지 못했습니다' }, 502); }
    CACHE.set(key, { at: Date.now(), body });
    return json(body);
  } catch (e) { clearTimeout(t); return json({ error: '착즙팀 포털에 연결하지 못했습니다', detail: (e && e.name === 'AbortError') ? '45초 안에 응답이 없음' : String(e && e.message || e) }, 504); }
}
if (typeof Deno !== 'undefined') Deno.serve((req) => handler(req, (k) => Deno.env.get(k)));
