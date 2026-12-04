// Build data.js for the SQL practice app from the markdown source.
// Usage: node tools/build.cjs  (mặc định đọc file markdown nguồn ở thư mục cha của repo, ghi ../data.js)
//    or: node build.cjs <md> <tsql.js> <marked.umd.js> <out data.js>
const fs = require('fs');
const path = require('path');
const srcDir = path.join(__dirname, '..', '..');
const defaultMd = () => { const f = fs.readdirSync(srcDir).find(n => /SQL-Luyen-Thi\.md$/i.test(n)); if (!f) throw new Error('Không thấy file *SQL-Luyen-Thi.md ở ' + srcDir + '; truyền đường dẫn file markdown làm tham số đầu tiên.'); return path.join(srcDir, f); };
const [mdPath = defaultMd(), tsqlPath = path.join(__dirname, '..', 'tsql.js'),
       markedPath = path.join(__dirname, 'marked.umd.js'), outPath = path.join(__dirname, '..', 'data.js')] = process.argv.slice(2);
const TSQL = require(tsqlPath);
const { marked } = require(markedPath);
marked.setOptions({ gfm: true });

const md = fs.readFileSync(mdPath, 'utf8').replace(/\r\n/g, '\n');
const L = md.split('\n');
const html = s => marked.parse(s)
  .replace(/<table>/g, '<div class="tbl"><table>').replace(/<\/table>/g, '</table></div>')
  .replace(/<a href=/g, '<a target="_blank" rel="noopener" href=');
const inline = s => marked.parseInline(s);
const plain = s => s.replace(/```[\s\S]*?```/g, ' ').replace(/[*`>#|]/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\s+/g, ' ').trim();
const sqlBlocks = s => [...s.matchAll(/```sql\n([\s\S]*?)```/g)].map(m => m[1].replace(/\s+$/, ''));
const warn = [];

/* ---------- sections ---------- */
const secStart = re => L.findIndex(l => re.test(l));
const until = (from, stopRe) => { let j = from + 1; while (j < L.length && !stopRe.test(L[j])) j++; return j; };
const sec1 = secStart(/^## 1\./), sec2 = secStart(/^## 2\./), sec3 = secStart(/^## 3\./);
const body = (a, b) => L.slice(a + 1, b).join('\n').replace(/\n---\s*$/m, '').trim();
// App là bộ luyện SQL chung: không lấy mục 0 của file nguồn (giới thiệu bài test của một công ty cụ thể),
// không lấy Phần D (tự luận).
const intro = {
  sources: html(body(sec1, sec2).replace(/\n---\s*$/, '')),
  plan: html(body(sec2, sec3).replace(/\n---\s*$/, '').replace(/Phần C \+ Phần D/g, 'Phần C'))
};
const secA = secStart(/^## Phần A/);
const schemaMd = body(sec3, secA);
const setupTSQL = sqlBlocks(schemaMd)[0];
const trapLine = (schemaMd.match(/\*\*Dữ liệu cố ý cài bẫy:\*\*.*$/m) || [''])[0];

/* ---------- schema tables from the T-SQL setup ---------- */
const tables = [];
for (const m of setupTSQL.matchAll(/CREATE TABLE (\w+) \(\n([\s\S]*?)\n\);/g)) {
  const t = { name: m[1], cols: [] };
  let pk = [];
  for (const raw of m[2].split('\n')) {
    const line = raw.replace(/--.*$/, '').trim().replace(/,$/, '');
    if (!line) continue;
    const c = /^CONSTRAINT \w+ PRIMARY KEY \(([^)]+)\)/.exec(line);
    if (c) { pk = c[1].split(',').map(x => x.trim()); continue; }
    const col = /^(\w+)\s+([A-Z]+(?:\(\d+(?:,\d+)?\))?)(.*)$/.exec(line);
    if (!col) continue;
    const fk = /REFERENCES (\w+)\((\w+)\)/.exec(col[3]);
    t.cols.push({ name: col[1], type: col[2], pk: /PRIMARY KEY/.test(col[3]), nullable: !/NOT NULL/.test(col[3]), fk: fk ? fk[1] : null });
  }
  t.cols.forEach(c => { if (pk.includes(c.name)) c.pk = true; });
  tables.push(t);
}
const inserts = setupTSQL.slice(setupTSQL.indexOf('INSERT INTO PhongBan'));
const insertsSqlite = TSQL.tokenize(inserts).map(t => (t.t === 'str' && t.n) ? t.v.slice(1) : t.v).join('');
const setupSqlite = `
CREATE TABLE PhongBan (
  MaPB  VARCHAR(10)  COLLATE NOCASE NOT NULL PRIMARY KEY,
  TenPB NVARCHAR(50) COLLATE NOCASE NOT NULL
);
CREATE TABLE NhanVien (
  MaNV       VARCHAR(10)   COLLATE NOCASE NOT NULL PRIMARY KEY,
  HoTen      NVARCHAR(100) COLLATE NOCASE NOT NULL,
  NgaySinh   DATE,
  NgayVaoLam DATE NOT NULL,
  Luong      REAL NOT NULL CHECK (Luong > 0),
  MaPB       VARCHAR(10) COLLATE NOCASE NOT NULL REFERENCES PhongBan(MaPB),
  MaNQL      VARCHAR(10) COLLATE NOCASE NULL REFERENCES NhanVien(MaNV)
);
CREATE TABLE KhachHang (
  MaKH      VARCHAR(10)   COLLATE NOCASE NOT NULL PRIMARY KEY,
  TenKH     NVARCHAR(100) COLLATE NOCASE NOT NULL,
  DiaChi    NVARCHAR(100) COLLATE NOCASE,
  DienThoai VARCHAR(15)   COLLATE NOCASE,
  NgayDK    DATE NOT NULL,
  LoaiKH    NVARCHAR(20)  COLLATE NOCASE NOT NULL DEFAULT 'Thường'
);
CREATE TABLE VatTu (
  MaVT   VARCHAR(10)   COLLATE NOCASE NOT NULL PRIMARY KEY,
  TenVT  NVARCHAR(100) COLLATE NOCASE NOT NULL,
  DVT    NVARCHAR(20)  COLLATE NOCASE NOT NULL,
  NhomVT NVARCHAR(50)  COLLATE NOCASE NOT NULL,
  GiaBan REAL NOT NULL CHECK (GiaBan >= 0)
);
CREATE TABLE HoaDon (
  SoHD   VARCHAR(10) COLLATE NOCASE NOT NULL PRIMARY KEY,
  NgayHD DATE NOT NULL DEFAULT CURRENT_DATE,
  MaKH   VARCHAR(10) COLLATE NOCASE NOT NULL REFERENCES KhachHang(MaKH),
  MaNV   VARCHAR(10) COLLATE NOCASE NOT NULL REFERENCES NhanVien(MaNV)
);
CREATE TABLE CTHD (
  SoHD    VARCHAR(10) COLLATE NOCASE NOT NULL REFERENCES HoaDon(SoHD),
  MaVT    VARCHAR(10) COLLATE NOCASE NOT NULL REFERENCES VatTu(MaVT),
  SoLuong INTEGER NOT NULL CHECK (SoLuong > 0),
  DonGia  REAL NOT NULL CHECK (DonGia >= 0),
  CONSTRAINT PK_CTHD PRIMARY KEY (SoHD, MaVT)
);
CREATE TABLE NhapKho (
  SoPN     VARCHAR(10) COLLATE NOCASE NOT NULL,
  NgayNhap DATE NOT NULL,
  MaVT     VARCHAR(10) COLLATE NOCASE NOT NULL REFERENCES VatTu(MaVT),
  SoLuong  INTEGER NOT NULL CHECK (SoLuong > 0),
  DonGia   REAL NOT NULL,
  CONSTRAINT PK_NhapKho PRIMARY KEY (SoPN, MaVT)
);
${insertsSqlite}
`;

/* ---------- questions ---------- */
const PART_NAMES = { A: 'Trắc nghiệm', B: 'Viết truy vấn', C: 'DDL · DML · T-SQL' };
const parts = { A: { id: 'A', name: PART_NAMES.A, groups: [] }, B: { id: 'B', name: PART_NAMES.B, groups: [] }, C: { id: 'C', name: PART_NAMES.C, groups: [] } };
const questions = [];
let part = null, group = null, partNote = {};
for (let i = 0; i < L.length; i++) {
  const l = L[i];
  let m;
  if ((m = /^## Phần ([A-E])/.exec(l))) { part = m[1]; group = null; continue; }
  if (/^## /.test(l)) { part = null; continue; }
  if (part && (m = /^### ([A-D]\.[IVX]+)\. (.+)$/.exec(l))) { group = m[1]; parts[part].groups.push({ id: m[1], name: m[2].trim() }); continue; }
  if (part === 'C' && /^> /.test(l) && !questions.some(q => q.part === 'C')) { partNote.C = html(l.replace(/^> /, '')); continue; }
  if (!part || part === 'D' || part === 'E') continue;
  m = /^\*\*([A-C]\d+)\.\*\*\s*(.*)$/.exec(l);
  if (!m) continue;
  const id = m[1];
  // Nhãn 🔴/🟡/⚪ ở đầu câu: khả năng gặp trong bài test (1 = hay gặp, 2 = khá hay gặp, 3 = ít gặp).
  const pm = /^(🔴|🟡|⚪)️?\s*/u.exec(m[2]);
  if (!pm) warn.push(`${id}: thiếu nhãn 🔴/🟡/⚪ ở đầu câu`);
  let j = i + 1; const qLines = [pm ? m[2].slice(pm[0].length) : m[2]];
  while (j < L.length && !/^<details><summary>Đáp án<\/summary>/.test(L[j])) qLines.push(L[j++]);
  let k = j + 1; const aLines = [];
  while (k < L.length && !/^<\/details>/.test(L[k])) aLines.push(L[k++]);
  i = k;
  // Bỏ các chỗ trỏ sang câu tự luận, vì Phần D không có trong app.
  const ans = aLines.join('\n').trim().replace(/\s*\((?:Xem câu|Bảng đầy đủ ở câu) D\d+\.\)/g, '');
  const q = { id, part, group: group || part, prio: pm ? { '🔴': 1, '🟡': 2, '⚪': 3 }[pm[1]] : 0, answer: html(ans) };
  if (part === 'A') {
    const opts = [], stem = [];
    for (const x of qLines) {
      const o = /^- ([A-D])\. (.*)$/.exec(x);
      if (o) opts.push({ k: o[1], md: o[2] });
      else if (/^\s{2,}\S/.test(x) && opts.length) opts[opts.length - 1].md += ' ' + x.trim();
      else stem.push(x);
    }
    q.stem = html(stem.join('\n').trim());
    q.options = opts.map(o => ({ k: o.k, html: inline(o.md) }));
    const c = /^\*\*([A-D](?:\s*(?:,|và)\s*[A-D])*)\.?\*\*/.exec(ans);
    q.correct = c ? c[1].match(/[A-D]/g) : [];
    if (q.options.length !== 4) warn.push(`${id}: ${q.options.length} phương án`);
    if (!q.correct.length) warn.push(`${id}: không đọc được đáp án đúng`);
    q.text = plain(stem.join(' ') + ' ' + opts.map(o => o.md).join(' '));
  } else {
    q.stem = html(qLines.join('\n').trim());
    q.text = plain(qLines.join(' '));
  }
  if (part === 'B' || part === 'C') q.sql = sqlBlocks(ans);
  questions.push(q);
}

/* ---------- grading configuration ---------- */
const B_REF = { B31: [[0, '(a)'], [2, '(b)']], B32: [[1]], B37: [[0, '(a)'], [2, '(b)']] };
const B_ORDER = { B1: { col: 2, desc: true }, B5: { col: 2, desc: false }, B7: 'exact', B18: { col: 1, desc: true }, B21: { col: 3, desc: true }, B36: { col: 2, desc: true } };
const B_LOOSE = {};
const stmtsOf = sql => TSQL.splitStatements(sql).map(s => s.text);
const C1_PROBES = [
  ['Bảng HoaDon có đủ cột SoHD, NgayHD, MaKH, MaNV', 'SELECT SoHD, NgayHD, MaKH, MaNV FROM HoaDon', 'ok'],
  ['Bảng CTHD có đủ cột SoHD, MaVT, SoLuong, DonGia', 'SELECT SoHD, MaVT, SoLuong, DonGia FROM CTHD', 'ok'],
  ['Thêm được một hóa đơn hợp lệ', "INSERT INTO HoaDon (SoHD, NgayHD, MaKH, MaNV) VALUES ('X01', '2026-05-01', 'KH01', 'NV01')", 'ok'],
  ['Khóa chính HoaDon chặn trùng SoHD', "INSERT INTO HoaDon (SoHD, NgayHD, MaKH, MaNV) VALUES ('X01', '2026-05-02', 'KH01', 'NV01')", 'error'],
  ['Khóa ngoại HoaDon → KhachHang chặn mã khách không tồn tại', "INSERT INTO HoaDon (SoHD, NgayHD, MaKH, MaNV) VALUES ('X02', '2026-05-01', 'KH99', 'NV01')", 'error'],
  ['Khóa ngoại HoaDon → NhanVien chặn mã nhân viên không tồn tại', "INSERT INTO HoaDon (SoHD, NgayHD, MaKH, MaNV) VALUES ('X03', '2026-05-01', 'KH01', 'NV99')", 'error'],
  ['Thêm được một dòng chi tiết hợp lệ', "INSERT INTO CTHD (SoHD, MaVT, SoLuong, DonGia) VALUES ('X01', 'VT01', 2, 75000)", 'ok'],
  ['Khóa chính CTHD (SoHD, MaVT) chặn dòng trùng', "INSERT INTO CTHD (SoHD, MaVT, SoLuong, DonGia) VALUES ('X01', 'VT01', 1, 75000)", 'error'],
  ['Khóa ngoại CTHD → HoaDon chặn số hóa đơn không tồn tại', "INSERT INTO CTHD (SoHD, MaVT, SoLuong, DonGia) VALUES ('X99', 'VT02', 1, 50000)", 'error'],
  ['Khóa ngoại CTHD → VatTu chặn mã vật tư không tồn tại', "INSERT INTO CTHD (SoHD, MaVT, SoLuong, DonGia) VALUES ('X01', 'VT99', 1, 50000)", 'error'],
  ['CHECK chặn SoLuong = 0', "INSERT INTO CTHD (SoHD, MaVT, SoLuong, DonGia) VALUES ('X01', 'VT02', 0, 50000)", 'error'],
  ['Xóa được hóa đơn đang có chi tiết (cần ON DELETE CASCADE)', "DELETE FROM HoaDon WHERE SoHD = 'X01'", 'ok'],
  ['… và chi tiết của hóa đơn đó tự bị xóa theo', "SELECT COUNT(*) FROM CTHD WHERE SoHD = 'X01'", { value: 0 }],
  ['Đặt tên cho các ràng buộc (ít nhất 7 CONSTRAINT: 2 PK, 4 FK, CHECK SoLuong)',
   "SELECT (SELECT (length(sql) - length(replace(upper(sql), 'CONSTRAINT', ''))) / 10 FROM sqlite_master WHERE name = 'HoaDon') + (SELECT (length(sql) - length(replace(upper(sql), 'CONSTRAINT', ''))) / 10 FROM sqlite_master WHERE name = 'CTHD')", { min: 7 }]
].map(([label, sql, expect]) => ({ label, sql, expect }));
const C_CHECK = {
  C1: { env: 'DROP TABLE CTHD; DROP TABLE HoaDon;', probes: C1_PROBES,
        note: 'Viết đúng tên bảng <b>HoaDon</b> và <b>CTHD</b>. Trước khi chạy bài của bạn, bộ chấm xóa hai bảng mẫu này; sau đó thử chèn và xóa dữ liệu để kiểm tra từng ràng buộc.' },
  C3: { ref: [0], verify: [{ label: 'Giá bán sau khi cập nhật', sql: 'SELECT MaVT, GiaBan FROM VatTu ORDER BY MaVT' }] },
  C4: { ref: [0], verify: [{ label: 'Loại khách hàng sau khi cập nhật', sql: 'SELECT MaKH, LoaiKH FROM KhachHang ORDER BY MaKH' }] },
  C5: { ref: 'all', verify: [
    { label: 'Bảng HoaDon còn lại', sql: 'SELECT SoHD FROM HoaDon ORDER BY SoHD' },
    { label: 'Bảng KhachHang còn lại', sql: 'SELECT MaKH FROM KhachHang ORDER BY MaKH' },
    { label: 'Bảng CTHD còn lại', sql: 'SELECT SoHD, MaVT FROM CTHD ORDER BY SoHD, MaVT' }] },
  C6: { ref: 'all', verify: [{ label: 'Bảng KhachHang_VIP', sql: 'SELECT MaKH, TenKH, DienThoai FROM KhachHang_VIP ORDER BY MaKH' }] },
  C7: { ref: [0], verify: [{ label: 'SELECT * FROM vw_DoanhSoKhachHang', sql: 'SELECT * FROM vw_DoanhSoKhachHang' }] },
  C12: { probes: [{ label: 'Có index trên HoaDon với hai cột đầu là (MaKH, NgayHD)',
    sql: "SELECT COUNT(*) FROM sqlite_master m WHERE m.type = 'index' AND m.tbl_name = 'HoaDon' AND m.sql IS NOT NULL AND (SELECT group_concat(name, ',') FROM (SELECT name FROM pragma_index_info(m.name) ORDER BY seqno)) LIKE 'MaKH,NgayHD%'", expect: { min: 1 } }] }
};
for (const q of questions) {
  if (q.part === 'B') {
    const st = stmtsOf(q.sql[0]);
    const refs = B_REF[q.id] || [[0]];
    q.ref = refs.map(([i]) => st[i]);
    if (refs.some(r => r[1])) q.refLabels = refs.map(r => r[1] || null);
    if (B_ORDER[q.id]) q.order = B_ORDER[q.id];
    if (B_LOOSE[q.id]) q.loose = B_LOOSE[q.id];
    if (/sắp xếp|giảm dần|tăng dần/i.test(q.text) && !(q.id in B_ORDER)) warn.push(`${q.id}: đề có yêu cầu sắp xếp nhưng chưa cấu hình order`);
  }
  if (q.part === 'C' && C_CHECK[q.id]) {
    const ck = Object.assign({}, C_CHECK[q.id]);
    if (ck.ref) { const st = stmtsOf(q.sql[0]); ck.ref = (ck.ref === 'all' ? st : ck.ref.map(i => st[i])).join(';\n') + ';'; }
    q.check = ck;
  }
}

/* ---------- Part E checklist ---------- */
const secE = secStart(/^## Phần E/), secEnd = until(secE, /^---/);
const items = []; let cur = null;
for (const l of L.slice(secE + 1, secEnd)) {
  if (/^\d+\.\s/.test(l)) { cur = l.replace(/^\d+\.\s/, ''); items.push(cur); }
  else if (cur != null && l.trim()) items[items.length - 1] += '\n' + l.replace(/^ {4}/, '');
}
const checklist = items.map(s => html(s));

const data = {
  built: new Date().toISOString().slice(0, 10),
  intro, trapLine: inline(trapLine), partNote,
  schema: { tables, setupTSQL, setupSqlite },
  parts: Object.values(parts),
  questions, checklist
};
fs.writeFileSync(outPath, '/* Sinh tự động từ file markdown nguồn bằng tools/build.cjs — đừng sửa tay. */\nwindow.SQL_DATA = ' + JSON.stringify(data) + ';\n');
const count = p => questions.filter(q => q.part === p).length;
console.log('questions', ['A', 'B', 'C', 'D'].map(p => p + '=' + count(p)).join(' '), 'checklist', checklist.length, 'tables', tables.map(t => t.name + '(' + t.cols.length + ')').join(' '));
console.log('size', fs.statSync(outPath).size);
console.log(warn.length ? 'WARN:\n  ' + warn.join('\n  ') : 'no warnings');
