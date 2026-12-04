/* tsql.js — chạy bài T-SQL (SQL Server) trên SQLite trong trình duyệt.
   Tách câu lệnh, chuyển cú pháp T-SQL → SQLite, cảnh báo những chỗ SQL Server sẽ báo lỗi,
   và chấm kết quả so với đáp án. Dùng được trong trình duyệt (window.TSQL) và trong Node. */
(function (root) {
'use strict';

/* ======================= Lược đồ CSDL mẫu ======================= */
const TEXT_COLS = new Set('makh tenkh diachi dienthoai loaikh mapb tenpb manv hoten manql mavt tenvt dvt nhomvt sohd sopn email'.split(' '));
const ALL_COLS = new Set([...TEXT_COLS, ...'ngaysinh ngayvaolam luong ngaydk giaban ngayhd soluong dongia ngaynhap'.split(' ')]);

/* ======================= Tokenizer ======================= */
const RX = {
  ws: /\s+/y, num: /(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/y,
  id: /[A-Za-z_À-ỿ][\w$À-ỿ]*/y, v: /@@?[\w$#]*/y, tmp: /##?[A-Za-z_][\w$]*/y,
  op2: /<>|!=|<=|>=|\|\||!<|!>/y
};
function at(re, s, i) { re.lastIndex = i; const m = re.exec(s); return m ? m[0] : null; }
function endQuote(s, i) {
  let j = i + 1;
  while (j < s.length) { if (s[j] === "'") { if (s[j + 1] === "'") { j += 2; continue; } return j + 1; } j++; }
  return s.length;
}
function tokenize(s) {
  const out = []; let i = 0, m;
  while (i < s.length) {
    const c = s[i];
    if ((m = at(RX.ws, s, i))) { out.push({ t: 'ws', v: m }); i += m.length; continue; }
    if (c === '-' && s[i + 1] === '-') { let j = s.indexOf('\n', i); if (j < 0) j = s.length; out.push({ t: 'cm', v: s.slice(i, j) }); i = j; continue; }
    if (c === '/' && s[i + 1] === '*') { let j = s.indexOf('*/', i + 2); j = j < 0 ? s.length : j + 2; out.push({ t: 'cm', v: s.slice(i, j) }); i = j; continue; }
    if ((c === 'N' || c === 'n') && s[i + 1] === "'") { const j = endQuote(s, i + 1); out.push({ t: 'str', v: s.slice(i, j), n: true }); i = j; continue; }
    if (c === "'") { const j = endQuote(s, i); out.push({ t: 'str', v: s.slice(i, j) }); i = j; continue; }
    if (c === '[') {
      let j = i + 1;
      while (j < s.length) { if (s[j] === ']') { if (s[j + 1] === ']') { j += 2; continue; } break; } j++; }
      out.push({ t: 'qid', v: s.slice(i, j + 1) }); i = j + 1; continue;
    }
    if (c === '"' || c === '`') { let j = s.indexOf(c, i + 1); j = j < 0 ? s.length : j + 1; out.push({ t: 'qid', v: s.slice(i, j), tick: c === '`' }); i = j; continue; }
    if (c === '@' && (m = at(RX.v, s, i))) { out.push({ t: 'var', v: m }); i += m.length; continue; }
    if (c === '#' && (m = at(RX.tmp, s, i))) { out.push({ t: 'tmp', v: m }); i += m.length; continue; }
    if ((m = at(RX.num, s, i))) { out.push({ t: 'num', v: m }); i += m.length; continue; }
    if ((m = at(RX.id, s, i))) { out.push({ t: 'id', v: m, u: m.toUpperCase() }); i += m.length; continue; }
    if ((m = at(RX.op2, s, i))) { out.push({ t: 'op', v: m }); i += 2; continue; }
    out.push({ t: 'op', v: c }); i++;
  }
  return out;
}
const J = toks => toks.map(t => t.v).join('');
const isSig = t => t.t !== 'ws' && t.t !== 'cm';
const kw = (t, w) => !!t && t.t === 'id' && t.u === w;
const isName = t => !!t && (t.t === 'id' || t.t === 'qid');
const unq = v => String(v).replace(/^[[\"`]|[\]\"`]$/g, '');

/* Significant-token view: st = tokens without whitespace/comments, dep = paren depth ('(' and ')' carry the outer depth). */
function view(text) {
  const toks = tokenize(text), S = [], st = [], dep = [];
  let d = 0;
  toks.forEach((t, i) => {
    if (!isSig(t)) return;
    if (t.t === 'op' && t.v === '(') { dep.push(d); d++; }
    else if (t.t === 'op' && t.v === ')') { d = Math.max(0, d - 1); dep.push(d); }
    else dep.push(d);
    S.push(i); st.push(t);
  });
  return { toks, S, st, dep };
}
function rng(V, a, b) { return a >= b ? '' : J(V.toks.slice(V.S[a], V.S[b - 1] + 1)); }
function closeOf(V, k) { const d = V.dep[k]; for (let j = k + 1; j < V.st.length; j++) if (V.st[j].t === 'op' && V.st[j].v === ')' && V.dep[j] === d) return j; return -1; }
function openOf(V, k) { const d = V.dep[k]; for (let j = k - 1; j >= 0; j--) if (V.st[j].t === 'op' && V.st[j].v === '(' && V.dep[j] === d) return j; return -1; }
function applyEdits(V, edits) {
  edits.sort((x, y) => x.a - y.a);
  let out = '', ti = 0;
  for (const e of edits) {
    const from = e.a < V.S.length ? V.S[e.a] : V.toks.length;
    const to = e.b > e.a ? V.S[e.b - 1] + 1 : from;
    if (from < ti) continue;                       // chồng lấn: bỏ qua
    out += J(V.toks.slice(ti, from)) + e.text; ti = to;
  }
  return out + J(V.toks.slice(ti));
}
function splitList(V, a, b, d) {                    // tách theo dấu phẩy ở đúng độ sâu d → [[a,b),...]
  const out = []; let s0 = a;
  for (let j = a; j < b; j++) if (V.st[j].t === 'op' && V.st[j].v === ',' && V.dep[j] === d) { out.push([s0, j]); s0 = j + 1; }
  if (b > s0) out.push([s0, b]);
  return out;
}

/* ======================= Tách câu lệnh ======================= */
const STARTERS = new Set('SELECT INSERT UPDATE DELETE CREATE ALTER DROP TRUNCATE WITH BEGIN COMMIT ROLLBACK DECLARE EXEC EXECUTE PRINT MERGE USE SAVE SET IF'.split(' '));
const NO_SPLIT_AFTER = new Set('AS UNION ALL INTERSECT EXCEPT , ( ON FOR AFTER OF THEN ELSE INSTEAD BY AND OR NOT IN EXISTS = INTO FROM JOIN WHERE SELECT DISTINCT TABLE VIEW'.split(' '));
function splitStatements(text) {
  const out = [];
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  let chunk = [], chunkLine = 1;
  const flush = () => { if (chunk.length) splitChunk(chunk.join('\n'), chunkLine, out); chunk = []; };
  lines.forEach((ln, i) => {
    if (/^\s*GO\s*\d*\s*;?\s*$/i.test(ln)) { flush(); chunkLine = i + 2; }
    else { if (!chunk.length) chunkLine = i + 1; chunk.push(ln); }
  });
  flush();
  return out;
}
function splitChunk(text, line0, out) {
  const toks = tokenize(text);
  let cur = [], depth = 0, caseD = 0, blockD = 0, sigCount = 0, first = null, prevSig = null, hasMain = false;
  let lineNo = line0, curLine = line0;
  const push = () => {
    const body = J(cur);
    if (cur.some(isSig)) out.push({ text: body.trim(), line: curLine });
    cur = []; sigCount = 0; first = null; prevSig = null; hasMain = false;
  };
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (isSig(t)) {
      if (t.t === 'op' && t.v === ';' && depth === 0 && blockD === 0) { push(); continue; }
      if (t.t === 'id' && depth === 0 && blockD === 0 && caseD === 0 && sigCount > 0 && STARTERS.has(t.u)) {
        const prev = toks[i - 1];
        const lineStart = !prev || (prev.t === 'ws' && prev.v.includes('\n'));
        if (lineStart && shouldSplit(t, toks, i, first, prevSig, hasMain)) push();
      }
      if (!cur.some(isSig)) curLine = lineNo;
      if (t.t === 'op' && t.v === '(') depth++;
      else if (t.t === 'op' && t.v === ')') depth = Math.max(0, depth - 1);
      else if (t.t === 'id') {
        if (t.u === 'CASE') caseD++;
        else if (t.u === 'END') { if (caseD > 0) caseD--; else if (blockD > 0) blockD--; }
        else if (t.u === 'BEGIN') { const n = nextSigTok(toks, i); if (!(n && (n.u === 'TRAN' || n.u === 'TRANSACTION' || n.u === 'DISTRIBUTED'))) blockD++; }
        if (depth === 0 && sigCount > 0 && /^(SELECT|INSERT|UPDATE|DELETE)$/.test(t.u)) hasMain = true;
      }
      if (sigCount === 0) first = t.u || t.v;
      sigCount++; prevSig = t;
    }
    cur.push(t);
    lineNo += (t.v.match(/\n/g) || []).length;
  }
  push();
}
function nextSigTok(toks, i) { for (let j = i + 1; j < toks.length; j++) if (isSig(toks[j])) return toks[j]; return null; }
function shouldSplit(t, toks, i, first, prevSig, hasMain) {
  const pu = prevSig && (prevSig.u || prevSig.v);
  if (NO_SPLIT_AFTER.has(pu)) return false;
  if (first === 'INSERT' && (t.u === 'SELECT' || t.u === 'WITH' || t.u === 'EXEC')) return false;
  if (first === 'UPDATE' && t.u === 'SET') return false;
  if (first === 'WITH' && !hasMain && /^(SELECT|INSERT|UPDATE|DELETE)$/.test(t.u)) return false;
  if (first === 'CREATE' && (t.u === 'SELECT' || t.u === 'WITH' || t.u === 'BEGIN')) return false;
  if (t.u === 'WITH') {
    const sig = []; for (let j = i + 1; j < toks.length && sig.length < 2; j++) if (isSig(toks[j])) sig.push(toks[j]);
    return !!(sig[0] && sig[0].t === 'id' && sig[1] && (kw(sig[1], 'AS') || sig[1].v === '('));
  }
  return true;
}

/* ======================= Phân tích phạm vi SELECT ======================= */
function findScopes(V) {
  const st = V.st, dep = V.dep, scopes = [];
  for (let k = 0; k < st.length; k++) {
    if (!kw(st[k], 'SELECT')) continue;
    const d = dep[k]; let e = k + 1;
    while (e < st.length) {
      const t = st[e];
      if (dep[e] < d) break;
      if (dep[e] === d && t.t === 'op' && t.v === ';') break;
      if (dep[e] === d && t.t === 'id' && (t.u === 'UNION' || t.u === 'INTERSECT' || t.u === 'EXCEPT')) break;
      e++;
    }
    const cl = {};
    for (let j = k + 1; j < e; j++) {
      if (dep[j] !== d || st[j].t !== 'id') continue;
      const u = st[j].u;
      if (u === 'FROM' && cl.FROM == null) cl.FROM = j;
      else if (u === 'WHERE' && cl.WHERE == null) cl.WHERE = j;
      else if (u === 'GROUP' && kw(st[j + 1], 'BY') && cl.GROUP == null) cl.GROUP = j;
      else if (u === 'HAVING' && cl.HAVING == null) cl.HAVING = j;
      else if (u === 'ORDER' && kw(st[j + 1], 'BY') && cl.ORDER == null) cl.ORDER = j;
      else if (u === 'INTO' && cl.INTO == null && cl.FROM == null) cl.INTO = j;
      else if ((u === 'OFFSET' || u === 'LIMIT' || u === 'FETCH') && cl[u] == null) cl[u] = j;
    }
    let ls = k + 1, top = false;
    if (kw(st[ls], 'DISTINCT') || kw(st[ls], 'ALL')) ls++;
    if (kw(st[ls], 'TOP')) {
      top = true; ls++;
      if (st[ls] && st[ls].v === '(') ls = closeOf(V, ls) + 1; else ls++;
      if (kw(st[ls], 'PERCENT')) ls++;
      if (kw(st[ls], 'WITH') && kw(st[ls + 1], 'TIES')) ls += 2;
    }
    const marks = Object.values(cl);
    const le = marks.length ? Math.min(...marks) : e;
    scopes.push({ k, e, d, cl, top, ls, le });
  }
  return scopes;
}
function nextClause(sc, idx) { let m = sc.e; for (const v of Object.values(sc.cl)) if (v > idx && v < m) m = v; return m; }
function ownerMap(scopes, n) {
  const own = new Array(n).fill(null);
  [...scopes].sort((a, b) => a.k - b.k).forEach(sc => { for (let j = sc.k; j < sc.e; j++) own[j] = sc; });
  return own;
}
const NOT_ALIAS = new Set('END NULL AND OR NOT ASC DESC FROM WHERE'.split(' '));
function selectItems(V, a, b, d) {
  return splitList(V, a, b, d).map(([x, y]) => {
    const st = V.st, it = { a: x, b: y, ea: x, eb: y, alias: null };
    const n = y - x;
    if (n >= 3 && kw(st[y - 2], 'AS') && (isName(st[y - 1]) || st[y - 1].t === 'str')) { it.alias = unq(st[y - 1].v.replace(/^N'|^'|'$/g, '')); it.eb = y - 2; }
    else if (n >= 3 && isName(st[x]) && st[x + 1].t === 'op' && st[x + 1].v === '=') { it.alias = unq(st[x].v); it.ea = x + 2; }
    else if (n >= 2 && isName(st[y - 1]) && !NOT_ALIAS.has(st[y - 1].u) && st[y - 2].v !== '.' &&
             (st[y - 2].v === ')' || isName(st[y - 2]) || st[y - 2].t === 'str' || st[y - 2].t === 'num' || kw(st[y - 2], 'END'))) { it.alias = unq(st[y - 1].v); it.eb = y - 1; }
    const e = st.slice(it.ea, it.eb);
    it.text = rng(V, it.ea, it.eb);
    it.star = e.some(t => t.v === '*') && e.length <= 3 && !e.some(t => t.v === '(');
    it.constant = e.length === 1 && (e[0].t === 'num' || e[0].t === 'str' || kw(e[0], 'NULL'));
    if ((e.length === 1 && isName(e[0])) || (e.length === 3 && isName(e[0]) && e[1].v === '.' && isName(e[2]))) {
      const col = unq(e[e.length - 1].v).toLowerCase();
      it.bare = { col, norm: e.map(t => unq(t.v).toLowerCase()).join(''), text: it.text.trim() };
    }
    return it;
  });
}
const AGG = new Set('COUNT SUM AVG MIN MAX COUNT_BIG STRING_AGG STDEV STDEVP VAR VARP GROUPING'.split(' '));
function hasAgg(V, a, b, sc, own) {
  for (let j = a; j < b; j++) {
    const t = V.st[j];
    if (own[j] !== sc || t.t !== 'id' || !AGG.has(t.u) || !V.st[j + 1] || V.st[j + 1].v !== '(') continue;
    const c = closeOf(V, j + 1);
    if (!kw(V.st[c + 1], 'OVER')) return true;
  }
  return false;
}
function colRefs(V, a, b, sc, own) {
  const out = [];
  for (let j = a; j < b; j++) {
    const t = V.st[j];
    if (own[j] !== sc || !isName(t)) continue;
    if (V.st[j + 1] && V.st[j + 1].v === '(') continue;
    if (V.st[j - 1] && V.st[j - 1].v === '.') continue;
    if (V.st[j + 1] && V.st[j + 1].v === '.' && isName(V.st[j + 2])) {
      out.push({ col: unq(V.st[j + 2].v).toLowerCase(), norm: (unq(t.v) + '.' + unq(V.st[j + 2].v)).toLowerCase(), text: t.v + '.' + V.st[j + 2].v });
      j += 2; continue;
    }
    out.push({ col: unq(t.v).toLowerCase(), norm: unq(t.v).toLowerCase(), text: t.v });
  }
  return out;
}
const normExpr = s => s.replace(/\s+/g, '').replace(/[[\]]/g, '').toLowerCase();
function covered(r, groups) {
  return groups.some(g => g === r.norm || g === r.col || g.endsWith('.' + r.col) && (r.norm === r.col || g === r.norm));
}

/* ======================= Cảnh báo kiểu "SQL Server sẽ báo lỗi" ======================= */
const MYSQL_FN = {
  IFNULL: 'IFNULL là hàm MySQL. SQL Server dùng ISNULL(x, y) hoặc COALESCE(x, y).',
  NOW: 'NOW() là hàm MySQL. SQL Server dùng GETDATE().',
  CURDATE: 'CURDATE() là hàm MySQL. SQL Server dùng CAST(GETDATE() AS DATE).',
  DATE_FORMAT: 'DATE_FORMAT là hàm MySQL. SQL Server dùng FORMAT() hoặc CONVERT(VARCHAR, ngày, kiểu).',
  STR_TO_DATE: 'STR_TO_DATE là hàm MySQL. SQL Server dùng CONVERT(DATE, chuỗi, kiểu).',
  GROUP_CONCAT: 'GROUP_CONCAT là hàm MySQL. SQL Server dùng STRING_AGG.',
  SUBSTR: 'SUBSTR là hàm MySQL/Oracle. SQL Server dùng SUBSTRING.',
  LENGTH: 'LENGTH là hàm MySQL. SQL Server dùng LEN.',
  INSTR: 'INSTR là hàm MySQL. SQL Server dùng CHARINDEX.'
};
function analyze(V) {
  const st = V.st, W = [];
  const add = t => { if (!W.includes(t)) W.push(t); };
  if (!st.length) return W;
  const first = st[0].u;
  if (st.some(t => t.t === 'str' && !t.n && /[^\x00-\x7F]/.test(t.v)))
    add("Chuỗi tiếng Việt có dấu nên viết N'…'. Thiếu N, SQL Server coi chuỗi là varchar nên có thể mất dấu, làm WHERE/LIKE so sánh sai.");
  let setIdx = -1, whereIdx = -1;
  if (first === 'UPDATE') st.forEach((t, k) => { if (V.dep[k] === 0 && kw(t, 'SET') && setIdx < 0) setIdx = k; if (V.dep[k] === 0 && kw(t, 'WHERE') && whereIdx < 0) whereIdx = k; });
  for (let k = 0; k < st.length; k++) {
    const t = st[k], nx = st[k + 1];
    if (kw(t, 'LIMIT')) add('LIMIT là cú pháp MySQL/PostgreSQL. SQL Server dùng TOP n hoặc OFFSET … FETCH.');
    if (t.t === 'id' && nx && nx.v === '(' && MYSQL_FN[t.u]) add(MYSQL_FN[t.u]);
    if (kw(t, 'AUTO_INCREMENT')) add('AUTO_INCREMENT là MySQL. SQL Server dùng IDENTITY(1,1).');
    if (t.t === 'qid' && t.tick) add('Dấu ` là của MySQL. SQL Server dùng [tên] hoặc "tên".');
    if (t.t === 'op' && t.v === '||') add('SQL Server nối chuỗi bằng + hoặc CONCAT(), không dùng ||.');
    if (first === 'ALTER' && kw(t, 'ADD') && kw(nx, 'COLUMN')) add('SQL Server viết ALTER TABLE … ADD tên_cột (không có chữ COLUMN).');
    if (t.t === 'op' && (t.v === '=' || t.v === '<>' || t.v === '!=') && kw(nx, 'NULL')) {
      const inSet = setIdx >= 0 && k > setIdx && (whereIdx < 0 || k < whereIdx) && V.dep[k] === 0;
      if (!inSet) add('So sánh = NULL / <> NULL luôn cho UNKNOWN nên không lọc được dòng nào. Dùng IS NULL / IS NOT NULL.');
    }
  }
  const scopes = findScopes(V), own = ownerMap(scopes, st.length);
  const isView = (first === 'CREATE' && (kw(st[1], 'VIEW') || (kw(st[1], 'OR') && kw(st[3], 'VIEW')))) || (first === 'ALTER' && kw(st[1], 'VIEW'));
  for (const sc of scopes) {
    if (sc.cl.ORDER != null && !sc.top && sc.cl.OFFSET == null && (sc.d > 0 || isView))
      add('SQL Server không cho ORDER BY trong view / subquery / CTE nếu không kèm TOP hoặc OFFSET (lỗi 1033). Đặt ORDER BY ở câu SELECT ngoài cùng.');
    const items = selectItems(V, sc.ls, sc.le, sc.d);
    const aggs = items.map(it => hasAgg(V, it.ea, it.eb, sc, own));
    const groups = sc.cl.GROUP != null ? splitList(V, sc.cl.GROUP + 2, nextClause(sc, sc.cl.GROUP), sc.d).map(([x, y]) => normExpr(rng(V, x, y))) : null;
    if (groups || aggs.some(Boolean)) {
      items.forEach((it, i) => {
        if (aggs[i] || it.star || it.constant) return;
        if (groups && groups.includes(normExpr(it.text))) return;
        const refs = it.bare ? [it.bare] : colRefs(V, it.ea, it.eb, sc, own).filter(r => ALL_COLS.has(r.col));
        const bad = refs.filter(r => !groups || !covered(r, groups));
        if (bad.length) add(`Cột ${bad[0].text} không nằm trong GROUP BY và cũng không nằm trong hàm gộp. SQL Server báo lỗi 8120 (SQLite thì vẫn chạy, nên kết quả có thể trông như đúng).`);
      });
    }
    const aliases = new Map(items.filter(it => it.alias && !(it.bare && it.bare.col === it.alias.toLowerCase())).map(it => [it.alias.toLowerCase(), it.alias]));
    [['WHERE', 'WHERE', 1], ['GROUP', 'GROUP BY', 2], ['HAVING', 'HAVING', 1]].forEach(([c, name, skip]) => {
      const a0 = sc.cl[c]; if (a0 == null) return;
      const b = nextClause(sc, a0);
      for (let j = a0 + skip; j < b; j++) {
        const t = st[j];
        if (own[j] !== sc || !isName(t)) continue;
        if ((st[j - 1] && st[j - 1].v === '.') || (st[j + 1] && (st[j + 1].v === '.' || st[j + 1].v === '('))) continue;
        const nm = unq(t.v).toLowerCase();
        if (aliases.has(nm) && (c === 'HAVING' || !ALL_COLS.has(nm)))
          add(`Alias "${aliases.get(nm)}" đặt ở SELECT không dùng được trong ${name} trên SQL Server (lỗi 207 Invalid column name), vì ${name} chạy trước SELECT. Viết lại biểu thức đầy đủ.`);
      }
    });
  }
  return W;
}

/* ======================= Câu lệnh không hỗ trợ / bỏ qua ======================= */
const UNSUP_TAIL = ' Cú pháp này chạy trên SQL Server, nhưng bộ chạy thử trong trình duyệt (SQLite) không có. Hãy tự đối chiếu với đáp án, hoặc chạy trên SQL Server / dbfiddle.uk.';
function checkSkip(V) {
  const st = V.st, f = st[0].u;
  if (f === 'SET' && st[1] && st[1].t !== 'var') return 'Bỏ qua lệnh SET ' + (st[1].v || '') + ' … (chỉ có tác dụng trên SQL Server).';
  if (f === 'USE') return 'Bỏ qua lệnh USE (bộ chạy thử chỉ có một CSDL).';
  return null;
}
function checkUnsupported(V) {
  const st = V.st, U = st.filter(t => t.t === 'id').map(t => t.u), f = st[0].u;
  const has = w => U.includes(w);
  if (st.some(t => t.t === 'var')) return 'Câu lệnh dùng biến T-SQL (@tên, DECLARE, SET @…).' + UNSUP_TAIL;
  if (has('PIVOT') || has('UNPIVOT')) return 'Câu lệnh dùng PIVOT/UNPIVOT. Muốn được chấm tự động, hãy viết bằng SUM(CASE WHEN … THEN … ELSE 0 END).' + UNSUP_TAIL;
  for (let k = 1; k < st.length; k++) if (kw(st[k], 'APPLY') && (kw(st[k - 1], 'CROSS') || kw(st[k - 1], 'OUTER'))) return 'Câu lệnh dùng CROSS APPLY / OUTER APPLY.' + UNSUP_TAIL;
  if (f === 'MERGE') return 'Câu lệnh MERGE.' + UNSUP_TAIL;
  if (f === 'EXEC' || f === 'EXECUTE' || /^SP_/.test(f || '')) return 'Câu lệnh gọi stored procedure (EXEC).' + UNSUP_TAIL;
  const objKw = f === 'CREATE' && kw(st[1], 'OR') ? U[3] : U[1];
  if ((f === 'CREATE' || f === 'ALTER' || f === 'DROP') && ['PROC', 'PROCEDURE', 'FUNCTION', 'TRIGGER'].includes(objKw)) return 'Câu lệnh tạo/sửa stored procedure, function hoặc trigger theo cú pháp T-SQL.' + UNSUP_TAIL;
  if (has('CATCH') || (has('BEGIN') && has('TRY'))) return 'Câu lệnh dùng TRY…CATCH.' + UNSUP_TAIL;
  if (has('THROW') || has('RAISERROR')) return 'Câu lệnh dùng THROW / RAISERROR.' + UNSUP_TAIL;
  if (['IF', 'WHILE', 'PRINT', 'DECLARE', 'RETURN', 'GOTO', 'WAITFOR'].includes(f)) return 'Câu lệnh điều khiển T-SQL (' + f + ').' + UNSUP_TAIL;
  if (f === 'ALTER' && U[1] === 'TABLE') {
    for (let k = 2; k < st.length; k++) {
      if (kw(st[k], 'ALTER') && kw(st[k + 1], 'COLUMN')) return 'ALTER TABLE … ALTER COLUMN.' + UNSUP_TAIL;
      if ((kw(st[k], 'ADD') || kw(st[k], 'DROP')) && ['CONSTRAINT', 'PRIMARY', 'FOREIGN', 'CHECK', 'UNIQUE'].includes(st[k + 1] && st[k + 1].u))
        return 'Thêm/xóa ràng buộc bằng ALTER TABLE … ADD/DROP CONSTRAINT.' + UNSUP_TAIL;
    }
  }
  if (has('OUTPUT') && ['INSERT', 'UPDATE', 'DELETE'].includes(f)) return 'Mệnh đề OUTPUT.' + UNSUP_TAIL;
  if (['GRANT', 'REVOKE', 'DENY', 'BACKUP', 'RESTORE'].includes(f)) return 'Lệnh ' + f + '.' + UNSUP_TAIL;
  if (f === 'CREATE' && ['DATABASE', 'LOGIN', 'USER', 'SCHEMA', 'TYPE', 'SEQUENCE'].includes(U[1])) return 'Lệnh CREATE ' + U[1] + '.' + UNSUP_TAIL;
  if (has('XML') && has('FOR')) return 'FOR XML.' + UNSUP_TAIL;
  if (has('ROLLUP') || has('CUBE') || (has('GROUPING') && has('SETS'))) return 'GROUP BY ROLLUP / CUBE / GROUPING SETS.' + UNSUP_TAIL;
  return null;
}

/* ======================= Các bước chuyển T-SQL → SQLite ======================= */
const CHAR_TYPES = new Set('CHAR VARCHAR NCHAR NVARCHAR TEXT NTEXT SYSNAME'.split(' '));
const TEXT_FN = new Set('LEFT RIGHT SUBSTRING UPPER LOWER LTRIM RTRIM TRIM REPLACE CONCAT CONCAT_WS FORMAT STR REPLICATE SPACE REVERSE STUFF CHAR NCHAR DATENAME STRING_AGG QUOTENAME'.split(' '));
const HINTS = new Set('NOLOCK UPDLOCK HOLDLOCK ROWLOCK PAGLOCK TABLOCK TABLOCKX READPAST XLOCK NOWAIT READCOMMITTED READUNCOMMITTED SERIALIZABLE REPEATABLEREAD INDEX FORCESEEK SNAPSHOT'.split(' '));
const IDX_OPTS = new Set('FILLFACTOR PAD_INDEX STATISTICS_NORECOMPUTE IGNORE_DUP_KEY ALLOW_ROW_LOCKS ALLOW_PAGE_LOCKS ONLINE SORT_IN_TEMPDB DROP_EXISTING DATA_COMPRESSION OPTIMIZE_FOR_SEQUENTIAL_KEY MAXDOP RESUMABLE'.split(' '));
const NOWFN = new Set('GETDATE SYSDATETIME GETUTCDATE SYSUTCDATETIME CURRENT_TIMESTAMP'.split(' '));
const DATEFN = new Set('DATEDIFF DATEDIFF_BIG DATEADD DATEPART DATENAME DATETRUNC'.split(' '));
const RENAME = {
  ISNULL: 'IFNULL', LEFT: '__LEFT', RIGHT: '__RIGHT', NEWID: 'RANDOM', COUNT_BIG: 'COUNT', UPPER: '__UPPER', LOWER: '__LOWER',
  LEN: '__LEN', SYSDATETIME: 'GETDATE', GETUTCDATE: 'GETDATE', SYSUTCDATETIME: 'GETDATE', TRY_CAST: 'CAST', TRY_CONVERT: 'CONVERT', LOG: 'ln', DATEDIFF_BIG: 'DATEDIFF'
};

function stripComments(text) { return tokenize(text).map(t => t.t === 'cm' ? (t.v.startsWith('--') ? '' : ' ') : t.v).join(''); }
function dropN(text) { return tokenize(text).map(t => (t.t === 'str' && t.n) ? t.v.slice(1) : t.v).join(''); }

function isTextOperandLeft(V, j) {
  const t = V.st[j]; if (!t) return false;
  if (t.t === 'str') return true;
  if (isName(t)) return TEXT_COLS.has(unq(t.v).toLowerCase());
  if (t.t === 'op' && t.v === ')') { const o = openOf(V, j); return o > 0 && isTextCall(V, o - 1, o, j); }
  return false;
}
function isTextOperandRight(V, j) {
  const t = V.st[j]; if (!t) return false;
  if (t.t === 'str') return true;
  if (isName(t)) {
    const nx = V.st[j + 1];
    if (nx && nx.v === '(') return isTextCall(V, j, j + 1, closeOf(V, j + 1));
    if (nx && nx.v === '.' && isName(V.st[j + 2])) return TEXT_COLS.has(unq(V.st[j + 2].v).toLowerCase());
    return TEXT_COLS.has(unq(t.v).toLowerCase());
  }
  return false;
}
function isTextCall(V, f, o, c) {
  const fn = V.st[f]; if (!fn || fn.t !== 'id') return false;
  if (TEXT_FN.has(fn.u)) return true;
  if (fn.u === 'CAST') { for (let j = c - 1; j > o; j--) if (kw(V.st[j], 'AS') && V.dep[j] === V.dep[o] + 1) return CHAR_TYPES.has(V.st[j + 1] && V.st[j + 1].u); return false; }
  if (fn.u === 'CONVERT' || fn.u === 'TRY_CONVERT') return CHAR_TYPES.has(V.st[o + 1] && V.st[o + 1].u);
  if (fn.u === 'ISNULL' || fn.u === 'COALESCE') return isTextOperandRight(V, o + 1);
  return false;
}
function passConcat(s) {
  if (s.indexOf('+') < 0) return s;
  const V = view(s), E = [];
  for (let k = 1; k < V.st.length - 1; k++) {
    const t = V.st[k];
    if (t.t === 'op' && t.v === '+' && (isTextOperandLeft(V, k - 1) || isTextOperandRight(V, k + 1))) E.push({ a: k, b: k + 1, text: '||' });
  }
  return applyEdits(V, E);
}
function normDateLit(t) {
  const pre = t.n ? 'N' : '';
  // '2026-04-02 00:00:00' và '2026-04-02' là cùng một thời điểm; cột DATE lưu dạng 'YYYY-MM-DD' nên bỏ phần giờ 0:00.
  const inner = t.v.slice(t.n ? 2 : 1, -1).replace(/^(\d{4}-?\d{2}-?\d{2})[ T]0?0:00(?::00(?:\.0+)?)?$/, '$1');
  let m = /^(\d{4})(\d{2})(\d{2})(?:\s+(\d{1,2}:\d{2}(?::\d{2})?))?$/.exec(inner);
  if (m && +m[2] >= 1 && +m[2] <= 12 && +m[3] >= 1 && +m[3] <= 31) return `${pre}'${m[1]}-${m[2]}-${m[3]}${m[4] ? ' ' + m[4] : ''}'`;
  if (inner !== t.v.slice(t.n ? 2 : 1, -1)) return `${pre}'${inner}'`;
  m = /^(\d{4})[/.](\d{1,2})[/.](\d{1,2})$/.exec(inner);
  if (m) return `${pre}'${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}'`;
  return null;
}
function passSimple(s) {
  s = s.replace(/\b(?:BIG|SMALL|TINY)?INT\s+IDENTITY\s*(?:\(\s*\d+\s*,\s*\d+\s*\))?((?:\s+NOT\s+NULL)?)((?:\s+CONSTRAINT\s+\w+)?)\s+PRIMARY\s+KEY/gi, 'INTEGER$1$2 PRIMARY KEY AUTOINCREMENT')
       .replace(/\bIDENTITY\s*(?:\(\s*\d+\s*,\s*\d+\s*\))?/gi, '');
  const V = view(s), st = V.st, E = [];
  if (!st.length) return s;
  const f = st[0].u;
  if (f === 'BEGIN' && (kw(st[1], 'TRAN') || kw(st[1], 'TRANSACTION'))) return 'BEGIN TRANSACTION';
  if (f === 'COMMIT') return 'COMMIT';
  if (f === 'ROLLBACK') return 'ROLLBACK';
  if (f === 'SAVE' && (kw(st[1], 'TRAN') || kw(st[1], 'TRANSACTION')) && st[2]) return 'SAVEPOINT ' + st[2].v;
  if (f === 'TRUNCATE' && kw(st[1], 'TABLE')) E.push({ a: 0, b: 2, text: 'DELETE FROM' });
  for (let k = 0; k < st.length; k++) {
    const t = st[k], nx = st[k + 1];
    if (((t.t === 'id' && t.u === 'DBO') || (t.t === 'qid' && /^\[dbo\]$/i.test(t.v))) && nx && nx.v === '.') { E.push({ a: k, b: k + 2, text: '' }); k++; continue; }
    if (t.t === 'tmp') { E.push({ a: k, b: k + 1, text: 'temp_' + t.v.replace(/^#+/, '') }); continue; }
    if (t.t === 'id' && (t.u === 'CLUSTERED' || t.u === 'NONCLUSTERED')) { E.push({ a: k, b: k + 1, text: '' }); continue; }
    if (t.t === 'str') { const r = normDateLit(t); if (r) E.push({ a: k, b: k + 1, text: r }); continue; }
    if (kw(t, 'WITH') && nx && nx.v === '(' && st[k + 2] && st[k + 2].t === 'id' && HINTS.has(st[k + 2].u)) { const c = closeOf(V, k + 1); E.push({ a: k, b: c + 1, text: '' }); k = c; continue; }
    if (t.v === '(' && nx && kw(nx, 'NOLOCK') && st[k + 2] && st[k + 2].v === ')') { E.push({ a: k, b: k + 3, text: '' }); k += 2; continue; }
    if (kw(t, 'DEFAULT')) {
      let j = k + 1, par = 0;
      while (st[j] && st[j].v === '(') { j++; par++; }
      if (st[j] && st[j].t === 'id' && NOWFN.has(st[j].u)) {
        let e = j + 1;
        if (st[e] && st[e].v === '(' && st[e + 1] && st[e + 1].v === ')') e += 2;
        while (par > 0 && st[e] && st[e].v === ')') { e++; par--; }
        E.push({ a: k + 1, b: e, text: 'CURRENT_DATE' }); k = e - 1; continue;
      }
    }
    if (kw(t, 'INCLUDE') && nx && nx.v === '(' && f === 'CREATE') { const c = closeOf(V, k + 1); E.push({ a: k, b: c + 1, text: '' }); k = c; continue; }
    // Kiểu script SSMS sinh ra: WITH (FILLFACTOR = 90, PAD_INDEX = OFF…) và ON [PRIMARY] (filegroup)
    if (kw(t, 'WITH') && nx && nx.v === '(' && st[k + 2] && st[k + 2].t === 'id' && IDX_OPTS.has(st[k + 2].u) && (f === 'CREATE' || f === 'ALTER')) { const c = closeOf(V, k + 1); E.push({ a: k, b: c + 1, text: '' }); k = c; continue; }
    if ((kw(t, 'ON') || kw(t, 'TEXTIMAGE_ON')) && (f === 'CREATE' || f === 'ALTER') && nx && ((nx.t === 'qid' && /^\[PRIMARY\]$/i.test(nx.v)) || (kw(nx, 'PRIMARY') && !kw(st[k + 2], 'KEY')))) { E.push({ a: k, b: k + 2, text: '' }); k++; continue; }
    // Khóa ngoại khai báo ngay trên cột: [CONSTRAINT FK_x] FOREIGN KEY REFERENCES Bang(Cot) → SQLite chỉ nhận REFERENCES
    if (kw(t, 'FOREIGN') && kw(nx, 'KEY') && kw(st[k + 2], 'REFERENCES')) { E.push({ a: k, b: k + 2, text: '' }); k++; continue; }
    if (t.t === 'id' && nx && nx.v === '(') {
      if (DATEFN.has(t.u) && st[k + 2] && st[k + 2].t === 'id' && st[k + 3] && st[k + 3].v === ',') {
        if (RENAME[t.u]) E.push({ a: k, b: k + 1, text: RENAME[t.u] });
        E.push({ a: k + 2, b: k + 3, text: "'" + st[k + 2].u + "'" }); k += 2; continue;
      }
      if (RENAME[t.u]) { E.push({ a: k, b: k + 1, text: RENAME[t.u] }); continue; }
    }
  }
  return applyEdits(V, E);
}
function passAvg(s) {
  if (!/\bAVG\s*\(/i.test(s)) return s;
  const V = view(s), st = V.st, E = [];
  for (let k = 0; k < st.length; k++) {
    if (!(kw(st[k], 'AVG') && st[k + 1] && st[k + 1].v === '(')) continue;
    const c = closeOf(V, k + 1);
    if (c < 0 || kw(st[c + 1], 'OVER') || kw(st[k + 2], 'DISTINCT') || c === k + 2) continue;
    const inner = rng(V, k + 2, c);
    E.push({ a: k, b: c + 1, text: `__AVG(${inner}, typeof(${inner}))` });
    k = c;
  }
  return applyEdits(V, E);
}
function parseType(text) {
  const m = /^\s*([A-Za-z_][\w]*)\s*(?:\(\s*(MAX|\d+)\s*(?:,\s*(\d+))?\s*\))?\s*$/i.exec(text || '');
  if (!m) return { name: String(text || '').trim().toUpperCase(), raw: String(text || '').trim() };
  return { name: m[1].toUpperCase(), len: m[2] ? m[2].toUpperCase() : null, scale: m[3] != null ? +m[3] : null, raw: text.trim() };
}
function castTo(expr, ty, style) {
  const n = ty.name, sty = style == null ? 'NULL' : style;
  if (CHAR_TYPES.has(n)) {
    const len = ty.len === 'MAX' ? 0 : ty.len ? +ty.len : 30;
    return style != null ? `__CONVERT(${expr}, ${style}, ${len})` : `__STR(${expr}, ${len})`;
  }
  if (n === 'DATE') return `__TODATE(${expr}, ${sty})`;
  if (/^(SMALL)?DATETIME(2|OFFSET)?$/.test(n)) return `__TODATETIME(${expr}, ${sty})`;
  if (n === 'TIME') return `time(${expr})`;
  if (n === 'DECIMAL' || n === 'NUMERIC' || n === 'DEC') return `round(CAST(${expr} AS REAL), ${ty.scale == null ? 0 : ty.scale})`;
  if (n === 'MONEY' || n === 'SMALLMONEY') return `round(CAST(${expr} AS REAL), 4)`;
  if (n === 'FLOAT' || n === 'REAL') return `CAST(${expr} AS REAL)`;
  if (/^(BIG|SMALL|TINY)?INT$/.test(n)) return `CAST(${expr} AS INTEGER)`;
  if (n === 'BIT') return `(CASE WHEN (${expr}) IS NULL THEN NULL WHEN (${expr}) <> 0 THEN 1 ELSE 0 END)`;
  return `CAST(${expr} AS ${ty.raw})`;
}
function splitAs(arg) {
  const V = view(arg);
  for (let k = V.st.length - 1; k > 0; k--) if (kw(V.st[k], 'AS') && V.dep[k] === 0) return [rng(V, 0, k), rng(V, k + 1, V.st.length)];
  return [arg, null];
}
function rewriteCalls(text, names, fn) {
  const V = view(text), st = V.st, E = [];
  for (let k = 0; k < st.length; k++) {
    const t = st[k];
    if (t.t === 'id' && names.has(t.u) && st[k + 1] && st[k + 1].v === '(') {
      const c = closeOf(V, k + 1); if (c < 0) continue;
      const args = c === k + 2 ? [] : splitList(V, k + 2, c, V.dep[k + 2]).map(([x, y]) => rewriteCalls(rng(V, x, y), names, fn).trim());
      const rep = fn(t.u, args);
      E.push({ a: k, b: c + 1, text: rep != null ? rep : t.v + '(' + args.join(', ') + ')' });
      k = c;
    }
  }
  return applyEdits(V, E);
}
const CALLS = new Set(['CAST', 'CONVERT', 'CHARINDEX', 'FORMAT', 'ROUND', 'EOMONTH']);
function passCalls(s) {
  return rewriteCalls(s, CALLS, (name, args) => {
    if (name === 'CAST') { const [e, ty] = splitAs(args[0] || ''); return ty == null ? null : castTo(e.trim(), parseType(ty), null); }
    if (name === 'CONVERT') return args.length < 2 ? null : castTo(args[1], parseType(args[0]), args[2] != null ? args[2] : null);
    if (name === 'CHARINDEX') return (args.length === 3 ? '__CHARINDEX3(' : '__CHARINDEX(') + args.join(', ') + ')';
    if (name === 'FORMAT') return (args.length === 3 ? '__FORMAT3(' : '__FORMAT(') + args.join(', ') + ')';
    if (name === 'ROUND') return args.length === 3 ? `__ROUND3(${args.join(', ')})` : args.length === 2 ? `__ROUND(${args.join(', ')})` : null;
    if (name === 'EOMONTH') return args.length === 2 ? `__EOMONTH2(${args.join(', ')})` : null;
    return null;
  });
}
function passStringAgg(s) {
  if (!/STRING_AGG/i.test(s)) return s;
  const V = view(s), st = V.st, E = [];
  for (let k = 0; k < st.length; k++) {
    if (!(kw(st[k], 'STRING_AGG') && st[k + 1] && st[k + 1].v === '(')) continue;
    const c = closeOf(V, k + 1), inner = rng(V, k + 2, c);
    let e = c + 1, ord = '';
    if (kw(st[e], 'WITHIN') && kw(st[e + 1], 'GROUP') && st[e + 2] && st[e + 2].v === '(') { const c2 = closeOf(V, e + 2); ord = ' ' + rng(V, e + 3, c2); e = c2 + 1; }
    E.push({ a: k, b: e, text: `group_concat(${inner}${ord})` }); k = e - 1;
  }
  return applyEdits(V, E);
}
function passMax(s) {
  if (!/\(\s*MAX\s*\)/i.test(s)) return s;
  const V = view(s), st = V.st, E = [];
  for (let k = 1; k + 2 < st.length; k++)
    if (st[k].v === '(' && kw(st[k + 1], 'MAX') && st[k + 2].v === ')' && st[k - 1].t === 'id' && /CHAR|BINARY|TEXT/.test(st[k - 1].u)) E.push({ a: k, b: k + 3, text: '' });
  return applyEdits(V, E);
}
function passOffset(s) {
  if (!/\bOFFSET\b/i.test(s)) return s;
  const V = view(s), st = V.st, E = [];
  for (let k = 0; k < st.length; k++) {
    if (!kw(st[k], 'OFFSET') || !st[k + 1]) continue;
    const off = st[k + 1].v; let j = k + 2;
    if (kw(st[j], 'ROW') || kw(st[j], 'ROWS')) j++; else continue;
    let fetch = '-1';
    if (kw(st[j], 'FETCH') && (kw(st[j + 1], 'NEXT') || kw(st[j + 1], 'FIRST')) && st[j + 2]) {
      fetch = st[j + 2].v; j += 3;
      if (kw(st[j], 'ROW') || kw(st[j], 'ROWS')) j++;
      if (kw(st[j], 'ONLY')) j++;
    }
    E.push({ a: k, b: j, text: `LIMIT ${fetch} OFFSET ${off}` }); k = j - 1;
  }
  return applyEdits(V, E);
}
function substituteAliases(V, a, b, items, d) {
  const byAlias = new Map(items.filter(it => it.alias).map(it => [it.alias.toLowerCase(), it.text]));
  const E = [];
  for (let j = a; j < b; j++) {
    const t = V.st[j], prev = V.st[j - 1];
    if (t.t === 'num' && V.dep[j] === d && (kw(prev, 'BY') || (prev && prev.v === ',' && V.dep[j - 1] === d)) && items[+t.v - 1]) { E.push({ a: j, b: j + 1, text: '(' + items[+t.v - 1].text + ')' }); continue; }
    if (isName(t) && !(prev && prev.v === '.') && !(V.st[j + 1] && (V.st[j + 1].v === '.' || V.st[j + 1].v === '('))) {
      const ex = byAlias.get(unq(t.v).toLowerCase());
      if (ex) E.push({ a: j, b: j + 1, text: '(' + ex + ')' });
    }
  }
  const W = { toks: V.toks.slice(V.S[a], V.S[b - 1] + 1), S: V.S.slice(a, b).map(i => i - V.S[a]), st: V.st.slice(a, b) };
  return applyEdits(W, E.map(e => ({ a: e.a - a, b: e.b - a, text: e.text })));
}
function passTop(s) {
  for (let guard = 0; guard < 30; guard++) {
    const V = view(s), st = V.st;
    let k = -1;
    for (let j = 0; j < st.length; j++) {
      if (!kw(st[j], 'TOP')) continue;
      const p = st[j - 1];
      if (p && (kw(p, 'SELECT') || ((kw(p, 'DISTINCT') || kw(p, 'ALL')) && kw(st[j - 2], 'SELECT')))) { k = j; break; }
      if (p && (kw(p, 'UPDATE') || kw(p, 'DELETE') || kw(p, 'INSERT'))) throw new Error('TOP trong UPDATE/DELETE/INSERT chưa được bộ chạy thử hỗ trợ.');
    }
    if (k < 0) return s;
    const sel = kw(st[k - 1], 'SELECT') ? k - 1 : k - 2;
    let j = k + 1, n;
    if (st[j] && st[j].v === '(') { const c = closeOf(V, j); n = rng(V, j + 1, c).trim(); j = c + 1; } else { n = st[j] ? st[j].v : ''; j++; }
    if (!/^\d+$/.test(n)) throw new Error('Bộ chạy thử chỉ hỗ trợ TOP với số cố định (TOP 5 hoặc TOP (5)).');
    if (kw(st[j], 'PERCENT')) {                    // SQL Server làm tròn lên: TOP 50 PERCENT của 5 dòng = 3 dòng
      j++;
      if (kw(st[j], 'WITH') && kw(st[j + 1], 'TIES')) throw new Error('TOP … PERCENT WITH TIES chưa được bộ chạy thử hỗ trợ.');
      const sp = findScopes(V).find(x => x.k === sel);
      const body = rng(V, sel, k) + ' ' + rng(V, j, sp.cl.ORDER != null ? sp.cl.ORDER : sp.e);
      s = applyEdits(V, [{ a: k, b: j, text: '' }, { a: sp.e, b: sp.e, text: ` LIMIT (SELECT (COUNT(*) * ${n} + 99) / 100 FROM (${body})) ` }]);
      continue;
    }
    let ties = false;
    if (kw(st[j], 'WITH') && kw(st[j + 1], 'TIES')) { ties = true; j += 2; }
    const sc = findScopes(V).find(x => x.k === sel);
    if (!ties) { s = applyEdits(V, [{ a: k, b: j, text: '' }, { a: sc.e, b: sc.e, text: ` LIMIT ${n} ` }]); continue; }
    if (sc.cl.ORDER == null) throw new Error('TOP … WITH TIES bắt buộc phải có ORDER BY (SQL Server cũng báo lỗi).');
    const distinct = kw(st[sel + 1], 'DISTINCT') ? 'DISTINCT ' : '';
    const items = selectItems(V, j, sc.le, sc.d);
    const ord = substituteAliases(V, sc.cl.ORDER + 2, sc.e, items, sc.d);
    const rep = `SELECT * FROM (SELECT ${distinct}${rng(V, j, sc.le)}, RANK() OVER (ORDER BY ${ord}) AS __rk ${rng(V, sc.le, sc.cl.ORDER)}) AS __wt WHERE __rk <= ${n} ORDER BY __rk`;
    s = applyEdits(V, [{ a: sel, b: sc.e, text: rep }]);
  }
  return s;
}
function passSelectInto(s) {
  const V = view(s), st = V.st;
  if (!st.length || !(kw(st[0], 'SELECT') || kw(st[0], 'WITH'))) return s;
  for (let k = 1; k < st.length; k++) {
    if (kw(st[k], 'INTO') && V.dep[k] === 0 && isName(st[k + 1])) {
      return 'CREATE TABLE ' + st[k + 1].v + ' AS ' + applyEdits(V, [{ a: k, b: k + 2, text: '' }]);
    }
  }
  return s;
}
const JOIN_KW = new Set('JOIN INNER LEFT RIGHT FULL CROSS'.split(' '));
const REF_STOP = new Set('JOIN INNER LEFT RIGHT FULL CROSS ON WHERE SET GROUP ORDER'.split(' '));
function tableRef(st, j) {                       // name [AS] alias → {name, alias, end}
  if (!isName(st[j])) return null;
  let e = j + 1, alias = null;
  if (kw(st[e], 'AS') && isName(st[e + 1])) { alias = st[e + 1].v; e += 2; }
  else if (isName(st[e]) && !(st[e].t === 'id' && REF_STOP.has(st[e].u))) { alias = st[e].v; e++; }
  return { name: st[j].v, alias, end: e };
}
function aliasTable(V, a, b, alias) {
  const st = V.st;
  for (let j = a; j < b; j++) {
    const r = tableRef(st, j);
    if (r && V.dep[j] === 0 && r.alias && unq(r.alias).toLowerCase() === unq(alias).toLowerCase()) return r.name;
  }
  return alias;
}
function passUpdateDelete(s) {
  const V = view(s), st = V.st;
  if (!st.length) return s;
  if (kw(st[0], 'UPDATE')) {
    let setK = -1, fromK = -1, whereK = -1;
    for (let k = 1; k < st.length; k++) {
      if (V.dep[k] !== 0 || st[k].t !== 'id') continue;
      if (st[k].u === 'SET' && setK < 0) setK = k;
      else if (st[k].u === 'FROM' && setK >= 0 && fromK < 0 && whereK < 0) fromK = k;
      else if (st[k].u === 'WHERE' && setK >= 0 && whereK < 0) whereK = k;
    }
    if (setK < 0) return s;
    const setEnd = fromK >= 0 ? fromK : whereK >= 0 ? whereK : st.length;
    const asg = splitList(V, setK + 1, setEnd, 0).map(([x, y]) => {
      const c = isName(st[x]) && st[x + 1] && st[x + 1].v === '.' && isName(st[x + 2]) ? x + 2 : x;
      // T-SQL cho viết gọn SET GiaBan *= 1.1 (cả += -= /= %=); SQLite không có nên đổi thành GiaBan = GiaBan * (1.1).
      if (isName(st[c]) && st[c + 1] && /^[-+*\/%]$/.test(st[c + 1].v) && st[c + 2] && st[c + 2].v === '=')
        return `${st[c].v} = ${st[c].v} ${st[c + 1].v} (${rng(V, c + 3, y)})`;
      return rng(V, c, y);
    }).join(', ');
    const whereText = whereK >= 0 ? rng(V, whereK + 1, st.length) : null;
    if (fromK < 0) return `UPDATE ${rng(V, 1, setK)} SET ${asg}` + (whereText != null ? ` WHERE ${whereText}` : '');
    const tgt = st[1].v, fromEnd = whereK >= 0 ? whereK : st.length;
    const r = tableRef(st, fromK + 1);
    if (r && (unq(r.alias || r.name).toLowerCase() === unq(tgt).toLowerCase() || unq(r.name).toLowerCase() === unq(tgt).toLowerCase())) {
      const alias = r.alias || r.name; let e = r.end, extra = null, rest = '';
      if (e < fromEnd && st[e].v === ',') rest = rng(V, e + 1, fromEnd);
      else if (e < fromEnd) {
        let j = e;
        if (kw(st[j], 'INNER')) j++;
        if (!kw(st[j], 'JOIN')) throw new Error('UPDATE … FROM chỉ hỗ trợ INNER JOIN trong bộ chạy thử.');
        let on = -1; for (let x = j + 1; x < fromEnd; x++) if (V.dep[x] === 0 && kw(st[x], 'ON')) { on = x; break; }
        if (on < 0) throw new Error('UPDATE … FROM … JOIN thiếu ON.');
        let ce = fromEnd; for (let x = on + 1; x < fromEnd; x++) if (V.dep[x] === 0 && st[x].t === 'id' && JOIN_KW.has(st[x].u)) { ce = x; break; }
        extra = rng(V, on + 1, ce);
        rest = rng(V, j + 1, on) + ' ' + rng(V, ce, fromEnd);
      }
      const conds = [extra, whereText].filter(Boolean).map(c => `(${c})`).join(' AND ');
      return `UPDATE ${r.name} AS ${alias} SET ${asg}` + (rest.trim() ? ` FROM ${rest}` : '') + (conds ? ` WHERE ${conds}` : '');
    }
    const table = aliasTable(V, fromK + 1, fromEnd, tgt);
    return `UPDATE ${table} SET ${asg} WHERE rowid IN (SELECT ${tgt}.rowid FROM ${rng(V, fromK + 1, st.length)})`;
  }
  if (kw(st[0], 'DELETE')) {
    let t = 1; if (kw(st[1], 'FROM')) t = 2;
    if (!isName(st[t]) || !kw(st[t + 1], 'FROM')) return s;
    const alias = st[t].v, whereK = st.findIndex((x, k) => k > t + 1 && V.dep[k] === 0 && kw(x, 'WHERE'));
    const table = aliasTable(V, t + 2, whereK >= 0 ? whereK : st.length, alias);
    return `DELETE FROM ${table} WHERE rowid IN (SELECT ${alias}.rowid FROM ${rng(V, t + 2, st.length)})`;
  }
  return s;
}
function passViews(s) {
  const V = view(s), st = V.st;
  if (kw(st[0], 'CREATE') && kw(st[1], 'OR') && kw(st[2], 'ALTER') && kw(st[3], 'VIEW') && st[4]) return [`DROP VIEW IF EXISTS ${st[4].v}`, 'CREATE VIEW ' + rng(V, 4, st.length)];
  if (kw(st[0], 'ALTER') && kw(st[1], 'VIEW') && st[2]) return [`DROP VIEW IF EXISTS ${st[2].v}`, 'CREATE VIEW ' + rng(V, 2, st.length)];
  return [s];
}

/* ---- Các bước mô phỏng collation của SQL Server (CI_AS, bỏ qua dấu cách cuối, thứ tự chữ Việt) ---- */
const ARITH = new Set(['+', '-', '*', '/', '%', '||', '&', '|', '^']);
const KW_BEFORE_PAREN = new Set('AND OR NOT WHERE ON WHEN THEN ELSE HAVING SELECT IN EXISTS BY AS IS RETURN ALL ANY SOME SET VALUES'.split(' '));
const CMP = new Set(['=', '<>', '!=', '<', '>', '<=', '>=', '!<', '!>']);
/* Vế trái của toán tử ở vị trí k: tên cột (có thể a.b), hằng, lời gọi hàm, (…). Trả về chỉ số bắt đầu, -1 nếu là biểu thức phức tạp. */
function operandLeft(V, k) {
  const st = V.st, t = st[k - 1]; if (!t) return -1;
  let a;
  if (t.t === 'str' || t.t === 'num') a = k - 1;
  else if (isName(t)) { a = k - 1; while (a >= 2 && st[a - 1].v === '.' && isName(st[a - 2])) a -= 2; }
  else if (t.t === 'op' && t.v === ')') {
    const o = openOf(V, k - 1); if (o < 0) return -1;
    a = o;
    if (o > 0 && st[o - 1].t === 'id' && !KW_BEFORE_PAREN.has(st[o - 1].u)) { a = o - 1; while (a >= 2 && st[a - 1].v === '.' && isName(st[a - 2])) a -= 2; }
  } else return -1;
  const p = st[a - 1];
  if (p && p.t === 'op' && (ARITH.has(p.v) || CMP.has(p.v))) return -1;
  return a;
}
/* Vế phải bắt đầu ở k + 1. Trả về chỉ số ngay sau vế phải, -1 nếu là biểu thức phức tạp. */
function operandRight(V, k) {
  const st = V.st, t = st[k + 1]; if (!t) return -1;
  let e;
  if (t.t === 'str' || t.t === 'num') e = k + 2;
  else if (isName(t)) {
    e = k + 2; while (st[e] && st[e].v === '.' && isName(st[e + 1])) e += 2;
    if (st[e] && st[e].v === '(') { const c = closeOf(V, e); if (c < 0) return -1; e = c + 1; }
  } else if (t.t === 'op' && t.v === '(') { const c = closeOf(V, k + 1); if (c < 0) return -1; e = c + 1; }
  else return -1;
  const n = st[e];
  if (n && n.t === 'op' && (ARITH.has(n.v) || n.v === '.')) return -1;
  if (n && kw(n, 'COLLATE')) return -1;
  return e;
}
const strInner = t => t.v.slice(t.n ? 2 : 1, -1);
const needsCI = t => !!t && t.t === 'str' && (/\p{L}/u.test(strInner(t)) || / $/.test(strInner(t)));

/* SELECT TongTien = SUM(…)  →  SELECT SUM(…) AS TongTien (cách đặt alias riêng của T-SQL). */
function passAliasEq(s) {
  if (s.indexOf('=') < 0) return s;
  const V = view(s), E = [];
  for (const sc of findScopes(V))
    for (const it of selectItems(V, sc.ls, sc.le, sc.d))
      if (it.alias && it.ea === it.a + 2 && V.st[it.a].t !== 'var') E.push({ a: it.a, b: it.b, text: `${it.text.trim()} AS ${V.st[it.a].v}` });
  return E.length ? applyEdits(V, E) : s;
}

/* x > ALL (SELECT …), x = ANY (…), x < SOME (…): SQLite không có, viết lại bằng (NOT) EXISTS. */
function nameFirstColumn(sub) {
  const V = view(sub), sc = findScopes(V).find(x => x.d === 0);
  if (!sc) return null;
  const items = selectItems(V, sc.ls, sc.le, 0);
  if (items.length !== 1 || items[0].star) return null;
  return applyEdits(V, [{ a: items[0].a, b: items[0].b, text: `${items[0].text.trim()} AS __c` }]);
}
function passQuantified(s) {
  if (!/\b(ALL|ANY|SOME)\s*\(/i.test(s)) return s;
  for (let guard = 0; guard < 20; guard++) {
    const V = view(s), st = V.st; let hit = false;
    for (let k = 2; k < st.length; k++) {
      const q = st[k], op = st[k - 1];
      if (!(q.t === 'id' && /^(ALL|ANY|SOME)$/.test(q.u) && st[k + 1] && st[k + 1].v === '(' && kw(st[k + 2], 'SELECT'))) continue;
      if (!(op.t === 'op' && CMP.has(op.v))) continue;
      const a = operandLeft(V, k - 1), c = closeOf(V, k + 1);
      if (a < 0 || c < 0) throw new Error(`So sánh ${q.u} (…): bộ chạy thử chỉ hiểu vế trái đơn giản (một cột, một hằng hoặc một lời gọi hàm).`);
      const named = nameFirstColumn(rng(V, k + 2, c));
      if (!named) throw new Error(`Subquery sau ${q.u} phải trả về đúng 1 cột.`);
      const L = rng(V, a, k - 1), o = op.v === '!<' ? '>=' : op.v === '!>' ? '<=' : op.v;
      const rep = q.u === 'ALL'
        ? `NOT EXISTS (SELECT 1 FROM (${named}) AS __q WHERE ((${L}) ${o} __q.__c) IS NOT 1)`
        : `EXISTS (SELECT 1 FROM (${named}) AS __q WHERE (${L}) ${o} __q.__c)`;
      s = applyEdits(V, [{ a, b: c + 1, text: rep }]); hit = true; break;
    }
    if (!hit) return s;
  }
  return s;
}

/* So sánh với chuỗi: SQL Server (collation CI) không phân biệt hoa/thường, kể cả chữ có dấu (Đ/đ, Ộ/ộ),
   và bỏ qua dấu cách ở cuối. SQLite NOCASE chỉ gộp A–Z. Bọc hai vế bằng __CI(…) để so sánh giống SQL Server. */
function passCI(s) {
  if (!/'/.test(s)) return s;
  const V = view(s), st = V.st, E = [];
  if (!st.length) return s;
  const f = st[0].u;
  if ((f === 'CREATE' && st[1] && /^(TABLE|INDEX|UNIQUE|CLUSTERED|NONCLUSTERED)$/.test(st[1].u)) || (f === 'ALTER' && kw(st[1], 'TABLE'))) return s;
  const assign = new Set();                       // dấu = của phép gán trong UPDATE … SET
  if (f === 'UPDATE') {
    const setK = st.findIndex((t, k) => V.dep[k] === 0 && kw(t, 'SET'));
    if (setK > 0) {
      let end = st.length;
      for (let k = setK + 1; k < st.length; k++) if (V.dep[k] === 0 && st[k].t === 'id' && /^(FROM|WHERE|OUTPUT)$/.test(st[k].u)) { end = k; break; }
      for (const [x] of splitList(V, setK + 1, end, 0)) {
        let j = x; while (st[j + 1] && st[j + 1].v === '.' && isName(st[j + 2])) j += 2;
        if (st[j + 1] && st[j + 1].v === '=') assign.add(j + 1);
      }
    }
  }
  const wrap = (a, b) => { E.push({ a, b: a, text: '__CI(' }); E.push({ a: b, b, text: ')' }); };
  for (let k = 1; k < st.length; k++) {
    const t = st[k];
    if (t.t === 'op' && (t.v === '=' || t.v === '<>' || t.v === '!=') && !assign.has(k)) {
      const L = st[k - 1], R = st[k + 1];
      if (R && R.t === 'str' && needsCI(R) && !(st[k + 2] && st[k + 2].t === 'op' && (ARITH.has(st[k + 2].v) || st[k + 2].v === '.'))) {
        const a = operandLeft(V, k); if (a >= 0) { wrap(a, k); wrap(k + 1, k + 2); }
      } else if (L && L.t === 'str' && needsCI(L) && !(st[k - 2] && st[k - 2].t === 'op' && ARITH.has(st[k - 2].v))) {
        const e = operandRight(V, k); if (e >= 0) { wrap(k - 1, k); wrap(k + 1, e); }
      }
      continue;
    }
    if (kw(t, 'IN') && st[k + 1] && st[k + 1].v === '(' && !kw(st[k + 2], 'SELECT') && !kw(st[k + 2], 'WITH')) {
      const c = closeOf(V, k + 1); if (c < 0) continue;
      const items = splitList(V, k + 2, c, V.dep[k + 2]);
      if (!items.length || !items.every(([x, y]) => y === x + 1 && st[x].t === 'str') || !items.some(([x]) => needsCI(st[x]))) continue;
      const opK = kw(st[k - 1], 'NOT') ? k - 1 : k, a = operandLeft(V, opK);
      if (a < 0) continue;
      wrap(a, opK); items.forEach(([x, y]) => wrap(x, y));
      continue;
    }
    if (kw(t, 'CASE') && st[k + 1] && !kw(st[k + 1], 'WHEN')) {      // CASE x WHEN N'…' THEN …
      const d = V.dep[k], whens = []; let nest = 0, endK = -1;
      for (let j = k + 1; j < st.length; j++) {
        if (V.dep[j] !== d) continue;
        if (kw(st[j], 'CASE')) nest++;
        else if (kw(st[j], 'END')) { if (nest === 0) { endK = j; break; } nest--; }
        else if (kw(st[j], 'WHEN') && nest === 0) whens.push(j);
      }
      if (endK < 0 || !whens.length) continue;
      const vals = whens.map(w => [w + 1, kw(st[w + 2], 'THEN') ? w + 2 : -1]);
      if (vals.some(([, y]) => y < 0) || !vals.every(([x]) => st[x].t === 'str') || !vals.some(([x]) => needsCI(st[x]))) continue;
      wrap(k + 1, whens[0]); vals.forEach(([x, y]) => wrap(x, y));
    }
  }
  return E.length ? applyEdits(V, E) : s;
}

/* ORDER BY / MIN / MAX trên cột chữ: SQL Server xếp theo bảng chữ cái tiếng Việt (Đ sau D, Ê sau E…),
   SQLite xếp theo mã Unicode (Đ nằm cuối). Dùng khóa sắp xếp __VKEY và hàm gộp __VMIN/__VMAX. */
function isTextExpr(V, a, b) {
  const st = V.st, n = b - a;
  if (n === 1 && isName(st[a])) return TEXT_COLS.has(unq(st[a].v).toLowerCase());
  if (n === 3 && isName(st[a]) && st[a + 1].v === '.' && isName(st[a + 2])) return TEXT_COLS.has(unq(st[a + 2].v).toLowerCase());
  if (st[a].t === 'id' && st[a + 1] && st[a + 1].v === '(' && closeOf(V, a + 1) === b - 1) return isTextCall(V, a, a + 1, b - 1);
  return false;
}
function isCompound(V, sc) {
  for (let j = sc.k - 1; j >= 0 && V.dep[j] >= sc.d; j--) if (V.dep[j] === sc.d && V.st[j].t === 'id' && /^(UNION|INTERSECT|EXCEPT)$/.test(V.st[j].u)) return true;
  return false;
}
function passVietSort(s) {
  if (!/\bORDER\s+BY\b|\b(MIN|MAX)\s*\(/i.test(s)) return s;
  const V = view(s), st = V.st, E = [];
  const sortItems = (a, b, d, items) => {
    for (const [x, y] of splitList(V, a, b, d)) {
      let ye = y; if (kw(st[ye - 1], 'ASC') || kw(st[ye - 1], 'DESC')) ye--;
      if (ye <= x) continue;
      if (ye === x + 1 && st[x].t === 'num' && items) {
        const it = items[+st[x].v - 1];
        if (it && !it.star && isTextExpr(V, it.ea, it.eb)) E.push({ a: x, b: ye, text: `__VKEY(${it.text.trim()})` });
        continue;
      }
      let text = false;
      if (ye === x + 1 && isName(st[x]) && items) {
        const it = items.find(i => i.alias && i.alias.toLowerCase() === unq(st[x].v).toLowerCase());
        if (it) text = isTextExpr(V, it.ea, it.eb);
        else text = isTextExpr(V, x, ye);
      } else text = isTextExpr(V, x, ye);
      if (text) { E.push({ a: x, b: x, text: '__VKEY(' }); E.push({ a: ye, b: ye, text: ')' }); }
    }
  };
  for (const sc of findScopes(V)) {
    if (sc.cl.ORDER == null || isCompound(V, sc)) continue;
    const items = selectItems(V, sc.ls, sc.le, sc.d);
    sortItems(sc.cl.ORDER + 2, nextClause(sc, sc.cl.ORDER), sc.d, items);
  }
  for (let k = 0; k < st.length; k++) {
    if (kw(st[k], 'OVER') && st[k + 1] && st[k + 1].v === '(') {
      const c = closeOf(V, k + 1), d = V.dep[k + 1] + 1;
      for (let j = k + 2; j < c; j++) if (V.dep[j] === d && kw(st[j], 'ORDER') && kw(st[j + 1], 'BY')) { sortItems(j + 2, c, d, null); break; }
    }
    if ((kw(st[k], 'MIN') || kw(st[k], 'MAX')) && st[k + 1] && st[k + 1].v === '(') {
      const c = closeOf(V, k + 1);
      if (c > k + 2 && !kw(st[c + 1], 'OVER') && isTextExpr(V, k + 2, c)) E.push({ a: k, b: k + 1, text: '__V' + st[k].u });
    }
  }
  return E.length ? applyEdits(V, E) : s;
}

/* translate: một câu T-SQL → { sqls: [câu SQLite], warnings } | { skip } | { unsupported } */
function translate(stmtText) {
  let s = stripComments(stmtText).trim();
  const V0 = view(s);
  if (!V0.st.length) return { empty: true, warnings: [] };
  const skip = checkSkip(V0); if (skip) return { skip, warnings: [] };
  const uns = checkUnsupported(V0); if (uns) return { unsupported: uns, warnings: [] };
  const warnings = analyze(V0);
  try {
    s = passAliasEq(s);
    s = passQuantified(s);
    s = passCI(s);
    s = passVietSort(s);
    s = passConcat(s);
    s = passSimple(s);
    s = passAvg(s);
    s = passCalls(s);
    s = passStringAgg(s);
    s = passMax(s);
    s = passOffset(s);
    s = passTop(s);
    s = passSelectInto(s);
    s = passUpdateDelete(s);
    return { sqls: passViews(s).map(dropN), warnings };
  } catch (e) {
    return { unsupported: e.message, warnings };
  }
}

/* ======================= Hàm T-SQL viết bằng JS ======================= */
const p2 = n => String(n).padStart(2, '0');
const MONTHS = 'January February March April May June July August September October November December'.split(' ');
const WDAYS = 'Sunday Monday Tuesday Wednesday Thursday Friday Saturday'.split(' ');
function pDT(v) {
  if (v == null || typeof v !== 'string') return null;
  const s = v.trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,7}))?)?)?$/.exec(s) ||
          /^(\d{4})(\d{2})(\d{2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,7}))?)?)?$/.exec(s);
  if (!m) return null;
  const o = { y: +m[1], mo: +m[2], d: +m[3], h: +(m[4] || 0), mi: +(m[5] || 0), s: +(m[6] || 0), ms: m[7] ? Math.round(+('0.' + m[7]) * 1000) : 0, time: m[4] != null };
  if (o.mo < 1 || o.mo > 12 || o.d < 1 || o.d > dim(o.y, o.mo)) return null;
  return o;
}
const dim = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const msOf = o => Date.UTC(o.y, o.mo - 1, o.d, o.h, o.mi, o.s, o.ms);
const dayNum = o => Math.floor(Date.UTC(o.y, o.mo - 1, o.d) / 86400000);
function fmtDT(o, keepTime) {
  const date = `${String(o.y).padStart(4, '0')}-${p2(o.mo)}-${p2(o.d)}`;
  if (!keepTime || !(o.h || o.mi || o.s || o.ms)) return date;
  return `${date} ${p2(o.h)}:${p2(o.mi)}:${p2(o.s)}` + (o.ms ? '.' + String(o.ms).padStart(3, '0') : '');
}
function fromMs(ms, keepTime) {
  const x = new Date(ms);
  return fmtDT({ y: x.getUTCFullYear(), mo: x.getUTCMonth() + 1, d: x.getUTCDate(), h: x.getUTCHours(), mi: x.getUTCMinutes(), s: x.getUTCSeconds(), ms: x.getUTCMilliseconds() }, keepTime);
}
const UNIT = { YEAR: 'y', YY: 'y', YYYY: 'y', QUARTER: 'q', QQ: 'q', Q: 'q', MONTH: 'm', MM: 'm', M: 'm', DAYOFYEAR: 'dy', DY: 'dy', Y: 'dy', DAY: 'd', DD: 'd', D: 'd',
  WEEK: 'wk', WK: 'wk', WW: 'wk', WEEKDAY: 'dw', DW: 'dw', W: 'dw', HOUR: 'h', HH: 'h', MINUTE: 'mi', MI: 'mi', N: 'mi', SECOND: 's', SS: 's', S: 's', MILLISECOND: 'ms', MS: 'ms' };
function unitOf(u) { const x = UNIT[String(u).toUpperCase()]; if (!x) throw new Error('Đơn vị thời gian không hợp lệ: ' + u); return x; }
function addMonths(o, k) {
  const tot = o.y * 12 + (o.mo - 1) + k, y = Math.floor(tot / 12), mo = tot - y * 12 + 1;
  return Object.assign({}, o, { y, mo, d: Math.min(o.d, dim(y, mo)) });
}
function datePart(u, o) {
  switch (unitOf(u)) {
    case 'y': return o.y;
    case 'q': return Math.floor((o.mo - 1) / 3) + 1;
    case 'm': return o.mo;
    case 'dy': return dayNum(o) - dayNum({ y: o.y, mo: 1, d: 1 }) + 1;
    case 'd': return o.d;
    case 'wk': { const doy = dayNum(o) - dayNum({ y: o.y, mo: 1, d: 1 }); const jan1 = new Date(Date.UTC(o.y, 0, 1)).getUTCDay(); return Math.floor((doy + jan1) / 7) + 1; }
    case 'dw': return new Date(Date.UTC(o.y, o.mo - 1, o.d)).getUTCDay() + 1;
    case 'h': return o.h; case 'mi': return o.mi; case 's': return o.s; case 'ms': return o.ms;
  }
  return null;
}
function numStr(v) { return Number.isInteger(v) ? String(v) : String(+v.toFixed(10)); }
function parseStyled(v, style) {
  if (v == null) return null;
  if (typeof v !== 'string') throw new Error('Không đổi được giá trị ' + v + ' sang ngày.');
  const s = v.trim(), st = style == null ? null : Number(style);
  let o = null, m;
  const mk = (y, mo, d, rest) => {
    y = +y; if (y < 100) y += y < 50 ? 2000 : 1900;
    const r = { y, mo: +mo, d: +d, h: 0, mi: 0, s: 0, ms: 0, time: false };
    if (rest) { const t = /(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(rest); if (t) Object.assign(r, { h: +t[1], mi: +t[2], s: +(t[3] || 0), time: true }); }
    return r.mo >= 1 && r.mo <= 12 && r.d >= 1 && r.d <= dim(r.y, r.mo) ? r : null;
  };
  if (st === 103 || st === 3) { m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})(.*)$/.exec(s); if (m) o = mk(m[3], m[2], m[1], m[4]); }
  else if (st === 104 || st === 4) { m = /^(\d{1,2})\.(\d{1,2})\.(\d{2,4})(.*)$/.exec(s); if (m) o = mk(m[3], m[2], m[1], m[4]); }
  else if (st === 105 || st === 5) { m = /^(\d{1,2})-(\d{1,2})-(\d{2,4})(.*)$/.exec(s); if (m) o = mk(m[3], m[2], m[1], m[4]); }
  else if (st === 112 || st === 12) { m = /^(\d{2,4}?)(\d{2})(\d{2})$/.exec(s); if (m) o = mk(m[1], m[2], m[3]); }
  if (!o) o = pDT(s);
  if (!o) { m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(.*)$/.exec(s); if (m) o = mk(m[3], m[1], m[2], m[4]); }   // mặc định us_english: mdy
  if (!o) { m = /^(\d{4})[/.](\d{1,2})[/.](\d{1,2})(.*)$/.exec(s); if (m) o = mk(m[1], m[2], m[3], m[4]); }
  if (!o) throw new Error(`Không đổi được chuỗi '${s}' sang ngày (SQL Server báo lỗi 241).`);
  return o;
}
function styleDate(o, style) {
  const yy = p2(o.y % 100), yyyy = String(o.y).padStart(4, '0'), mm = p2(o.mo), dd = p2(o.d);
  const t = `${p2(o.h)}:${p2(o.mi)}:${p2(o.s)}`, ms3 = String(o.ms).padStart(3, '0'), mon = MONTHS[o.mo - 1].slice(0, 3);
  const dateOnly = !o.time;
  switch (Number(style)) {
    case 1: return `${mm}/${dd}/${yy}`; case 101: return `${mm}/${dd}/${yyyy}`;
    case 2: return `${yy}.${mm}.${dd}`; case 102: return `${yyyy}.${mm}.${dd}`;
    case 3: return `${dd}/${mm}/${yy}`; case 103: return `${dd}/${mm}/${yyyy}`;
    case 4: return `${dd}.${mm}.${yy}`; case 104: return `${dd}.${mm}.${yyyy}`;
    case 5: return `${dd}-${mm}-${yy}`; case 105: return `${dd}-${mm}-${yyyy}`;
    case 6: return `${dd} ${mon} ${yy}`; case 106: return `${dd} ${mon} ${yyyy}`;
    case 7: return `${mon} ${dd}, ${yy}`; case 107: return `${mon} ${dd}, ${yyyy}`;
    case 8: case 24: case 108: return t;
    case 10: return `${mm}-${dd}-${yy}`; case 110: return `${mm}-${dd}-${yyyy}`;
    case 11: return `${yy}/${mm}/${dd}`; case 111: return `${yyyy}/${mm}/${dd}`;
    case 12: return `${yy}${mm}${dd}`; case 112: return `${yyyy}${mm}${dd}`;
    case 20: case 120: return dateOnly ? `${yyyy}-${mm}-${dd}` : `${yyyy}-${mm}-${dd} ${t}`;
    case 21: case 25: case 121: return dateOnly ? `${yyyy}-${mm}-${dd}` : `${yyyy}-${mm}-${dd} ${t}.${ms3}`;
    case 23: return `${yyyy}-${mm}-${dd}`;
    case 126: case 127: return dateOnly ? `${yyyy}-${mm}-${dd}` : `${yyyy}-${mm}-${dd}T${t}` + (o.ms ? '.' + ms3 : '');
    case 0: case 100: {
      if (dateOnly) return `${mon} ${String(o.d).padStart(2, ' ')} ${yyyy}`;
      const h12 = o.h % 12 || 12; return `${mon} ${String(o.d).padStart(2, ' ')} ${yyyy} ${String(h12).padStart(2, ' ')}:${p2(o.mi)}${o.h < 12 ? 'AM' : 'PM'}`;
    }
    default: return fmtDT(o, true);
  }
}
function likeRe(p) {
  let r = '';
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '%') r += '[\\s\\S]*';
    else if (c === '_') r += '[\\s\\S]';
    else if (c === '[') {
      const j = p.indexOf(']', i + 1);
      if (j < 0) { r += '\\['; continue; }
      let inner = p.slice(i + 1, j), neg = false;
      if (inner[0] === '^') { neg = true; inner = inner.slice(1); }
      r += '[' + (neg ? '^' : '') + inner.replace(/[\\\]]/g, '\\$&') + ']';
      i = j;
    } else r += c.replace(/[.*+?^${}()|\\/]/g, '\\$&');
  }
  return new RegExp('^' + r + '$', 'iu');
}
const LIKE_CACHE = new Map();
function fmtNumber(x, f, loc) {
  const m = /^([NnCcPpFfDd])(\d*)$/.exec(f);
  if (m) {
    const k = m[1].toUpperCase(), dec = m[2] === '' ? (k === 'D' ? 0 : 2) : +m[2];
    if (k === 'N') return x.toLocaleString(loc, { minimumFractionDigits: dec, maximumFractionDigits: dec });
    if (k === 'F') return x.toLocaleString(loc, { minimumFractionDigits: dec, maximumFractionDigits: dec, useGrouping: false });
    if (k === 'D') return String(Math.trunc(x)).padStart(dec, '0');
    if (k === 'P') return (x * 100).toLocaleString(loc, { minimumFractionDigits: dec, maximumFractionDigits: dec }) + (loc === 'vi-VN' ? ' %' : '%');
    if (k === 'C') return loc === 'vi-VN' ? x.toLocaleString(loc, { maximumFractionDigits: 0 }) + ' ₫' : '$' + x.toLocaleString(loc, { minimumFractionDigits: dec, maximumFractionDigits: dec });
  }
  if (/^[#0,.]+$/.test(f)) {
    const dot = f.indexOf('.'), dec = dot < 0 ? 0 : (f.slice(dot + 1).match(/[0#]/g) || []).length;
    const minDec = dot < 0 ? 0 : (f.slice(dot + 1).match(/0/g) || []).length;
    return x.toLocaleString(loc, { useGrouping: f.includes(','), minimumFractionDigits: minDec, maximumFractionDigits: dec });
  }
  return numStr(x);
}
function fmtDate(o, f) {
  return f.replace(/yyyy|yy|MMMM|MMM|MM|M|dddd|ddd|dd|d|HH|H|hh|h|mm|ss|tt/g, tok => {
    switch (tok) {
      case 'yyyy': return String(o.y).padStart(4, '0'); case 'yy': return p2(o.y % 100);
      case 'MMMM': return MONTHS[o.mo - 1]; case 'MMM': return MONTHS[o.mo - 1].slice(0, 3); case 'MM': return p2(o.mo); case 'M': return String(o.mo);
      case 'dddd': return WDAYS[new Date(Date.UTC(o.y, o.mo - 1, o.d)).getUTCDay()]; case 'ddd': return WDAYS[new Date(Date.UTC(o.y, o.mo - 1, o.d)).getUTCDay()].slice(0, 3);
      case 'dd': return p2(o.d); case 'd': return String(o.d);
      case 'HH': return p2(o.h); case 'H': return String(o.h); case 'hh': return p2(o.h % 12 || 12); case 'h': return String(o.h % 12 || 12);
      case 'mm': return p2(o.mi); case 'ss': return p2(o.s); case 'tt': return o.h < 12 ? 'AM' : 'PM';
    }
    return tok;
  });
}
function fmtValue(v, f, culture) {
  if (v == null || f == null) return null;
  const loc = /^vi/i.test(culture || '') ? 'vi-VN' : 'en-US';
  const o = typeof v === 'string' ? pDT(v) : null;
  if (o) return fmtDate(o, String(f));
  const x = Number(v);
  return isNaN(x) ? String(v) : fmtNumber(x, String(f), loc);
}
function roundHalfAway(x, n) {
  if (n >= 0) { const r = Number(Math.round(Number(Math.abs(x) + 'e' + n)) + 'e-' + n); return Math.sign(x) * r; }
  const f = Math.pow(10, -n); return Math.sign(x) * Math.round(Math.abs(x) / f) * f;
}
function truncTo(x, n) { const f = Math.pow(10, n); return Math.trunc(x * f) / f; }
/* Khóa sắp xếp theo bảng chữ cái tiếng Việt, không phân biệt hoa/thường; dấu thanh chỉ phân định khi phần chữ bằng nhau. */
const VI_RANK = new Map([...'aăâbcdđeêfghijklmnoôơpqrstuưvwxyz'].map((c, i) => [c, i]));
const VI_TONE = { '̀': 1, '̉': 2, '̃': 3, '́': 4, '̣': 5 };
const VI_SHAPE = { '̆': { a: 'ă' }, '̂': { a: 'â', e: 'ê', o: 'ô' }, '̛': { o: 'ơ', u: 'ư' } };
function vkey(v) {
  if (v == null || typeof v !== 'string') return v;
  const s = v.normalize('NFD').toLowerCase().replace(/ +$/, '');
  let prim = '', sec = '';
  for (let i = 0; i < s.length; i++) {
    let c = s[i], tone = 0;
    while (i + 1 < s.length && /[̀-ͯ]/.test(s[i + 1])) {
      const m = s[++i];
      if (VI_TONE[m]) tone = VI_TONE[m]; else if (VI_SHAPE[m] && VI_SHAPE[m][c]) c = VI_SHAPE[m][c];
    }
    const r = VI_RANK.get(c), code = c.charCodeAt(0);
    prim += r != null ? String.fromCharCode(0x100 + r) : code < 0x80 ? c : 'ƀ' + c;
    sec += String.fromCharCode(0x30 + tone);
  }
  return prim + '\u0001' + sec;
}
const ciKey = v => typeof v === 'string' ? v.normalize('NFC').toLowerCase().replace(/ +$/, '') : v;
const FN = {
  __CI: (v) => v == null ? null : ciKey(v),
  __VKEY: (v) => v == null ? null : vkey(v),
  GETDATE: () => { const n = new Date(); return fmtDT({ y: n.getFullYear(), mo: n.getMonth() + 1, d: n.getDate(), h: n.getHours(), mi: n.getMinutes(), s: n.getSeconds(), ms: 0 }, true); },
  YEAR: (d) => { const o = pDT(d); return o ? o.y : null; },
  MONTH: (d) => { const o = pDT(d); return o ? o.mo : null; },
  DAY: (d) => { const o = pDT(d); return o ? o.d : null; },
  DATEDIFF: (u, a, b) => {
    const A = pDT(a), B = pDT(b); if (!A || !B) return null;
    switch (unitOf(u)) {
      case 'y': return B.y - A.y;
      case 'q': return (B.y * 4 + Math.floor((B.mo - 1) / 3)) - (A.y * 4 + Math.floor((A.mo - 1) / 3));
      case 'm': return (B.y * 12 + B.mo) - (A.y * 12 + A.mo);
      case 'd': case 'dy': case 'dw': return dayNum(B) - dayNum(A);
      case 'wk': return Math.floor((dayNum(B) + 4) / 7) - Math.floor((dayNum(A) + 4) / 7);
      case 'h': return Math.floor(msOf(B) / 3600000) - Math.floor(msOf(A) / 3600000);
      case 'mi': return Math.floor(msOf(B) / 60000) - Math.floor(msOf(A) / 60000);
      case 's': return Math.floor(msOf(B) / 1000) - Math.floor(msOf(A) / 1000);
      case 'ms': return msOf(B) - msOf(A);
    }
    return null;
  },
  DATEADD: (u, n, d) => {
    const o = pDT(d); if (!o || n == null) return null;
    const k = Math.trunc(n), un = unitOf(u);
    if (un === 'y') return fmtDT(addMonths(o, 12 * k), true);
    if (un === 'q') return fmtDT(addMonths(o, 3 * k), true);
    if (un === 'm') return fmtDT(addMonths(o, k), true);
    const step = { d: 86400000, dy: 86400000, dw: 86400000, wk: 604800000, h: 3600000, mi: 60000, s: 1000, ms: 1 }[un];
    return fromMs(msOf(o) + k * step, true);
  },
  DATEPART: (u, d) => { const o = pDT(d); return o ? datePart(u, o) : null; },
  DATENAME: (u, d) => {
    const o = pDT(d); if (!o) return null; const un = unitOf(u);
    if (un === 'm') return MONTHS[o.mo - 1];
    if (un === 'dw') return WDAYS[new Date(Date.UTC(o.y, o.mo - 1, o.d)).getUTCDay()];
    return String(datePart(u, o));
  },
  EOMONTH: (d) => { const o = pDT(d); return o ? fmtDT({ y: o.y, mo: o.mo, d: dim(o.y, o.mo) }, false) : null; },
  __EOMONTH2: (d, k) => { const o = pDT(d); if (!o) return null; const x = addMonths(Object.assign({}, o, { d: 1 }), Math.trunc(k || 0)); return fmtDT({ y: x.y, mo: x.mo, d: dim(x.y, x.mo) }, false); },
  DATEFROMPARTS: (y, m, d) => (y == null || m == null || d == null) ? null : fmtDT({ y, mo: m, d }, false),
  __TODATE: (v, style) => { const o = parseStyled(typeof v === 'string' ? v : v == null ? null : String(v), style); return o ? fmtDT(o, false) : null; },
  __TODATETIME: (v, style) => { const o = parseStyled(typeof v === 'string' ? v : v == null ? null : String(v), style); return o ? fmtDT(o, true) : null; },
  __STR: (v, len) => {
    if (v == null) return null;
    let s = typeof v === 'number' ? numStr(v) : String(v);
    if (len > 0 && s.length > len) s = typeof v === 'number' ? '*' : s.slice(0, len);
    return s;
  },
  __CONVERT: (v, style, len) => {
    if (v == null) return null;
    const o = typeof v === 'string' ? pDT(v) : null;
    let s = o && style != null ? styleDate(o, style) : typeof v === 'number' ? numStr(v) : String(v);
    if (len > 0 && s.length > len) s = s.slice(0, len);
    return s;
  },
  __LEFT: (s, n) => (s == null || n == null) ? null : String(typeof s === 'number' ? numStr(s) : s).slice(0, Math.max(0, n)),
  __RIGHT: (s, n) => { if (s == null || n == null) return null; const x = String(typeof s === 'number' ? numStr(s) : s); return n <= 0 ? '' : x.slice(-n); },
  __LEN: (s) => s == null ? null : String(typeof s === 'number' ? numStr(s) : s).replace(/ +$/, '').length,
  __UPPER: (s) => s == null ? null : String(s).toUpperCase(),
  __LOWER: (s) => s == null ? null : String(s).toLowerCase(),
  __CHARINDEX: (sub, s) => (sub == null || s == null) ? null : String(s).toLowerCase().indexOf(String(sub).toLowerCase()) + 1,
  __CHARINDEX3: (sub, s, start) => (sub == null || s == null) ? null : String(s).toLowerCase().indexOf(String(sub).toLowerCase(), Math.max(0, (start || 1) - 1)) + 1,
  __FORMAT: (v, f) => fmtValue(v, f, null),
  __FORMAT3: (v, f, c) => fmtValue(v, f, c),
  __ROUND: (x, n) => (x == null || n == null) ? null : roundHalfAway(x, Math.trunc(n)),
  __ROUND3: (x, n, f) => (x == null || n == null) ? null : (f ? truncTo(x, Math.trunc(n)) : roundHalfAway(x, Math.trunc(n))),
  REPLICATE: (s, n) => (s == null || n == null) ? null : String(s).repeat(Math.max(0, n)),
  SPACE: (n) => n == null ? null : ' '.repeat(Math.max(0, n)),
  REVERSE: (s) => s == null ? null : Array.from(String(s)).reverse().join(''),
  STUFF: (s, start, len, rep) => {
    if (s == null || start == null || len == null) return null; const x = String(s);
    if (start < 1 || start > x.length) return null;
    return x.slice(0, start - 1) + (rep == null ? '' : String(rep)) + x.slice(start - 1 + len);
  },
  ISNUMERIC: (v) => (v != null && String(v).trim() !== '' && !isNaN(Number(v))) ? 1 : 0,
  ASCII: (s) => (s == null || String(s) === '') ? null : String(s).charCodeAt(0),
  SQUARE: (x) => x == null ? null : x * x,
  like: (p, v) => {
    if (p == null || v == null) return null;
    let re = LIKE_CACHE.get(p); if (!re) { re = likeRe(String(p)); LIKE_CACHE.set(p, re); }
    return re.test(String(v)) ? 1 : 0;
  }
};
function prepareDb(db) {
  for (const [name, fn] of Object.entries(FN)) db.create_function(name, fn);
  db.create_aggregate('__AVG', {
    init: () => ({ s: 0, n: 0, int: true }),
    step: (st, v, t) => { if (v != null) { st.s += Number(v); st.n++; if (t !== 'integer') st.int = false; } return st; },
    finalize: st => st.n ? (st.int ? Math.trunc(st.s / st.n) : st.s / st.n) : null
  });
  for (const [name, sign] of [['__VMIN', -1], ['__VMAX', 1]]) db.create_aggregate(name, {
    init: () => ({ v: null }),
    step: (st, v) => {
      if (v == null) return st;
      if (st.v == null) { st.v = v; return st; }
      const a = vkey(String(v)), b = vkey(String(st.v));
      if (sign < 0 ? a < b : a > b) st.v = v;
      return st;
    },
    finalize: st => st.v
  });
  db.exec('PRAGMA foreign_keys = ON;');
  return db;
}

/* ======================= Chạy script ======================= */
const HINTS_ERR = [
  [/no such column: (.+)/, m => `Không có cột ${m[1]}. Kiểm tra tên cột, alias bảng; alias đặt ở SELECT không dùng được trong WHERE/GROUP BY/HAVING.`],
  [/no such table: (.+)/, m => `Không có bảng/view ${m[1]}. Kiểm tra lại tên bảng.`],
  [/near "(.+?)": syntax error/, m => `Lỗi cú pháp gần "${m[1]}".`],
  [/incomplete input/, () => 'Câu lệnh chưa viết xong (thiếu dấu ngoặc hoặc mệnh đề).'],
  [/misuse of aggregate/, () => 'Hàm gộp (COUNT/SUM/AVG…) đặt sai chỗ, ví dụ trong WHERE. Lọc theo kết quả gộp phải dùng HAVING.'],
  [/misuse of window function/, () => 'Hàm cửa sổ (… OVER) không được dùng trong WHERE/GROUP BY/HAVING. Đưa vào CTE rồi lọc ở câu ngoài.'],
  [/Foreign key references invalid table '([^']+)'/, m => `Bảng ${m[1]} chưa được tạo (SQL Server báo lỗi 1767). Tạo bảng cha (bảng được tham chiếu) trước, rồi mới tạo bảng con có khóa ngoại trỏ tới nó.`],
  [/FOREIGN KEY constraint failed/, () => 'Vi phạm khóa ngoại (SQL Server báo lỗi 547). Xóa bảng con trước rồi mới xóa bảng cha; thêm bảng cha trước rồi mới thêm bảng con.'],
  [/UNIQUE constraint failed: (.+)/, m => `Trùng khóa chính / UNIQUE ở ${m[1]} (SQL Server báo lỗi 2627/2601).`],
  [/NOT NULL constraint failed: (.+)/, m => `Cột ${m[1]} không được để NULL (SQL Server báo lỗi 515).`],
  [/CHECK constraint failed/, () => 'Vi phạm ràng buộc CHECK (SQL Server báo lỗi 547).'],
  [/ambiguous column name: (.+)/, m => `Tên cột ${m[1]} bị mơ hồ vì có ở nhiều bảng. Thêm alias bảng phía trước (ví dụ k.MaKH).`],
  [/(table|view|index) (.+) already exists/, m => `${m[2]} đã tồn tại.`],
  [/do not have the same number of result columns/, () => 'Hai vế UNION / INTERSECT / EXCEPT phải có cùng số cột.'],
  [/sub-select returns (\d+) columns/, m => `Subquery trả về ${m[1]} cột, trong khi chỗ này chỉ nhận 1 cột.`],
  [/no such function: (.+)/, m => `Hàm ${m[1]} không có (viết sai tên, hoặc bộ chạy thử chưa hỗ trợ hàm này).`],
  [/cannot (commit|rollback) - no transaction is active/, () => 'Không có transaction nào đang mở (thiếu BEGIN TRANSACTION).'],
  [/wrong number of arguments to function (.+)\(\)/, m => `Hàm ${m[1]} nhận sai số tham số.`],
  [/a GROUP BY clause is required before HAVING/, () => 'HAVING cần đi kèm GROUP BY.'],
  [/cannot modify (.+) because it is a view/, m => `${m[1]} là view, không sửa trực tiếp được trong bộ chạy thử.`]
];
function hintFor(msg) { for (const [re, f] of HINTS_ERR) { const m = re.exec(msg); if (m) return f(m); } return null; }
/* Làm sạch bài gõ trước khi chạy:
   - bộ gõ đặt "Unicode tổ hợp" sinh chữ có dấu dạng NFD, dữ liệu mẫu là NFC → 'Hà Nội' không khớp;
   - copy từ web/Word mang theo dấu cách không ngắt (NBSP), ký tự vô hình, nháy cong ‘ ’ “ ”. */
function cleanInput(text) {
  let s = String(text).normalize('NFC')
    .replace(/[   -   　]/g, ' ')
    .replace(/[​-‍⁠﻿]/g, '');
  if (/[‘’“”]/.test(s))
    s = tokenize(s).map(t => t.t === 'op' && /[‘’]/.test(t.v) ? "'" : t.t === 'op' && /[“”]/.test(t.v) ? '"' : t.v).join('');
  return s;
}
/* Gõ lệnh SQL khi bộ gõ tiếng Việt đang bật: DESC → DÉC, ASC → ÁC, WHERE → ƯHERE… */
function imeHint(stmtText, msg) {
  if (!/syntax error|no such (column|function|table)|unrecognized token/.test(msg)) return null;
  const bad = tokenize(stmtText).filter(t => t.t === 'id' && /[^\x00-\x7F]/.test(t.v)).map(t => t.v);
  if (!bad.length) return null;
  return `Từ "${bad[0]}" có dấu tiếng Việt: có thể bộ gõ (Unikey/EVKey…) đang bật khi gõ lệnh SQL. Tắt bộ gõ rồi gõ lại.`;
}
function isDml(sql) { return /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql); }
/* Cột là biểu thức chưa đặt alias: SQL Server (SSMS) hiện "(No column name)". */
function colLabel(c) { return (/[()*+\-/,'|<>=]/.test(c) || /^__/.test(c) || /^\d+(\.\d+)?$/.test(c)) ? '(No column name)' : c; }

/* SQL Server không cho khóa ngoại trỏ tới bảng chưa tạo (lỗi 1767), SQLite thì cho: tự kiểm tra để bắt lỗi tạo bảng con trước bảng cha. */
function missingRefTable(db, sql) {
  const m = /^\s*CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([^\s(]+)/i.exec(sql); if (!m) return null;
  const bare = v => unq(String(v).replace(/^.*\./, ''));
  const self = bare(m[1]).toLowerCase();
  for (const r of sql.matchAll(/\bREFERENCES\s+([^\s(]+)/gi)) {
    const t = bare(r[1]);
    if (t.toLowerCase() === self) continue;
    const st = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND lower(name) = lower(?)");
    st.bind([t]); const found = st.step(); st.free();
    if (!found) return t;
  }
  return null;
}

function runScript(db, text, opts) {
  opts = opts || {};
  const maxRows = opts.maxRows || 2000;
  const out = { items: [], warnings: [], error: null };
  text = cleanInput(text);
  for (const stmt of splitStatements(text)) {
    const tr = translate(stmt.text);
    if (tr.empty) continue;
    tr.warnings.forEach(w => { if (!out.warnings.includes(w)) out.warnings.push(w); });
    if (tr.skip) { out.items.push({ kind: 'note', text: tr.skip, src: stmt.text, line: stmt.line }); continue; }
    if (tr.unsupported) { out.error = { message: tr.unsupported, unsupported: true, src: stmt.text, line: stmt.line }; out.items.push(Object.assign({ kind: 'error' }, out.error)); break; }
    let failed = false;
    for (const sql of tr.sqls) {
      let st = null;
      try {
        const miss = missingRefTable(db, sql);
        if (miss) throw new Error(`Foreign key references invalid table '${miss}'.`);
        st = db.prepare(sql);
        const cols = st.getColumnNames();
        if (cols.length) {
          const rows = []; let more = 0;
          while (st.step()) { if (rows.length < maxRows) rows.push(st.get()); else more++; }
          const keep = cols.map((c, i) => i).filter(i => cols[i] !== '__rk');
          out.items.push({ kind: 'rows', cols: keep.map(i => colLabel(cols[i])), rows: rows.map(r => keep.map(i => r[i])), more, src: stmt.text, line: stmt.line, sqlite: sql, warnings: tr.warnings });
        } else {
          st.step();
          out.items.push({ kind: 'msg', text: isDml(sql) ? `${db.getRowsModified()} dòng bị ảnh hưởng` : 'Đã chạy xong', src: stmt.text, line: stmt.line, sqlite: sql });
        }
      } catch (e) {
        const msg = String(e && e.message || e);
        const ime = imeHint(stmt.text, msg), base = hintFor(msg);
        out.error = { message: msg, hint: ime ? (base ? base + ' ' : '') + ime : base, src: stmt.text, line: stmt.line, sqlite: sql };
        out.items.push(Object.assign({ kind: 'error' }, out.error));
        failed = true;
      } finally { if (st) st.free(); }
      if (failed) break;
    }
    if (failed) break;
  }
  return out;
}

/* ======================= So sánh kết quả ======================= */
function roundTo(x, p) { const f = Math.pow(10, p); const r = Math.round(x * f) / f; return Object.is(r, -0) ? 0 : r; }
function canon(v, p) {
  if (p == null) p = 4;
  if (v === null || v === undefined) return '∅';
  if (typeof v === 'number') return 'n' + roundTo(v, p);
  let s = String(v);
  const t = s.trim();
  if (/^[-+]?\d+(\.\d+)?$/.test(t)) return 'n' + roundTo(Number(t), p);
  s = s.replace(/\s+$/, '');
  const m = /^(\d{4}-\d{2}-\d{2})[ T]00:00:00(\.0+)?$/.exec(s); if (m) s = m[1];
  return 's' + s.normalize('NFC').toLowerCase();
}
const colNorm = c => unq(String(c).split('.').pop()).toLowerCase();
const RANK = { ok: 3, partial: 2, wrong: 1, error: 0 };
function compareSet(ref, usr, opts) {
  opts = opts || {};
  const res = { status: 'wrong', notes: [] };
  const P = 4;
  if (usr.rows.length !== ref.rows.length) { res.notes.push(`Đáp án có ${ref.rows.length} dòng, kết quả của bạn có ${usr.rows.length} dòng.`); return res; }
  const loose = new Set(opts.loose || []);
  const sig = (rows, j, p) => rows.map(r => canon(r[j], p)).sort().join('\u0001');
  const refSig = ref.cols.map((_, j) => sig(ref.rows, j, P)), usrSig = usr.cols.map((_, i) => sig(usr.rows, i, P));
  const used = new Set(), map = [], missing = [];
  for (let j = 0; j < ref.cols.length; j++) {
    const cand = [];
    for (let i = 0; i < usr.cols.length; i++) if (!used.has(i) && usrSig[i] === refSig[j]) cand.push(i);
    if (!cand.length) { if (!loose.has(j)) missing.push(j); continue; }
    let i = cand.find(x => x === j);
    if (i == null) i = cand.find(x => colNorm(usr.cols[x]) === colNorm(ref.cols[j]));
    if (i == null) i = cand[0];
    used.add(i);
    if (!loose.has(j)) map.push([j, i]);       // cột "lỏng" (ví dụ ROW_NUMBER khi hòa) chỉ cần đủ giá trị
  }
  const extra = usr.cols.map((_, i) => i).filter(i => !used.has(i));
  const rName = js => js.map(j => ref.cols[j]).join(', '), uName = is => is.map(i => usr.cols[i]).join(', ');
  if (!map.length) { res.notes.push('Không có cột nào khớp giá trị với đáp án.'); return res; }
  const key = (r, idx) => idx.map(i => canon(r[i], P)).join('\u0002');
  const rk = ref.rows.map(r => key(r, map.map(m => m[0]))).sort().join('\u0003');
  const uk = usr.rows.map(r => key(r, map.map(m => m[1]))).sort().join('\u0003');
  if (rk !== uk) { res.notes.push('Từng cột có đủ giá trị, nhưng ghép thành dòng thì bị lệch (các giá trị không đi cùng nhau như đáp án).'); return res; }
  let status = 'ok';
  if (missing.length && extra.length) {
    const near = missing.filter(j => extra.some(i => sig(ref.rows, j, 2) === sig(usr.rows, i, 2)));
    const bad = missing.filter(j => !near.includes(j));
    if (bad.length) {
      const named = bad.filter(j => extra.some(i => colNorm(usr.cols[i]) === colNorm(ref.cols[j])));
      const other = bad.filter(j => !named.includes(j));
      if (named.length) res.notes.push(`Cột ${rName(named)} sai giá trị so với đáp án.`);
      if (other.length) res.notes.push(`Không có cột nào của bạn khớp giá trị với cột ${rName(other)} của đáp án.`);
      return res;
    }
    status = 'partial'; res.notes.push(`Cột ${rName(near)} chỉ lệch ở phần thập phân. Kiểm tra lại làm tròn hoặc phép chia nguyên.`);
  } else if (missing.length) {
    const num = missing.filter(j => ref.rows.some(r => typeof r[j] === 'number'));
    const txt = missing.filter(j => !num.includes(j));
    if (num.length) { status = 'partial'; res.notes.push(`Thiếu cột ${rName(num)} so với đáp án.`); }
    if (txt.length) res.notes.push(`Đáp án hiển thị thêm cột ${rName(txt)} (không bắt buộc nếu đề không yêu cầu).`);
  } else if (extra.length) res.notes.push(`Bạn có thêm cột ${uName(extra)} so với đáp án (không sao).`);
  if (opts.order) {
    let ok = true;
    if (opts.order === 'exact') {
      const a = ref.rows.map(r => key(r, map.map(m => m[0]))), b = usr.rows.map(r => key(r, map.map(m => m[1])));
      ok = a.every((x, i) => x === b[i]);
    } else {
      const m = map.find(x => x[0] === opts.order.col);
      if (m) {
        const vals = usr.rows.map(r => r[m[1]]);
        for (let i = 1; i < vals.length && ok; i++) {
          const a = vals[i - 1], b = vals[i];
          const ka = vkey(String(a)), kb = vkey(String(b));
          const c = (typeof a === 'number' && typeof b === 'number') ? a - b : ka < kb ? -1 : ka > kb ? 1 : 0;
          if (opts.order.desc ? c < 0 : c > 0) ok = false;
        }
      }
    }
    if (!ok) { if (status === 'ok') status = 'partial'; res.notes.push('Dữ liệu đúng nhưng thứ tự sắp xếp chưa đúng yêu cầu của đề.'); }
  }
  res.status = status;
  return res;
}
function firstRows(run) { return run.items.find(i => i.kind === 'rows') || null; }
function overall(parts) {
  if (parts.every(p => p.status === 'ok')) return 'ok';
  if (parts.every(p => p.status === 'wrong')) return 'wrong';
  return 'partial';
}

/* ======================= Engine ======================= */
function createEngine(SQL, setupSql) {
  const base = prepareDb(new SQL.Database());
  base.exec(setupSql);
  const bytes = base.export();
  base.close();
  const refCache = new Map();
  const fresh = (env) => { const db = prepareDb(new SQL.Database(bytes)); if (env) db.exec(env); return db; };
  const withDb = (env, f) => { const db = fresh(env); try { return f(db); } finally { db.close(); } };
  const queryOne = (db, sql) => { const r = runScript(db, sql); if (r.error) throw new Error(r.error.message); return firstRows(r); };
  function refSets(q) {
    if (refCache.has(q.id)) return refCache.get(q.id);
    const sets = q.ref.map(sql => withDb(null, db => { const r = runScript(db, sql); if (r.error) throw new Error('Đáp án mẫu ' + q.id + ' lỗi: ' + r.error.message); return firstRows(r); }));
    refCache.set(q.id, sets); return sets;
  }
  function gradeQuery(q, userText) {
    const run = withDb(null, db => runScript(db, userText));
    if (run.error) return { status: 'error', run, parts: [], warnings: run.warnings };
    const userSets = run.items.filter(i => i.kind === 'rows');
    if (!userSets.length) return { status: 'wrong', run, warnings: run.warnings, parts: [{ status: 'wrong', notes: ['Không có câu SELECT nào trả về bảng kết quả.'] }] };
    const parts = refSets(q).map((r, idx) => {
      let best = null;
      for (const u of userSets) { const c = compareSet(r, u, { order: q.order, loose: q.loose }); if (!best || RANK[c.status] > RANK[best.status]) best = c; }
      return Object.assign({ label: q.refLabels ? q.refLabels[idx] : null, expected: r }, best);
    });
    let status = overall(parts);
    if (status === 'ok' && run.warnings.length) status = 'partial';
    return { status, run, parts, warnings: run.warnings };
  }
  function gradeState(q, userText) {
    const ck = q.check;
    const exp = withDb(ck.env, db => { const r = runScript(db, ck.ref); if (r.error) throw new Error('Đáp án mẫu ' + q.id + ' lỗi: ' + r.error.message); return ck.verify.map(v => queryOne(db, v.sql)); });
    let run, got;
    withDb(ck.env, db => {
      run = runScript(db, userText);
      got = ck.verify.map(v => { try { return queryOne(db, v.sql); } catch (e) { return { error: e.message }; } });
    });
    const parts = ck.verify.map((v, i) => {
      if (got[i].error) return { label: v.label, status: 'wrong', notes: [hintFor(got[i].error) || got[i].error], expected: exp[i] };
      return Object.assign({ label: v.label, expected: exp[i], got: got[i] }, compareSet(exp[i], got[i], {}));
    });
    let status = run.error ? 'error' : overall(parts);
    if (status === 'ok' && run.warnings.length) status = 'partial';
    return { status, run, parts, warnings: run.warnings };
  }
  function gradeProbe(q, userText) {
    const ck = q.check;
    let run, parts;
    withDb(ck.env, db => {
      run = runScript(db, userText);
      parts = ck.probes.map(p => {
        let ok = false, note = '';
        try {
          const st = db.prepare(p.sql); let row = null;
          if (st.step()) row = st.get(); st.free();
          if (p.expect === 'error') { ok = false; note = 'Lệnh lẽ ra phải bị ràng buộc chặn lại nhưng vẫn chạy được.'; }
          else if (p.expect === 'ok') ok = true;
          else if (p.expect && p.expect.value !== undefined) { ok = !!row && canon(row[0]) === canon(p.expect.value); if (!ok) note = 'Nhận được ' + (row ? row[0] : 'không có dòng nào') + '.'; }
          else if (p.expect && p.expect.min !== undefined) { ok = !!row && Number(row[0]) >= p.expect.min; if (!ok) note = 'Chỉ có ' + (row && row[0] != null ? row[0] : 0) + '.'; }
        } catch (e) {
          const msg = String(e.message);
          // Lệnh thử bị lỗi vì chưa có bảng thì không phải ràng buộc đã chặn: tính là sai.
          ok = p.expect === 'error' && !/no such table/i.test(msg);
          if (!ok) note = hintFor(msg) || msg;
        }
        return { label: p.label, status: ok ? 'ok' : 'wrong', notes: note ? [note] : [] };
      });
    });
    const pass = parts.filter(p => p.status === 'ok').length;
    let status = run.error ? 'error' : pass === parts.length ? 'ok' : pass === 0 ? 'wrong' : 'partial';
    if (status === 'ok' && run.warnings.length) status = 'partial';
    return { status, run, parts, warnings: run.warnings, probe: true };
  }
  function grade(q, userText) {
    if (q.ref) return gradeQuery(q, userText);
    if (q.check && q.check.verify) return gradeState(q, userText);
    if (q.check && q.check.probes) return gradeProbe(q, userText);
    return null;
  }
  return { fresh, withDb, runScript, grade, refSets };
}

const API = { tokenize, splitStatements, translate, analyze: t => analyze(view(stripComments(t))), runScript, compareSet, canon, hintFor, createEngine, prepareDb, FN };
if (typeof module !== 'undefined' && module.exports) module.exports = API;
root.TSQL = API;
})(typeof window !== 'undefined' ? window : globalThis);
