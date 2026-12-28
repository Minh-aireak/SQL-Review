/* app.js — giao diện luyện SQL: phiếu trả lời, làm bài, chấm, thi thử. */
{
'use strict';
const D = window.SQL_DATA;
const QS = D.questions;
const byId = new Map(QS.map(q => [q.id, q]));
const groupName = new Map();
// Mức độ giờ ghi riêng cho từng câu, nên bỏ chữ "Nâng cao:" ở đầu tên nhóm B.V.
D.parts.forEach(p => p.groups.forEach(g => groupName.set(g.id, g.name.replace(/^Nâng cao:\s*(.)/i, (m, c) => c.toUpperCase()))));

/* ---------- mức độ: cơ bản / nâng cao ---------- */
// Cơ bản: kiến thức nền đề nào cũng hỏi. Gồm truy vấn một tầng (lọc, JOIN, GROUP BY / HAVING, subquery so với MAX/AVG,
// IN, NOT EXISTS) và DDL/DML thường (CREATE, ALTER, UPDATE, DELETE, INSERT … SELECT, VIEW, INDEX).
// Nâng cao: bẫy hoặc chi tiết riêng của SQL Server; PIVOT, lũy kế, LAG, tỷ trọng, báo cáo kho nhiều bước;
// procedure, function, trigger, transaction.
// Phần C: các dạng hay gặp trong đề thực tập (subquery tương quan theo nhóm, phép chia, gộp hai tầng, top N /
// cao thứ N, top 1 mỗi nhóm, CASE xếp hạng: C28–C39, C44) được tính là Cơ bản.
const ADVANCED = new Set(('A6 A8 A9 A10 A12 A19 A22 A23 A24 A25 A26 A27 A28 A32 A33 A35 A39 A40 A42 A43 A47 A50 A52 '
  + 'B9 B10 B11 B12 B13 B14 '
  + 'C40 C41 C42 C43 C45 C46 '
  + 'D8 D9 D10 D11').split(' '));
const LEVELS = [['basic', 'Cơ bản'], ['adv', 'Nâng cao']];
const levelOf = q => ADVANCED.has(q.id) ? 'adv' : 'basic';
const levelName = q => LEVELS.find(l => l[0] === levelOf(q))[1];
// Thứ tự đi qua các câu (nút ←/→, Alt + mũi tên) theo đúng phiếu trả lời: từng phần, cơ bản trước rồi nâng cao.
const ORDER = new Map(D.parts.flatMap(p => LEVELS.flatMap(([lv]) => QS.filter(q => q.part === p.id && levelOf(q) === lv))).map((q, i) => [q.id, i]));
const byOrder = (x, y) => ORDER.get(x) - ORDER.get(y);
const $ = (s, el) => (el || document).querySelector(s);
const $$ = (s, el) => [...(el || document).querySelectorAll(s)];
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fold = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[đĐ]/g, 'd').toLowerCase();
const gradable = q => !!(q.ref || (q.check && (q.check.verify || q.check.probes)));
const work = $('#work');

/* ---------- lưu tiến độ trong trình duyệt ---------- */
const KEY = 'sql-practice-v1', OLD_KEY = 'bravo-sql-v1';   // khóa cũ: chuyển tiến độ đã lưu sang khóa mới
// v2 (12/2026): thêm phần B "Quan hệ giữa các bảng"; phần B cũ (truy vấn) thành C, phần C cũ (DDL / T-SQL) thành D.
const DATA_V = 2;
const S = { v: DATA_V, ans: {}, st: {}, choice: {}, flag: {}, seen: {}, last: 'C1', exam: null, lastExam: null, examOk: {}, filter: 'all' };
// Đổi mã câu trong tiến độ đã lưu ở bản cũ: B12 → C12, C10 → D10. Mã D cũ (phần tự luận đã bỏ từ lâu) thì bỏ đi.
const renameV1 = id => /^D\d/.test(id) ? null : id.replace(/^C(\d+)$/, 'D$1').replace(/^B(\d+)$/, 'C$1');
function migrateV1(s) {
  const remap = o => { const r = {}; for (const [k, v] of Object.entries(o || {})) { const n = renameV1(k); if (n) r[n] = v; } return r; };
  ['ans', 'st', 'choice', 'flag', 'seen', 'examOk'].forEach(k => { if (s[k]) s[k] = remap(s[k]); });
  if (s.last) s.last = renameV1(s.last) || 'C1';
  if (s.exam) {
    s.exam.ids = (s.exam.ids || []).map(renameV1).filter(Boolean);
    ['ans', 'choice', 'result'].forEach(k => { if (s.exam[k]) s.exam[k] = remap(s.exam[k]); });
  }
}
try {
  const raw = localStorage.getItem(KEY) || localStorage.getItem(OLD_KEY);
  if (raw) { const saved = JSON.parse(raw); if ((saved.v || 1) < DATA_V) migrateV1(saved); Object.assign(S, saved); S.v = DATA_V; }
  delete S.essay; delete S.ck; delete S.sandbox;   // các trang tự luận, checklist, bàn thử SQL đã bỏ
  if (S.exam) { S.exam.ids = (S.exam.ids || []).filter(id => byId.has(id)); if (!S.exam.ids.length) S.exam = null; }   // đề thi cũ có thể chứa câu đã bỏ
} catch (e) { /* không lưu được: vẫn dùng bình thường */ }
let saveTimer = 0;
function save() { clearTimeout(saveTimer); saveTimer = setTimeout(() => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { /* bỏ qua */ } }, 250); }
let search = '';

/* ---------- SQLite ---------- */
let engine = null, engineErr = null;
const waiting = [];
function boot() {
  if (typeof window.initSqlJs !== 'function') { engineErr = 'Không tải được SQLite (sql.js). Kiểm tra mạng rồi tải lại trang.'; onEngine(); return; }
  window.initSqlJs().then(SQL => { engine = TSQL.createEngine(SQL, D.schema.setupSqlite); onEngine(); })
    .catch(e => { engineErr = 'Không khởi động được SQLite: ' + (e && e.message || e); onEngine(); });
}
function onEngine() {   // dòng trạng thái SQLite chỉ hiện khi không tải được
  $$('[data-needs-engine]').forEach(b => { b.disabled = !engine; });
  const s = $('#engine');
  if (s) { s.textContent = engineErr || ''; s.className = engine ? 'ready' : engineErr ? 'bad' : ''; }
  if (engine) waiting.splice(0).forEach(f => f());
  if (engine && location.hash === '#db') fillCounts();
}
const withEngine = f => { if (engine) f(); else waiting.push(f); };

/* ---------- định dạng ---------- */
const MARK = { ok: '✓', partial: '◐', wrong: '✗', error: '!', self: '?' };
const WORD = { ok: 'Đúng', partial: 'Gần đúng', wrong: 'Chưa đúng', error: 'Lỗi khi chạy', self: 'Tự chấm' };
const fmtNum = v => Number.isInteger(v) ? String(v) : String(+v.toFixed(6));
function vbox(status, title, body) {
  return `<div class="verdict v-${status}" role="status"><span class="mark" aria-hidden="true">${MARK[status]}</span><b>${esc(title || WORD[status])}</b><div class="vbody">${body || ''}</div></div>`;
}
function tableHtml(set, limit) {
  limit = limit || 200;
  const head = set.cols.map(c => `<th>${esc(c)}</th>`).join('');
  const body = set.rows.slice(0, limit).map(r => '<tr>' + r.map(v =>
    v === null || v === undefined ? '<td class="null">NULL</td>' : typeof v === 'number' ? `<td class="num">${fmtNum(v)}</td>` : `<td>${esc(v)}</td>`).join('') + '</tr>').join('');
  const more = set.rows.length > limit ? `<p class="muted">… chỉ hiện ${limit} trong ${set.rows.length} dòng</p>` : '';
  return `<div class="tbl"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>${more}`;
}
function errorHtml(e) {
  const title = e.unsupported ? 'Bộ chạy thử chưa chạy được câu này' : 'Lỗi';
  return `<div class="err"><b>${title}</b>${e.line ? ` <span class="muted">(câu lệnh bắt đầu ở dòng ${e.line})</span>` : ''}<p>${esc(e.hint || e.message)}</p>${e.hint ? `<p class="muted small">SQLite: ${esc(e.message)}</p>` : ''}</div>`;
}
function warnHtml(ws) {
  if (!ws || !ws.length) return '';
  return `<div class="warns"><b>Trên SQL Server sẽ khác</b><ul>${ws.map(w => `<li>${esc(w)}</li>`).join('')}</ul></div>`;
}
function runHtml(run, showWarn) {
  const items = run.items, multi = items.length > 1;
  let h = items.map((it, i) => {
    const cap = multi ? `<div class="cap">Câu lệnh ${i + 1}${it.line ? ' · dòng ' + it.line : ''}</div>` : '';
    if (it.kind === 'rows') return cap + tableHtml(it) + `<p class="muted small">${it.rows.length + (it.more || 0)} dòng</p>`;
    if (it.kind === 'msg') return cap + `<p class="msg">${esc(it.text)}</p>`;
    if (it.kind === 'note') return cap + `<p class="msg muted">${esc(it.text)}</p>`;
    if (it.kind === 'error') return cap + errorHtml(it);
    return '';
  }).join('');
  if (!items.length) h = '<p class="muted">Không có câu lệnh nào để chạy.</p>';
  if (showWarn) h = warnHtml(run.warnings) + h;
  const tr = items.filter(i => i.sqlite).map(i => i.sqlite);
  if (tr.length) h += `<details class="tr"><summary>Câu lệnh sau khi chuyển sang SQLite</summary><pre><code>${esc(tr.join(';\n\n') + ';')}</code></pre></details>`;
  return h;
}
function gradeHtml(q, g) {
  let body = '';
  if (g.status === 'error' && g.run.error) body += errorHtml(g.run.error);
  const parts = g.parts || [];
  if (parts.length > 1 || g.probe || (q.check && q.check.verify)) {
    body += `<ul class="parts">${parts.map(p => `<li class="p-${p.status}"><span class="mark" aria-hidden="true">${MARK[p.status]}</span><span>${p.label ? `<b>${esc(p.label)}</b> ` : ''}${(p.notes || []).map(esc).join(' ')}</span></li>`).join('')}</ul>`;
  } else if (parts[0] && parts[0].notes && parts[0].notes.length) body += `<p>${parts[0].notes.map(esc).join(' ')}</p>`;
  if (g.status === 'ok' && !body) body = '<p>Kết quả khớp đáp án.</p>';
  let h = vbox(g.status, null, body) + warnHtml(g.warnings);
  const exp = parts.filter(p => p.expected);
  if (exp.length && g.status !== 'ok') {
    h += `<details class="expect"><summary>Xem kết quả mong đợi</summary>${exp.map(p => (p.label ? `<div class="cap">${esc(p.label)}</div>` : '') + tableHtml(p.expected)).join('')}</details>`;
  }
  h += `<h4 class="sub">Kết quả của bạn</h4>` + runHtml(g.run, false);
  return h;
}

/* ---------- danh sách câu, bộ lọc ---------- */
function examActive() { return !!(S.exam && !S.exam.result); }
function examAnswered(q) {
  if (!S.exam) return false;
  if (q.part === 'A') return !!S.exam.choice[q.id];
  return !!(S.exam.ans[q.id] || '').trim();
}
function listIds() {
  if (S.exam) return S.exam.ids.slice().sort(byOrder);
  const term = fold(search.trim());
  return QS.filter(q => {
    const st = S.st[q.id];
    if (S.filter === 'todo' && st) return false;
    if (S.filter === 'wrong' && !['wrong', 'error', 'partial'].includes(st)) return false;
    if (S.filter === 'flag' && !S.flag[q.id]) return false;
    if (term && !fold(q.id + ' ' + (q.title || '') + ' ' + q.text).includes(term)) return false;
    return true;
  }).map(q => q.id).sort(byOrder);
}
function navIds(id) { const ids = listIds(); return ids.includes(id) ? ids : (S.exam ? S.exam.ids.slice().sort(byOrder) : QS.map(q => q.id).sort(byOrder)); }
function cellStatus(q) {
  if (examActive()) return examAnswered(q) ? 'done' : '';
  if (S.exam && S.exam.result && S.exam.result[q.id]) { const x = S.exam.result[q.id]; return x.self || x.status; }
  return S.st[q.id] || '';
}
function renderSheet() {
  const ids = new Set(listIds()), cur = location.hash.slice(1);
  let h = '';
  for (const p of D.parts) {
    const all = QS.filter(q => q.part === p.id), qs = all.filter(q => ids.has(q.id));
    if (!qs.length) continue;
    const okOf = list => list.filter(q => S.st[q.id] === 'ok').length;
    const cell = q => {
      const st = cellStatus(q), c = ['cell'];
      if (st === 'ok') c.push('s-ok'); else if (st === 'partial') c.push('s-partial'); else if (st === 'wrong' || st === 'error') c.push('s-wrong'); else if (st === 'done') c.push('s-done'); else if (st === 'self') c.push('s-self');
      if (S.seen[q.id] && !examActive()) c.push('seen');
      if (S.flag[q.id]) c.push('flag');
      if (cur === q.id) c.push('cur');
      const tip = q.id + ' · ' + levelName(q) + ' · ' + (q.title || q.text).slice(0, 80);
      return `<a href="#${q.id}" class="${c.join(' ')}" title="${esc(tip)}" aria-label="${esc(tip)}"${cur === q.id ? ' aria-current="true"' : ''}>${q.id.slice(1)}</a>`;
    };
    // Mỗi phần chia 2 khối: Cơ bản, Nâng cao.
    const blocks = LEVELS.map(([lv, name]) => {
      const lvAll = all.filter(q => levelOf(q) === lv), lvQs = qs.filter(q => levelOf(q) === lv);
      if (!lvQs.length) return '';
      return `<div class="lvl lv-${lv}"><h4><span>${name}</span><small>${S.exam ? lvQs.length + ' câu' : okOf(lvAll) + '/' + lvAll.length}</small></h4><div class="grid">${lvQs.map(cell).join('')}</div></div>`;
    }).join('');
    h += `<section class="part"><h3><span>${p.id} · ${esc(p.name)}</span><small>${S.exam ? qs.length + ' câu' : okOf(all) + '/' + all.length + ' đúng'}</small></h3>${blocks}</section>`;
  }
  $('#sheetBody').innerHTML = h || '<p class="muted">Không có câu nào khớp bộ lọc.</p>';
  const head = $('#sheetHead');
  if (S.exam) {
    head.innerHTML = examActive()
      ? `<div class="examhead"><b>Đề thi thử · ${S.exam.ids.length} câu</b><a class="btn ghost" href="#exam">Tổng quan đề</a></div>`
      : `<div class="examhead"><b>Kết quả thi thử</b><a class="btn ghost" href="#exam">Xem bảng điểm</a></div>`;
  } else if (!$('#q')) {
    head.innerHTML = `<input id="q" type="search" placeholder="Tìm câu…" aria-label="Tìm câu hỏi" autocomplete="off">
      <div class="chips" role="group" aria-label="Lọc theo trạng thái">${[['all', 'Tất cả'], ['todo', 'Chưa làm'], ['wrong', 'Cần làm lại'], ['flag', 'Đánh dấu']].map(([k, t]) => `<button data-filter="${k}" aria-pressed="${S.filter === k}">${t}</button>`).join('')}</div>`;
    $('#q').value = search;
    $('#q').addEventListener('input', e => { search = e.target.value; renderSheet(); });
  }
  $$('#sheetHead [data-filter]').forEach(b => b.setAttribute('aria-pressed', String(S.filter === b.dataset.filter)));
}
function renderStats() {
  const el = $('#stats');
  if (examActive()) {
    const done = S.exam.ids.filter(id => examAnswered(byId.get(id))).length;
    el.innerHTML = `<div class="stat"><b id="timer">--:--</b><span>còn lại</span></div><div class="stat"><b>${done}/${S.exam.ids.length}</b><span>đã làm</span></div><button class="primary" data-act="exam-submit">Nộp bài</button>`;
    tick(); return;
  }
  const c = { ok: 0, partial: 0, wrong: 0 };
  QS.forEach(q => { const s = S.st[q.id]; if (s === 'ok') c.ok++; else if (s === 'partial') c.partial++; else if (s === 'wrong' || s === 'error') c.wrong++; });
  el.innerHTML = `<div class="stat ok"><b>${c.ok}</b><span>đúng</span></div><div class="stat partial"><b>${c.partial}</b><span>gần đúng</span></div><div class="stat wrong"><b>${c.wrong}</b><span>chưa đúng</span></div><div class="stat"><b>${QS.length - c.ok - c.partial - c.wrong}</b><span>chưa làm</span></div>`;
}

/* ---------- câu hỏi ---------- */
function qHead(q) {
  const ids = navIds(q.id), i = ids.indexOf(q.id);
  const prev = i > 0 ? ids[i - 1] : null, next = i >= 0 && i < ids.length - 1 ? ids[i + 1] : null;
  const grp = groupName.get(q.group) ? q.group + ' · ' + groupName.get(q.group) : D.parts.find(p => p.id === q.part).name;
  return `<div class="qhead"><div class="qtitle"><span class="qid">${q.id}</span><span class="qlvl lv-${levelOf(q)}">${levelName(q)}</span><span class="qgroup">${esc(grp)}</span></div>
    <div class="qnav"><button class="ghost" data-act="flag" aria-pressed="${!!S.flag[q.id]}">${S.flag[q.id] ? '★ Đã đánh dấu' : '☆ Đánh dấu'}</button>${prev ? `<a class="btn ghost" href="#${prev}" title="Alt + ←">← ${prev}</a>` : ''}${next ? `<a class="btn ghost" href="#${next}" title="Alt + →">${next} →</a>` : ''}</div></div>`;
}
function editorHtml(id, value, hint, label, placeholder) {
  return `<div class="ed"><div class="edbar"><label for="${id}">${label || 'Bài làm · T-SQL'}</label><span>${esc(hint || '')}</span></div><textarea id="${id}" class="code" spellcheck="false" autocapitalize="off" autocomplete="off" placeholder="${esc(placeholder || 'SELECT …')}">${esc(value || '')}</textarea></div>`;
}
function wireEditor(ta, onChange, onSubmit) {
  ta.addEventListener('input', () => onChange(ta.value));
  ta.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); if (onSubmit) onSubmit(); return; }
    if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      const s = ta.selectionStart, en = ta.selectionEnd;
      ta.value = ta.value.slice(0, s) + '    ' + ta.value.slice(en);
      ta.selectionStart = ta.selectionEnd = s + 4; onChange(ta.value);
    }
  });
}
function renderQuestion(q) {
  const exam = examActive() && S.exam.ids.includes(q.id);
  if (q.part === 'A') renderA(q, exam); else renderSql(q, exam);
  onEngine();
}
function renderA(q, exam) {
  const chosen = exam ? S.exam.choice[q.id] : S.choice[q.id];
  const reveal = !exam && !!chosen;
  const opts = q.options.map(o => {
    let c = 'opt';
    if (chosen === o.k) c += ' chosen';
    if (reveal && q.correct.includes(o.k)) c += ' right';
    if (reveal && chosen === o.k && !q.correct.includes(o.k)) c += ' wrongpick';
    return `<li><button class="${c}" data-act="opt" data-k="${o.k}" aria-pressed="${chosen === o.k}"><span class="k">${o.k}</span><span class="t">${o.html}</span></button></li>`;
  }).join('');
  let h = qHead(q) + `<div class="stem md">${q.stem}</div><ol class="opts" aria-label="Các phương án">${opts}</ol>`;
  if (exam) h += `<p class="note exam">Đang thi thử: nộp bài mới biết đúng sai.</p>`;
  if (reveal) {
    const ok = q.correct.includes(chosen);
    h += vbox(ok ? 'ok' : 'wrong', ok ? 'Đúng' : 'Chưa đúng', ok ? '' : `<p>Bạn chọn ${esc(chosen)}, đáp án đúng là <b>${q.correct.join(', ')}</b>.</p>`);
    h += `<section class="answer md"><h4>Giải thích</h4>${q.answer}</section><div class="actions"><button data-act="retry">Chọn lại</button>${nextLink(q)}</div>`;
  }
  work.innerHTML = h;
}
function nextLink(q) { const ids = navIds(q.id), i = ids.indexOf(q.id); return i >= 0 && i < ids.length - 1 ? `<a class="btn primary" href="#${ids[i + 1]}">Câu tiếp: ${ids[i + 1]} →</a>` : ''; }
function renderSql(q, exam) {
  const g = gradable(q);
  const val = exam ? (S.exam.ans[q.id] || '') : (S.ans[q.id] || '');
  let h = qHead(q) + `<div class="stem md">${q.stem}</div>`;
  if (q.check && q.check.note) h += `<p class="note">${q.check.note}</p>`;
  if (!g && !exam) h += `<p class="note">Câu này không chấm tự động được: làm bài, xem đáp án rồi tự chấm.</p>`;
  if (exam) h += `<p class="note exam">Đang thi thử: không chạy, không xem đáp án. Bài làm tự lưu.</p>`;
  h += schemaHtml(q);
  // Câu viết lời (thiết kế, chuẩn hóa…): không có gì để chạy, chỉ viết bài rồi xem đáp án.
  const text = q.mode === 'text';
  h += text ? editorHtml('sql', val, '', 'Bài làm', 'Viết câu trả lời: bảng, khóa chính, khóa ngoại, quan hệ…')
    : editorHtml('sql', val, exam ? '' : g ? 'Ctrl + Enter để chấm' : 'Ctrl + Enter để chạy thử');
  if (!exam) {
    h += `<div class="actions">${g ? '<button class="primary" data-act="grade" data-needs-engine>Chấm bài</button>' : ''}${text ? '' : '<button data-act="run" data-needs-engine>Chạy thử</button>'}` +
      `<button data-act="answer">${S.seen[q.id] ? 'Đáp án' : 'Xem đáp án'}</button><button class="ghost" data-act="clear">Xóa bài làm</button></div>` +
      `<div id="out" aria-live="polite"></div><section id="ans" class="answer md" hidden></section>`;
  }
  work.innerHTML = h;
  let wasEmpty = !val.trim();
  wireEditor($('#sql'), v => {
    if (exam) { S.exam.ans[q.id] = v; if (wasEmpty !== !v.trim()) { wasEmpty = !v.trim(); renderSheet(); renderStats(); } }
    else S.ans[q.id] = v;
    save();
  }, exam || text ? null : () => (g ? doGrade(q) : doRun(q)));
}
function doRun(q) {
  const sql = $('#sql').value, out = $('#out');
  if (!sql.trim()) { out.innerHTML = '<p class="muted">Bạn chưa viết câu lệnh nào.</p>'; return; }
  out.innerHTML = '<p class="muted">Đang chạy…</p>';
  withEngine(() => {
    const run = engine.withDb(q.check && q.check.env || null, db => engine.runScript(db, sql));
    out.innerHTML = `<h4 class="sub">Kết quả chạy thử</h4>` + runHtml(run, true);
  });
}
function doGrade(q) {
  const sql = $('#sql').value, out = $('#out');
  if (!sql.trim()) { out.innerHTML = '<p class="muted">Bạn chưa viết câu lệnh nào.</p>'; return; }
  out.innerHTML = '<p class="muted">Đang chấm…</p>';
  withEngine(() => {
    let g;
    try { g = engine.grade(q, sql); } catch (e) { out.innerHTML = vbox('error', 'Bộ chấm gặp lỗi', `<p>${esc(e.message)}</p>`); return; }
    S.st[q.id] = g.status; save();
    out.innerHTML = gradeHtml(q, g);
    renderSheet(); renderStats();
    out.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  });
}
function showAnswer(q) {
  const ans = $('#ans'); if (!ans) return;
  if (!ans.hidden) { ans.hidden = true; return; }
  S.seen[q.id] = true; save(); renderSheet();
  const self = (q.part !== 'A' && !gradable(q))
    ? `<div class="selfgrade"><span>Tự đánh giá:</span><button data-act="self-ok">Mình làm đúng</button><button data-act="self-wrong">Còn thiếu / sai</button></div>` : '';
  ans.innerHTML = `<h4>Đáp án</h4>${q.answer}${self}`;
  decorateCode(ans, q);
  ans.hidden = false;
  ans.scrollIntoView({ block: 'start', behavior: 'smooth' });
}
function decorateCode(root, q) {
  $$('pre > code.language-sql', root).forEach(code => {
    const pre = code.parentElement;
    const bar = document.createElement('div');
    bar.className = 'codebar';
    bar.innerHTML = '<button class="ghost small" data-act="runcode" data-needs-engine>Chạy đoạn này</button>';
    pre.before(bar);
    const out = document.createElement('div'); out.className = 'codeout'; pre.after(out);
    bar.firstChild._code = code; bar.firstChild._out = out; bar.firstChild._env = q && q.check && q.check.env || null;
  });
  onEngine();
}
/* Lược đồ CSDL luôn hiện dưới đề, như đề thi giấy; bấm tên bảng để xem dữ liệu.
   Câu truy vấn (phần C) chỉ hiện các bảng mà đáp án dùng (q.tables); các phần khác hiện đủ CSDL. */
function schemaHtml(q) {
  const only = q && q.tables && q.tables.length ? new Set(q.tables) : null;
  const li = D.schema.tables.filter(t => !only || only.has(t.name)).map(t => `<li><button class="tname" data-act="tbl" data-t="${t.name}" aria-expanded="false">${t.name}</button><span class="tcols">(${t.cols.map(c =>
    (c.pk ? `<u>${c.name}</u>` : c.name) + (c.fk ? `<i> → ${c.fk}</i>` : '')).join(', ')})</span></li>`).join('');
  const c = !!S.schemaCollapsed;
  return `<section class="schema${c ? ' collapsed' : ''}" aria-label="Lược đồ CSDL mẫu"><div class="schemahead"><b>${only ? 'Bảng cần dùng' : 'CSDL'}</b><span class="hint">Gạch chân: khóa chính · →: khóa ngoại · bấm tên bảng để xem dữ liệu</span>` +
    `<button class="ghost small" data-act="schema-toggle" aria-expanded="${!c}">${c ? 'Hiện lược đồ' : 'Thu gọn'}</button></div><ul>${li}</ul><div class="tdata" hidden></div></section>`;
}
function toggleTable(b) {
  const sc = b.closest('.schema'), box = $('.tdata', sc), name = b.dataset.t;
  const wasOpen = b.getAttribute('aria-expanded') === 'true';
  $$('.tname', sc).forEach(x => x.setAttribute('aria-expanded', 'false'));
  if (wasOpen) { box.hidden = true; return; }
  b.setAttribute('aria-expanded', 'true');
  withEngine(() => {
    const t = D.schema.tables.find(x => x.name === name);
    const sql = 'SELECT * FROM ' + name;
    const r = engine.withDb(null, db => engine.runScript(db, sql));
    const set = r.items[0];
    const types = t.cols.map(c => `${esc(c.name)} <i>${esc(c.type)}</i>`).join(' · ');
    box.innerHTML = set ? `<div class="cap">${esc(name)} · ${set.rows.length} dòng · ${types}</div>` + tableHtml(set) : errorHtml(r.error || { message: 'Không đọc được bảng ' + name });
    box.hidden = false;
  });
}

/* ---------- các trang khác ---------- */
function renderDb() {
  const cards = D.schema.tables.map(t => `<article class="tcard"><h3>${t.name}<small data-count="${t.name}"></small></h3><ul>${t.cols.map(c =>
    `<li><span class="cn${c.pk ? ' pk' : ''}">${esc(c.name)}</span><span class="ct">${esc(c.type)}${c.nullable ? '' : ' · NOT NULL'}</span>${c.pk ? '<span class="tag">khóa chính</span>' : ''}${c.fk ? `<span class="tag fk">→ ${esc(c.fk)}</span>` : ''}</li>`).join('')}</ul>
    <button class="ghost small" data-act="dbtable" data-t="${t.name}" data-needs-engine>Xem dữ liệu</button></article>`).join('');
  work.innerHTML = `<h2>CSDL mẫu</h2>
    <p class="note">${D.trapLine}</p><div class="tcards">${cards}</div><div id="dbdata"></div>
    <details class="setup"><summary>Script tạo CSDL cho SQL Server</summary>
    <div class="actions"><button data-act="copy-setup">Chép script</button><span id="copied" class="muted" role="status"></span></div><pre><code>${esc(D.schema.setupTSQL)}</code></pre></details>`;
  fillCounts();
}
function fillCounts() {
  if (!engine) return;
  engine.withDb(null, db => D.schema.tables.forEach(t => {
    const el = $(`[data-count="${t.name}"]`); if (!el) return;
    const r = engine.runScript(db, 'SELECT COUNT(*) FROM ' + t.name);
    el.textContent = r.items[0] ? r.items[0].rows[0][0] + ' dòng' : '';
  }));
}
/* ---------- thi thử ---------- */
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
const natural = (x, y) => x[0] === y[0] ? +x.slice(1) - +y.slice(1) : x < y ? -1 : 1;
const EXAM_PARTS = [['A', 'Trắc nghiệm', 10], ['B', 'Quan hệ giữa các bảng', 2], ['C', 'Viết truy vấn', 15], ['D', 'DDL · DML · T-SQL', 5]];
// Đề thi thử chỉ rút những câu chưa làm đúng ở các lần thi trước (S.examOk); "Làm lại từ đầu" xóa danh sách này.
const examPool = p => QS.filter(q => q.part === p && !S.examOk[q.id]).map(q => q.id);
// Câu không chấm tự động được: người làm xem đáp án rồi tự chấm; chấm đúng thì cũng bỏ khỏi đề sau.
function examSelf(id, v) {
  const x = S.exam && S.exam.result && S.exam.result[id];
  if (!x || x.status !== 'self') return;
  x.self = v; S.st[id] = v;
  if (v === 'ok') S.examOk[id] = true; else delete S.examOk[id];
  save();
}
function renderExam() {
  if (S.exam && S.exam.result) return renderExamResult();
  if (S.exam) {
    const rows = S.exam.ids.map(id => { const q = byId.get(id); return `<li><a href="#${id}">${id}</a><span class="${examAnswered(q) ? 'tagok' : 'muted'}">${examAnswered(q) ? 'đã làm' : 'chưa làm'}</span><span class="qt">${esc((q.title || q.text).slice(0, 90))}</span></li>`; }).join('');
    work.innerHTML = `<h2>Đang thi thử</h2><p class="lead">Bấm ô trong phiếu trả lời để làm. Hết giờ tự nộp.</p>
      <div class="actions"><button class="primary" data-act="exam-submit">Nộp bài</button><button class="ghost" data-act="exam-quit">Bỏ bài thi</button></div><ol class="examlist">${rows}</ol>`;
    return;
  }
  const last = S.lastExam ? `<p class="note">Lần thi gần nhất (${esc(S.lastExam.date)}): ${S.lastExam.score}/${S.lastExam.total} câu, ${S.lastExam.pct}%.</p>` : '';
  const left = {}; EXAM_PARTS.forEach(([p]) => { left[p] = examPool(p).length; });
  const remain = EXAM_PARTS.reduce((s, [p]) => s + left[p], 0), passed = QS.filter(q => S.examOk[q.id]).length;
  const pool = `<div class="pool"><p>${remain
    ? `Còn <b>${remain}/${QS.length}</b> câu chưa làm đúng (${EXAM_PARTS.map(([p]) => p + ' ' + left[p]).join(' · ')}).`
    : `Đã làm đúng cả ${QS.length} câu.`}</p>
    <button class="ghost" data-act="exam-pool-reset"${passed ? '' : ' disabled'}>Làm lại từ đầu</button></div>`;
  work.innerHTML = `<h2>Thi thử</h2><p class="lead">Rút ngẫu nhiên, bấm giờ, nộp bài mới chấm. Câu đã làm đúng sẽ không bị rút lại.</p>${last}${pool}
    <form id="examForm" class="examform" novalidate>
      ${EXAM_PARTS.map(([p, name, def]) => `<label>${name}<input id="n${p}" type="number" min="0" max="${left[p]}" value="${Math.min(def, left[p])}"></label>`).join('')}
      <label>Thời gian (phút)<input id="mins" type="number" min="5" max="240" value="60"></label>
      <button class="primary" type="submit"${remain ? '' : ' disabled'}>Bắt đầu</button>
    </form>`;
  $('#examForm').addEventListener('submit', e => {
    e.preventDefault();
    const n = id => Math.max(0, Math.floor(+$('#' + id).value || 0));
    const pick = (p, k) => shuffle(examPool(p)).slice(0, k).sort(natural);
    const ids = EXAM_PARTS.flatMap(([p]) => pick(p, n('n' + p))).sort(byOrder);
    if (!ids.length) return;
    S.exam = { ids, start: Date.now(), minutes: Math.max(5, n('mins')), ans: {}, choice: {}, result: null };
    save(); location.hash = '#' + ids[0];
  });
}
function submitExam() {
  if (!examActive()) return;
  const needEngine = S.exam.ids.some(id => { const q = byId.get(id); return q.part !== 'A' && gradable(q) && (S.exam.ans[id] || '').trim(); });
  const finish = () => {
    const res = {};
    for (const id of S.exam.ids) {
      const q = byId.get(id);
      if (q.part === 'A') {
        const c = S.exam.choice[id];
        res[id] = { status: c && q.correct.includes(c) ? 'ok' : 'wrong', note: c ? `Bạn chọn ${c}, đáp án ${q.correct.join(', ')}` : 'Bỏ trống' };
      } else if (!gradable(q)) {
        res[id] = { status: 'self', note: 'Tự so với đáp án' };
      } else {
        const sql = S.exam.ans[id] || '';
        if (!sql.trim()) { res[id] = { status: 'wrong', note: 'Bỏ trống' }; continue; }
        try {
          const g = engine.grade(q, sql);
          const notes = [].concat(...(g.parts || []).map(p => p.notes || []), g.run && g.run.error ? [g.run.error.hint || g.run.error.message] : [], g.warnings || []);
          res[id] = { status: g.status, note: notes.join(' ') };
        } catch (e) { res[id] = { status: 'error', note: e.message }; }
      }
    }
    S.exam.result = res; S.exam.end = Date.now();
    for (const id of S.exam.ids) {
      const r = res[id]; if (r.status === 'self') continue;
      S.st[id] = r.status;
      if (r.status === 'ok') S.examOk[id] = true; else delete S.examOk[id];
      const q = byId.get(id);
      if (q.part === 'A' && S.exam.choice[id]) S.choice[id] = S.exam.choice[id];
      if (q.part !== 'A' && S.exam.ans[id] && !(S.ans[id] || '').trim()) S.ans[id] = S.exam.ans[id];
    }
    save();
    if (location.hash === '#exam') route(); else location.hash = '#exam';
  };
  if (needEngine && !engine) { work.innerHTML = '<p class="muted">Đang chờ SQLite khởi động để chấm bài…</p>'; withEngine(finish); } else finish();
}
function examScore() {
  const r = S.exam.result, auto = S.exam.ids.filter(id => r[id].status !== 'self');
  const score = auto.reduce((s, id) => s + (r[id].status === 'ok' ? 1 : r[id].status === 'partial' ? 0.5 : 0), 0);
  return { score, total: auto.length, pct: auto.length ? Math.round(score / auto.length * 100) : 0 };
}
function renderExamResult() {
  const r = S.exam.result, sc = examScore();
  const used = Math.round(((S.exam.end || Date.now()) - S.exam.start) / 60000);
  const byPart = D.parts.map(p => p.id).map(p => {
    const ids = S.exam.ids.filter(id => id[0] === p); if (!ids.length) return '';
    const okN = ids.filter(id => r[id].status === 'ok').length, self = ids.filter(id => r[id].status === 'self').length;
    return `<div class="stat"><b>${okN}/${ids.length - self || ids.length}</b><span>${esc(D.parts.find(x => x.id === p).name)}${self ? ' · tự chấm' : ''}</span></div>`;
  }).join('');
  const rows = S.exam.ids.map(id => {
    const q = byId.get(id), x = r[id];
    const mine = q.part === 'A' ? '' : (S.exam.ans[id] || '');
    const st = x.self || x.status, word = x.self ? 'Tự chấm: ' + WORD[x.self].toLowerCase() : WORD[x.status];
    const self = x.status === 'self' && !x.self
      ? `<div class="selfgrade"><span>Tự chấm:</span><button class="small" data-act="exam-self" data-id="${id}" data-v="ok">Mình làm đúng</button><button class="small" data-act="exam-self" data-id="${id}" data-v="wrong">Còn thiếu / sai</button></div>` : '';
    return `<li class="p-${st}"><span class="mark" aria-hidden="true">${MARK[st]}</span><div><a href="#${id}"><b>${id}</b></a> <span class="muted">${word}</span><p class="small">${esc(x.note || '')}</p>${mine ? `<details><summary>Bài làm của bạn</summary><pre><code>${esc(mine)}</code></pre></details>` : ''}${self}</div></li>`;
  }).join('');
  work.innerHTML = `<h2>Kết quả thi thử</h2>
    <div class="scorebar"><div class="big"><b>${sc.pct}%</b><span>${sc.score}/${sc.total} câu · ${used} phút</span></div><div class="stats">${byPart}</div></div>
    <div class="actions"><button class="primary" data-act="exam-exit">Về chế độ luyện</button><button data-act="exam-new">Làm đề mới</button></div>
    <ul class="parts results">${rows}</ul>`;
}
function exitExam() {
  if (S.exam && S.exam.result) { const sc = examScore(); S.lastExam = Object.assign({ date: new Date(S.exam.start).toLocaleDateString('vi-VN') }, sc); }
  S.exam = null; save();
}
function tick() {
  const el = $('#timer'); if (!el || !examActive()) return;
  const left = S.exam.start + S.exam.minutes * 60000 - Date.now();
  if (left <= 0) { el.textContent = '00:00'; submitExam(); return; }
  const m = Math.floor(left / 60000), s = Math.floor(left / 1000) % 60;
  el.textContent = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  el.classList.toggle('low', left < 5 * 60000);
}
setInterval(tick, 1000);

/* ---------- điều hướng ---------- */
const VIEWS = { db: renderDb, exam: renderExam };
function route() {
  const h = decodeURIComponent(location.hash.slice(1));
  document.body.classList.remove('sheet-open');
  $$('.tools a').forEach(a => a.setAttribute('aria-current', String(a.getAttribute('href') === '#' + h)));
  if (byId.has(h)) { S.last = h; save(); renderQuestion(byId.get(h)); }
  else if (VIEWS[h]) VIEWS[h]();
  else { const id = byId.has(S.last) ? S.last : 'C1'; history.replaceState(null, '', '#' + id); renderQuestion(byId.get(id)); }
  renderSheet(); renderStats();
  window.scrollTo({ top: 0 });
  const t = $('#sheetToggle'); if (t) t.textContent = byId.has(location.hash.slice(1)) ? 'Phiếu trả lời · ' + location.hash.slice(1) : 'Phiếu trả lời';
}
window.addEventListener('hashchange', route);

document.addEventListener('click', e => {
  const f = e.target.closest('[data-filter]');
  if (f) { S.filter = f.dataset.filter; save(); renderSheet(); return; }
  const b = e.target.closest('[data-act]'); if (!b) return;
  const act = b.dataset.act, q = byId.get(location.hash.slice(1));
  switch (act) {
    case 'flag': if (q) { S.flag[q.id] = !S.flag[q.id]; if (!S.flag[q.id]) delete S.flag[q.id]; save(); b.setAttribute('aria-pressed', String(!!S.flag[q.id])); b.textContent = S.flag[q.id] ? '★ Đã đánh dấu' : '☆ Đánh dấu'; renderSheet(); } break;
    case 'opt': {
      if (!q) break;
      if (examActive() && S.exam.ids.includes(q.id)) { S.exam.choice[q.id] = b.dataset.k; renderStats(); }
      else { if (S.choice[q.id]) break; S.choice[q.id] = b.dataset.k; S.st[q.id] = q.correct.includes(b.dataset.k) ? 'ok' : 'wrong'; renderStats(); }
      save(); renderQuestion(q); renderSheet(); break;
    }
    case 'retry': if (q) { delete S.choice[q.id]; save(); renderQuestion(q); } break;
    case 'grade': if (q) doGrade(q); break;
    case 'run': if (q) doRun(q); break;
    case 'answer': if (q) showAnswer(q); break;
    case 'tbl': toggleTable(b); break;
    case 'schema-toggle': {
      S.schemaCollapsed = !S.schemaCollapsed; save();
      b.closest('.schema').classList.toggle('collapsed', S.schemaCollapsed);
      b.setAttribute('aria-expanded', String(!S.schemaCollapsed));
      b.textContent = S.schemaCollapsed ? 'Hiện lược đồ' : 'Thu gọn';
      break;
    }
    case 'clear': {
      if (b.dataset.armed) { const ta = $('#sql'); if (ta) { ta.value = ''; if (q) { delete S.ans[q.id]; save(); } } $('#out').innerHTML = ''; b.textContent = 'Xóa bài làm'; delete b.dataset.armed; }
      else { b.dataset.armed = '1'; b.textContent = 'Bấm lần nữa để xóa'; setTimeout(() => { if (b.isConnected) { b.textContent = 'Xóa bài làm'; delete b.dataset.armed; } }, 3000); }
      break;
    }
    case 'self-ok': case 'self-wrong': if (q) { S.st[q.id] = act === 'self-ok' ? 'ok' : 'wrong'; examSelf(q.id, S.st[q.id]); save(); renderSheet(); renderStats(); b.parentElement.innerHTML = `<span>Đã ghi nhận: <b>${act === 'self-ok' ? 'đúng' : 'cần làm lại'}</b>.</span>`; } break;
    case 'runcode': withEngine(() => { const r = engine.withDb(b._env, db => engine.runScript(db, b._code.textContent)); b._out.innerHTML = runHtml(r, false); }); break;
    case 'dbtable': withEngine(() => { const r = engine.withDb(null, db => engine.runScript(db, 'SELECT * FROM ' + b.dataset.t)); const box = $('#dbdata'); box.innerHTML = `<h3>${esc(b.dataset.t)}</h3>` + tableHtml(r.items[0]); box.scrollIntoView({ block: 'start', behavior: 'smooth' }); }); break;
    case 'copy-setup': {
      const done = t => { const c = $('#copied'); if (c) c.textContent = t; };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(D.schema.setupTSQL).then(() => done('Đã chép.'), () => done('Không chép được, hãy bôi đen đoạn script bên dưới.'));
      else done('Không chép được, hãy bôi đen đoạn script bên dưới.');
      break;
    }
    case 'exam-submit': submitExam(); break;
    case 'exam-quit':
      if (b.dataset.armed) { S.exam = null; save(); location.hash = '#exam'; route(); }
      else { b.dataset.armed = '1'; b.textContent = 'Bấm lần nữa để bỏ bài thi'; }
      break;
    case 'exam-exit': exitExam(); location.hash = '#' + (S.last && byId.has(S.last) ? S.last : 'C1'); break;
    case 'exam-new': exitExam(); route(); break;
    case 'exam-self': examSelf(b.dataset.id, b.dataset.v); renderExamResult(); renderSheet(); renderStats(); break;
    case 'exam-pool-reset':
      if (b.dataset.armed) { S.examOk = {}; save(); renderExam(); }
      else { b.dataset.armed = '1'; b.textContent = 'Bấm lần nữa để làm lại từ đầu'; }
      break;
    case 'reset-progress':
      // Nút Reset trên thanh công cụ: xóa toàn bộ tiến độ (bài làm, kết quả, đánh dấu, đề thi, kho câu thi thử).
      if (b.dataset.armed) { Object.assign(S, { ans: {}, st: {}, choice: {}, flag: {}, seen: {}, exam: null, lastExam: null, examOk: {} }); save(); b.textContent = 'Reset'; delete b.dataset.armed; route(); }
      else { b.dataset.armed = '1'; b.textContent = 'Bấm lần nữa để xóa hết'; setTimeout(() => { if (b.dataset.armed) { b.textContent = 'Reset'; delete b.dataset.armed; } }, 4000); }
      break;
  }
});
document.addEventListener('keydown', e => {
  if (!e.altKey || (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft')) return;
  const id = location.hash.slice(1); if (!byId.has(id)) return;
  const ids = navIds(id), i = ids.indexOf(id), j = e.key === 'ArrowRight' ? i + 1 : i - 1;
  if (ids[j]) { e.preventDefault(); location.hash = '#' + ids[j]; }
});
$('#sheetToggle').addEventListener('click', () => document.body.classList.toggle('sheet-open'));

route();
boot();
}
