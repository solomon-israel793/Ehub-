import express, { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { GoogleGenAI, Type } from '@google/genai';
import { requireAuth, AuthRequest } from './src/middleware/auth.ts';
import { getOrCreateUser, loadSnapshotFromCloudSql, saveSnapshotToCloudSql } from './src/db/users.ts';

export interface MailDispatchFn {
  (to: string[], subject: string, text: string, html?: string): Promise<{ success: boolean; status: string; message: string }>;
}

interface DBShape {
  _v?: number;
  users: any[];
  courses: any[];
  topics: any[];
  questions: any[];
  results: any[];
  library: any[];
  notifs: any[];
  chats: any[];
  quizzes: any[];
  qa: any[];
  schools: any[];
  assignments: any[];
  subs: any[];
  live: any[];
  sessions: any[];
  rankReq: any[];
  mails: any[];
  resets: any[];
  calendar: any[];
  settings: {
    contact?: Record<string, string>;
    slides?: string[];
    slideSeconds?: number;
  };
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_FILE = path.resolve(DATA_DIR, 'ehub-db.json');
const DB_TMP_FILE = path.resolve(DATA_DIR, 'ehub-db.json.tmp');

const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const MASTER_SEED_EMAIL = 'solomonisrael793@gmail.com';
const MASTER_SEED_PH = 'a1f3da0459441e668424c3220e5a0f0cc09353b765c335152a13bf7eb1b64e7a';

const LEVELS_POLY = ['ND1', 'ND2', 'HND'];
const RANKS = ['Professor', 'Reader', 'Senior Lecturer', 'Lecturer'];
const PW_MSG = 'Password must have at least 6 characters, one capital letter, one small letter, one number and one special character.';
const MODES: Record<string, { label: string; n: number; d: number | null; i: boolean }> = {
  short: { label: 'Short Mode', n: 20, d: 15, i: false },
  medium: { label: 'Medium Mode', n: 30, d: 20, i: false },
  long: { label: 'Long Mode', n: 50, d: 45, i: false },
  instant: { label: 'Instant Mode', n: 15, d: null, i: true }
};
const ANT: Array<[string, string]> = [
  ['true', 'false'], ['yes', 'no'], ['increase', 'decrease'], ['rise', 'fall'],
  ['positive', 'negative'], ['hot', 'cold'], ['high', 'low'], ['fast', 'slow'],
  ['big', 'small'], ['large', 'small'], ['strong', 'weak'], ['ancient', 'modern'],
  ['up', 'down'], ['before', 'after'], ['import', 'export'], ['include', 'exclude'],
  ['legal', 'illegal']
];

const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const iso = () => new Date().toISOString();
const todayStr = () => {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

function pwOk(p: unknown): p is string {
  return typeof p === 'string' && p.length >= 6 && /[A-Z]/.test(p) && /[a-z]/.test(p) && /\d/.test(p) && /[^A-Za-z0-9]/.test(p);
}

function legacyShaHash(saltOrEmail: string, password: string): string {
  return crypto.createHash('sha256').update(`cbt|${String(saltOrEmail).toLowerCase().trim()}|${password}`).digest('hex');
}

function hashPasswordScrypt(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

function verifyPassword(storedHash: string | undefined, saltOrEmail: string, password: string): { ok: boolean; needsUpgrade: boolean } {
  if (!storedHash || typeof password !== 'string') return { ok: false, needsUpgrade: false };
  if (storedHash.startsWith('scrypt:')) {
    const [, salt, keyHex] = storedHash.split(':');
    if (!salt || !keyHex) return { ok: false, needsUpgrade: false };
    const keyBuf = Buffer.from(keyHex, 'hex');
    const derived = crypto.scryptSync(password, salt, 64);
    if (keyBuf.length !== derived.length) return { ok: false, needsUpgrade: false };
    return { ok: crypto.timingSafeEqual(keyBuf, derived), needsUpgrade: false };
  }
  const legacy = legacyShaHash(saltOrEmail, password);
  const a = Buffer.from(storedHash, 'utf8');
  const b = Buffer.from(legacy, 'utf8');
  if (a.length !== b.length) return { ok: false, needsUpgrade: false };
  const ok = crypto.timingSafeEqual(a, b);
  return { ok, needsUpgrade: ok };
}

function signToken(userId: string): string {
  const exp = Date.now() + 30 * 86400 * 1000;
  const payload = Buffer.from(JSON.stringify({ id: userId, exp })).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyToken(token: string | undefined): string | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data?.id || (data.exp && Date.now() > data.exp)) return null;
    return String(data.id);
  } catch {
    return null;
  }
}

function ensureDbShape(raw: any): DBShape {
  const now = iso();
  const base: DBShape = {
    _v: raw?._v || 1,
    users: Array.isArray(raw?.users) ? raw.users : [],
    courses: Array.isArray(raw?.courses) ? raw.courses : [],
    topics: Array.isArray(raw?.topics) ? raw.topics : [],
    questions: Array.isArray(raw?.questions) ? raw.questions : [],
    results: Array.isArray(raw?.results) ? raw.results : [],
    library: Array.isArray(raw?.library) ? raw.library : [],
    notifs: Array.isArray(raw?.notifs) ? raw.notifs : [],
    chats: Array.isArray(raw?.chats) ? raw.chats : [],
    quizzes: Array.isArray(raw?.quizzes) ? raw.quizzes : [],
    qa: Array.isArray(raw?.qa) ? raw.qa : [],
    schools: Array.isArray(raw?.schools) ? raw.schools : [],
    assignments: Array.isArray(raw?.assignments) ? raw.assignments : [],
    subs: Array.isArray(raw?.subs) ? raw.subs : [],
    live: Array.isArray(raw?.live) ? raw.live : [],
    sessions: Array.isArray(raw?.sessions) ? raw.sessions : [],
    rankReq: Array.isArray(raw?.rankReq) ? raw.rankReq : [],
    mails: Array.isArray(raw?.mails) ? raw.mails : [],
    resets: Array.isArray(raw?.resets) ? raw.resets : [],
    calendar: Array.isArray(raw?.calendar) ? raw.calendar : [],
    settings: raw?.settings && typeof raw.settings === 'object' ? raw.settings : {}
  };

  if (!base.users.some(u => u.role === 'masterAdmin' || u.email === MASTER_SEED_EMAIL)) {
    base.users.push({
      id: uid(),
      name: 'Master Admin',
      email: MASTER_SEED_EMAIL,
      phone: '08064687282',
      role: 'masterAdmin',
      isActive: true,
      createdAt: now,
      ph: MASTER_SEED_PH
    });
  }

  base.schools.forEach(sc => {
    if (!sc.session) sc.session = '2025/2026';
    if (!sc.semester) sc.semester = 'first';
    if (!Array.isArray(sc.sessionsHistory)) sc.sessionsHistory = [];
  });

  return base;
}

function loadDB(): DBShape {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    if (fs.existsSync(DB_FILE)) {
      const txt = fs.readFileSync(DB_FILE, 'utf8');
      return ensureDbShape(JSON.parse(txt));
    }
  } catch (e) {
    console.warn('[eHub DB] Failed reading existing DB, initializing fresh:', e);
  }
  const fresh = ensureDbShape({});
  persistDB(fresh);
  return fresh;
}

let DB: DBShape = loadDB();

const hasCloudSqlEnv = () =>
  Boolean(process.env.SQL_HOST && process.env.SQL_USER && process.env.SQL_PASSWORD && process.env.SQL_DB_NAME);

let sqlHydrated = false;
let sqlHydrationInFlight: Promise<void> | null = null;
let sqlPersistQueue: Promise<void> = Promise.resolve();

async function ensureCloudSqlHydrated(): Promise<void> {
  if (!hasCloudSqlEnv() || sqlHydrated) return;
  if (!sqlHydrationInFlight) {
    sqlHydrationInFlight = (async () => {
      try {
        const snap = await loadSnapshotFromCloudSql();
        if (snap?.payload && typeof snap.payload === 'object') {
          const restored = ensureDbShape(snap.payload);
          const localHasData = DB.schools.length > 0 || DB.courses.length > 0 || DB.users.length > 1;
          const sqlHasData = restored.schools.length > 0 || restored.courses.length > 0 || restored.users.length > 1;
          if (sqlHasData || !localHasData || snap.version >= (DB._v || 1)) {
            DB = restored;
            if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
            fs.writeFileSync(DB_TMP_FILE, JSON.stringify(DB), 'utf8');
            fs.renameSync(DB_TMP_FILE, DB_FILE);
          } else {
            await saveSnapshotToCloudSql(DB._v || 1, DB);
          }
        } else {
          await saveSnapshotToCloudSql(DB._v || 1, DB);
        }
        sqlHydrated = true;
      } catch (err) {
        console.warn('[eHub Cloud SQL] Deferred hydration fallback to local store:', (err as any)?.message || err);
      } finally {
        sqlHydrationInFlight = null;
      }
    })();
  }
  await sqlHydrationInFlight;
}

function persistDB(target: DBShape = DB) {
  target._v = (target._v || 0) + 1;
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(DB_TMP_FILE, JSON.stringify(target), 'utf8');
  fs.renameSync(DB_TMP_FILE, DB_FILE);

  if (hasCloudSqlEnv()) {
    const copy = JSON.parse(JSON.stringify(target));
    sqlPersistQueue = sqlPersistQueue
      .then(() => saveSnapshotToCloudSql(copy._v || 1, copy))
      .catch((err) => {
        console.warn('[eHub Cloud SQL] Async persist warning:', (err as any)?.message || err);
      });
  }
}

const safeUser = (u: any) => ({
  viewAs: u.viewAs || null,
  rank: u.rank || '',
  avatar: u.avatar || '',
  schoolId: u.schoolId || '',
  matric: u.matric || '',
  facultyId: u.facultyId || '',
  departmentId: u.departmentId || '',
  level: u.level || '',
  graduated: !!u.graduated,
  academicHistory: Array.isArray(u.academicHistory) ? u.academicHistory : [],
  courseIds: u.courseIds || [],
  id: u.id,
  name: u.name,
  email: u.email,
  phone: u.phone,
  role: u.role,
  isActive: u.isActive,
  createdAt: u.createdAt
});

const norm = (s: unknown) => String(s || '').toLowerCase().trim().replace(/[.,!?;:'"()]/g, '').replace(/\s+/g, ' ');

function dice(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const m = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const k = a.slice(i, i + 2);
    m.set(k, (m.get(k) || 0) + 1);
  }
  let h = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const k = b.slice(i, i + 2);
    const c = m.get(k) || 0;
    if (c > 0) { m.set(k, c - 1); h++; }
  }
  return (2 * h) / (a.length + b.length - 2);
}

function gradeDeterministic(q: any, ua: unknown) {
  const mk = Number(q.marks) || 1;
  if (q.type === 'gap') {
    const exp = String(q.expectedAnswer || '').split('|').map(x => x.trim()).filter(Boolean);
    const blanks = /_{2,}/.test(q.questionText || '');
    let arr: string[] = [];
    try {
      const parsed = JSON.parse(String(ua || ''));
      if (!Array.isArray(parsed)) throw new Error('not array');
      arr = parsed.map(x => String(x == null ? '' : x).trim());
    } catch {
      arr = String(ua || '').split(/[\n,;]+/).map(x => x.trim());
    }
    if (!blanks) arr = arr.filter(Boolean);
    let hit = 0;
    exp.forEach((e, i) => {
      const cand = blanks ? [arr[i] || ''] : arr;
      if (cand.some(c => c && (norm(c) === norm(e) || dice(norm(c), norm(e)) >= 0.85))) hit++;
    });
    const f = exp.length ? hit / exp.length : 0;
    return {
      isCorrect: f === 1,
      marksAwarded: Math.round(mk * f * 100) / 100,
      marksPossible: mk,
      feedback: f === 1 ? 'Correct' : hit ? `${hit} of ${exp.length} correct` : 'Incorrect'
    };
  }
  if (q.type === 'mcq') {
    const ok = norm(ua) === norm(q.correctAnswer);
    return { isCorrect: ok, marksAwarded: ok ? mk : 0, marksPossible: mk, feedback: ok ? 'Correct' : 'Incorrect' };
  }
  if (!ua || !String(ua).trim()) return { isCorrect: false, marksAwarded: 0, marksPossible: mk, feedback: 'No answer submitted' };
  const u = norm(ua);
  const e = norm(q.expectedAnswer);
  if (u === e) return { isCorrect: true, marksAwarded: mk, marksPossible: mk, feedback: 'Correct' };
  if (ANT.some(([a, b]) => (u.includes(a) && e.includes(b)) || (u.includes(b) && e.includes(a)))) {
    return { isCorrect: false, marksAwarded: 0, marksPossible: mk, feedback: 'Opposite meaning - your answer contradicts the expected answer' };
  }
  const s = dice(u, e);
  if (s >= 0.6) {
    return {
      isCorrect: false,
      marksAwarded: Math.round(mk * 50) / 100,
      marksPossible: mk,
      feedback: `Similar meaning - partial credit awarded (${Math.round(s * 100)}% match)`
    };
  }
  return { isCorrect: false, marksAwarded: 0, marksPossible: mk, feedback: 'Incorrect' };
}

function parseDataUrl(d: string): { mimeType: string; data: string } | null {
  if (!d || typeof d !== 'string' || !d.startsWith('data:')) return null;
  const commaIdx = d.indexOf(',');
  const semiIdx = d.indexOf(';');
  if (commaIdx < 0 || semiIdx < 5) return null;
  return {
    mimeType: d.slice(5, semiIdx),
    data: d.slice(commaIdx + 1)
  };
}

async function aiGradeTheoryServer(q: any, imgs: string[], textAns: string): Promise<{ transcript: string; fraction: number; feedback: string }> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('Server AI grading key is not configured.');
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build'
      }
    }
  });

  const isDrawing = Boolean(q.isDrawing);
  const sys =
    'You are a meticulous, fair university professor and engineering/science examiner marking a student\'s theory or technical drawing submission. ' +
    'Judge MEANING, CONCEPTUAL UNDERSTANDING, and DRAWING ACCURACY rather than exact phrasing. ' +
    'If the question involves technical drawing or diagrams, carefully inspect geometric accuracy, proportions, projection alignment, line conventions, dimensions, annotations, and labels. ' +
    'Award fair partial credit for sound steps or core concepts even with minor flaws. ' +
    'Reply with JSON ONLY, written directly as the lecturer speaking to the student (use "You"). Never mention AI or automated grading.';

  const parts: any[] = [];
  let promptText = `EXAM QUESTION (${q.marks || 1} marks):\n${q.questionText || ''}\n\n`;
  if (q.expectedAnswer) {
    promptText += `EXPECTED ANSWER / MARKING CRITERIA:\n${q.expectedAnswer}\n\n`;
  }
  if (q.expectedAnswerImage) {
    const parsed = parseDataUrl(q.expectedAnswerImage);
    if (parsed) {
      promptText += '[Image attached below is the LECTURER\'S OFFICIAL REFERENCE MARKING DIAGRAM / SOLUTION PHOTO].\n';
      parts.push({ inlineData: parsed });
    }
  }
  if (isDrawing) {
    promptText += 'NOTE: This is a TECHNICAL DRAWING / DIAGRAM question. Carefully evaluate the student\'s diagram against the expected diagram/marking guide.\n\n';
  }
  promptText += 'STUDENT\'S SUBMISSION:\n';
  if (textAns) promptText += `Typed text: "${textAns}"\n`;
  if (imgs && imgs.length) {
    promptText += 'Attached image(s) are the student\'s submitted handwritten work / drawings.\n';
    for (const im of imgs) {
      const parsed = parseDataUrl(im);
      if (parsed) parts.push({ inlineData: parsed });
    }
  }
  promptText += '\nEvaluate carefully and return JSON matching the schema.';
  parts.push({ text: promptText });

  const response = await ai.models.generateContent({
    model: 'gemini-2.5-flash',
    contents: { parts },
    config: {
      systemInstruction: sys,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          transcript: { type: Type.STRING, description: 'Brief summary of what the student wrote or drew.' },
          fraction: { type: Type.NUMBER, description: 'Score fraction between 0.0 and 1.0.' },
          feedback: { type: Type.STRING, description: '2-4 constructive sentences from the lecturer.' }
        },
        required: ['transcript', 'fraction', 'feedback']
      }
    }
  });

  const text = (response.text || '').trim();
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('AI evaluation response could not be parsed.');
  return JSON.parse(m[0]);
}

function extractTheoryParts(ua: unknown): { imgs: string[]; textAns: string } {
  let imgs: string[] = [];
  let textAns = '';
  if (typeof ua === 'string') {
    const trimmed = ua.trim();
    if (trimmed.startsWith('[')) {
      try {
        const arr = JSON.parse(trimmed);
        if (Array.isArray(arr)) imgs = arr;
      } catch {
        textAns = trimmed;
      }
    } else if (trimmed.startsWith('{')) {
      try {
        const obj = JSON.parse(trimmed);
        if (obj && typeof obj === 'object') {
          if (Array.isArray(obj.images)) imgs = obj.images;
          if (obj.notes) textAns = String(obj.notes).trim();
        }
      } catch {
        textAns = trimmed;
      }
    } else {
      textAns = trimmed;
    }
  } else if (ua && typeof ua === 'object') {
    const obj: any = ua;
    if (Array.isArray(obj.images)) imgs = obj.images;
    if (obj.notes) textAns = String(obj.notes).trim();
  }
  return { imgs, textAns };
}

async function gradeAny(q: any, ua: unknown) {
  if (q.type === 'mcq' || q.type === 'gap') return gradeDeterministic(q, ua);
  const mk = Number(q.marks) || 1;
  const { imgs, textAns } = extractTheoryParts(ua);
  if (!imgs.length && !textAns) {
    return { isCorrect: false, marksAwarded: 0, marksPossible: mk, feedback: 'No answer submitted' };
  }
  try {
    const r = await aiGradeTheoryServer(q, imgs, textAns);
    const f = Math.max(0, Math.min(1, Number(r.fraction) || 0));
    return {
      isCorrect: f >= 0.999,
      marksAwarded: Math.round(mk * f * 100) / 100,
      marksPossible: mk,
      feedback: r.feedback || '',
      transcript: r.transcript || '',
      aiMarked: true
    };
  } catch (e: any) {
    if (textAns && q.expectedAnswer && !imgs.length && !q.isDrawing) {
      const fb = gradeDeterministic(q, textAns);
      return { ...fb, aiMarked: false };
    }
    return {
      isCorrect: false,
      marksAwarded: 0,
      marksPossible: mk,
      feedback: `Waiting for staff review (${e?.message || 'Manual grading pending'}).`,
      needsReview: true
    };
  }
}

function hasAns(q: any, ua: unknown): boolean {
  if (!ua) return false;
  try {
    if (q.type === 'theory') {
      const { imgs, textAns } = extractTheoryParts(ua);
      return imgs.length > 0 || !!textAns;
    }
    if (q.type === 'gap') {
      const x = JSON.parse(String(ua));
      return Array.isArray(x) ? x.some(v => String(v).trim()) : !!String(ua).trim();
    }
  } catch {
    return !!String(ua).trim();
  }
  return !!String(ua).trim();
}

const nm = (list: any[], id: string) => {
  const x = list.find(i => i._id === id);
  return x ? { _id: x._id, name: x.name } : null;
};

const shuf = <T>(a: T[]): T[] => {
  const arr = [...a];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
};

const schoolOf = (id: string) => DB.schools.find(s => s._id === id);
function deptOf(sc: any, did: string) {
  for (const f of (sc?.faculties || [])) {
    for (const d of (f.departments || [])) {
      if (d._id === did) return { f, d };
    }
  }
  return null;
}
function levelsFor(sc: any, dept: any): string[] {
  return sc?.type === 'university'
    ? Array.from({ length: Number(dept?.years) || 4 }, (_, i) => String((i + 1) * 100))
    : LEVELS_POLY;
}

function levelsAccessibleToStudent(u: any, sc: any): string[] {
  const dp = sc ? deptOf(sc, u.departmentId) : null;
  const lvls = levelsFor(sc || { type: 'university' }, dp?.d || { years: 4 });
  if (u.graduated || String(u.level) === 'Graduated') return [...lvls];
  const idx = lvls.indexOf(String(u.level || ''));
  const upToCur = idx >= 0 ? lvls.slice(0, idx + 1) : (u.level ? [String(u.level)] : []);
  const histLevels = (u.academicHistory || []).map((h: any) => String(h.level || '')).filter(Boolean);
  return [...new Set([...upToCur, ...histLevels])];
}

function offers(u: any, c: any): boolean {
  if (!c.schoolId) return true;
  if (u.schoolId !== c.schoolId) return false;
  const sc0 = schoolOf(c.schoolId);
  const cur = (sc0 && sc0.semester) || 'first';
  if (c.semester && c.semester !== cur) return false;
  const ds = c.departmentIds && c.departmentIds.length ? c.departmentIds : (c.departmentId ? [c.departmentId] : []);
  if (ds.length && u.departmentId && !ds.includes(u.departmentId)) return false;
  if (c.level && u.level && String(c.level) !== String(u.level)) return false;
  return true;
}

function canAccessPastCourse(u: any, c: any): boolean {
  if (!c.schoolId) return true;
  if (u.schoolId !== c.schoolId) return false;
  const ds = c.departmentIds && c.departmentIds.length ? c.departmentIds : (c.departmentId ? [c.departmentId] : []);
  if (ds.length && u.departmentId && !ds.includes(u.departmentId)) return false;
  if (!c.level) return true;
  const sc = schoolOf(c.schoolId);
  const allowed = levelsAccessibleToStudent(u, sc);
  return allowed.includes(String(c.level));
}

function audienceIds(c: any): string[] {
  return DB.users.filter(u => u.role === 'student' && u.isActive && offers(u, c)).map(u => u.id);
}

function courseInFaculty(c: any, fid: string): boolean {
  const sc = schoolOf(c.schoolId);
  const F = sc && sc.faculties.find((f: any) => f._id === fid);
  if (!F) return false;
  const ds = c.departmentIds && c.departmentIds.length ? c.departmentIds : (c.departmentId ? [c.departmentId] : []);
  return !ds.length || ds.some((d: string) => F.departments.some((x: any) => x._id === d));
}

const platNo = (u: any) => !u.schoolId && ['masterAdmin', 'admin'].includes(u.role);
function viewAsUser(me: any) {
  const v = me.viewAs;
  return v && v.schoolId
    ? { id: me.id, role: 'student', schoolId: v.schoolId, facultyId: v.facultyId || '', departmentId: v.departmentId || '', level: v.level || '' }
    : null;
}

function myCourses(me: any, opts: { scope?: string; semester?: string; level?: string } = {}) {
  const all = DB.courses.filter(c => c.isActive);
  let list: any[];
  if (platNo(me)) {
    const p = viewAsUser(me);
    list = p ? all.filter(c => c.schoolId === p.schoolId && (opts.scope === 'all' || opts.scope === 'archive' ? canAccessPastCourse(p, c) : offers(p, c))) : [];
  } else if (me.role === 'dean') {
    list = all.filter(c => c.schoolId === me.schoolId && courseInFaculty(c, me.facultyId));
  } else if (me.role === 'student') {
    if (opts.scope === 'all') {
      list = all.filter(c => canAccessPastCourse(me, c));
    } else if (opts.scope === 'archive') {
      list = all.filter(c => canAccessPastCourse(me, c) && !offers(me, c));
    } else {
      list = all.filter(c => offers(me, c));
    }
  } else if (me.role === 'lecturer') {
    list = all.filter(c => (me.courseIds || []).includes(c._id));
  } else if (me.schoolId) {
    list = all.filter(c => c.schoolId === me.schoolId);
  } else {
    list = all;
  }

  if (opts.semester && ['first', 'second'].includes(opts.semester)) {
    list = list.filter(c => c.semester === opts.semester);
  }
  if (opts.level) {
    list = list.filter(c => !c.level || String(c.level) === String(opts.level));
  }
  return list.map(c => ({
    ...c,
    isPast: me.role === 'student' ? !offers(me, c) : false
  }));
}

function practiceCourses(me: any, q: any) {
  let all = DB.courses.filter(c => c.isActive);
  if (me.role === 'student') {
    if (q.scope === 'archive') {
      all = all.filter(c => canAccessPastCourse(me, c) && !offers(me, c));
    } else if (q.scope === 'all') {
      all = all.filter(c => canAccessPastCourse(me, c));
    } else {
      all = all.filter(c => offers(me, c));
    }
  } else if (me.schoolId) {
    all = all.filter(c => c.schoolId === me.schoolId);
  } else {
    all = q.school ? all.filter(c => c.schoolId === q.school) : [];
  }

  if (q.semester && ['first', 'second'].includes(q.semester)) {
    all = all.filter(c => c.semester === q.semester);
  }
  if (q.level) {
    all = all.filter(c => !c.level || String(c.level) === String(q.level));
  }
  return all.map(c => ({
    ...c,
    isPast: me.role === 'student' ? !offers(me, c) : false
  }));
}

function canTakeExam(me: any, c: any): boolean {
  if (me.role === 'student') return canAccessPastCourse(me, c);
  if (!me.schoolId) return true;
  return c.schoolId === me.schoolId;
}

function canManageCourse(me: any, c: any): boolean {
  if (!me.schoolId && ['masterAdmin', 'admin'].includes(me.role)) return true;
  if (me.role === 'lecturer') return (me.courseIds || []).includes(c._id);
  if (me.role === 'dean') return me.schoolId === c.schoolId && courseInFaculty(c, me.facultyId);
  return ['school', 'staff', 'admin'].includes(me.role) && me.schoolId === c.schoolId;
}

function courseCfg(c: any) {
  return {
    gap: { count: 10, minutes: 15, ...((c.exam || {}).gap || {}) },
    theory: { count: 5, minutes: 60, ...((c.exam || {}).theory || {}) }
  };
}

const quizAudOf = (z: any) => z.audience || (z.courseId ? 'course' : 'school');

function quizVisible(z: any, me: any): boolean {
  if (platNo(me)) {
    if (z.createdBy === me.id) return true;
    const p = viewAsUser(me);
    return !!p && quizVisible(z, p);
  }
  if (!me.schoolId && me.role === 'staff') return true;
  if (z.schoolId && z.schoolId !== me.schoolId) return false;
  const a = quizAudOf(z);
  if (me.role === 'lecturer') {
    return a === 'course'
      ? ((me.courseIds || []).includes(z.courseId) || z.createdBy === me.id)
      : (a === 'faculty' ? z.facultyId === me.facultyId : true);
  }
  if (me.role === 'dean') {
    return a === 'school' || z.facultyId === me.facultyId || z.createdBy === me.id ||
      (a === 'course' && (() => { const c = DB.courses.find(x => x._id === z.courseId); return !!c && courseInFaculty(c, me.facultyId); })());
  }
  if (me.role === 'student') {
    if (a === 'school') return true;
    if (a === 'faculty') return z.facultyId === me.facultyId;
    const c = z.courseId && DB.courses.find(x => x._id === z.courseId);
    return !c || canAccessPastCourse(me, c);
  }
  return true;
}

function quizScope(b: any, me: any, fail: (m: string) => never) {
  const c = b.courseId ? DB.courses.find(x => x._id === b.courseId) : null;
  if (me.role === 'lecturer') {
    if (!c || !(me.courseIds || []).includes(c._id)) fail('Choose one of your approved courses for this quiz.');
    return { courseId: c._id, schoolId: c.schoolId, audience: 'course' };
  }
  if (me.role === 'dean') {
    if (c && !(c.schoolId === me.schoolId && courseInFaculty(c, me.facultyId))) fail('That course is not in your faculty.');
    return { courseId: c ? c._id : '', schoolId: me.schoolId, facultyId: me.facultyId, audience: 'faculty' };
  }
  if (['school', 'staff'].includes(me.role) && me.schoolId) {
    if (c && c.schoolId !== me.schoolId) fail('That course is not in your school.');
    return { courseId: c ? c._id : '', schoolId: me.schoolId, audience: 'school' };
  }
  return { courseId: c ? c._id : '', schoolId: (c && c.schoolId) || me.schoolId || '', audience: c ? 'course' : 'school' };
}

function quizAud(z: any) {
  const a = quizAudOf(z);
  const stud = (f: (u: any) => boolean) => DB.users.filter(u => u.role === 'student' && u.isActive && f(u)).map(u => u.id);
  if (a === 'course') {
    const c = DB.courses.find(x => x._id === z.courseId);
    return c ? { to: audienceIds(c) } : { roles: ['student'] };
  }
  if (a === 'faculty') return { to: stud(u => u.schoolId === z.schoolId && u.facultyId === z.facultyId) };
  return z.schoolId ? { to: stud(u => u.schoolId === z.schoolId) } : { roles: ['student'] };
}

function pushNotif(to: string[], title: string, body: string, from: string) {
  if (to.length) {
    DB.notifs.push({
      _id: uid(),
      title,
      body,
      to,
      roles: [],
      from,
      createdAt: iso(),
      readBy: [],
      important: true
    });
  }
}

function nextSessionName(cur: string): string {
  const m = String(cur || '').match(/^(\d{4})\s*\/\s*(\d{4})$/);
  if (m) {
    const y1 = Number(m[1]) + 1;
    const y2 = Number(m[2]) + 1;
    return `${y1}/${y2}`;
  }
  const y = new Date().getFullYear();
  return `${y}/${y + 1}`;
}

function getStudentRecordsForUser(userId: string, filters: { session?: string; semester?: string } = {}) {
  const practice = DB.results
    .filter(r => r.user === userId)
    .map(({ answers, ...r }) => {
      const cObj = nm(DB.courses, r.course);
      const cFull = DB.courses.find(x => x._id === r.course);
      const tObj = nm(DB.topics, r.topic);
      return {
        ...r,
        kind: 'practice',
        course: cObj,
        topic: tObj,
        session: r.session || '',
        semester: r.semester || (cFull?.semester || ''),
        level: r.level || (cFull?.level || '')
      };
    });

  const quizRecords = DB.qa
    .filter(a => a.user === userId && a.submittedAt)
    .map(a => {
      const z = DB.quizzes.find(x => x._id === a.quiz);
      if (!z || !z.published) return null;
      const cFull = z.courseId ? DB.courses.find(x => x._id === z.courseId) : null;
      const pct = a.total ? Math.round((a.score / a.total) * 10000) / 100 : 0;
      return {
        _id: a._id,
        quizId: z._id,
        kind: 'quiz',
        course: cFull ? { _id: cFull._id, name: cFull.name } : { _id: '', name: z.title },
        topic: { _id: '', name: `${z.title} (Class Test)` },
        mode: 'test',
        marksScored: a.score,
        totalMarks: a.total,
        percentage: pct,
        session: a.session || z.session || '',
        semester: a.semester || (cFull?.semester || z.semester || ''),
        level: a.level || (cFull?.level || ''),
        createdAt: a.submittedAt || a.startedAt
      };
    })
    .filter(Boolean) as any[];

  const all = [...practice, ...quizRecords].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const availableSessions = [...new Set(all.map(r => r.session).filter(Boolean))].sort().reverse();
  const availableSemesters = [...new Set(all.map(r => r.semester).filter(Boolean))];

  const filtered = all.filter(r => {
    if (filters.session && r.session !== filters.session) return false;
    if (filters.semester && r.semester !== filters.semester) return false;
    return true;
  });

  return { all, filtered, availableSessions, availableSemesters };
}

function perfForUser(userId: string, filters: { session?: string; semester?: string } = {}) {
  const { filtered, availableSessions, availableSemesters } = getStudentRecordsForUser(userId, filters);
  const chrono = [...filtered].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const by: Record<string, { a: number; t: number }> = {};
  const bc: Record<string, { n: number; t: number }> = {};
  chrono.forEach(r => {
    const k = (r.topic && r.topic.name) || 'General';
    by[k] = by[k] || { a: 0, t: 0 };
    by[k].a++;
    by[k].t += r.percentage;
    const c = (r.course && r.course.name) || 'Deleted course';
    bc[c] = bc[c] || { n: 0, t: 0 };
    bc[c].n++;
    bc[c].t += r.percentage;
  });
  const topics = Object.entries(by).map(([topic, v]) => ({
    topic,
    attempts: v.a,
    averagePercentage: Math.round((v.t / v.a) * 100) / 100
  }));
  return {
    totalExamsTaken: chrono.length,
    overallAverage: chrono.length ? Math.round((chrono.reduce((a, r) => a + r.percentage, 0) / chrono.length) * 100) / 100 : 0,
    best: chrono.length ? Math.max(...chrono.map(r => r.percentage)) : 0,
    topics,
    weakTopics: topics.filter(t => t.averagePercentage < 50).sort((a, b) => a.averagePercentage - b.averagePercentage),
    trend: chrono.map(r => ({ percentage: r.percentage, label: new Date(r.createdAt).toLocaleDateString() })),
    byCourse: Object.entries(bc).map(([name, v]) => ({ name, count: v.n, avg: Math.round((v.t / v.n) * 100) / 100 })),
    availableSessions,
    availableSemesters
  };
}

function recalcAttempt(a: any, z: any) {
  a.score = Math.round(a.answers.reduce((s: number, x: any) => s + (+x.marksAwarded || 0), 0) * 100) / 100;
  a.total = z.questions.reduce((s: number, q: any) => s + q.marks, 0);
}

function quizRows(z: any) {
  return DB.qa
    .filter(a => a.quiz === z._id && a.submittedAt)
    .map(a => {
      const u = DB.users.find(x => x.id === a.user) || { name: 'Deleted user', matric: '' };
      return {
        user: a.user,
        name: u.name,
        matric: u.matric || '',
        timeSpentSec: a.timeSpentSec,
        answered: a.answered,
        unanswered: a.unanswered,
        score: a.score,
        total: a.total,
        percentage: a.total ? Math.round((a.score / a.total) * 10000) / 100 : 0
      };
    })
    .sort((a, b) => b.score - a.score || a.timeSpentSec - b.timeSpentSec);
}

async function finalizeQuiz(a: any, z: any, answers: any[]) {
  const map: Record<string, unknown> = {};
  (answers || []).forEach(x => { map[x.questionId] = x.userAnswer; });
  let ans = 0;
  const det: any[] = [];
  const manual = z.markingMethod === 'lecturer';
  for (const q of z.questions) {
    const ua = map[q._id];
    const has = hasAns(q, ua);
    let r: any = { isCorrect: false, marksAwarded: 0, marksPossible: q.marks, feedback: 'Not answered' };
    if (has) {
      ans++;
      if (manual && (q.type === 'theory' || q.type === 'gap' || q.type === 'subjective' || q.isDrawing)) {
        r = {
          isCorrect: false,
          marksAwarded: 0,
          marksPossible: q.marks,
          feedback: 'Submitted. Awaiting lecturer review and grading.',
          needsReview: true
        };
      } else {
        r = await gradeAny(q, ua);
        if (z.createdBy) r.aiDisclosed = false;
      }
    }
    det.push({ questionId: q._id, userAnswer: has ? ua : '', ...r });
  }
  const lim = Math.min(z.durationMin * 60, (+new Date(z.endAt) - +new Date(a.startedAt)) / 1000);
  a.answers = det;
  a.submittedAt = iso();
  a.timeSpentSec = Math.max(1, Math.min(Math.round((Date.now() - +new Date(a.startedAt)) / 1000), Math.round(lim)));
  a.answered = ans;
  a.unanswered = z.questions.length - ans;
  recalcAttempt(a, z);
  persistDB();
}

function schoolDeletePhrase(x: any) {
  return `I want to permanently delete ${x.name}`;
}

function courseCreate(b: any, me: any, fail: (m: string) => never) {
  const sid = ['school', 'dean'].includes(me.role) ? me.schoolId : (b.schoolId || me.schoolId || '');
  const code = String(b.code || '').trim();
  const title = String(b.title || '').trim();
  const nameIn = String(b.name || '').trim();
  if (!(code && title) && !nameIn) fail('Course name is required.');
  const sc = sid && schoolOf(sid);
  if (sid && !sc) fail('School not found.');
  let dids: string[] = [...new Set<string>((Array.isArray(b.departmentIds) ? b.departmentIds : (b.departmentId ? [b.departmentId] : [])).filter(Boolean).map(String))];
  dids.forEach((d: string) => {
    if (!(sc && deptOf(sc, d))) fail('Department not found.');
  });
  if (me.role === 'dean') {
    const F = sc.faculties.find((f: any) => f._id === me.facultyId);
    const fd: string[] = F ? F.departments.map((d: any) => String(d._id)) : [];
    if (dids.some((d: string) => !fd.includes(d))) fail('You can only add courses for departments in your faculty.');
    if (!dids.length) dids = fd;
  }
  const sem = ['first', 'second'].includes(b.semester) ? b.semester : ((sc && sc.semester) || 'first');
  const units = b.units === undefined || b.units === '' || b.units === null ? 3 : Math.floor(+b.units);
  if (!(units >= 0 && units <= 12)) fail('Course units must be between 0 and 12.');
  if (code && DB.courses.some(c => c.schoolId === (sid || '') && (c.code || '').toLowerCase() === code.toLowerCase())) {
    fail(`The course code ${code} already exists.`);
  }
  return {
    _id: uid(),
    code,
    title,
    name: code && title ? `${code} - ${title}` : nameIn,
    description: b.description || '',
    schoolId: sid || '',
    departmentId: dids[0] || '',
    departmentIds: dids,
    level: b.level ? String(b.level) : '',
    semester: sem,
    units,
    isActive: true
  };
}

function courseEdit(c: any, b: any, me: any, fail: (m: string) => never) {
  if (!(canManageCourse(me, c) || (me.role === 'dean' && c.schoolId === me.schoolId && courseInFaculty(c, me.facultyId)))) {
    fail('You cannot edit this course.');
  }
  const sc = schoolOf(c.schoolId);
  if (b.code !== undefined) {
    const code = String(b.code).trim();
    if (!code) fail('The course code cannot be empty.');
    if (DB.courses.some(x => x !== c && x.schoolId === c.schoolId && (x.code || '').toLowerCase() === code.toLowerCase())) {
      fail(`The course code ${code} already exists.`);
    }
    c.code = code;
  }
  if (b.title !== undefined) {
    const t = String(b.title).trim();
    if (!t) fail('The course title cannot be empty.');
    c.title = t;
  }
  if (b.description !== undefined) c.description = String(b.description).slice(0, 600);
  if (b.semester !== undefined) {
    if (!['first', 'second'].includes(b.semester)) fail('Choose first or second semester.');
    c.semester = b.semester;
  }
  if (b.units !== undefined && b.units !== '' && b.units !== null) {
    const u = Math.floor(+b.units);
    if (!(u >= 0 && u <= 12)) fail('Course units must be between 0 and 12.');
    c.units = u;
  }
  if (b.level !== undefined) c.level = b.level ? String(b.level) : '';
  if (b.departmentIds !== undefined) {
    let d = [...new Set((b.departmentIds || []).filter(Boolean))] as string[];
    d.forEach(x => { if (!(sc && deptOf(sc, x))) fail('Department not found.'); });
    if (me.role === 'dean') {
      const F = sc.faculties.find((f: any) => f._id === me.facultyId);
      const fd = F ? F.departments.map((x: any) => x._id) : [];
      if (d.some(x => !fd.includes(x))) fail('You can only use departments in your faculty.');
      if (!d.length) d = fd;
    }
    c.departmentIds = d;
    c.departmentId = d[0] || '';
  }
  c.name = c.code && c.title ? `${c.code} - ${c.title}` : c.name;
  persistDB();
  return c;
}

let activeMailDispatcher: MailDispatchFn | null = null;

const CAL_LABELS: Record<string, string> = {
  holiday: 'Public / School Holiday',
  test: 'Scheduled Test / CA',
  examination: 'Examination Period',
  break: 'Academic Break / Mid-Semester',
  lecture: 'Lecture / Academic Activity',
  other: 'Academic Event'
};

export function runBackgroundTicks() {
  let changed = false;
  const now = Date.now();
  const today = todayStr();

  // 1. Quiz reminders
  DB.quizzes.forEach(z => (z.reminders || []).forEach((r: any) => {
    if (r.sent || +new Date(r.at) > now) return;
    r.sent = true;
    changed = true;
    if (now <= +new Date(z.startAt) + z.joinWindowMin * 60000) {
      DB.notifs.push({
        _id: uid(),
        title: r.title,
        body: r.body,
        ...quizAud(z),
        important: true,
        from: 'Quiz reminder',
        createdAt: r.at,
        readBy: []
      });
    }
  }));

  // 2. Live class reminders
  DB.live.forEach(l => (l.reminders || []).forEach((r: any) => {
    if (r.sent || +new Date(r.at) > now) return;
    r.sent = true;
    changed = true;
    const c = DB.courses.find(x => x._id === l.courseId);
    if (c && l.status === 'scheduled') {
      pushNotif(audienceIds(c), r.title, r.body, 'Live class reminder');
    }
  }));

  // 3. Institutional calendar reminders
  (DB.calendar || []).forEach(ev => {
    if (!ev.startDate || !ev.schoolId) return;
    ev.remindersSent = ev.remindersSent || {};
    const endDate = ev.endDate && ev.endDate >= ev.startDate ? ev.endDate : ev.startDate;
    const startMs = Date.parse(`${ev.startDate}T00:00:00Z`);
    const todayMs = Date.parse(`${today}T00:00:00Z`);
    const diffDays = Math.round((startMs - todayMs) / 86400000);
    const ongoing = ev.startDate <= today && endDate >= today;

    let key: 'pre7' | 'pre1' | 'ondate' | null = null;
    let prefix = '';
    if (ongoing || diffDays === 0) {
      if (!ev.remindersSent.ondate) {
        key = 'ondate';
        prefix = 'Today on Academic Calendar';
      }
    } else if (diffDays === 1) {
      if (!ev.remindersSent.pre1) {
        key = 'pre1';
        prefix = 'Tomorrow on Academic Calendar';
      }
    } else if (diffDays === 7) {
      if (!ev.remindersSent.pre7) {
        key = 'pre7';
        prefix = 'Upcoming in 7 Days';
      }
    }

    if (!key) return;
    ev.remindersSent[key] = true;
    changed = true;

    const students = DB.users.filter(u =>
      u.role === 'student' &&
      u.isActive &&
      u.schoolId === ev.schoolId &&
      (!ev.level || String(u.level) === String(ev.level))
    );
    if (!students.length) return;

    const sc = schoolOf(ev.schoolId);
    const catLabel = CAL_LABELS[ev.category] || 'Academic Event';
    const dateRange = endDate !== ev.startDate ? `${ev.startDate} to ${endDate}` : ev.startDate;
    const title = `${prefix}: ${ev.title}`;
    const body = `[${catLabel}] ${dateRange}${ev.description ? ' — Purpose: ' + ev.description : ''}${ev.level ? ' (Level ' + ev.level + ')' : ''}`;
    pushNotif(students.map(s => s.id), title, body, `${sc?.name || 'Institution'} Calendar`);

    if (activeMailDispatcher) {
      const emails = [...new Set(students.map(s => String(s.email || '').trim().toLowerCase()).filter(e => /^\S+@\S+\.\S+$/.test(e)))];
      if (emails.length) {
        activeMailDispatcher(
          emails,
          `${sc?.name || 'eHub'} Reminder: ${ev.title} (${dateRange})`,
          `Hello Student,\n\n${title}\nCategory: ${catLabel}\nDate: ${dateRange}\nPurpose: ${ev.description || ev.title}\n\n— ${sc?.name || 'eHub Academic Calendar'}`
        ).catch(() => {});
      }
    }
  });

  if (changed) persistDB();
}

export function resolveAuthUser(req: Request): any | null {
  const auth = req.headers.authorization;
  let tok: string | undefined;
  if (auth && auth.startsWith('Bearer ')) tok = auth.slice(7).trim();
  else {
    const cookieHeader = req.headers.cookie || '';
    const match = cookieHeader.match(/(?:^|;\s*)ehub_sess=([^;]+)/);
    if (match) tok = decodeURIComponent(match[1]);
  }
  const id = verifyToken(tok);
  if (!id) return null;
  const u = DB.users.find(x => x.id === id && x.isActive);
  return u || null;
}

export function createEhubApiRouter(dispatchMail: MailDispatchFn) {
  activeMailDispatcher = dispatchMail;
  const router = express.Router();

  function setSessionCookie(req: Request, res: Response, token: string) {
    const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
    const attrs = [
      `ehub_sess=${encodeURIComponent(token)}`,
      'Path=/',
      'HttpOnly',
      `Max-Age=${30 * 86400}`
    ];
    if (isHttps) {
      attrs.push('Secure', 'SameSite=None', 'Partitioned');
    } else {
      attrs.push('SameSite=Lax');
    }
    res.setHeader('Set-Cookie', attrs.join('; '));
  }

  function clearSessionCookie(req: Request, res: Response) {
    const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
    const attrs = ['ehub_sess=', 'Path=/', 'HttpOnly', 'Max-Age=0'];
    if (isHttps) attrs.push('Secure', 'SameSite=None', 'Partitioned');
    else attrs.push('SameSite=Lax');
    res.setHeader('Set-Cookie', attrs.join('; '));
  }

  function readTokenFromReq(req: Request): string | undefined {
    const auth = req.headers.authorization;
    if (auth && auth.startsWith('Bearer ')) return auth.slice(7).trim();
    const cookieHeader = req.headers.cookie || '';
    const match = cookieHeader.match(/(?:^|;\s*)ehub_sess=([^;]+)/);
    if (match) return decodeURIComponent(match[1]);
    return undefined;
  }

  function isSafeHttpUrl(raw: unknown): boolean {
    if (!raw) return true;
    try {
      const u = new URL(String(raw).trim());
      return u.protocol === 'http:' || u.protocol === 'https:';
    } catch {
      return false;
    }
  }

  class HttpFail extends Error {
    status: number;
    schools?: any[];
    constructor(msg: string, status = 400, extra?: any) {
      super(msg);
      this.status = status;
      if (extra?.schools) this.schools = extra.schools;
    }
  }

  const fail = (m: string, status = 400, extra?: any): never => {
    throw new HttpFail(m, status, extra);
  };

  function getAuthUser(req: Request, required = true): any {
    const tok = readTokenFromReq(req);
    const id = verifyToken(tok);
    const me = id ? DB.users.find(u => u.id === id) : null;
    if (me && !me.isActive) fail('This account has been banned or deactivated. Contact your school or an admin.', 403);
    if (required && !me) fail('Not authorized. Please sign in.', 401);
    return me || null;
  }

  function requireRole(me: any, ...roles: string[]) {
    if (!me || !roles.includes(me.role)) fail('Your role is not allowed to perform this action.', 403);
  }

  // CSRF defense on cookie-authenticated mutations
  router.use((req: Request, _res: Response, next: NextFunction) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      const hasBearer = !!(req.headers.authorization && req.headers.authorization.startsWith('Bearer '));
      const hasCookie = !!(req.headers.cookie && req.headers.cookie.includes('ehub_sess='));
      if (hasCookie && !hasBearer) {
        const xrw = req.headers['x-requested-with'];
        const origin = req.headers.origin;
        const host = req.headers['x-forwarded-host'] || req.headers.host;
        let originOk = false;
        if (origin && host) {
          try { originOk = new URL(String(origin)).host === String(host); } catch { originOk = false; }
        }
        if (!xrw && !originOk) {
          return next(new HttpFail('Invalid request origin.', 403));
        }
      }
    }
    ensureCloudSqlHydrated().then(() => next()).catch(() => next());
  });

  const STAFF = ['staff', 'admin', 'masterAdmin'];
  const ADM = ['admin', 'masterAdmin'];
  const CONTENT = ['staff', 'admin', 'masterAdmin', 'school', 'lecturer', 'dean'];
  const SCH = ['admin', 'masterAdmin', 'school'];
  const TEACH = ['lecturer', 'school', 'staff', 'admin', 'masterAdmin'];

  // ---------------- System migration from legacy localStorage ----------------
  router.post('/system/sync-local', (req: Request, res: Response) => {
    const legacy = req.body?.db;
    if (!legacy || typeof legacy !== 'object') return res.json({ success: true, imported: false });
    const isFreshServer = DB.schools.length === 0 && DB.courses.length === 0 && DB.users.length <= 1;
    const me = getAuthUser(req, false);
    const isMaster = me && me.role === 'masterAdmin';
    if (!isFreshServer && !isMaster) {
      return res.json({ success: true, imported: false });
    }
    if (isFreshServer) {
      const merged = ensureDbShape(legacy);
      DB = merged;
      persistDB();
      return res.json({ success: true, imported: true });
    }
    return res.json({ success: true, imported: false });
  });

  // ---------------- AUTH ROUTES ----------------
  router.get('/auth/me', (req: Request, res: Response) => {
    const me = getAuthUser(req, false);
    if (!me) return res.json({ authenticated: false, user: null });
    const tok = signToken(me.id);
    setSessionCookie(req, res, tok);
    res.json({ authenticated: true, user: safeUser(me), token: tok });
  });

  router.post('/auth/logout', (req: Request, res: Response) => {
    clearSessionCookie(req, res);
    res.json({ success: true });
  });

  router.post('/auth/firebase', requireAuth, async (req: AuthRequest, res: Response) => {
    const decoded = req.user;
    if (!decoded?.uid) {
      return res.status(401).json({ success: false, error: 'Unauthorized: Invalid Firebase identity.' });
    }
    const email = String(decoded.email || '').trim().toLowerCase();
    const displayName = String(decoded.name || (email ? email.split('@')[0] : 'eHub User')).trim();

    try {
      if (hasCloudSqlEnv()) {
        await getOrCreateUser(decoded.uid, email, { name: displayName });
      }
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Database synchronization failed.' });
    }

    let u = DB.users.find(
      (x) => (decoded.uid && x.firebaseUid === decoded.uid) || (email && x.email && x.email.toLowerCase() === email)
    );
    if (!u) {
      u = {
        id: uid(),
        firebaseUid: decoded.uid,
        name: displayName,
        email,
        phone: '',
        role: 'student',
        schoolId: '',
        matric: '',
        facultyId: '',
        departmentId: '',
        level: '',
        isActive: true,
        createdAt: iso(),
      };
      DB.users.push(u);
      persistDB();
    } else if (!u.firebaseUid) {
      u.firebaseUid = decoded.uid;
      persistDB();
    }

    if (!u.isActive) {
      return res.status(403).json({ success: false, error: 'This account has been banned or deactivated. Contact your school or an admin.' });
    }

    const token = signToken(u.id);
    setSessionCookie(req, res, token);
    res.json({ success: true, user: safeUser(u), token });
  });

  router.post('/auth/login', (req: Request, res: Response) => {
    const body = req.body || {};
    const idf = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    if (!idf || !password) fail('Matric number/email and password are required.');

    let cands = idf.includes('@')
      ? DB.users.filter(x => x.email && x.email.toLowerCase() === idf)
      : DB.users.filter(x => x.matric && x.matric.toLowerCase() === idf);

    if (body.schoolId) cands = cands.filter(x => x.schoolId === body.schoolId);
    if (cands.length > 1) {
      fail('More than one school has this matric number. Choose your school.', 409, {
        schools: cands.map(x => ({ _id: x.schoolId, name: (schoolOf(x.schoolId) || {}).name || 'School' }))
      });
    }

    const u = cands[0];
    if (!u) fail('Wrong matric number, email or password.', 401);
    const check = verifyPassword(u.ph, u.salt || u.email, password);
    if (!check.ok) fail('Wrong matric number, email or password.', 401);
    if (!u.isActive) fail('This account has been banned or deactivated. Contact your school or an admin.', 403);

    if (check.needsUpgrade) {
      u.ph = hashPasswordScrypt(password);
      persistDB();
    }
    const token = signToken(u.id);
    setSessionCookie(req, res, token);
    res.json({ success: true, user: safeUser(u), token });
  });

  router.post('/auth/register', (req: Request, res: Response) => {
    const b = req.body || {};
    const sc = schoolOf(b.schoolId);
    if (!sc) fail('Choose your school.');
    const dp = deptOf(sc, b.departmentId);
    if (!dp || dp.f._id !== b.facultyId) return fail('Choose your faculty and department.');
    if (!levelsFor(sc, dp.d).includes(String(b.level))) fail('Choose a valid level.');
    const matric = String(b.matric || '').trim();
    const name = String(b.name || '').trim();
    if (!matric || !name) fail('Your name and matric number are required.');
    if (DB.users.some(u => u.schoolId === sc._id && u.matric && u.matric.toLowerCase() === matric.toLowerCase())) {
      fail(`This matric number is already registered at ${sc.name}.`);
    }
    if (!pwOk(b.password)) fail(PW_MSG);
    const em = String(b.email || '').trim().toLowerCase();
    if (em && DB.users.some(u => u.email && u.email.toLowerCase() === em)) fail('This email is already used.');

    const u: any = {
      id: uid(),
      name,
      email: em,
      matric,
      phone: String(b.phone || '').trim(),
      role: 'student',
      isActive: true,
      createdAt: iso(),
      schoolId: sc._id,
      facultyId: b.facultyId,
      departmentId: b.departmentId,
      level: String(b.level),
      graduated: false,
      academicHistory: [],
      ph: hashPasswordScrypt(b.password)
    };
    DB.users.push(u);
    persistDB();
    const token = signToken(u.id);
    setSessionCookie(req, res, token);
    res.json({ success: true, user: safeUser(u), token });
  });

  const handleForgot = async (req: Request, res: Response) => {
    const idf = String(req.body?.identifier || req.body?.email || '').trim().toLowerCase();
    if (!idf) fail('Enter your matric number or email.');
    const cands = idf.includes('@')
      ? DB.users.filter(x => x.email && x.email.toLowerCase() === idf)
      : DB.users.filter(x => x.matric && x.matric.toLowerCase() === idf);
    if (cands.length > 1) fail('More than one school uses this matric number. Please use your email address instead.');
    const u = cands[0];
    let hint = '';
    let sentStatus = 'queued';
    if (u && u.isActive && u.email) {
      const code = String(Math.floor(100000 + Math.random() * 900000));
      DB.resets = (DB.resets || []).filter(r => r.user !== u.id);
      DB.resets.push({ user: u.id, h: hashPasswordScrypt(code), exp: Date.now() + 15 * 60000, tries: 0 });
      persistDB();
      try {
        const mailRes = await dispatchMail(
          [u.email],
          'Your eHub password reset code',
          `Your eHub password reset code is ${code}. It is valid for 15 minutes. If you did not request this, please ignore this email.`
        );
        sentStatus = mailRes.status;
      } catch {
        fail('We could not dispatch the reset email right now. Please try again shortly.', 503);
      }
      hint = u.email.replace(/^(.).*(@.*)$/, '$1***$2');
    }
    res.json({
      success: true,
      hint,
      status: sentStatus,
      message: hint
        ? `A 6-digit verification code was sent to ${hint}.`
        : 'If an active account matches that identifier, a 6-digit verification code has been emailed.'
    });
  };
  router.post('/auth/forgot', handleForgot);
  router.post('/auth/forgot-password', handleForgot);

  router.post('/auth/reset', (req: Request, res: Response) => {
    const b = req.body || {};
    const idf = String(b.identifier || '').trim().toLowerCase();
    const cands = idf.includes('@')
      ? DB.users.filter(x => x.email && x.email.toLowerCase() === idf)
      : DB.users.filter(x => x.matric && x.matric.toLowerCase() === idf);
    const u = cands.length === 1 ? cands[0] : null;
    const bad = 'That code is not valid or has expired. Request a new one.';
    const r = u && (DB.resets || []).find(x => x.user === u.id);
    if (!r) fail(bad);
    if (Date.now() > r.exp || r.tries >= 5) {
      DB.resets = DB.resets.filter(x => x !== r);
      persistDB();
      fail(bad);
    }
    const okCode = verifyPassword(r.h, u.id, String(b.code || '').trim()).ok;
    if (!okCode) {
      r.tries++;
      persistDB();
      fail(r.tries >= 5 ? 'Too many wrong codes. Request a new code.' : 'That code is not correct.');
    }
    if (!pwOk(b.password)) fail(PW_MSG);
    u.ph = hashPasswordScrypt(b.password);
    DB.resets = DB.resets.filter(x => x !== r);
    persistDB();
    res.json({ success: true });
  });

  // ---------------- PUBLIC LANDING ----------------
  router.get('/public/landing', (_req: Request, res: Response) => {
    res.json({
      success: true,
      stats: {
        schools: DB.schools.length,
        students: DB.users.filter(u => u.role === 'student').length,
        lecturers: DB.users.filter(u => u.role === 'lecturer').length,
        courses: DB.courses.length,
        exams: DB.results.length + DB.qa.filter(a => a.submittedAt).length,
        quizzes: DB.quizzes.length
      },
      contact: (DB.settings || {}).contact || {},
      slides: (DB.settings || {}).slides || [],
      slideSeconds: (DB.settings || {}).slideSeconds || 10
    });
  });

  router.get('/schools/public', (_req: Request, res: Response) => {
    res.json({
      success: true,
      schools: DB.schools.map(x => ({
        _id: x._id,
        name: x.name,
        type: x.type,
        logo: x.logo,
        faculties: x.faculties,
        semester: x.semester || 'first',
        session: x.session || '2025/2026',
        sessionsHistory: x.sessionsHistory || []
      }))
    });
  });

  // ---------------- COURSES & TOPICS & QUESTIONS ----------------
  router.get('/courses', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    const q: any = req.query || {};
    const courses = q.practice
      ? practiceCourses(me, q)
      : myCourses(me, { scope: String(q.scope || ''), semester: String(q.semester || ''), level: String(q.level || '') });
    res.json({ success: true, courses: courses.sort((a, b) => a.name.localeCompare(b.name)) });
  });

  router.post('/courses', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, 'staff', 'dean', ...SCH);
    const c = courseCreate(req.body || {}, me, fail);
    DB.courses.push(c);
    persistDB();
    res.json({ success: true, course: c });
  });

  router.put('/courses/:id/exam-config', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    const c = DB.courses.find(x => x._id === req.params.id);
    if (!c) fail('Course not found.', 404);
    if (!canManageCourse(me, c)) fail('You do not manage this course.', 403);
    const cl = (v: any, d: { count: number; minutes: number }) => ({
      count: Math.max(1, Math.min(100, Math.floor(+(v && v.count) || d.count))),
      minutes: Math.max(1, Math.min(600, Math.floor(+(v && v.minutes) || d.minutes)))
    });
    const df = courseCfg({});
    c.exam = { gap: cl(req.body?.gap, df.gap), theory: cl(req.body?.theory, df.theory) };
    persistDB();
    res.json({ success: true, course: c });
  });

  router.put('/courses/:id', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    const c = DB.courses.find(x => x._id === req.params.id);
    if (!c) fail('Course not found.', 404);
    res.json({ success: true, course: courseEdit(c, req.body || {}, me, fail) });
  });

  router.delete('/courses/:id', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, ...SCH, 'staff');
    const c = DB.courses.find(x => x._id === req.params.id);
    if (c && me.schoolId && c.schoolId !== me.schoolId) fail('Not your school.', 403);
    const id = req.params.id;
    DB.courses = DB.courses.filter(x => x._id !== id);
    DB.topics = DB.topics.filter(t => t.course !== id);
    DB.questions = DB.questions.filter(q => q.course !== id);
    DB.library = DB.library.filter(l => l.course !== id);
    DB.users.forEach(u => { if (u.courseIds) u.courseIds = u.courseIds.filter((x: string) => x !== id); });
    persistDB();
    res.json({ success: true });
  });

  router.get('/topics', (req: Request, res: Response) => {
    getAuthUser(req);
    const courseFilter = String(req.query.course || '');
    const topics = DB.topics
      .filter(t => !courseFilter || t.course === courseFilter)
      .map(t => ({ ...t, course: nm(DB.courses, t.course) }));
    res.json({ success: true, topics });
  });

  router.post('/topics', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, ...CONTENT);
    const { name, course } = req.body || {};
    if (!name || !course) fail('Topic name and course are required.');
    const c = DB.courses.find(x => x._id === course);
    if (!c) fail('Course not found.', 404);
    if (!canManageCourse(me, c)) fail('You do not manage this course.', 403);
    const t = { _id: uid(), name: String(name).trim(), course };
    DB.topics.push(t);
    persistDB();
    res.json({ success: true, topic: t });
  });

  router.get('/questions', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, ...CONTENT);
    const mgr = (cid: string) => {
      const c = DB.courses.find(y => y._id === cid);
      return !!c && canManageCourse(me, c);
    };
    const questions = DB.questions
      .filter(x => mgr(x.course))
      .map(x => ({
        ...x,
        courseName: (nm(DB.courses, x.course) || {}).name || '',
        topicName: (nm(DB.topics, x.topic) || {}).name || ''
      }));
    res.json({ success: true, questions });
  });

  router.post('/questions/bulk', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    if (me.role === 'lecturer') {
      fail('Practice exam questions are set exclusively by the School Administrator. As a lecturer, please use Class Tests to set tests for your students.', 403);
    }
    requireRole(me, ...CONTENT);
    const mgr = (cid: string) => {
      const c = DB.courses.find(y => y._id === cid);
      return !!c && canManageCourse(me, c);
    };
    let ok = 0;
    const errors: any[] = [];
    (req.body?.questions || []).forEach((x: any, i: number) => {
      if (!mgr(x.course)) { errors.push({ index: i, message: 'You do not manage that course' }); return; }
      if (!x.questionText || !x.course || !x.topic || (x.type === 'mcq' && (!Array.isArray(x.options) || x.options.length !== 4 || !x.options.includes(x.correctAnswer)))) {
        errors.push({ index: i, message: 'Invalid question' });
        return;
      }
      DB.questions.push({ ...x, _id: uid(), marks: Number(x.marks) || 1, explanation: x.explanation || '', isActive: true, image: x.image || null });
      ok++;
    });
    persistDB();
    res.json({ success: true, createdCount: ok, failedCount: errors.length, errors });
  });

  router.post('/questions', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    if (me.role === 'lecturer') {
      fail('Practice exam questions are set exclusively by the School Administrator. As a lecturer, please use Class Tests to set tests for your students.', 403);
    }
    requireRole(me, ...CONTENT);
    const b = req.body || {};
    const t = String(b.type || 'mcq');
    const c = DB.courses.find(y => y._id === b.course);
    if (!c) fail('Course not found.', 404);
    if (!canManageCourse(me, c)) fail('You do not manage that course.', 403);

    const o: any = {
      _id: uid(),
      type: t,
      course: b.course,
      topic: b.topic,
      questionText: String(b.questionText || '').trim(),
      explanation: String(b.explanation || ''),
      marks: +b.marks || 1,
      isActive: true,
      image: b.image || null
    };
    if (!o.questionText) fail('Question text is required.');
    if (t === 'mcq') {
      const opts = typeof b.options === 'string' ? JSON.parse(b.options) : b.options;
      o.options = Array.isArray(opts) ? opts.map((x: unknown) => String(x).trim()) : [];
      o.correctAnswer = String(b.correctAnswer || '').trim();
      if (o.options.length !== 4 || o.options.some((x: string) => !x)) fail('Multiple choice questions need exactly 4 options.');
      if (!o.options.includes(o.correctAnswer)) fail('Correct answer must match one of the options.');
    } else {
      o.expectedAnswer = String(b.expectedAnswer || '').trim();
      if (!o.expectedAnswer) fail('Add the expected answer (marking guide) for this question.');
    }
    DB.questions.push(o);
    persistDB();
    res.json({ success: true, question: o });
  });

  router.put('/questions/:id', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    if (me.role === 'lecturer') fail('Only school admins manage practice bank questions.', 403);
    requireRole(me, ...CONTENT);
    const q0 = DB.questions.find(x => x._id === req.params.id);
    if (!q0) fail('Question not found.', 404);
    const c = DB.courses.find(y => y._id === q0.course);
    if (!c || !canManageCourse(me, c)) fail('You do not manage that course.', 403);
    const body = req.body || {};
    if (body.questionText !== undefined) {
      if (!String(body.questionText).trim()) fail('Question text is required.');
      q0.questionText = String(body.questionText).trim();
    }
    if (body.explanation !== undefined) q0.explanation = String(body.explanation);
    if (+body.marks > 0) q0.marks = +body.marks;
    if (q0.type === 'mcq') {
      if (body.options !== undefined) {
        if (!Array.isArray(body.options) || body.options.length !== 4 || body.options.some((v: unknown) => !String(v).trim())) {
          fail('Multiple choice questions need exactly 4 options.');
        }
        q0.options = body.options.map((v: unknown) => String(v).trim());
      }
      if (body.correctAnswer !== undefined) q0.correctAnswer = body.correctAnswer;
      if (!q0.options.includes(q0.correctAnswer)) fail('The correct answer must match one of the options.');
    } else if (body.expectedAnswer !== undefined) {
      if (!String(body.expectedAnswer).trim()) fail('The expected answer cannot be empty.');
      q0.expectedAnswer = String(body.expectedAnswer);
    }
    persistDB();
    res.json({ success: true, question: q0 });
  });

  router.delete('/questions/:id', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    if (me.role === 'lecturer') fail('Only school admins manage practice bank questions.', 403);
    requireRole(me, ...CONTENT);
    const q0 = DB.questions.find(x => x._id === req.params.id);
    if (q0) {
      const c = DB.courses.find(y => y._id === q0.course);
      if (!c || !canManageCourse(me, c)) fail('You do not manage that course.', 403);
    }
    DB.questions = DB.questions.filter(x => x._id !== req.params.id);
    persistDB();
    res.json({ success: true });
  });

  // ---------------- EXAMS & PERFORMANCE ----------------
  const grpType = (x: any) => (x.type === 'mcq' ? 'mcq' : x.type === 'theory' ? 'theory' : 'gap');
  const stripQuestion = ({ correctAnswer, expectedAnswer, expectedAnswerImage, ...r }: any) => r;

  router.get('/exams/types', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    const courseId = String(req.query.course || '');
    const topicId = String(req.query.topic || '');
    const course = DB.courses.find(x => x._id === courseId);
    if (!course) fail('Course not found.', 404);
    if (!canTakeExam(me, course)) fail('That course is not available to you.', 403);
    const n = { mcq: 0, gap: 0, theory: 0 };
    DB.questions.filter(x => x.course === courseId && x.topic === topicId && x.isActive).forEach(x => {
      n[grpType(x)]++;
    });
    res.json({ success: true, types: n, config: courseCfg(course) });
  });

  router.get('/exams/start', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    const courseId = String(req.query.course || '');
    const topicId = String(req.query.topic || '');
    const mode = String(req.query.mode || '');
    const course = DB.courses.find(x => x._id === courseId);
    if (!course) fail('Course not found.', 404);
    if (!canTakeExam(me, course)) fail('That course is not available to you.', 403);

    if (mode === 'gap' || mode === 'theory') {
      const cf = courseCfg(course)[mode];
      const pool = DB.questions.filter(x => x.course === courseId && x.topic === topicId && x.isActive && grpType(x) === mode);
      if (!pool.length) fail(`No ${mode === 'gap' ? 'fill in the gap' : 'theory'} questions in this topic yet.`);
      const sel = shuf(pool).slice(0, cf.count);
      const base: any = {
        success: true,
        mode,
        modeLabel: mode === 'gap' ? 'Fill in the gap' : 'Theory',
        durationMinutes: cf.minutes,
        instant: false,
        questionCount: sel.length,
        startedAt: iso(),
        questions: sel.map(stripQuestion)
      };
      if (mode === 'theory') {
        const ss = {
          _id: uid(),
          user: me.id,
          course: courseId,
          topic: topicId,
          questionIds: sel.map(x => x._id),
          startedAt: base.startedAt,
          deadline: new Date(Date.now() + cf.minutes * 60000).toISOString(),
          minutes: cf.minutes,
          status: 'open',
          drafts: {}
        };
        DB.sessions.push(ss);
        persistDB();
        base.sessionId = ss._id;
        base.deadline = ss.deadline;
      }
      return res.json(base);
    }

    const c = MODES[mode];
    if (!courseId || !topicId || !c) fail('course, topic and a valid mode are required.');
    const pool = DB.questions
      .filter(x => x.course === courseId && x.topic === topicId && x.isActive && x.type === 'mcq')
      .map(stripQuestion);
    if (!pool.length) fail('No questions found for this course/topic yet.');
    const sel = shuf(pool).slice(0, c.n);
    res.json({
      success: true,
      mode,
      modeLabel: c.label,
      durationMinutes: c.d,
      instant: c.i,
      questionCount: sel.length,
      startedAt: iso(),
      questions: sel
    });
  });

  router.get('/exams/sessions', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    const sessions = DB.sessions
      .filter(x => x.user === me.id && x.status === 'open' && Date.now() <= +new Date(x.deadline) + 120000)
      .map(x => {
        const co = DB.courses.find(c => c._id === x.course);
        const tp = DB.topics.find(t => t._id === x.topic);
        return {
          _id: x._id,
          deadline: x.deadline,
          remainingSec: Math.max(0, Math.floor((+new Date(x.deadline) - Date.now()) / 1000)),
          course: { _id: x.course, name: co ? co.name : '' },
          topic: { _id: x.topic, name: tp ? tp.name : '' },
          count: x.questionIds.length
        };
      });
    res.json({ success: true, sessions });
  });

  router.get('/exams/sessions/:id', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    const ss = DB.sessions.find(x => x._id === req.params.id && x.user === me.id);
    if (!ss) fail('Exam session not found.', 404);
    if (ss.status !== 'open') fail(ss.status === 'expired' ? 'Time is up for this exam. It can no longer be submitted.' : 'This exam was already submitted.');
    const rem = Math.floor((+new Date(ss.deadline) - Date.now()) / 1000);
    if (rem < -120) {
      ss.status = 'expired';
      persistDB();
      fail('Time is up for this exam. It can no longer be submitted.');
    }
    const co = DB.courses.find(c => c._id === ss.course);
    const tp = DB.topics.find(t => t._id === ss.topic);
    res.json({
      success: true,
      session: {
        _id: ss._id,
        course: { _id: ss.course, name: co ? co.name : '' },
        topic: { _id: ss.topic, name: tp ? tp.name : '' },
        deadline: ss.deadline,
        startedAt: ss.startedAt,
        minutes: ss.minutes
      },
      remainingSec: Math.max(0, rem),
      questions: ss.questionIds.map((i: string) => DB.questions.find(x => x._id === i)).filter(Boolean).map(stripQuestion),
      drafts: ss.drafts
    });
  });

  router.put('/exams/sessions/:id/draft', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    const ss = DB.sessions.find(x => x._id === req.params.id && x.user === me.id);
    if (!ss || ss.status !== 'open') fail('Exam session not found or closed.');
    ss.drafts[req.body?.questionId] = (req.body?.images || []).slice(0, 3);
    persistDB();
    res.json({ success: true });
  });

  router.post('/exams/instant/check', (req: Request, res: Response) => {
    getAuthUser(req);
    const qq = DB.questions.find(x => x._id === req.body?.questionId);
    if (!qq) fail('Question not found.', 404);
    res.json({
      success: true,
      ...gradeDeterministic(qq, req.body?.userAnswer),
      correctAnswer: qq.type === 'mcq' ? qq.correctAnswer : qq.expectedAnswer,
      explanation: qq.explanation
    });
  });

  router.post('/exams/submit', async (req: Request, res: Response) => {
    const me = getAuthUser(req);
    const { course, topic, mode, startedAt, answers, sessionId } = req.body || {};
    if (sessionId) {
      const ss = DB.sessions.find(x => x._id === sessionId && x.user === me.id);
      if (!ss) fail('Exam session not found.', 404);
      if (ss.status !== 'open') fail(ss.status === 'expired' ? 'Time is up. This exam can no longer be submitted.' : 'This exam was already submitted.');
      if (Date.now() > +new Date(ss.deadline) + 120000) {
        ss.status = 'expired';
        persistDB();
        fail('Time is up. This exam can no longer be submitted.');
      }
    }
    if (!course || !topic || !mode || !Array.isArray(answers) || !answers.length) {
      fail('course, topic, mode and a non-empty answers array are required.');
    }
    const cObj = DB.courses.find(x => x._id === course);
    const scObj = schoolOf((cObj && cObj.schoolId) || me.schoolId);

    let tm = 0;
    let ms = 0;
    let ok = 0;
    let bad = 0;
    const ga: any[] = [];
    for (const a of answers) {
      const qq = DB.questions.find(x => x._id === a.questionId);
      if (!qq) continue;
      const r: any = await gradeAny(qq, a.userAnswer);
      tm += r.marksPossible;
      ms += r.marksAwarded;
      r.isCorrect ? ok++ : bad++;
      ga.push({
        question: qq._id,
        questionText: qq.questionText,
        userAnswer: a.userAnswer,
        correctAnswer: qq.type === 'mcq' ? qq.correctAnswer : qq.expectedAnswer,
        ...r,
        explanation: qq.explanation,
        type: qq.type,
        options: qq.options || null,
        image: qq.image || null,
        needsReview: r.needsReview || false,
        transcript: r.transcript || '',
        aiMarked: r.aiMarked || false,
        aiDisclosed: true
      });
    }
    const now = new Date();
    const r = {
      _id: uid(),
      user: me.id,
      course,
      topic,
      mode,
      answers: ga,
      totalMarks: tm,
      marksScored: Math.round(ms * 100) / 100,
      percentage: tm ? Math.round((ms / tm) * 10000) / 100 : 0,
      totalQuestions: ga.length,
      correctCount: ok,
      wrongCount: bad,
      session: (scObj && scObj.session) || '2025/2026',
      semester: (cObj && cObj.semester) || (scObj && scObj.semester) || 'first',
      level: me.level || (cObj && cObj.level) || '',
      startedAt: startedAt || now.toISOString(),
      submittedAt: now.toISOString(),
      createdAt: now.toISOString(),
      durationSeconds: startedAt ? Math.round((now.getTime() - new Date(startedAt).getTime()) / 1000) : 0
    };
    DB.results.push(r);
    if (sessionId) {
      const ss = DB.sessions.find(x => x._id === sessionId);
      if (ss) { ss.status = 'submitted'; ss.drafts = {}; }
    }
    persistDB();
    res.json({ success: true, result: r });
  });

  router.get('/exams/history', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    const { filtered, availableSessions, availableSemesters } = getStudentRecordsForUser(me.id, {
      session: String(req.query.session || ''),
      semester: String(req.query.semester || '')
    });
    res.json({ success: true, count: filtered.length, results: filtered, availableSessions, availableSemesters });
  });

  router.get('/exams/performance', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    res.json({
      success: true,
      ...perfForUser(me.id, {
        session: String(req.query.session || ''),
        semester: String(req.query.semester || '')
      })
    });
  });

  router.put('/exams/results/:id/answers/:qid', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, ...CONTENT);
    const r = DB.results.find(x => x._id === req.params.id);
    if (!r) fail('Result not found.', 404);
    const c = DB.courses.find(y => y._id === r.course);
    if (me.schoolId && c && c.schoolId !== me.schoolId) fail('Not authorized for this school.', 403);
    const x = r.answers.find((y: any) => y.question === req.params.qid);
    if (!x) fail('Answer not found.', 404);
    const v = Math.max(0, Math.min(+req.body?.marks || 0, x.marksPossible));
    x.marksAwarded = v;
    x.isCorrect = v >= x.marksPossible;
    x.reviewedBy = me.name;
    x.reviewNote = String(req.body?.note || '').slice(0, 300);
    x.needsReview = false;
    r.marksScored = Math.round(r.answers.reduce((s: number, y: any) => s + (+y.marksAwarded || 0), 0) * 100) / 100;
    r.percentage = r.totalMarks ? Math.round((r.marksScored / r.totalMarks) * 10000) / 100 : 0;
    r.correctCount = r.answers.filter((y: any) => y.isCorrect).length;
    r.wrongCount = r.answers.length - r.correctCount;
    persistDB();
    res.json({ success: true });
  });

  router.get('/exams/results/:id', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    const r = DB.results.find(x => x._id === req.params.id);
    if (!r) {
      // Also support viewing published quiz attempt from History
      const qa = DB.qa.find(x => x._id === req.params.id && x.submittedAt);
      if (!qa) fail('Result not found.', 404);
      const z = DB.quizzes.find(x => x._id === qa.quiz);
      if (!z) fail('Test not found.', 404);
      if (qa.user !== me.id && z.createdBy !== me.id && !(me.schoolId === z.schoolId && ['school', 'admin', 'staff'].includes(me.role)) && !platNo(me)) {
        fail('Not authorized to view this result.', 403);
      }
      if (qa.user === me.id && !z.published) fail('Results have not been published yet.', 403);
      const cFull = z.courseId ? DB.courses.find(x => x._id === z.courseId) : null;
      const u = DB.users.find(x => x.id === qa.user) || {};
      const pct = qa.total ? Math.round((qa.score / qa.total) * 10000) / 100 : 0;
      const mappedAnswers = (qa.answers || []).map((x: any) => {
        const q0 = z.questions.find((y: any) => y._id === x.questionId) || {};
        return {
          ...x,
          question: q0._id,
          questionText: q0.questionText,
          options: q0.options || null,
          image: q0.image || null,
          type: q0.type,
          isDrawing: q0.isDrawing,
          expectedAnswerImage: q0.expectedAnswerImage || null,
          correctAnswer: q0.type === 'mcq' ? q0.correctAnswer : q0.expectedAnswer,
          explanation: q0.explanation
        };
      });
      return res.json({
        success: true,
        result: {
          _id: qa._id,
          mode: 'test',
          course: cFull ? { _id: cFull._id, name: cFull.name } : { _id: '', name: z.title },
          topic: { _id: '', name: z.title },
          user: { _id: u.id, name: u.name, email: u.email },
          percentage: pct,
          marksScored: qa.score,
          totalMarks: qa.total,
          correctCount: mappedAnswers.filter((a: any) => a.isCorrect).length,
          totalQuestions: mappedAnswers.length,
          answers: mappedAnswers,
          createdAt: qa.submittedAt || qa.startedAt
        }
      });
    }
    const ru = DB.users.find(x => x.id === r.user) || {};
    const okv = r.user === me.id ||
      (!me.schoolId && ['masterAdmin', 'admin'].includes(me.role)) ||
      (['staff', 'admin', 'school', 'dean', 'lecturer'].includes(me.role) && me.schoolId && ru.schoolId === me.schoolId &&
        (me.role !== 'dean' || ru.facultyId === me.facultyId) &&
        (me.role !== 'lecturer' || (me.courseIds || []).includes(r.course)));
    if (!okv) fail('Not authorized to view this result.', 403);
    const u = DB.users.find(x => x.id === r.user) || {};
    res.json({
      success: true,
      result: { ...r, course: nm(DB.courses, r.course), topic: nm(DB.topics, r.topic), user: { _id: u.id, name: u.name, email: u.email } }
    });
  });

  // ---------------- LIBRARY ----------------
  router.get('/library', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    const q: any = req.query || {};
    const scope = String(q.scope || (q.course ? 'all' : 'current'));
    const accessible = myCourses(me, {
      scope,
      semester: String(q.semester || ''),
      level: String(q.level || '')
    });
    const accessibleIds = new Set(accessible.map(c => c._id));
    const materials = DB.library
      .filter(m => (!q.course || m.course === q.course) && (accessibleIds.has(m.course) || (platNo(me) && q.course === m.course)))
      .map(m => {
        const cObj = DB.courses.find(c => c._id === m.course);
        return {
          ...m,
          course: cObj ? { _id: cObj._id, name: cObj.name, semester: cObj.semester, level: cObj.level } : null
        };
      })
      .reverse();
    res.json({ success: true, materials });
  });

  router.post('/library', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, ...CONTENT);
    const b = req.body || {};
    if (!b.title || !b.course) fail('title and course are required.');
    const c = DB.courses.find(x => x._id === b.course);
    if (!c) fail('Course not found.', 404);
    if (!canManageCourse(me, c)) fail('You do not manage this course.', 403);
    if (!b.fileUrl) fail('A file is required.');
    const m = {
      _id: uid(),
      title: String(b.title).trim(),
      description: String(b.description || ''),
      course: b.course,
      fileUrl: String(b.fileUrl),
      fileSizeKB: Number(b.fileSizeKB) || Math.round(String(b.fileUrl).length * 0.75 / 1024),
      thumb: String(b.thumb || ''),
      fileName: String(b.fileName || 'material.pdf'),
      mime: String(b.mime || 'application/octet-stream'),
      createdBy: me.id,
      createdAt: iso()
    };
    DB.library.push(m);
    persistDB();
    res.json({ success: true, material: m });
  });

  router.delete('/library/:id', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, ...CONTENT);
    const m = DB.library.find(x => x._id === req.params.id);
    if (m) {
      const c = DB.courses.find(y => y._id === m.course);
      if (c && !canManageCourse(me, c)) fail('You do not manage this course.', 403);
    }
    DB.library = DB.library.filter(x => x._id !== req.params.id);
    persistDB();
    res.json({ success: true });
  });

  // ---------------- USERS ----------------
  router.put('/users/me/password', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    const { currentPassword, newPassword } = req.body || {};
    if (!verifyPassword(me.ph, me.salt || me.email, currentPassword).ok) fail('Current password is incorrect.');
    if (!pwOk(newPassword)) fail(PW_MSG);
    me.ph = hashPasswordScrypt(newPassword);
    persistDB();
    res.json({ success: true, message: 'Password updated.' });
  });

  router.put('/users/me', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    const b = req.body || {};
    if (b.name !== undefined) me.name = String(b.name).trim();
    if (b.avatar !== undefined) {
      me.avatar = b.avatar;
      if (me.role === 'school' && me.schoolId) {
        const sc = schoolOf(me.schoolId);
        if (sc) sc.logo = b.avatar;
      }
    }
    if (b.phone !== undefined) me.phone = String(b.phone).trim();
    if (b.viewAs !== undefined && platNo(me)) {
      const v = b.viewAs;
      if (!v) me.viewAs = null;
      else {
        if (!schoolOf(v.schoolId)) fail('School not found.');
        me.viewAs = {
          schoolId: v.schoolId,
          facultyId: String(v.facultyId || ''),
          departmentId: String(v.departmentId || ''),
          level: String(v.level || '')
        };
      }
    }
    persistDB();
    res.json({ success: true, user: safeUser(me) });
  });

  // ---------------- NOTIFICATIONS ----------------
  const notifIsMine = (me: any, n: any) =>
    n.to
      ? n.to.includes(me.id)
      : (((n.schoolId && me.schoolId && n.schoolId !== me.schoolId) || (n.facultyId && me.facultyId !== n.facultyId))
        ? false
        : (n.roles || []).some((r: string) =>
          r === 'student' ? me.role === 'student'
            : r === 'staff' ? me.role === 'staff'
              : r === 'lecturer' ? me.role === 'lecturer'
                : ['admin', 'masterAdmin', 'school'].includes(me.role)
        ));

  router.get('/notifications/sent', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, ...SCH, 'dean');
    const sent = DB.notifs
      .filter(n => !n.to && (!me.schoolId || n.schoolId === me.schoolId) && (me.role !== 'dean' || n.facultyId === me.facultyId))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 12);
    res.json({ success: true, sent });
  });

  router.post('/notifications/read', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    DB.notifs.filter(n => notifIsMine(me, n)).forEach(n => {
      n.readBy = n.readBy || [];
      if (!n.readBy.includes(me.id)) n.readBy.push(me.id);
    });
    persistDB();
    res.json({ success: true });
  });

  router.get('/notifications', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    runBackgroundTicks();
    const list = DB.notifs
      .filter(n => notifIsMine(me, n))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(n => ({
        _id: n._id,
        title: n.title,
        body: n.body,
        from: n.from,
        important: !!n.important,
        createdAt: n.createdAt,
        read: (n.readBy || []).includes(me.id)
      }));
    res.json({ success: true, notifications: list, unread: list.filter(x => !x.read).length });
  });

  router.post('/notifications', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, ...SCH, 'dean');
    const t = String(req.body?.title || '').trim();
    const b = String(req.body?.body || '').trim();
    let ok = ['student', 'staff', 'admin', 'lecturer'];
    if (me.role === 'school' || me.role === 'dean') ok = ['student', 'lecturer'];
    const r = (req.body?.roles || []).filter((x: string) => ok.includes(x));
    if (!t || !b) fail('Title and message are required.');
    if (!r.length) fail('Choose who should receive it.');
    DB.notifs.push({
      _id: uid(),
      title: t,
      body: b,
      roles: r,
      schoolId: me.schoolId || undefined,
      facultyId: me.role === 'dean' ? me.facultyId : undefined,
      important: !!req.body?.important,
      from: me.name,
      createdAt: iso(),
      readBy: []
    });
    persistDB();
    res.json({ success: true });
  });

  // ---------------- SUPPORT CHAT ----------------
  const chatThread = (userId: string) => {
    let t = DB.chats.find(c => c.user === userId);
    if (!t) { t = { user: userId, msgs: [], updatedAt: iso() }; DB.chats.push(t); }
    return t;
  };
  const addChatMsg = (t: any, from: string, me: any, text: unknown) => {
    const x = String(text || '').trim();
    if (!x) fail('Type a message first.');
    t.msgs.push({ from, by: me.name, text: x.slice(0, 1000), at: iso() });
    t.updatedAt = iso();
    persistDB();
  };

  router.all('/support/mine', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    const t = chatThread(me.id);
    if (req.method === 'POST') addChatMsg(t, 'user', me, req.body?.text);
    res.json({ success: true, messages: t.msgs });
  });

  router.get('/support/threads', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, ...STAFF);
    const threads = DB.chats
      .filter(c => c.msgs.length && (!me.schoolId || (DB.users.find(u => u.id === c.user)?.schoolId === me.schoolId)))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map(c => {
        const u = DB.users.find(x => x.id === c.user) || {};
        const l = c.msgs[c.msgs.length - 1];
        return { user: c.user, name: u.name || 'Deleted user', avatar: u.avatar || '', role: u.role, last: l.text, lastFrom: l.from, at: c.updatedAt };
      });
    res.json({ success: true, threads });
  });

  router.all('/support/threads/:userId', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, ...STAFF);
    const t = chatThread(req.params.userId);
    const u = DB.users.find(x => x.id === req.params.userId) || {};
    if (me.schoolId && u.schoolId && u.schoolId !== me.schoolId) fail('Not in your school.', 403);
    if (req.method === 'POST') addChatMsg(t, 'staff', me, req.body?.text);
    res.json({ success: true, messages: t.msgs, user: { name: u.name || 'Deleted user', role: u.role } });
  });

  // ---------------- QUIZZES / CLASS TESTS ----------------
  const quizStat = (z: any) => {
    const n = Date.now();
    const st = +new Date(z.startAt);
    return n < st ? 'upcoming' : (n > +new Date(z.endAt) || n > st + z.joinWindowMin * 60000) ? 'closed' : 'open';
  };
  const quizLim = (z: any, a: any) => Math.min(z.durationMin * 60, (+new Date(z.endAt) - +new Date(a.startedAt)) / 1000);
  const quizView = (z: any) => ({
    createdBy: z.createdBy || '',
    markingMethod: z.markingMethod || 'ai',
    courseId: z.courseId || '',
    courseName: (nm(DB.courses, z.courseId) || {}).name || '',
    schoolId: z.schoolId || '',
    session: z.session || '',
    semester: z.semester || '',
    _id: z._id,
    title: z.title,
    description: z.description,
    startAt: z.startAt,
    endAt: z.endAt,
    durationMin: z.durationMin,
    joinWindowMin: z.joinWindowMin,
    published: z.published,
    questionCount: z.questions.length,
    totalMarks: z.questions.reduce((a: number, x: any) => a + x.marks, 0),
    status: quizStat(z)
  });

  router.get('/quizzes', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    const quizzes = DB.quizzes
      .filter(z => quizVisible(z, me))
      .sort((a, b) => b.startAt.localeCompare(a.startAt))
      .map(z => {
        const a = DB.qa.find(x => x.quiz === z._id && x.user === me.id);
        return { ...quizView(z), submitted: !!(a && a.submittedAt), inProgress: !!(a && !a.submittedAt) };
      });
    res.json({ success: true, quizzes });
  });

  router.post('/quizzes', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, ...CONTENT);
    const body = req.body || {};
    const st = new Date(body.startAt);
    const en = new Date(body.endAt);
    if (!String(body.title || '').trim()) fail('Give the test a title.');
    if (isNaN(st.getTime()) || isNaN(en.getTime())) fail('Set a valid start and end time.');
    if (en <= st) fail('The end time must be after the start time.');
    if (!(+body.durationMin > 0)) fail('Duration must be at least 1 minute.');

    const scope = quizScope(body, me, fail);
    const sc = schoolOf(scope.schoolId);
    const cObj = scope.courseId ? DB.courses.find(x => x._id === scope.courseId) : null;
    const markingMethod = body.markingMethod === 'lecturer' ? 'lecturer' : 'ai';

    const z: any = {
      _id: uid(),
      title: body.title.trim(),
      description: body.description || '',
      startAt: st.toISOString(),
      endAt: en.toISOString(),
      durationMin: +body.durationMin,
      joinWindowMin: Math.max(0, +body.joinWindowMin || 0),
      published: false,
      questions: [],
      markingMethod,
      createdBy: me.id,
      session: (sc && sc.session) || '2025/2026',
      semester: (cObj && cObj.semester) || (sc && sc.semester) || 'first',
      ...scope
    };
    z.reminders = [
      [864e5, 'Test tomorrow', `"${z.title}" starts tomorrow at ${st.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}. Get ready!`],
      [12e5, 'Test in 20 minutes', `"${z.title}" starts in 20 minutes. Get ready!`],
      [3e5, 'Test in 5 minutes', `"${z.title}" starts in 5 minutes. Open Tests now.`]
    ]
      .map(([d, t, b]) => ({ at: new Date(+st - Number(d)).toISOString(), title: t, body: b, sent: false }))
      .filter(r => +new Date(r.at) > Date.now());

    DB.quizzes.push(z);
    DB.notifs.push({
      _id: uid(),
      title: 'New class test scheduled',
      body: `"${z.title}" is scheduled for ${st.toLocaleString()} (${z.durationMin} minutes). Open Tests for details.`,
      ...quizAud(z),
      important: true,
      from: me.name,
      createdAt: iso(),
      readBy: []
    });
    persistDB();
    res.json({ success: true, quiz: quizView(z) });
  });

  router.get('/quizzes/:id/questions', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, ...CONTENT);
    const z = DB.quizzes.find(x => x._id === req.params.id);
    if (!z) fail('Quiz not found.', 404);
    if (z.createdBy !== me.id) fail('Only the person who set this test can manage it.', 403);
    res.json({ success: true, quiz: quizView(z), questions: z.questions });
  });

  router.post('/quizzes/:id/questions', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, ...CONTENT);
    const z = DB.quizzes.find(x => x._id === req.params.id);
    if (!z) fail('Quiz not found.', 404);
    if (z.createdBy !== me.id) fail('Only the person who set this test can manage it.', 403);
    const list = (req.body?.questions || []).map((x: any) => {
      if (!x.questionText && !x.expectedAnswerImage) fail('A question has no text.');
      const o: any = {
        _id: uid(),
        type: ['gap', 'theory', 'subjective'].includes(x.type) ? x.type : 'mcq',
        questionText: x.questionText || 'Technical Drawing / Theory Question',
        explanation: x.explanation || '',
        marks: +x.marks > 0 ? +x.marks : 1,
        image: x.image || null,
        isDrawing: Boolean(x.isDrawing),
        expectedAnswerImage: x.expectedAnswerImage || null
      };
      if (o.type === 'mcq') {
        if (!Array.isArray(x.options) || x.options.length !== 4 || x.options.some((v: unknown) => !String(v).trim())) {
          fail('Each multiple choice question needs 4 options.');
        }
        if (!x.options.includes(x.correctAnswer)) fail('The correct answer must match one option.');
        o.options = x.options;
        o.correctAnswer = x.correctAnswer;
      } else {
        if (!x.expectedAnswer && !x.expectedAnswerImage) fail('A typed/theory question needs an expected answer or marking diagram.');
        o.expectedAnswer = x.expectedAnswer || 'See expected marking diagram/solution image.';
      }
      return o;
    });
    if (!list.length) fail('No questions to add.');
    z.questions.push(...list);
    persistDB();
    res.json({ success: true, createdCount: list.length });
  });

  router.delete('/quizzes/:id/questions/:qid', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, ...CONTENT);
    const z = DB.quizzes.find(x => x._id === req.params.id);
    if (!z) fail('Quiz not found.', 404);
    if (z.createdBy !== me.id) fail('Only the person who set this test can manage it.', 403);
    z.questions = z.questions.filter((q: any) => q._id !== req.params.qid);
    persistDB();
    res.json({ success: true });
  });

  router.all('/quizzes/:id/start', async (req: Request, res: Response) => {
    const me = getAuthUser(req);
    const z = DB.quizzes.find(x => x._id === req.params.id);
    if (!z) fail('Quiz not found.', 404);
    let a = DB.qa.find(x => x.quiz === z._id && x.user === me.id);
    if (a && a.submittedAt) fail('You have already taken this test.');
    if (a) {
      const rem = Math.floor(quizLim(z, a) - (Date.now() - +new Date(a.startedAt)) / 1000);
      if (rem <= 0) {
        await finalizeQuiz(a, z, []);
        fail('Your time for this test has ended.');
      }
      return res.json({
        success: true,
        title: z.title,
        durationSeconds: rem,
        startedAt: a.startedAt,
        questions: z.questions.map(stripQuestion)
      });
    }
    const t = quizStat(z);
    if (t === 'upcoming') fail('This test has not started yet.');
    if (t === 'closed') fail('This test is closed. The joining time has passed.');
    if (!z.questions.length) fail('This test has no questions yet.');
    const sc = schoolOf(z.schoolId || me.schoolId);
    const cObj = z.courseId ? DB.courses.find(x => x._id === z.courseId) : null;
    a = {
      _id: uid(),
      quiz: z._id,
      user: me.id,
      startedAt: iso(),
      session: z.session || (sc && sc.session) || '2025/2026',
      semester: z.semester || (cObj && cObj.semester) || (sc && sc.semester) || 'first',
      level: me.level || (cObj && cObj.level) || ''
    };
    DB.qa.push(a);
    persistDB();
    res.json({
      success: true,
      title: z.title,
      durationSeconds: Math.floor(quizLim(z, a)),
      startedAt: a.startedAt,
      questions: z.questions.map(stripQuestion)
    });
  });

  router.post('/quizzes/:id/submit', async (req: Request, res: Response) => {
    const me = getAuthUser(req);
    const z = DB.quizzes.find(x => x._id === req.params.id);
    if (!z) fail('Quiz not found.', 404);
    const a = DB.qa.find(x => x.quiz === z._id && x.user === me.id);
    if (!a) fail('You have not started this test.');
    if (a.submittedAt) fail('You already submitted this test.');
    await finalizeQuiz(a, z, req.body?.answers || []);
    res.json({ success: true });
  });

  router.put('/quizzes/:id/attempts/:userId/answers/:qid', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, ...CONTENT);
    const z = DB.quizzes.find(x => x._id === req.params.id);
    if (!z) fail('Quiz not found.', 404);
    if (z.createdBy !== me.id) fail('Only the person who set this test can change marks.', 403);
    const a = DB.qa.find(x => x.quiz === z._id && x.user === req.params.userId);
    if (!a || !a.answers) fail('No submission found.', 404);
    const x = a.answers.find((y: any) => y.questionId === req.params.qid);
    if (!x) fail('Answer not found.', 404);
    const v = Math.max(0, Math.min(+req.body?.marks || 0, x.marksPossible));
    x.marksAwarded = v;
    x.isCorrect = v >= x.marksPossible;
    x.reviewedBy = me.name;
    x.reviewNote = String(req.body?.note || '').slice(0, 300);
    x.needsReview = false;
    recalcAttempt(a, z);
    persistDB();
    res.json({ success: true, score: a.score });
  });

  router.get('/quizzes/:id/attempts/:userId', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, ...CONTENT);
    const z = DB.quizzes.find(x => x._id === req.params.id);
    if (!z) fail('Quiz not found.', 404);
    if (z.createdBy !== me.id) fail('Only the person who set this test can see submissions.', 403);
    const a = DB.qa.find(x => x.quiz === z._id && x.user === req.params.userId);
    if (!a || !a.submittedAt) fail('No submission found.', 404);
    const u = DB.users.find(x => x.id === a.user) || {};
    res.json({
      success: true,
      user: { _id: u.id, name: u.name || 'Deleted user' },
      score: a.score,
      total: a.total,
      answers: (a.answers || []).map((x: any) => {
        const q = z.questions.find((y: any) => y._id === x.questionId) || {};
        return {
          ...x,
          question: q._id,
          questionText: q.questionText,
          options: q.options || null,
          image: q.image || null,
          type: q.type,
          isDrawing: q.isDrawing,
          expectedAnswerImage: q.expectedAnswerImage || null,
          correctAnswer: q.type === 'mcq' ? q.correctAnswer : q.expectedAnswer,
          explanation: q.explanation
        };
      })
    });
  });

  router.get('/quizzes/:id/results', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    const z = DB.quizzes.find(x => x._id === req.params.id);
    if (!z) fail('Quiz not found.', 404);
    if (z.createdBy !== me.id && !z.published) fail('Results have not been published yet.', 403);
    res.json({ success: true, quiz: quizView(z), published: z.published, results: quizRows(z) });
  });

  router.post('/quizzes/:id/publish', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, ...CONTENT);
    const z = DB.quizzes.find(x => x._id === req.params.id);
    if (!z) fail('Quiz not found.', 404);
    if (z.createdBy !== me.id) fail('Only the person who set this test can publish its results.', 403);
    z.published = req.body?.published !== false;
    if (z.published) {
      const ids = [...new Set(DB.qa.filter(a => a.quiz === z._id && a.submittedAt).map(a => a.user))];
      if (ids.length) {
        DB.notifs.push({
          _id: uid(),
          title: 'Test results published',
          body: `Results for "${z.title}" are now available. Open Class Tests or Records to view your score.`,
          to: ids,
          roles: [],
          from: me.name,
          createdAt: iso(),
          readBy: []
        });
      }
    }
    persistDB();
    res.json({ success: true, published: z.published });
  });

  router.delete('/quizzes/:id', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, ...CONTENT);
    const z = DB.quizzes.find(x => x._id === req.params.id);
    if (!z) fail('Quiz not found.', 404);
    if (!(z.createdBy === me.id || platNo(me) || (me.role === 'school' && z.schoolId === me.schoolId))) {
      fail('Only the person who set this test can delete it.', 403);
    }
    DB.quizzes = DB.quizzes.filter(x => x !== z);
    DB.qa = DB.qa.filter(a => a.quiz !== z._id);
    persistDB();
    res.json({ success: true });
  });

  // ---------------- SCHOOLS, SEMESTERS, SESSIONS, DEANS, RANKS ----------------
  const cntSchool = (sid: string) => ({
    students: DB.users.filter(u => u.schoolId === sid && u.role === 'student').length,
    lecturers: DB.users.filter(u => u.schoolId === sid && u.role === 'lecturer').length,
    courses: DB.courses.filter(x => x.schoolId === sid).length
  });
  const mkStruct = (fsArr: any[]) => (fsArr || []).map(f => ({
    _id: uid(),
    deanId: '',
    name: String(f.name).trim(),
    departments: (f.departments || []).map((d: any) => ({
      _id: uid(),
      name: String(d.name).trim(),
      years: +d.years === 5 ? 5 : 4
    }))
  }));
  const addSchool = async (b: any) => {
    const name = String(b.name || '').trim();
    const email = String(b.email || '').trim().toLowerCase();
    if (!name) fail('School name is required.');
    if (!['university', 'polytechnic', 'college'].includes(b.type)) fail('Choose university, polytechnic or college of education.');
    if (!/^\S+@\S+\.\S+$/.test(email)) fail('Enter the school email.');
    if (DB.users.some(u => u.email && u.email.toLowerCase() === email)) fail('That email is already used.');
    if (DB.schools.some(x => x.name.toLowerCase() === name.toLowerCase())) fail('A school with this name already exists.');
    if (!pwOk(b.password)) fail(PW_MSG);
    const o = {
      _id: uid(),
      name,
      type: b.type,
      logo: b.logo || '',
      semester: 'first',
      session: String(b.session || '2025/2026').slice(0, 30),
      sessionsHistory: [],
      email,
      faculties: mkStruct(b.faculties),
      createdAt: iso()
    };
    DB.schools.push(o);
    DB.users.push({
      id: uid(),
      name,
      email,
      phone: '',
      role: 'school',
      isActive: true,
      createdAt: iso(),
      schoolId: o._id,
      ph: hashPasswordScrypt(b.password)
    });
    return o;
  };

  router.get('/faculty/mine', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, 'dean');
    const sc = schoolOf(me.schoolId);
    const F = sc && sc.faculties.find((f: any) => f._id === me.facultyId);
    if (!F) fail('Your faculty was not found.', 404);
    res.json({
      success: true,
      school: { _id: sc._id, name: sc.name, type: sc.type, semester: sc.semester || 'first', session: sc.session || '2025/2026' },
      faculty: F,
      courses: DB.courses.filter(c => c.schoolId === sc._id && courseInFaculty(c, F._id)),
      lecturers: DB.users.filter(u => u.role === 'lecturer' && u.facultyId === F._id).map(safeUser),
      students: DB.users.filter(u => u.role === 'student' && u.facultyId === F._id).length,
      pendingRanks: DB.rankReq.filter(r => r.facultyId === F._id && r.status === 'pending').length
    });
  });

  router.get('/ranks', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    const desc = (a: any, b: any) => b.createdAt.localeCompare(a.createdAt);
    const nmU = (id: string) => (DB.users.find(u => u.id === id) || {}).name || 'Deleted user';
    if (me.role === 'lecturer') {
      return res.json({ success: true, ranks: RANKS, requests: DB.rankReq.filter(r => r.user === me.id).sort(desc) });
    }
    requireRole(me, 'dean', ...SCH, 'staff');
    const requests = DB.rankReq
      .filter(r => platNo(me) || r.schoolId === me.schoolId)
      .filter(r => me.role !== 'dean' || r.facultyId === me.facultyId)
      .sort(desc)
      .map(r => ({ ...r, name: nmU(r.user) }));
    res.json({ success: true, ranks: RANKS, requests });
  });

  router.post('/ranks', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, 'lecturer');
    if (!RANKS.includes(req.body?.rank)) fail('Choose a rank.');
    const cur = me.rank || 'Lecturer';
    if (req.body.rank === cur) fail('That is already your rank.');
    if (DB.rankReq.some(r => r.user === me.id && r.status === 'pending')) fail('You already have a request waiting for approval.');
    const r = {
      _id: uid(),
      user: me.id,
      schoolId: me.schoolId,
      facultyId: me.facultyId || '',
      from: cur,
      to: req.body.rank,
      note: String(req.body?.note || '').slice(0, 300),
      status: 'pending',
      createdAt: iso()
    };
    DB.rankReq.push(r);
    const sc = schoolOf(me.schoolId);
    const F = sc && sc.faculties.find((f: any) => f._id === me.facultyId);
    const ids = DB.users.filter(u => (u.role === 'school' && u.schoolId === me.schoolId) || (F && u.id === F.deanId)).map(u => u.id);
    pushNotif(ids, 'Rank change request', `${me.name} asks to change rank from ${cur} to ${req.body.rank}.`, me.name);
    persistDB();
    res.json({ success: true });
  });

  router.put('/ranks/:id', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, 'dean', ...SCH, 'staff');
    const r = DB.rankReq.find(x => x._id === req.params.id);
    if (!r) fail('Request not found.', 404);
    if (!platNo(me) && r.schoolId !== me.schoolId) fail('Not your school.', 403);
    if (me.role === 'dean' && r.facultyId !== me.facultyId) fail('That lecturer is not in your faculty.', 403);
    if (r.status !== 'pending') fail('This request was already decided.');
    const yes = !!req.body?.approve;
    r.status = yes ? 'approved' : 'rejected';
    r.decidedBy = me.name;
    r.decidedAt = iso();
    const u = DB.users.find(x => x.id === r.user);
    if (yes && u) u.rank = r.to;
    pushNotif(
      [r.user],
      `Rank change ${yes ? 'approved' : 'declined'}`,
      yes ? `Your rank is now ${r.to}.` : `Your request to become ${r.to} was not approved.`,
      me.name
    );
    persistDB();
    res.json({ success: true });
  });

  router.get('/schools', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, 'masterAdmin', 'admin', 'school', 'staff');
    const schools = DB.schools
      .filter(x => !me.schoolId || x._id === me.schoolId)
      .map(x => ({ _id: x._id, name: x.name, type: x.type, logo: x.logo, email: x.email, semester: x.semester || 'first', session: x.session || '2025/2026', ...cntSchool(x._id) }));
    res.json({ success: true, schools });
  });

  router.post('/schools', async (req: Request, res: Response) => {
    const me = getAuthUser(req);
    if (!platNo(me)) fail('Only platform admins can create schools.', 403);
    const o = await addSchool(req.body || {});
    persistDB();
    res.json({ success: true, school: o });
  });

  router.post('/schools/bulk', async (req: Request, res: Response) => {
    const me = getAuthUser(req);
    if (!platNo(me)) fail('Only platform admins can create schools.', 403);
    let ok = 0;
    const errors: string[] = [];
    for (const [i, b] of (req.body?.schools || []).entries()) {
      try { await addSchool(b); ok++; }
      catch (e: any) { errors.push(`${b.name || 'School ' + (i + 1)}: ${e.message}`); }
    }
    persistDB();
    res.json({ success: true, createdCount: ok, errors });
  });

  const canManageSchool = (me: any, sid: string) => platNo(me) || (me.schoolId === sid && ['school', 'admin', 'staff'].includes(me.role));

  router.get('/schools/:id', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, 'masterAdmin', 'admin', 'school', 'staff');
    const x = schoolOf(req.params.id);
    if (!x) fail('School not found.', 404);
    if (!platNo(me) && me.schoolId !== x._id) fail('Not your school.', 403);
    res.json({
      success: true,
      school: x,
      ...cntSchool(x._id),
      lecturers: DB.users.filter(u => u.schoolId === x._id && u.role === 'lecturer').map(safeUser),
      courses: DB.courses.filter(y => y.schoolId === x._id),
      team: DB.users.filter(u => u.schoolId === x._id && ['admin', 'staff'].includes(u.role)).map(safeUser),
      deans: DB.users.filter(u => u.schoolId === x._id && u.role === 'dean').map(safeUser),
      activeStudentsCount: DB.users.filter(u => u.schoolId === x._id && u.role === 'student' && u.isActive && !u.graduated && u.level !== 'Graduated').length,
      nextSessionSuggestion: nextSessionName(x.session || '2025/2026')
    });
  });

  router.put('/schools/:id', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    const x = schoolOf(req.params.id);
    if (!x) fail('School not found.', 404);
    if (!canManageSchool(me, x._id)) fail('Not allowed.', 403);
    const body = req.body || {};
    if (body.name) x.name = String(body.name).trim();
    if (['university', 'polytechnic', 'college'].includes(body.type)) x.type = body.type;
    if (body.logo !== undefined) x.logo = body.logo;
    persistDB();
    res.json({ success: true, school: x });
  });

  router.get('/schools/:id/summary', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    if (!platNo(me)) fail('Only platform admins can delete schools.', 403);
    const x = schoolOf(req.params.id);
    if (!x) fail('School not found.', 404);
    const uids = DB.users.filter(u => u.schoolId === x._id).map(u => u.id);
    const cids = DB.courses.filter(c => c.schoolId === x._id).map(c => c._id);
    const by = (r: string) => DB.users.filter(u => u.schoolId === x._id && u.role === r).length;
    res.json({
      success: true,
      phrase: schoolDeletePhrase(x),
      counts: {
        students: by('student'),
        lecturers: by('lecturer'),
        staff: by('dean') + by('staff') + by('admin') + by('school'),
        courses: cids.length,
        questions: DB.questions.filter(q => cids.includes(q.course)).length,
        quizzes: DB.quizzes.filter(z => z.schoolId === x._id).length,
        results: DB.results.filter(r => uids.includes(r.user)).length,
        library: DB.library.filter(l => cids.includes(l.course) || cids.includes(l.courseId)).length,
        assignments: DB.assignments.filter(a => a.schoolId === x._id).length,
        live: DB.live.filter(l => l.schoolId === x._id).length
      }
    });
  });

  router.get('/schools/:id/export', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    if (!platNo(me)) fail('Only platform admins can export schools.', 403);
    const x = schoolOf(req.params.id);
    if (!x) fail('School not found.', 404);
    const uids = DB.users.filter(u => u.schoolId === x._id).map(u => u.id);
    const cids = DB.courses.filter(c => c.schoolId === x._id).map(c => c._id);
    res.json({
      exportedAt: iso(),
      school: { ...x, logo: x.logo ? '(logo omitted)' : '' },
      users: DB.users.filter(u => u.schoolId === x._id).map(({ ph, salt, avatar, ...r }) => r),
      courses: DB.courses.filter(c => c.schoolId === x._id),
      topics: DB.topics.filter(t => cids.includes(t.course)),
      questions: DB.questions.filter(q => cids.includes(q.course)).map(({ image, ...q }) => q),
      quizzes: DB.quizzes.filter(z => z.schoolId === x._id),
      assignments: DB.assignments.filter(a => a.schoolId === x._id).map(({ expected, ...a }) => a),
      live: DB.live.filter(l => l.schoolId === x._id),
      calendar: (DB.calendar || []).filter(ev => ev.schoolId === x._id),
      results: DB.results.filter(r => uids.includes(r.user)).map(r => ({
        user: r.user, course: r.course, topic: r.topic, mode: r.mode,
        marksScored: r.marksScored, totalMarks: r.totalMarks, percentage: r.percentage,
        session: r.session, semester: r.semester, level: r.level, createdAt: r.createdAt
      })),
      library: DB.library.filter(l => cids.includes(l.course) || cids.includes(l.courseId)).map(({ fileUrl, thumb, ...l }) => l)
    });
  });

  router.delete('/schools/:id', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    if (!platNo(me)) fail('Only platform admins can delete schools.', 403);
    const x = schoolOf(req.params.id);
    if (!x) fail('School not found.', 404);
    const nrm = (t: unknown) => String(t || '').trim().replace(/\s+/g, ' ').toLowerCase();
    if (nrm(req.body?.confirm) !== nrm(schoolDeletePhrase(x))) {
      fail('The confirmation sentence does not match. Nothing was deleted.');
    }
    const uids = DB.users.filter(u => u.schoolId === x._id && u.role !== 'masterAdmin').map(u => u.id);
    const cids = DB.courses.filter(c => c.schoolId === x._id).map(c => c._id);
    const qz = DB.quizzes.filter(z => z.schoolId === x._id).map(z => z._id);
    const as = DB.assignments.filter(a => a.schoolId === x._id).map(a => a._id);
    DB.users = DB.users.filter(u => !uids.includes(u.id));
    DB.courses = DB.courses.filter(c => !cids.includes(c._id));
    DB.topics = DB.topics.filter(t => !cids.includes(t.course));
    DB.questions = DB.questions.filter(q => !cids.includes(q.course));
    DB.library = DB.library.filter(l => !cids.includes(l.course) && !cids.includes(l.courseId));
    DB.quizzes = DB.quizzes.filter(z => !qz.includes(z._id));
    DB.qa = DB.qa.filter(a => !qz.includes(a.quiz) && !uids.includes(a.user));
    DB.live = DB.live.filter(l => l.schoolId !== x._id);
    DB.assignments = DB.assignments.filter(a => !as.includes(a._id));
    DB.subs = DB.subs.filter(z => !as.includes(z.assignment) && !uids.includes(z.user));
    DB.results = DB.results.filter(r => !uids.includes(r.user));
    DB.sessions = DB.sessions.filter(z => !uids.includes(z.user));
    DB.chats = DB.chats.filter(c => !uids.includes(c.user));
    DB.rankReq = DB.rankReq.filter(r => r.schoolId !== x._id);
    DB.notifs = DB.notifs.filter(n => n.schoolId !== x._id);
    DB.calendar = (DB.calendar || []).filter(ev => ev.schoolId !== x._id);
    DB.resets = (DB.resets || []).filter(r => !uids.includes(r.user));
    DB.schools = DB.schools.filter(y => y !== x);
    persistDB();
    res.json({ success: true });
  });

  router.post('/schools/:id/structure', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    const x = schoolOf(req.params.id);
    if (!x) fail('School not found.', 404);
    if (!canManageSchool(me, x._id)) fail('Not allowed.', 403);
    for (const f of (req.body?.faculties || [])) {
      let F = x.faculties.find((y: any) => y.name.toLowerCase() === String(f.name).trim().toLowerCase());
      if (!F) {
        F = { _id: uid(), deanId: '', name: String(f.name).trim(), departments: [] };
        x.faculties.push(F);
      }
      (f.departments || []).forEach((d: any) => {
        if (!F.departments.some((y: any) => y.name.toLowerCase() === String(d.name).trim().toLowerCase())) {
          F.departments.push({ _id: uid(), name: String(d.name).trim(), years: +d.years === 5 ? 5 : 4 });
        }
      });
    }
    persistDB();
    res.json({ success: true, school: x });
  });

  router.post('/schools/:id/faculties', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    const x = schoolOf(req.params.id);
    if (!x) fail('School not found.', 404);
    if (!canManageSchool(me, x._id)) fail('Not allowed.', 403);
    if (!String(req.body?.name || '').trim()) fail('Faculty name is required.');
    x.faculties.push({ _id: uid(), deanId: '', name: req.body.name.trim(), departments: [] });
    persistDB();
    res.json({ success: true, school: x });
  });

  router.delete('/schools/:id/faculties/:fid', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    const x = schoolOf(req.params.id);
    if (!x) fail('School not found.', 404);
    if (!canManageSchool(me, x._id)) fail('Not allowed.', 403);
    x.faculties = x.faculties.filter((f: any) => f._id !== req.params.fid);
    persistDB();
    res.json({ success: true, school: x });
  });

  router.post('/schools/:id/departments', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    const x = schoolOf(req.params.id);
    if (!x) fail('School not found.', 404);
    if (!canManageSchool(me, x._id)) fail('Not allowed.', 403);
    const F = x.faculties.find((f: any) => f._id === req.body?.facultyId);
    if (!F || !String(req.body?.name || '').trim()) fail('Choose a faculty and type the department name.');
    F.departments.push({ _id: uid(), name: req.body.name.trim(), years: +req.body.years === 5 ? 5 : 4 });
    persistDB();
    res.json({ success: true, school: x });
  });

  router.delete('/schools/:id/departments/:did', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    const x = schoolOf(req.params.id);
    if (!x) fail('School not found.', 404);
    if (!canManageSchool(me, x._id)) fail('Not allowed.', 403);
    x.faculties.forEach((f: any) => { f.departments = f.departments.filter((d: any) => d._id !== req.params.did); });
    persistDB();
    res.json({ success: true, school: x });
  });

  // Semester & New Academic Session declaration with automatic level progression
  router.put('/schools/:id/semester', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    const x = schoolOf(req.params.id);
    if (!x) fail('School not found.', 404);
    if (!canManageSchool(me, x._id)) fail('Not allowed.', 403);

    const body = req.body || {};
    const newSem = String(body.semester || 'first');
    if (!['first', 'second'].includes(newSem)) fail('Choose first or second semester.');

    const prevSem = x.semester || 'first';
    const prevSession = x.session || '2025/2026';
    const declareNewSession = !!body.declareNewSession || (prevSem === 'second' && newSem === 'first' && body.declareNewSession !== false);
    const newSession = String(body.session || (declareNewSession ? nextSessionName(prevSession) : prevSession)).trim().slice(0, 30) || nextSessionName(prevSession);

    const students = DB.users.filter(u => u.role === 'student' && u.isActive && u.schoolId === x._id);
    let promotedCount = 0;
    let graduatedCount = 0;

    if (declareNewSession) {
      x.sessionsHistory = Array.isArray(x.sessionsHistory) ? x.sessionsHistory : [];
      x.sessionsHistory.push({
        _id: uid(),
        session: prevSession,
        semester: prevSem,
        endedAt: iso(),
        declaredBy: me.name,
        promotedStudents: students.filter(u => !u.graduated && u.level !== 'Graduated').length
      });

      students.forEach(u => {
        u.academicHistory = Array.isArray(u.academicHistory) ? u.academicHistory : [];
        if (!u.academicHistory.some((h: any) => h.session === prevSession && h.semester === prevSem)) {
          u.academicHistory.push({
            session: prevSession,
            semester: prevSem,
            level: String(u.level || ''),
            recordedAt: iso()
          });
        }
        if (u.graduated || String(u.level) === 'Graduated') return;

        const dp = deptOf(x, u.departmentId);
        const lvls = levelsFor(x, dp?.d || { years: 4 });
        const curLvl = String(u.level || lvls[0] || '');
        const idx = lvls.indexOf(curLvl);
        if (idx >= 0 && idx < lvls.length - 1) {
          const nextLvl = lvls[idx + 1];
          u.level = nextLvl;
          promotedCount++;
          pushNotif(
            [u.id],
            `New Session (${newSession}): Promoted to Level ${nextLvl}`,
            `Welcome to ${newSession} First Semester! Your academic level has automatically advanced from ${curLvl} to ${nextLvl}. All your previous ${prevSession} results, study materials, and practice exams remain available in your Records, Library & Practice Archive.`,
            x.name
          );
        } else if (idx === lvls.length - 1) {
          u.level = 'Graduated';
          u.graduated = true;
          graduatedCount++;
          pushNotif(
            [u.id],
            `New Session (${newSession}): Programme Completed / Graduated`,
            `Congratulations! Following completion of ${curLvl} (${prevSession}), your status has updated to Graduated. You still have full access to review your past performance records, practice exams, and study materials.`,
            x.name
          );
        }
      });

      x.semester = newSem;
      x.session = newSession;
    } else {
      // Snapshot semester transition in student academicHistory as well
      const changed = prevSem !== newSem || prevSession !== newSession;
      if (changed) {
        students.forEach(u => {
          u.academicHistory = Array.isArray(u.academicHistory) ? u.academicHistory : [];
          if (!u.academicHistory.some((h: any) => h.session === prevSession && h.semester === prevSem)) {
            u.academicHistory.push({
              session: prevSession,
              semester: prevSem,
              level: String(u.level || ''),
              recordedAt: iso()
            });
          }
        });
        pushNotif(
          students.map(u => u.id),
          'Semester update',
          `The ${newSem} semester (${newSession}) has been declared. Your ${newSem} semester courses are now active on your dashboard, while previous semesters remain accessible in Practice Archive, Library & Records.`,
          me.name
        );
      }
      x.semester = newSem;
      x.session = newSession;
    }

    persistDB();
    res.json({
      success: true,
      school: x,
      newSessionDeclared: declareNewSession,
      promotedCount,
      graduatedCount
    });
  });

  router.post('/schools/:id/faculties/:fid/dean', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    const x = schoolOf(req.params.id);
    if (!x) fail('School not found.', 404);
    if (!canManageSchool(me, x._id)) fail('Not allowed.', 403);
    const F = x.faculties.find((f: any) => f._id === req.params.fid);
    if (!F) fail('Faculty not found.', 404);
    const body = req.body || {};
    const em = String(body.email || '').trim().toLowerCase();
    const nm0 = String(body.name || '').trim();
    if (!nm0 || !em) fail('The dean name and email are required.');
    let d = DB.users.find(u => u.id === F.deanId);
    if (DB.users.some(u => u.email && u.email.toLowerCase() === em && u !== d)) fail('That email is already used.');
    if (body.password || !d) {
      if (!pwOk(body.password)) fail(PW_MSG);
    }
    if (d) {
      d.name = nm0;
      d.email = em;
      d.phone = body.phone || d.phone;
      if (body.password) d.ph = hashPasswordScrypt(body.password);
    } else {
      d = {
        id: uid(),
        name: nm0,
        email: em,
        phone: body.phone || '',
        role: 'dean',
        isActive: true,
        createdAt: iso(),
        schoolId: x._id,
        facultyId: F._id,
        ph: hashPasswordScrypt(body.password)
      };
      DB.users.push(d);
      F.deanId = d.id;
    }
    persistDB();
    res.json({ success: true, user: safeUser(d) });
  });

  router.post('/schools/:id/lecturers', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    const x = schoolOf(req.params.id);
    if (!x) fail('School not found.', 404);
    if (!canManageSchool(me, x._id)) fail('Not allowed.', 403);
    const body = req.body || {};
    const em = String(body.email || '').trim().toLowerCase();
    if (!String(body.name || '').trim() || !em) fail('Name and email are required.');
    if (DB.users.some(u => u.email && u.email.toLowerCase() === em)) fail('That email is already used.');
    if (!pwOk(body.password)) fail(PW_MSG);
    let facultyId = body.facultyId || '';
    if (x.faculties.length && !x.faculties.some((f: any) => f._id === facultyId)) {
      if (facultyId) fail('Choose a faculty of this school.');
      facultyId = x.faculties[0]._id;
    }
    const u = {
      id: uid(),
      name: body.name.trim(),
      email: em,
      phone: body.phone || '',
      role: 'lecturer',
      rank: RANKS.includes(body.rank) ? body.rank : 'Lecturer',
      facultyId,
      isActive: true,
      createdAt: iso(),
      schoolId: x._id,
      courseIds: (body.courseIds || []).filter((i: string) => DB.courses.some(y => y._id === i && y.schoolId === x._id)),
      ph: hashPasswordScrypt(body.password)
    };
    DB.users.push(u);
    persistDB();
    res.json({ success: true, user: safeUser(u) });
  });

  router.put('/schools/:id/lecturers/:lid', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    const x = schoolOf(req.params.id);
    if (!x) fail('School not found.', 404);
    if (!canManageSchool(me, x._id)) fail('Not allowed.', 403);
    const u = DB.users.find(y => y.id === req.params.lid && y.schoolId === x._id && y.role === 'lecturer');
    if (!u) fail('Lecturer not found.', 404);
    const body = req.body || {};
    if (body.courseIds) u.courseIds = (body.courseIds || []).filter((i: string) => DB.courses.some(y => y._id === i && y.schoolId === x._id));
    if (RANKS.includes(body.rank)) u.rank = body.rank;
    if (body.facultyId && x.faculties.some((f: any) => f._id === body.facultyId)) u.facultyId = body.facultyId;
    persistDB();
    res.json({ success: true, user: safeUser(u) });
  });

  router.post('/schools/:id/courses/bulk', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    const x = schoolOf(req.params.id);
    if (!x) fail('School not found.', 404);
    if (!canManageSchool(me, x._id)) fail('Not allowed.', 403);
    let ok = 0;
    const errors: string[] = [];
    for (const [i, r] of (req.body?.courses || []).entries()) {
      try {
        const names = String(r.department || '').split(/[\/;,]+/).map(z => z.trim().toLowerCase()).filter(Boolean);
        const ids: string[] = [];
        if (names.length && !names.includes('all')) {
          names.forEach(n => {
            let f = false;
            x.faculties.forEach((F: any) => F.departments.forEach((d: any) => {
              if (d.name.toLowerCase() === n) { ids.push(d._id); f = true; }
            }));
            if (!f) throw new Error(`Department "${n}" not found`);
          });
        }
        DB.courses.push(courseCreate({
          code: r.code, title: r.title, departmentIds: ids, level: r.level, semester: r.semester, units: r.units, schoolId: x._id
        }, { role: 'school', schoolId: x._id }, fail));
        ok++;
      } catch (e: any) {
        errors.push(`Line ${i + 1}: ${e.message}`);
      }
    }
    persistDB();
    res.json({ success: true, createdCount: ok, errors });
  });

  // ---------------- INSTITUTIONAL ACADEMIC SESSION CALENDAR ----------------
  router.get('/calendar', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    runBackgroundTicks();
    const sid = platNo(me)
      ? String(req.query.schoolId || (me.viewAs && me.viewAs.schoolId) || '')
      : me.schoolId;

    const today = todayStr();
    const todayMs = Date.parse(`${today}T00:00:00Z`);

    let events = (DB.calendar || []).filter(ev => {
      if (sid && ev.schoolId !== sid) return false;
      if (!sid && !platNo(me)) return false;
      if (me.role === 'student' && ev.level && String(ev.level) !== String(me.level)) return false;
      if (req.query.session && ev.session !== req.query.session) return false;
      if (req.query.semester && ev.semester && ev.semester !== req.query.semester) return false;
      if (req.query.category && ev.category !== req.query.category) return false;
      return true;
    });

    events = events
      .map(ev => {
        const endDate = ev.endDate && ev.endDate >= ev.startDate ? ev.endDate : ev.startDate;
        const startMs = Date.parse(`${ev.startDate}T00:00:00Z`);
        const daysUntil = Math.round((startMs - todayMs) / 86400000);
        const isToday = ev.startDate <= today && endDate >= today;
        const isPast = endDate < today;
        const sc = schoolOf(ev.schoolId);
        return {
          ...ev,
          endDate,
          schoolName: sc?.name || '',
          daysUntil,
          isToday,
          isPast
        };
      })
      .sort((a, b) => a.startDate.localeCompare(b.startDate));

    const sc = sid ? schoolOf(sid) : null;
    res.json({
      success: true,
      today,
      school: sc ? { _id: sc._id, name: sc.name, session: sc.session || '2025/2026', semester: sc.semester || 'first' } : null,
      events
    });
  });

  router.post('/calendar', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, ...SCH, 'staff', 'dean');
    const b = req.body || {};
    const sid = platNo(me) ? String(b.schoolId || (me.viewAs && me.viewAs.schoolId) || '') : me.schoolId;
    const sc = schoolOf(sid);
    if (!sc) fail('Choose a valid school for this calendar event.');
    const title = String(b.title || '').trim();
    const startDate = String(b.startDate || '').trim();
    const endDate = String(b.endDate || startDate).trim();
    if (!title) fail('Event title is required.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) fail('Use valid YYYY-MM-DD dates.');
    if (endDate < startDate) fail('End date cannot be earlier than start date.');
    const category = ['holiday', 'test', 'examination', 'break', 'lecture', 'other'].includes(b.category) ? b.category : 'other';

    const ev = {
      _id: uid(),
      schoolId: sc._id,
      session: String(b.session || sc.session || '2025/2026').trim(),
      semester: ['first', 'second'].includes(b.semester) ? b.semester : (sc.semester || ''),
      level: String(b.level || '').trim(),
      category,
      title,
      description: String(b.description || '').trim().slice(0, 600),
      startDate,
      endDate,
      createdBy: me.id,
      createdByName: me.name,
      createdAt: iso(),
      updatedAt: iso(),
      remindersSent: {}
    };
    DB.calendar.push(ev);

    const students = DB.users.filter(u =>
      u.role === 'student' && u.isActive && u.schoolId === sc._id && (!ev.level || String(u.level) === String(ev.level))
    );
    const dateSpan = ev.endDate !== ev.startDate ? `${ev.startDate} to ${ev.endDate}` : ev.startDate;
    pushNotif(
      students.map(s => s.id),
      `Academic Calendar Added: ${ev.title}`,
      `[${CAL_LABELS[ev.category] || 'Event'}] Date: ${dateSpan}${ev.description ? ' — Purpose: ' + ev.description : ''}`,
      `${sc.name} Calendar`
    );

    persistDB();
    runBackgroundTicks();
    res.json({ success: true, event: ev });
  });

  router.put('/calendar/:id', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, ...SCH, 'staff', 'dean');
    const ev = (DB.calendar || []).find(x => x._id === req.params.id);
    if (!ev) fail('Calendar event not found.', 404);
    if (!platNo(me) && ev.schoolId !== me.schoolId) fail('Not your school.', 403);

    const b = req.body || {};
    const prevDate = `${ev.startDate}..${ev.endDate}`;
    if (b.title !== undefined) {
      if (!String(b.title).trim()) fail('Event title is required.');
      ev.title = String(b.title).trim();
    }
    if (b.category !== undefined && ['holiday', 'test', 'examination', 'break', 'lecture', 'other'].includes(b.category)) {
      ev.category = b.category;
    }
    if (b.startDate !== undefined) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.startDate))) fail('Invalid start date.');
      ev.startDate = String(b.startDate);
    }
    if (b.endDate !== undefined) {
      const ed = String(b.endDate || ev.startDate);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(ed)) fail('Invalid end date.');
      ev.endDate = ed;
    }
    if (ev.endDate < ev.startDate) fail('End date cannot be earlier than start date.');
    if (b.description !== undefined) ev.description = String(b.description).trim().slice(0, 600);
    if (b.semester !== undefined) ev.semester = ['first', 'second'].includes(b.semester) ? b.semester : '';
    if (b.session !== undefined) ev.session = String(b.session).trim();
    if (b.level !== undefined) ev.level = String(b.level).trim();
    ev.updatedAt = iso();
    ev.adjustedBy = me.name;

    if (`${ev.startDate}..${ev.endDate}` !== prevDate) {
      ev.remindersSent = {};
    }

    const sc = schoolOf(ev.schoolId);
    const students = DB.users.filter(u =>
      u.role === 'student' && u.isActive && u.schoolId === ev.schoolId && (!ev.level || String(u.level) === String(ev.level))
    );
    const dateSpan = ev.endDate !== ev.startDate ? `${ev.startDate} to ${ev.endDate}` : ev.startDate;
    pushNotif(
      students.map(s => s.id),
      `Academic Calendar Adjusted: ${ev.title}`,
      `Updated date: ${dateSpan} [${CAL_LABELS[ev.category] || 'Event'}]${ev.description ? ' — Purpose: ' + ev.description : ''}`,
      `${sc?.name || 'Institution'} Calendar`
    );

    persistDB();
    runBackgroundTicks();
    res.json({ success: true, event: ev });
  });

  router.delete('/calendar/:id', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, ...SCH, 'staff', 'dean');
    const ev = (DB.calendar || []).find(x => x._id === req.params.id);
    if (!ev) fail('Calendar event not found.', 404);
    if (!platNo(me) && ev.schoolId !== me.schoolId) fail('Not your school.', 403);
    DB.calendar = (DB.calendar || []).filter(x => x._id !== ev._id);
    persistDB();
    res.json({ success: true });
  });

  router.post('/calendar/:id/remind', async (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, ...SCH, 'staff', 'dean');
    const ev = (DB.calendar || []).find(x => x._id === req.params.id);
    if (!ev) fail('Calendar event not found.', 404);
    if (!platNo(me) && ev.schoolId !== me.schoolId) fail('Not your school.', 403);

    const sc = schoolOf(ev.schoolId);
    const students = DB.users.filter(u =>
      u.role === 'student' && u.isActive && u.schoolId === ev.schoolId && (!ev.level || String(u.level) === String(ev.level))
    );
    const catLabel = CAL_LABELS[ev.category] || 'Academic Event';
    const dateRange = ev.endDate !== ev.startDate ? `${ev.startDate} to ${ev.endDate}` : ev.startDate;
    const title = `Calendar Reminder: ${ev.title}`;
    const body = `[${catLabel}] Scheduled for ${dateRange}${ev.description ? ' — Purpose: ' + ev.description : ''}`;
    pushNotif(students.map(s => s.id), title, body, `${sc?.name || 'Institution'} Calendar`);
    persistDB();

    const emails = [...new Set(students.map(s => String(s.email || '').trim().toLowerCase()).filter(e => /^\S+@\S+\.\S+$/.test(e)))];
    let emailed = 0;
    if (emails.length) {
      try {
        await dispatchMail(
          emails,
          `${sc?.name || 'eHub'} Reminder: ${ev.title} (${dateRange})`,
          `Hello Student,\n\n${title}\nCategory: ${catLabel}\nDate: ${dateRange}\nPurpose: ${ev.description || ev.title}\n\n— ${sc?.name || 'eHub'}`
        );
        emailed = emails.length;
      } catch { /* non-fatal */ }
    }
    res.json({ success: true, notified: students.length, emailed });
  });

  // ---------------- ASSIGNMENTS ----------------
  const cnBrief = (cid: string) => {
    const x = DB.courses.find(y => y._id === cid);
    return x ? { _id: x._id, name: x.name, code: x.code || '' } : null;
  };
  const fmtDtShort = (d: string) => new Date(d).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

  router.all('/assignments*', async (req: Request, res: Response) => {
    const me = getAuthUser(req);
    const segs = req.path.split('/').filter(Boolean); // ['assignments', id?, sub?, userId?]
    const id = segs[1];
    const sub = segs[2];
    const q: any = req.query || {};
    const body = req.body || {};

    const ids = platNo(me)
      ? (q.course ? [String(q.course)] : (id || body.courseId ? DB.courses.map(x => x._id) : myCourses(me, { scope: 'all' }).map(x => x._id)))
      : myCourses(me, { scope: 'all' }).map(x => x._id);

    const getA = () => {
      const a = DB.assignments.find(y => y._id === id);
      if (!a) fail('Assignment not found.', 404);
      if (!ids.includes(a.courseId)) fail('This assignment is not available to you.', 403);
      return a;
    };
    const mx = (a: any) => (+a.maxMarks > 0 ? +a.maxMarks : 10);
    const pubA = ({ expected, ...r }: any) => r;

    if (!id && req.method === 'GET') {
      const assignments = DB.assignments
        .filter(a => ids.includes(a.courseId) && (!q.course || a.courseId === q.course))
        .sort((a, b) => (a.dueAt || 'z').localeCompare(b.dueAt || 'z'))
        .map(a => {
          const mine = DB.subs.find(x => x.assignment === a._id && x.user === me.id);
          return {
            ...pubA(a),
            course: cnBrief(a.courseId),
            submissions: DB.subs.filter(x => x.assignment === a._id).length,
            submitted: !!mine,
            myScore: mine && a.published && mine.score != null ? mine.score : null
          };
        });
      return res.json({ success: true, assignments });
    }

    if (!id && req.method === 'POST') {
      requireRole(me, ...TEACH);
      const cs = DB.courses.find(x => x._id === body.courseId);
      if (!cs || !ids.includes(cs._id)) fail('Choose one of your courses.');
      if (!String(body.title || '').trim()) fail('Give the assignment a title.');
      const a = {
        _id: uid(),
        courseId: cs._id,
        schoolId: cs.schoolId,
        title: body.title.trim(),
        instructions: body.instructions || '',
        dueAt: body.dueAt ? new Date(body.dueAt).toISOString() : '',
        maxMarks: +body.maxMarks > 0 ? +body.maxMarks : 10,
        expected: String(body.expected || ''),
        published: false,
        createdBy: me.id,
        createdByName: me.name,
        createdAt: iso()
      };
      DB.assignments.push(a);
      pushNotif(
        audienceIds(cs),
        'New assignment',
        `${a.title} (${cs.name})${a.dueAt ? `. Due ${fmtDtShort(a.dueAt)}.` : '.'} Snap your work and submit it in the app.`,
        me.name
      );
      persistDB();
      return res.json({ success: true, assignment: pubA(a) });
    }

    const a = getA();
    if (!sub && req.method === 'GET') {
      const mine = DB.subs.find(x => x.assignment === a._id && x.user === me.id);
      return res.json({
        success: true,
        assignment: { ...pubA(a), course: cnBrief(a.courseId) },
        mine: mine ? { ...mine, score: a.published ? mine.score : null, feedback: a.published ? mine.feedback : '' } : null
      });
    }
    if (!sub && req.method === 'DELETE') {
      requireRole(me, ...TEACH);
      const canDel = a.createdBy === me.id || platNo(me) || (me.role === 'school' && a.schoolId === me.schoolId);
      if (!canDel) fail('Only the person who set this assignment can delete it.', 403);
      DB.assignments = DB.assignments.filter(y => y !== a);
      DB.subs = DB.subs.filter(x => x.assignment !== a._id);
      persistDB();
      return res.json({ success: true });
    }
    if (!sub && req.method === 'PUT') {
      requireRole(me, ...TEACH);
      if (body.expected !== undefined) a.expected = String(body.expected);
      if (+body.maxMarks > 0) a.maxMarks = +body.maxMarks;
      persistDB();
      return res.json({ success: true });
    }
    if (sub === 'submit' && req.method === 'POST') {
      requireRole(me, 'student');
      const imgs = (body.images || []).slice(0, 5);
      if (!imgs.length && !String(body.note || '').trim()) fail('Add at least one photo of your work.');
      const old = DB.subs.find(x => x.assignment === a._id && x.user === me.id);
      if (old && a.published) fail('Results are already published, so this cannot be changed.');
      const sc = schoolOf(a.schoolId || me.schoolId);
      const cs = DB.courses.find(c => c._id === a.courseId);
      if (old) {
        old.images = imgs;
        old.note = body.note || '';
        old.submittedAt = iso();
      } else {
        DB.subs.push({
          _id: uid(),
          assignment: a._id,
          user: me.id,
          images: imgs,
          note: body.note || '',
          session: (sc && sc.session) || '2025/2026',
          semester: (cs && cs.semester) || (sc && sc.semester) || 'first',
          level: me.level || '',
          submittedAt: iso(),
          score: null,
          feedback: ''
        });
      }
      persistDB();
      return res.json({ success: true });
    }
    if (sub === 'submissions' && req.method === 'GET') {
      requireRole(me, ...TEACH);
      const cs = DB.courses.find(x => x._id === a.courseId);
      return res.json({
        success: true,
        assignment: a,
        expected: cs ? audienceIds(cs).length : 0,
        submissions: DB.subs
          .filter(x => x.assignment === a._id)
          .sort((p, r) => r.submittedAt.localeCompare(p.submittedAt))
          .map(x => {
            const u = DB.users.find(y => y.id === x.user) || {};
            return {
              user: x.user,
              name: u.name || 'Deleted user',
              matric: u.matric || '',
              images: x.images,
              note: x.note,
              submittedAt: x.submittedAt,
              score: x.score,
              feedback: x.feedback,
              aiMarked: !!x.aiMarked
            };
          })
      });
    }
    if (sub === 'submissions' && req.method === 'PUT') {
      requireRole(me, ...TEACH);
      const x = DB.subs.find(y => y.assignment === a._id && y.user === segs[3]);
      if (!x) fail('Submission not found.', 404);
      x.score = body.score === '' || body.score == null ? null : Math.max(0, Math.min(+body.score || 0, mx(a)));
      x.feedback = String(body.feedback || '').slice(0, 500);
      x.aiMarked = false;
      persistDB();
      return res.json({ success: true });
    }
    if (sub === 'ai-mark' && req.method === 'POST') {
      requireRole(me, ...TEACH);
      const exp = String(body.expected || a.expected || '').trim();
      if (!exp) fail('Type the expected answer (marking guide) first.');
      if (+body.maxMarks > 0) a.maxMarks = +body.maxMarks;
      a.expected = exp;
      const list = DB.subs.filter(x => x.assignment === a._id && (!body.only || x.user === body.only) && (body.redo || body.only || x.score == null) && x.images && x.images.length);
      if (!list.length) { persistDB(); return res.json({ success: true, marked: 0, message: 'Nothing new to mark.' }); }
      let n = 0;
      for (const x of list) {
        const r = await aiGradeTheoryServer(
          { questionText: a.title + (a.instructions ? '\n' + a.instructions : ''), expectedAnswer: exp, marks: mx(a) },
          x.images,
          x.note || ''
        );
        const f = Math.max(0, Math.min(1, +r.fraction || 0));
        x.score = Math.round(f * mx(a) * 10) / 10;
        x.feedback = String(r.feedback || '').slice(0, 500);
        x.aiMarked = true;
        n++;
      }
      persistDB();
      return res.json({ success: true, marked: n });
    }
    if (sub === 'publish' && req.method === 'POST') {
      requireRole(me, ...TEACH);
      const on = body.published !== false;
      a.published = on;
      if (on) {
        a.publishedAt = iso();
        DB.subs.filter(x => x.assignment === a._id && x.score != null).forEach(x =>
          pushNotif([x.user], `Results published: ${a.title}`, `Your score: ${x.score} / ${mx(a)}${x.feedback ? '. ' + x.feedback : ''}`, me.name)
        );
      }
      persistDB();
      return res.json({ success: true, published: on });
    }
    fail('Endpoint not found.', 404);
  });

  // ---------------- LIVE CLASSES ----------------
  router.get('/live', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    const ids = platNo(me)
      ? (req.query.course ? [String(req.query.course)] : myCourses(me, { scope: 'all' }).map(x => x._id))
      : myCourses(me, { scope: 'all' }).map(x => x._id);
    const live = DB.live
      .filter(l => ids.includes(l.courseId) && (!req.query.course || l.courseId === req.query.course) && !(l.status === 'ended' && Date.now() - +new Date(l.startAt) > 864e5))
      .sort((a, b) => (a.status === 'live' ? 0 : 1) - (b.status === 'live' ? 0 : 1) || a.startAt.localeCompare(b.startAt))
      .map(l => ({ ...l, course: cnBrief(l.courseId) }));
    res.json({ success: true, live });
  });

  router.post('/live', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, ...TEACH);
    const b = req.body || {};
    const ids = platNo(me) ? DB.courses.map(x => x._id) : myCourses(me, { scope: 'all' }).map(x => x._id);
    const cs = DB.courses.find(x => x._id === b.courseId);
    if (!cs || !ids.includes(cs._id)) fail('Choose one of your courses.');
    if (!String(b.title || '').trim()) fail('Give the live class a title.');
    const st = b.startNow ? new Date() : new Date(b.startAt);
    if (isNaN(st.getTime())) fail('Set the start time.');
    const link = String(b.link || '').trim() || `https://meet.jit.si/ehub-${uid()}`;
    if (!isSafeHttpUrl(link)) fail('Meeting link must start with https:// or http://.');

    const l: any = {
      _id: uid(),
      courseId: cs._id,
      schoolId: cs.schoolId,
      title: b.title.trim(),
      startAt: st.toISOString(),
      link,
      status: b.startNow ? 'live' : 'scheduled',
      createdBy: me.id,
      createdByName: me.name
    };
    l.reminders = [
      [12e5, 'Live class in 20 minutes'],
      [3e5, 'Live class in 5 minutes']
    ]
      .map(([d, t]) => ({ at: new Date(+st - Number(d)).toISOString(), title: t, body: `${l.title} (${cs.name}) starts soon. Open the app to join.`, sent: false }))
      .filter(r => +new Date(r.at) > Date.now());
    DB.live.push(l);
    pushNotif(
      audienceIds(cs),
      b.startNow ? 'Live class started' : 'Live class scheduled',
      `${l.title} (${cs.name})${b.startNow ? ' is live now. Tap Join on your dashboard.' : ` on ${fmtDtShort(l.startAt)}.`}`,
      me.name
    );
    persistDB();
    res.json({ success: true, live: l });
  });

  router.put('/live/:id/status', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, ...TEACH);
    const l = DB.live.find(y => y._id === req.params.id);
    if (!l) fail('Live class not found.', 404);
    if (!(l.createdBy === me.id || platNo(me) || (me.role === 'school' && l.schoolId === me.schoolId))) {
      fail('Only the creator or school admin can update this class.', 403);
    }
    const was = l.status;
    l.status = ['live', 'ended', 'scheduled'].includes(req.body?.status) ? req.body.status : l.status;
    const cs = DB.courses.find(x => x._id === l.courseId);
    if (l.status === 'live' && was !== 'live' && cs) {
      pushNotif(audienceIds(cs), 'Live class started', `${l.title} (${cs.name}) is live now. Tap Join on your dashboard.`, me.name);
    }
    persistDB();
    res.json({ success: true, live: l });
  });

  router.delete('/live/:id', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, ...TEACH);
    const l = DB.live.find(y => y._id === req.params.id);
    if (!l) fail('Live class not found.', 404);
    if (!(l.createdBy === me.id || platNo(me) || (me.role === 'school' && l.schoolId === me.schoolId))) {
      fail('Only the person who created this class can delete it.', 403);
    }
    DB.live = DB.live.filter(y => y !== l);
    persistDB();
    res.json({ success: true });
  });

  // ---------------- ADMIN & LECTURER ROUTES ----------------
  const mkTeamUser = async (role: string, body: any, me: any) => {
    const { name, email, phone, password } = body || {};
    if (!name || !email || !password) fail('Name, email and password are required.');
    if (!pwOk(password)) fail(PW_MSG);
    const em = String(email).toLowerCase().trim();
    if (DB.users.some(u => u.email && u.email.toLowerCase() === em)) fail('An account with this email already exists.');
    const u = {
      id: uid(),
      name: String(name).trim(),
      email: em,
      phone: phone || '',
      role,
      isActive: true,
      createdAt: iso(),
      schoolId: body.schoolId || (me && me.schoolId) || undefined,
      ph: hashPasswordScrypt(password)
    };
    DB.users.push(u);
    persistDB();
    return u;
  };

  router.post('/admin/create-admin', async (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, 'masterAdmin');
    res.json({ success: true, user: safeUser(await mkTeamUser('admin', req.body, me)) });
  });

  router.post('/admin/create-staff', async (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, ...ADM);
    res.json({ success: true, user: safeUser(await mkTeamUser('staff', req.body, me)) });
  });

  router.get('/admin/results', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, ...STAFF, 'school');
    const U = (id: string) => DB.users.find(u => u.id === id) || { name: 'Deleted user', email: '', role: 'student', matric: '', schoolId: '' };
    const practice = DB.results
      .filter(r => !me.schoolId || U(r.user).schoolId === me.schoolId)
      .filter(r => me.role !== 'staff' || U(r.user).role === 'student')
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(r => ({
        name: U(r.user).name,
        matric: U(r.user).matric || '',
        email: U(r.user).email,
        course: (nm(DB.courses, r.course) || { name: '-' }).name,
        topic: (nm(DB.topics, r.topic) || { name: '-' }).name,
        mode: r.mode,
        at: r.createdAt,
        score: r.marksScored,
        total: r.totalMarks,
        pct: r.percentage
      }));
    const quizzes = DB.quizzes
      .filter(z => (!me.schoolId || z.schoolId === me.schoolId) && (z.published || z.createdBy === me.id || platNo(me) || me.role === 'school'))
      .map(z => ({
        title: z.title,
        startAt: z.startAt,
        published: z.published,
        total: z.questions.reduce((s: number, q: any) => s + q.marks, 0),
        rows: quizRows(z)
      }));
    res.json({ success: true, practice, quizzes });
  });

  router.put('/admin/landing', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    if (!platNo(me)) fail('Only platform admins can change this.', 403);
    DB.settings = DB.settings || {};
    const body = req.body || {};
    DB.settings.contact = Object.fromEntries(
      ['email', 'phone', 'whatsapp', 'address', 'hours'].map(k => [k, String(body[k] || '').trim().slice(0, 200)])
    );
    if (Array.isArray(body.slides)) {
      DB.settings.slides = body.slides.filter((x: unknown) => typeof x === 'string' && /^data:image\//.test(x) && x.length < 900000).slice(0, 4);
    }
    if (+body.slideSeconds >= 3) DB.settings.slideSeconds = Math.min(60, Math.floor(+body.slideSeconds));
    persistDB();
    res.json({ success: true });
  });

  router.get('/admin/emails', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    if (!platNo(me)) fail('Only platform admins can send platform-wide emails.', 403);
    const rs = String(req.query.roles || '').split(',').filter(Boolean);
    const seen = new Set<string>();
    const list = DB.users
      .filter(u => u.isActive && u.role !== 'masterAdmin' && rs.includes(u.role) && (!req.query.school || u.schoolId === req.query.school) && (!req.query.faculty || u.facultyId === req.query.faculty))
      .filter(u => {
        const e = String(u.email || '').toLowerCase();
        if (!e || seen.has(e)) return false;
        seen.add(e);
        return true;
      })
      .map(u => ({ name: u.name, email: u.email, role: u.role, school: (schoolOf(u.schoolId) || {}).name || '' }));
    res.json({ success: true, count: list.length, recipients: list, log: (DB.mails || []).slice(-12).reverse() });
  });

  router.post('/admin/mail-log', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, 'masterAdmin', 'admin');
    DB.mails = DB.mails || [];
    DB.mails.push({
      _id: uid(),
      subject: String(req.body?.subject || '').slice(0, 160),
      audience: String(req.body?.audience || '').slice(0, 200),
      count: +req.body?.count || 0,
      method: String(req.body?.method || ''),
      at: iso(),
      by: me.name
    });
    if (DB.mails.length > 60) DB.mails = DB.mails.slice(-60);
    persistDB();
    res.json({ success: true });
  });

  router.get('/admin/analytics', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, 'staff', ...SCH);
    const RS = DB.results.filter(r => !me.schoolId || ((DB.users.find(u => u.id === r.user) || {}).schoolId === me.schoolId));
    const now = Date.now();
    const wk = now - 7 * 864e5;
    const ld = (x: string | Date) => new Date(x).toLocaleDateString('en-CA');
    const days: Array<{ label: string; count: number }> = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(now - i * 864e5);
      const k = ld(d);
      days.push({ label: d.toLocaleDateString(undefined, { weekday: 'short' }), count: RS.filter(r => ld(r.createdAt) === k).length });
    }
    const cnt = (r: string) => DB.users.filter(u => u.role === r && (!me.schoolId || u.schoolId === me.schoolId)).length;
    const bc: Record<string, { e: number; t: number }> = {};
    const cn = (id: string) => (nm(DB.courses, id) || { name: 'Deleted course' }).name;
    RS.forEach(r => {
      const n = cn(r.course);
      bc[n] = bc[n] || { e: 0, t: 0 };
      bc[n].e++;
      bc[n].t += r.percentage;
    });
    res.json({
      success: true,
      users: { student: cnt('student'), staff: cnt('staff'), admin: cnt('admin') + cnt('masterAdmin') },
      totalExams: RS.length,
      avgScore: RS.length ? Math.round((RS.reduce((a, r) => a + r.percentage, 0) / RS.length) * 10) / 10 : 0,
      activeWeek: new Set(RS.filter(r => +new Date(r.createdAt) > wk).map(r => r.user)).size,
      daily: days,
      courses: Object.entries(bc).map(([name, v]) => ({ name, exams: v.e, avg: v.t / v.e })).sort((a, b) => b.exams - a.exams),
      recent: [...RS].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 8).map(r => ({
        user: (DB.users.find(u => u.id === r.user) || { name: 'Deleted user' }).name,
        course: cn(r.course),
        pct: r.percentage,
        at: r.createdAt
      }))
    });
  });

  router.get('/admin/users/:id/profile', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, 'staff', 'dean', 'lecturer', ...SCH);
    const t = DB.users.find(u => u.id === req.params.id);
    if (!t) fail('User not found.', 404);
    if (me.schoolId && t.schoolId !== me.schoolId) fail('That person is not in your school.', 403);
    if (me.role === 'dean' && t.facultyId !== me.facultyId) fail('That person is not in your faculty.', 403);

    const sc = schoolOf(t.schoolId);
    const deptName = sc ? (deptOf(sc, t.departmentId)?.d?.name || 'General') : 'General';

    if (me.role === 'lecturer') {
      const myQuizzes = DB.quizzes.filter(z => z.createdBy === me.id);
      const myQuizIds = new Set(myQuizzes.map(z => z._id));
      const myAttempts = DB.qa.filter(a => a.user === t.id && a.submittedAt && myQuizIds.has(a.quiz));
      const myPractice = DB.results.filter(r => r.user === t.id && (r.createdBy === me.id || myQuizIds.has(r.quizId)));

      const quizResList = myAttempts.map(a => {
        const z = myQuizzes.find(x => x._id === a.quiz) || {};
        const c = DB.courses.find(x => x._id === z.courseId) || {};
        const pct = a.total ? Math.round((a.score / a.total) * 10000) / 100 : 0;
        return {
          _id: a._id,
          quizId: z._id,
          course: { _id: c._id || '', name: c.name || z.title },
          topic: { _id: '', name: z.title || 'Class Test' },
          mode: 'test',
          marksScored: a.score,
          totalMarks: a.total,
          percentage: pct,
          session: a.session || z.session || '',
          semester: a.semester || z.semester || '',
          level: a.level || t.level || '',
          createdAt: a.submittedAt || a.startedAt || iso()
        };
      });

      const combined = [...myPractice.map(({ answers, ...r }) => ({ ...r, course: nm(DB.courses, r.course), topic: nm(DB.topics, r.topic) })), ...quizResList]
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      const total = combined.length;
      const avg = total ? Math.round((combined.reduce((acc, r) => acc + r.percentage, 0) / total) * 10) / 10 : 0;
      const byCourseMap: Record<string, { count: number; totalPct: number }> = {};
      combined.forEach(r => {
        const cname = (r.course && r.course.name) || 'Course Test';
        byCourseMap[cname] = byCourseMap[cname] || { count: 0, totalPct: 0 };
        byCourseMap[cname].count++;
        byCourseMap[cname].totalPct += r.percentage;
      });
      const byCourse = Object.entries(byCourseMap).map(([name, v]) => ({ name, count: v.count, avg: Math.round((v.totalPct / v.count) * 10) / 10 }));
      const trend = [...combined].reverse().slice(-12).map((r, i) => ({ label: (r.course && r.course.name) || `Test ${i + 1}`, percentage: r.percentage }));
      return res.json({
        success: true,
        user: { ...safeUser(t), departmentName: deptName },
        perf: { totalExamsTaken: total, overallAverage: avg, byCourse, trend },
        results: combined,
        isLecturerScope: true,
        lecturerName: me.name
      });
    }

    const { filtered } = getStudentRecordsForUser(t.id, {});
    res.json({
      success: true,
      user: { ...safeUser(t), departmentName: deptName },
      perf: perfForUser(t.id, {}),
      results: filtered
    });
  });

  router.get('/admin/users', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, 'staff', 'dean', ...SCH);
    const schoolFilter = String(req.query.school || '');
    const roleFilter = String(req.query.role || '');
    const us = DB.users
      .filter(u =>
        (!me.schoolId || u.schoolId === me.schoolId) &&
        (!schoolFilter || u.schoolId === schoolFilter) &&
        (me.schoolId ? !['masterAdmin', 'school'].includes(u.role) : true) &&
        (me.role !== 'dean' || (u.facultyId === me.facultyId && ['student', 'lecturer'].includes(u.role))) &&
        (!roleFilter || u.role === roleFilter)
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    res.json({ success: true, count: us.length, users: us.map(safeUser) });
  });

  router.put('/admin/users/:id/status', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, ...SCH);
    const t = DB.users.find(u => u.id === req.params.id);
    if (!t) fail('User not found.', 404);
    if (me.schoolId && t.schoolId !== me.schoolId) fail('That person is not in your school.', 403);
    if (me.role === 'school' && !['student', 'lecturer'].includes(t.role)) fail('You can only manage students and lecturers.', 403);
    if (t.role === 'masterAdmin') fail('The Master Admin account cannot be changed.', 403);
    if (me.role === 'admin' && t.role === 'admin') fail('Admins cannot modify other admin accounts. Only Master Admin can.', 403);
    t.isActive = !!req.body?.isActive;
    persistDB();
    res.json({ success: true, user: safeUser(t) });
  });

  router.delete('/admin/users/:id', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, ...SCH);
    const t = DB.users.find(u => u.id === req.params.id);
    if (!t) fail('User not found.', 404);
    if (me.schoolId && t.schoolId !== me.schoolId) fail('That person is not in your school.', 403);
    if (me.role === 'school' && !['student', 'lecturer'].includes(t.role)) fail('You can only manage students and lecturers.', 403);
    if (t.role === 'masterAdmin') fail('The Master Admin account cannot be changed.', 403);
    if (me.role === 'admin' && t.role === 'admin') fail('Admins cannot modify other admin accounts. Only Master Admin can.', 403);
    DB.users = DB.users.filter(u => u !== t);
    persistDB();
    res.json({ success: true });
  });

  router.get('/lecturer/students', (req: Request, res: Response) => {
    const me = getAuthUser(req);
    requireRole(me, 'lecturer');
    const myCourseIds = me.courseIds || [];
    const myCourseObjs = DB.courses.filter(c => myCourseIds.includes(c._id));
    const myDeptIds = new Set(myCourseObjs.flatMap(c => c.departmentIds || (c.departmentId ? [c.departmentId] : [])));
    const sc = schoolOf(me.schoolId);
    const cleanDeptName = (deptId: string) => {
      if (!sc) return 'General';
      return deptOf(sc, deptId)?.d?.name || 'General';
    };
    const students = DB.users
      .filter(u => u.role === 'student' && u.schoolId === me.schoolId && (
        (u.courseIds && u.courseIds.some((cid: string) => myCourseIds.includes(cid))) ||
        (u.departmentId && myDeptIds.has(u.departmentId)) ||
        myCourseIds.length === 0
      ))
      .map(u => {
        const tests = DB.qa.filter(a => a.user === u.id && a.submittedAt && DB.quizzes.some(z => z._id === a.quiz && z.createdBy === me.id));
        const avgScore = tests.length ? Math.round(tests.reduce((acc, t) => acc + (t.total ? (t.score / t.total) * 100 : 0), 0) / tests.length) : null;
        const studentCourses = (u.courseIds || []).map((cid: string) => (nm(DB.courses, cid) || {}).name).filter(Boolean);
        return {
          id: u.id,
          name: u.name,
          matric: u.matric || 'N/A',
          email: u.email || '',
          phone: u.phone || '',
          departmentId: u.departmentId || '',
          departmentName: cleanDeptName(u.departmentId),
          level: u.level || '100',
          courses: studentCourses,
          testsTaken: tests.length,
          avgScore
        };
      });
    res.json({ success: true, students });
  });

  // JSON error handler for API router
  router.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    const status = err?.status || 500;
    const payload: any = { success: false, error: err?.message || 'Unexpected server error.' };
    if (err?.schools) payload.schools = err.schools;
    res.status(status).json(payload);
  });

  return router;
}
