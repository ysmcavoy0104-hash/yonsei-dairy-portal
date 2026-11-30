// 일일 보고 메일에 붙이는 「실 인시생산성」 주간 표
//   포털(index.html)의 계산을 그대로 쓰려고, GitHub Actions 컴퓨터에 깔려 있는 Chrome으로 포털을 화면 없이 열고
//   서버 자료(app_state)를 넣은 뒤 window.yumMH3Rows(월요일)로 그 주 줄을 받아 메일용 표(HTML)를 만듭니다.
//   실패해도 보고서 발송은 계속합니다 (표만 빠짐).
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const WD = '일월화수목금토';
function addD(s, k) { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + k); return d.toISOString().slice(0, 10); }
function monday(s) { const w = new Date(s + 'T00:00:00Z').getUTCDay(); return addD(s, w === 0 ? -6 : 1 - w); }
function f1(v) { return v == null || !isFinite(v) ? '' : Number(v).toLocaleString('ko-KR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }); }
function pv(p, h) { return p != null && h ? p / h : null; }

function chromePath() {
  const L = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/opt/pw-browsers/chromium'].filter(Boolean);
  return L.find((p) => { try { return fs.existsSync(p); } catch (e) { return false; } });
}

/* 포털을 열어 그 주 줄 받기 */
async function rowsFromPortal(data, mon, log) {
  let chromium;
  try { ({ chromium } = await import('playwright-core')); } catch (e) { log('playwright-core가 없어 인시생산성 표를 건너뜁니다'); return null; }
  const exe = chromePath();
  if (!exe) { log('Chrome을 찾지 못해 인시생산성 표를 건너뜁니다'); return null; }
  const b = await chromium.launch({ executablePath: exe, args: ['--no-sandbox', '--headless=new'] });
  try {
    const ctx = await b.newContext({ timezoneId: 'Asia/Seoul' });
    await ctx.route(/^https?:\/\//, (r) => r.abort());   /* 포털 밖으로는 아무것도 보내지 않음 */
    const p = await ctx.newPage();
    const file = pathToFileURL(path.resolve('index.html')).href;
    await p.goto(file);
    await p.waitForFunction(() => typeof window.yumMH3Rows === 'function' && typeof DB !== 'undefined', null, { timeout: 30000 });
    await p.evaluate((d) => { DB.data = d; }, data);
    await p.waitForTimeout(1500);
    const out = await p.evaluate((m) => ({ rows: window.yumMH3Rows(m), label: window.yumMH3Week(m), target: window.yumMH3Target }), mon);
    return out;
  } finally { await b.close(); }
}

/* 메일용 표 (메일 프로그램이 스타일을 지워도 보이게 칸마다 직접 꾸밈) */
function tableHtml(o, mon, upto) {
  const T = o.target || 1200, th = 'background:#EEF2F7;color:#1F2937;font-weight:700;padding:7px 8px;border:1px solid #CBD5E1;text-align:center;white-space:nowrap';
  const td = 'padding:6px 8px;border:1px solid #CBD5E1;text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums';
  const col = (v) => (v == null ? '' : v >= T ? 'color:#1D4ED8;font-weight:700' : 'color:#DC2626;font-weight:700');
  const S = { pr: 0, h1: 0, h2: 0, n1: 0, n2: 0 };
  const rows = o.rows.map((r) => {
    if (r.ds > upto) return '';
    ['pr', 'h1', 'h2', 'n1', 'n2'].forEach((k) => { if (r[k]) S[k] += r[k]; });
    const d = new Date(r.ds + 'T00:00:00Z').getUTCDay(), hs = r.h1 != null || r.h2 != null ? (r.h1 || 0) + (r.h2 || 0) : null, ps = pv(r.pr, hs), nn = r.n1 != null || r.n2 != null ? (r.n1 || 0) + (r.n2 || 0) : null;
    return `<tr><td style="${td};text-align:left;font-weight:700">${+r.ds.slice(5, 7)}월 ${+r.ds.slice(8)}일</td><td style="${td};text-align:center;${d === 0 ? 'color:#DC2626' : d === 6 ? 'color:#2563EB' : ''}">${WD[d]}</td>` +
      `<td style="${td}">${f1(r.pr)}</td><td style="${td}">${f1(r.h1)}</td><td style="${td}">${f1(pv(r.pr, r.h1))}</td><td style="${td}">${f1(r.h2)}</td><td style="${td}">${f1(pv(r.pr, r.h2))}</td>` +
      `<td style="${td}">${f1(hs)}</td><td style="${td};${col(ps)}">${f1(ps)}</td><td style="${td}">${f1(nn)}</td><td style="${td}">${f1(r.n1)}</td><td style="${td}">${f1(r.n2)}</td></tr>`;
  }).join('');
  const hs = S.h1 + S.h2, PS = pv(S.pr, hs), ft = td + ';font-weight:800;background:#F8FAFC;border-top:2px solid #1F2937';
  return `<div style="margin:22px 0 8px;font-family:'Malgun Gothic','Apple SD Gothic Neo',sans-serif">` +
    `<h3 style="margin:0 0 8px;font-size:16px;color:#0F172A">&lt;${o.label} 실 인시생산성&gt; <span style="font-size:12.5px;color:#64748B;font-weight:600">${+mon.slice(5, 7)}/${+mon.slice(8)} ~ ${+upto.slice(5, 7)}/${+upto.slice(8)}</span></h3>` +
    `<table cellspacing="0" cellpadding="0" style="border-collapse:collapse;font-size:12.5px;color:#0F172A">` +
    `<tr><th colspan="2" rowspan="2" style="${th}">날 짜</th><th rowspan="2" style="${th}">생산량(L)</th><th colspan="2" style="${th}">상온제품 가공1팀</th><th colspan="2" style="${th}">상온제품 가공2팀</th><th colspan="2" style="${th}">상온제품 가공팀(합계)</th><th colspan="3" style="${th}">투입인원</th></tr>` +
    `<tr><th style="${th}">투입시간(h)</th><th style="${th}">인시생산성(L/h)</th><th style="${th}">투입시간(h)</th><th style="${th}">인시생산성(L/h)</th><th style="${th}">투입시간(h)</th><th style="${th}">인시생산성(L/h)</th><th style="${th}">(1,2팀)</th><th style="${th}">1팀</th><th style="${th}">2팀</th></tr>` +
    rows +
    `<tr><td colspan="2" style="${ft};text-align:center">주 합계</td><td style="${ft}">${f1(S.pr)}</td><td style="${ft}">${f1(S.h1)}</td><td style="${ft}">${f1(pv(S.pr, S.h1))}</td><td style="${ft}">${f1(S.h2)}</td><td style="${ft}">${f1(pv(S.pr, S.h2))}</td><td style="${ft}">${f1(hs)}</td><td style="${ft};${col(PS)}">${f1(PS)}</td><td style="${ft}">${f1(S.n1 + S.n2)}</td><td style="${ft}">${f1(S.n1)}</td><td style="${ft}">${f1(S.n2)}</td></tr>` +
    `</table><p style="margin:6px 0 0;font-size:11.5px;color:#64748B">포털 「인시 · 근태 · 노무비 › 주간 인시생산성」과 같은 값 · 파란 숫자 = 목표 ${Number(T).toLocaleString('ko-KR')} 이상 · 빨간 숫자 = 미달</p></div>`;
}

/* date: 일일 보고 대상일(어제) → 그 주 월요일 ~ 그날까지 */
export async function mhWeekTable(data, date, log = console.log) {
  try {
    const mon = monday(date);
    const o = await rowsFromPortal(data, mon, log);
    if (!o || !o.rows || !o.rows.length) return { html: '', text: '' };
    const sum = o.rows.filter((r) => r.ds <= date).reduce((a, r) => { a.pr += r.pr || 0; a.h += (r.h1 || 0) + (r.h2 || 0); return a; }, { pr: 0, h: 0 });
    return { html: tableHtml(o, mon, date), text: `${o.label} 실 인시생산성(합계) ${f1(pv(sum.pr, sum.h))} L/h · 생산량 ${f1(sum.pr)} L · 투입 ${f1(sum.h)} h` };
  } catch (e) { log('인시생산성 표 만들기 실패 — 표 없이 발송:', e.message); return { html: '', text: '' }; }
}
