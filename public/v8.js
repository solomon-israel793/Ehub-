// ===== v8: semesters, deans, ranks, e-mail, question bank, exam cancel, loading, school page =====
(function () {
  const raw = api; let n = 0, tm = null;
  const bar = () => document.getElementById('topbar') || (() => { const d = document.createElement('div'); d.id = 'topbar'; document.body.appendChild(d); return d; })();
  api = async function (path, o) {
    n++; clearTimeout(tm); tm = setTimeout(() => { if (n > 0) bar().classList.add('on'); }, 120);
    const auth = /^\/auth\/(login|register)/.test(path), t0 = Date.now(); if (auth) showBusy(path.includes('register') ? 'Creating your account…' : 'Signing you in…');
    try { return await raw(path, o); } finally { n--; if (!n) { clearTimeout(tm); bar().classList.remove('on'); } if (auth) setTimeout(hideBusy, Math.max(0, 450 - (Date.now() - t0))); }
  };
})();
const RANK_OPTS = ['Professor', 'Reader', 'Senior Lecturer', 'Lecturer'];
const roleTag = u => u.role === 'lecturer' ? (u.rank || 'Lecturer') : u.role === 'dean' ? 'Dean' : roleLabel(u.role);
const pubSchoolOf = id => (state.pubSchools || []).find(x => x._id === id);
function facultyOf(u) { const s = pubSchoolOf(u.schoolId); return s ? (s.faculties || []).find(f => f._id === u.facultyId) : null; }
const semLabel = sid => { const s = pubSchoolOf(sid); return s ? ' · ' + ((s.semester || 'first') === 'first' ? 'First' : 'Second') + ' semester' : ''; };
const unitsLabel = c => (c.units != null ? c.units + ' unit' + (c.units === 1 ? '' : 's') : '') + (c.semester ? (c.units != null ? ' · ' : '') + (c.semester === 'first' ? 'First' : 'Second') + ' semester' : '');
document.addEventListener('toggle', e => { const d = e.target; if (d && d.dataset && d.dataset.k) (state.fo = state.fo || {})[d.dataset.k] = d.open; }, true);
const fold = (title, count, inner, open) => `<details class="fold card" data-k="${esc(title)}"${open || (state.fo && state.fo[title]) ? ' open' : ''}><summary><span>${title}</span><b>${count}</b></summary><div class="foldin">${inner}</div></details>`;
function infoDlg(html) { const d = document.createElement('div'); d.className = 'dlg'; d.innerHTML = `<div class="dlg-box wide">${html}</div>`; document.body.appendChild(d); return d; }
// ---------- exam: cancel button, theory bar ----------
function examExtras() {
  const s = state.examSession; if (state.view !== 'examTaking' || !s) return; const screen = document.getElementById('screen');
  if (!screen.querySelector('.cancelrow')) { const r = document.createElement('div'); r.className = 'cancelrow'; r.innerHTML = '<button class="btn btn-sm btn-outline" id="cancelExam">Cancel exam</button>'; screen.insertBefore(r, screen.firstChild); r.querySelector('#cancelExam').onclick = cancelExam; }
  if (s.sessionId && !screen.querySelector('.paperbar')) {
    const bar = document.createElement('div'); bar.className = 'paperbar';
    bar.innerHTML = `<div style="flex:1 1 220px"><b>Theory exam</b><br><small class="muted">Closes at ${new Date(s.deadline).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}. You can leave and come back before then.</small></div><button class="btn btn-sm btn-primary" id="paperBtn">Download question paper (PDF)</button>`;
    screen.insertBefore(bar, screen.children[2] || null); document.getElementById('paperBtn').onclick = downloadPaper;
  }
}
function cancelExam() {
  const s = state.examSession, quiz = !!state.quizMode, theory = !!(s && s.sessionId);
  const msg = quiz ? 'Leave this quiz? Your time keeps running. You can come back and resume it from Quizzes until it ends.' : theory ? 'Leave this theory exam? Your time keeps running. You can resume it from your dashboard until the time is up.' : 'Cancel this exam? Your answers will not be saved.';
  confirmBox(msg, quiz || theory ? 'Leave' : 'Cancel exam', () => { clearInterval(timerInterval); state.examSession = null; state.quizMode = null; state.examAnswers = {}; if (quiz) openQuizzes(); else go('dashboard'); });
}
// ---------- question bank (collapsed list, edit, delete) ----------
async function loadManage() {
  const box = document.getElementById('manage'); if (!box) return;
  try {
    const q = (await api('/questions')).questions; box.className = '';
    box.innerHTML = `<div class="qsum"><b>${q.length}</b> question${q.length === 1 ? '' : 's'} on file</div><button class="btn btn-outline" id="openBank"><i class="ic ic-bank"></i>View, edit or delete questions</button><details class="fold" style="margin-top:10px"><summary><span>Courses</span><b>${state.courses.length}</b></summary>${state.courses.map(c => `<div class="mrow"><span>${esc(c.name)}</span><button class="btn btn-sm btn-danger" data-delc="${c._id}">Delete</button></div>`).join('') || '<p class="muted">No courses.</p>'}</details>`;
    document.getElementById('openBank').onclick = openBank;
    box.querySelectorAll('[data-delc]').forEach(b => arm(b, async () => { try { await api(`/courses/${b.dataset.delc}`, { method: 'DELETE' }); await loadCoreData(); render(); } catch (e) { alert(e.message); } }));
  } catch (e) { box.textContent = e.message; }
}
const QTYPES = { mcq: 'Multiple choice', gap: 'Fill in the gap', theory: 'Theory', subjective: 'Short answer' };
async function openBank() { state.bank = { all: null, course: '', type: '', q: '', page: 0 }; go('qbank'); try { state.bank.all = (await api('/questions')).questions; } catch (e) { state.bank.all = []; alert(e.message); } if (state.view === 'qbank') render(); }
function bankRows() { const b = state.bank, t = b.q.toLowerCase(); return b.all.filter(x => (!b.course || x.courseName === b.course) && (!b.type || x.type === b.type) && (!t || (x.questionText + ' ' + x.topicName).toLowerCase().includes(t))); }
function renderQBank() {
  const b = state.bank; if (!b.all) return '<div class="top-header"><div><h1>Question bank</h1></div></div><div class="loading">Loading…</div>';
  const rows = bankRows(), per = 12, pages = Math.max(1, Math.ceil(rows.length / per)); if (b.page >= pages) b.page = pages - 1;
  const courses = [...new Set(b.all.map(x => x.courseName))].sort();
  return `<div class="top-header"><div><div class="eyebrow">Courses and questions</div><h1>Question bank</h1></div></div>
  <div class="card"><div class="field"><label>Search</label><input id="qbS" value="${esc(b.q)}" placeholder="Words in the question or topic" /></div><div style="display:flex;gap:8px;flex-wrap:wrap"><select id="qbC" style="flex:1 1 150px"><option value="">All courses</option>${courses.map(c => `<option ${c === b.course ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select><select id="qbT" style="flex:1 1 150px"><option value="">All types</option>${Object.entries(QTYPES).map(([k, v]) => `<option value="${k}" ${k === b.type ? 'selected' : ''}>${v}</option>`).join('')}</select></div></div>
  <p class="muted">${rows.length} question${rows.length === 1 ? '' : 's'}</p>
  ${rows.slice(b.page * per, b.page * per + per).map(x => `<div class="card qrow"><div class="qtxt">${esc(x.questionText.slice(0, 160))}${x.questionText.length > 160 ? '…' : ''}</div><small class="muted">${esc(x.courseName)} · ${esc(x.topicName)} · ${QTYPES[x.type] || x.type} · ${x.marks} mark${x.marks === 1 ? '' : 's'}</small><div style="display:flex;gap:8px;margin-top:8px"><button class="btn btn-sm btn-outline" data-qe="${x._id}">Edit</button><button class="btn btn-sm btn-danger" data-qd2="${x._id}">Delete</button></div></div>`).join('') || '<div class="empty-state">No questions match.</div>'}
  <div class="pager"><button class="btn btn-sm btn-outline" id="qbP" ${b.page ? '' : 'disabled'}>Previous</button><span class="muted">Page ${b.page + 1} of ${pages}</span><button class="btn btn-sm btn-outline" id="qbN" ${b.page + 1 < pages ? '' : 'disabled'}>Next</button></div>
  <button class="btn btn-ghost" id="backBtn">‹ Back</button>`;
}
function wireQBank() {
  const b = state.bank; if (!b.all) return; const $ = id => document.getElementById(id); $('backBtn').onclick = () => go('adminContent');
  const s = $('qbS'); s.oninput = () => { b.q = s.value; b.page = 0; render(); const n = $('qbS'); n.focus(); n.setSelectionRange(99, 99); };
  $('qbC').onchange = e => { b.course = e.target.value; b.page = 0; render(); }; $('qbT').onchange = e => { b.type = e.target.value; b.page = 0; render(); };
  $('qbP').onclick = () => { b.page--; render(); }; $('qbN').onclick = () => { b.page++; render(); };
  document.querySelectorAll('[data-qd2]').forEach(x => x.onclick = () => confirmBox('Delete this question for good?', 'Delete', async () => { try { await api('/questions/' + x.dataset.qd2, { method: 'DELETE' }); b.all = b.all.filter(y => y._id !== x.dataset.qd2); toast('Deleted'); render(); } catch (e) { alert(e.message); } }));
  document.querySelectorAll('[data-qe]').forEach(x => x.onclick = () => editQuestion(b.all.find(y => y._id === x.dataset.qe)));
}
function editQuestion(q) {
  const mcq = q.type === 'mcq', d = infoDlg(`<h3>Edit question</h3><p class="muted" style="margin:0 0 8px">${esc(q.courseName)} · ${QTYPES[q.type] || q.type}</p><div class="field"><label>Question</label><textarea id="eqT" rows="3">${esc(q.questionText)}</textarea></div>
    ${mcq ? `${[0, 1, 2, 3].map(i => `<div class="field"><label>Option ${'ABCD'[i]}</label><input class="eqO" value="${esc(q.options[i] || '')}" /></div>`).join('')}<div class="field"><label>Correct option</label><select id="eqC">${[0, 1, 2, 3].map(i => `<option value="${i}" ${q.options[i] === q.correctAnswer ? 'selected' : ''}>${'ABCD'[i]}</option>`).join('')}</select></div>` : `<div class="field"><label>Expected answer</label><textarea id="eqA" rows="3">${esc(q.expectedAnswer || '')}</textarea></div>`}
    <div class="field"><label>Explanation (optional)</label><input id="eqE" value="${esc(q.explanation || '')}" /></div><div class="field"><label>Marks</label><input id="eqM" type="number" min="1" value="${q.marks}" /></div><div id="eqMsg"></div>
    <div style="display:flex;gap:10px;margin-top:10px"><button class="btn btn-outline" id="eqX" style="flex:1">Cancel</button><button class="btn btn-primary" id="eqS" style="flex:1">Save</button></div>`);
  d.querySelector('#eqX').onclick = () => d.remove();
  d.querySelector('#eqS').onclick = async () => {
    const body = { questionText: d.querySelector('#eqT').value, explanation: d.querySelector('#eqE').value, marks: d.querySelector('#eqM').value };
    if (mcq) { body.options = [...d.querySelectorAll('.eqO')].map(i => i.value.trim()); body.correctAnswer = body.options[Number(d.querySelector('#eqC').value)]; } else body.expectedAnswer = d.querySelector('#eqA').value;
    try { const r = await api('/questions/' + q._id, { method: 'PUT', body }); Object.assign(q, r.question); d.remove(); toast('Question updated'); render(); } catch (e) { d.querySelector('#eqMsg').innerHTML = `<div class="error-box">${esc(e.message)}</div>`; }
  };
}
// ---------- school page (semester, deans, lecturers with ranks, courses with units) ----------
function renderSchool() {
  const d = state.sd; if (!d) return '<div class="loading">Loading…</div>';
  const s = d.school, uni = s.type === 'university', depts = s.faculties.flatMap(f => f.departments.map(x => ({ ...x, fname: f.name }))), lv = uni ? ['100', '200', '300', '400', '500'] : ['ND1', 'ND2', 'HND'], master = isPlat(), sem = s.semester || 'first', fname = id => (s.faculties.find(f => f._id === id) || {}).name || '';
  const facs = s.faculties.map(f => { const dn = (d.deans || []).find(x => x.facultyId === f._id); return `<div class="mrow"><span><b>${esc(f.name)}</b>${f.departments.map(x => `<small class="muted">${esc(x.name)}${uni ? ' · ' + x.years + ' years' : ''}</small>`).join('')}<small class="muted">Dean: ${dn ? esc(dn.name) + ' (' + esc(dn.email) + ')' : 'no dean account yet'}</small></span><span class="rowbtns"><button class="btn btn-sm btn-outline" data-dean="${f._id}">${dn ? 'Edit dean' : 'Add dean'}</button><button class="btn btn-sm btn-danger" data-df="${f._id}">Delete</button></span></div>`; }).join('') || '<p class="muted">None yet.</p>';
  const addFac = `<details class="fold in"><summary>Add a faculty or department</summary><div class="field"><label>Add a faculty</label><div style="display:flex;gap:8px"><input id="nfName" placeholder="Faculty name" /><button class="btn btn-primary" id="nfGo">Add</button></div></div><div class="field"><label>Add a department</label><select id="ndF">${s.faculties.map(f => `<option value="${f._id}">${esc(f.name)}</option>`).join('')}</select><input id="ndName" placeholder="Department name" style="margin-top:6px" />${uni ? '<select id="ndY" style="margin-top:6px"><option value="4">4 years (100 to 400 level)</option><option value="5">5 years (100 to 500 level)</option></select>' : ''}<button class="btn btn-primary" id="ndGo" style="margin-top:6px">Add department</button></div><p class="muted">Many at once: use FACULTY: and DEPT: lines (DEPT: Name | 4 or 5).</p><textarea id="stBulk" rows="5" placeholder="FACULTY: Science&#10;DEPT: Chemistry | 4"></textarea><button class="btn btn-sm btn-accent" id="stGo">Add all</button><div id="stMsg"></div></details>`;
  const crs = d.courses.map(c => { const dp = (c.departmentIds && c.departmentIds.length ? c.departmentIds : (c.departmentId ? [c.departmentId] : [])).map(i => depts.find(x => x._id === i)).filter(Boolean); return `<div class="mrow"><span><b>${esc(c.code || c.name)}</b> ${esc(c.title || '')}<small class="muted">${dp.length ? dp.map(x => esc(x.name)).join(', ') : 'All departments'} · ${c.level || 'All levels'}</small><small class="muted">${unitsLabel(c)}</small></span><button class="btn btn-sm btn-danger" data-dc="${c._id}">Delete</button></div>`; }).join('') || '<p class="muted">No courses yet.</p>';
  const addCrs = `<details class="fold in"><summary>Add a course</summary><div class="field"><label>Course code</label><input id="ncCode" placeholder="CHM 201" /></div><div class="field"><label>Course title</label><input id="ncTitle" placeholder="Organic Chemistry" /></div><div class="two"><div class="field"><label>Units</label><input id="ncUnits" type="number" min="0" max="12" value="3" /></div><div class="field"><label>Semester</label><select id="ncSem"><option value="first" ${sem === 'first' ? 'selected' : ''}>First semester</option><option value="second" ${sem === 'second' ? 'selected' : ''}>Second semester</option></select></div></div><div class="field"><label>Departments offering this course</label><label class="pick"><input type="checkbox" id="ncAll" checked /> All departments</label><div id="ncDeps" class="cbgrid hidden">${depts.map(x => `<label class="pick"><input type="checkbox" class="ncDc" value="${x._id}" /> ${esc(x.name)}</label>`).join('')}</div><small class="muted">Untick "All departments" to choose one or more departments.</small></div><div class="field"><label>Level (optional)</label><select id="ncL"><option value="">All levels</option>${lv.map(x => `<option>${x}</option>`).join('')}</select></div><button class="btn btn-primary" id="ncGo">Add course</button><p class="muted" style="margin-top:12px">Many courses: one per line: CODE | Title | Department(s) | Level | Semester | Units. Separate several departments with / . Leave the department empty for all.</p><textarea id="ncBulk" rows="5" placeholder="CHM 201 | Organic Chemistry | Chemistry / Biochemistry | 200 | first | 3"></textarea><button class="btn btn-sm btn-accent" id="ncBGo">Add all</button><div id="ncMsg"></div></details>`;
  const lecs = d.lecturers.map(l => `<div class="mrow"><span><b>${esc(l.name)}</b> <span class="tag">${esc(l.rank || 'Lecturer')}</span><small class="muted">${esc(l.email)}${fname(l.facultyId) ? ' · ' + esc(fname(l.facultyId)) : ''}</small><small class="muted">${l.courseIds.map(i => { const c = d.courses.find(x => x._id === i); return c ? esc(c.code || c.name) : ''; }).join(', ') || 'No approved courses yet'}</small></span><button class="btn btn-sm btn-outline" data-lc="${l.id}">Edit</button></div>`).join('') || '<p class="muted">No lecturers yet.</p>';
  const addLec = `<details class="fold in"><summary>Create a lecturer account</summary><div class="field"><label>Name</label><input id="lcName" /></div><div class="field"><label>Email</label><input id="lcEmail" type="email" /></div><div class="field"><label>Phone</label><input id="lcPhone" /></div><div class="field"><label>Password</label><input id="lcPass" type="password" /><small class="muted">Capital letter, small letter, number, special character, 6 or more characters.</small></div><div class="two"><div class="field"><label>Rank</label><select id="lcRank">${RANK_OPTS.map(r => `<option ${r === 'Lecturer' ? 'selected' : ''}>${r}</option>`).join('')}</select></div><div class="field"><label>Faculty</label><select id="lcFac">${s.faculties.map(f => `<option value="${f._id}">${esc(f.name)}</option>`).join('')}</select></div></div><div class="field"><label>Approve courses for this lecturer</label><div class="cbgrid">${d.courses.map(c => `<label class="pick"><input type="checkbox" class="lcC" value="${c._id}" /> ${esc(c.name)}</label>`).join('') || '<small class="muted">Add courses first.</small>'}</div></div><div id="lcMsg"></div><button class="btn btn-accent" id="lcGo">Create lecturer</button></details>`;
  return `<div class="top-header"><div style="display:flex;gap:12px;align-items:center">${schLogo(s, 56)}<div><div class="eyebrow">${TYPE_LABEL[s.type]}</div><h1>${esc(s.name)}</h1></div></div></div>
  <div class="perf-panel"><div class="tiles">${[[d.students, 'Students'], [d.lecturers.length, 'Lecturers'], [d.courses.length, 'Courses'], [s.faculties.length, 'Faculties']].map(x => `<div class="tile"><b>${x[0]}</b><small>${x[1]}</small></div>`).join('')}</div></div>
  <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px;"><button class="btn btn-outline" id="scStudents" style="flex:1;"><i class="ic ic-users"></i>View students and lecturers</button><button class="btn btn-outline" id="scCalendar" style="flex:1;"><i class="ic ic-calendar"></i>Academic Session Calendar</button></div>
  <div class="card"><h3><i class="ic ic-calendar"></i>Academic Session &amp; Semester</h3><p class="muted">Active session: <b>${esc(s.session || '2025/2026')}</b> · <b>${sem === 'first' ? 'First' : 'Second'} Semester</b>. Declaring a new session starts First Semester and automatically promotes every active student to the next level while preserving all past courses &amp; records.</p><div class="seg"><label class="segb ${sem === 'first' ? 'on' : ''}"><input type="radio" name="semR" value="first" ${sem === 'first' ? 'checked' : ''} />First semester</label><label class="segb ${sem === 'second' ? 'on' : ''}"><input type="radio" name="semR" value="second" ${sem === 'second' ? 'checked' : ''} />Second semester</label></div><div class="field"><label>Academic Session</label><input id="semSes" value="${esc(s.session || '2025/2026')}" placeholder="2026/2027" /></div><div style="display:flex;gap:8px;flex-wrap:wrap;"><button class="btn btn-primary" id="semGo">Save / Declare Semester</button><button class="btn btn-accent" id="newSessionBtn">Declare New Session &amp; Promote Students</button></div>${(s.sessionsHistory || []).length ? `<div style="margin-top:10px;border-top:1px solid var(--border);padding-top:8px;"><small class="muted"><b>Previous Declared Sessions:</b> ${(s.sessionsHistory || []).map(h => esc(h.session)).join(', ')}</small></div>` : ''}</div>
  ${fold('Faculties, departments and deans', s.faculties.length, facs + addFac)}
  ${fold('Courses', d.courses.length, `<button class="btn btn-outline" id="scViewCourses" style="width:100%"><i class="ic ic-books"></i>View, search and edit all ${d.courses.length} courses</button>` + addCrs)}
  ${fold('Lecturers', d.lecturers.length, lecs + addLec)}
  ${master ? fold('My admin and staff for this school', d.team.length, `${d.team.map(t => `<div class="mrow"><span><b>${esc(t.name)}</b><small class="muted">${roleLabel(t.role)} · ${esc(t.email)}</small></span></div>`).join('') || '<p class="muted">None yet.</p>'}<div class="field"><label>Role</label><select id="tmRole"><option value="admin">Admin (controls this whole school for you)</option><option value="staff">Staff</option></select></div><div class="field"><label>Name</label><input id="tmName" /></div><div class="field"><label>Email</label><input id="tmEmail" type="email" /></div><div class="field"><label>Phone</label><input id="tmPhone" /></div><div class="field"><label>Password</label><input id="tmPass" type="password" /></div><div id="tmMsg"></div><button class="btn btn-accent" id="tmGo">Create account</button>`) + '<button class="btn btn-danger" id="scDel">Delete this school</button>' : ''}
  <button class="btn btn-ghost" id="backBtn">‹ Back</button>`;
}
function wireSchool() {
  const d = state.sd; if (!d) return; const sid = d.school._id, $ = id => document.getElementById(id), msg = (id, t) => { $(id).innerHTML = `<div class="error-box">${t}</div>`; };
  const call = async (path, method, body, then) => { try { const r = await api(path, { method, body }); await then(r); } catch (e) { alert(e.message); } };
  $('backBtn').onclick = () => isPlat() ? openSchools() : go('dashboard'); $('scStudents').onclick = () => openUsers(sid);
  if ($('scCalendar')) $('scCalendar').onclick = () => typeof openCalendar === 'function' ? openCalendar(sid) : go('calendar');
  document.querySelectorAll('input[name=semR]').forEach(r => r.onchange = () => document.querySelectorAll('.segb').forEach(l => l.classList.toggle('on', l.querySelector('input').checked)));
  $('semGo').onclick = () => call(`/schools/${sid}/semester`, 'PUT', { semester: document.querySelector('input[name=semR]:checked').value, session: $('semSes').value }, async () => { toast('Semester declared. Students were notified.'); await loadPub(); await loadSchool(); });
  if ($('newSessionBtn')) $('newSessionBtn').onclick = () => {
    const curSes = d.school.session || '2025/2026';
    const m = curSes.match(/^(\d{4})\s*\/\s*(\d{4})$/);
    const suggested = m ? `${Number(m[1]) + 1}/${Number(m[2]) + 1}` : ($('semSes').value.trim() !== curSes ? $('semSes').value.trim() : `${new Date().getFullYear()}/${new Date().getFullYear() + 1}`);
    const w = infoDlg(`<h3>Declare New Academic Session</h3><p class="muted">Starting a new session ends <b>${esc(curSes)}</b>, begins <b>First Semester</b>, and automatically promotes every student in ${esc(d.school.name)} to the next level (final-year students move to Graduated). Students keep full access to past results, materials, and practice exams.</p><div class="field"><label>New Session Name</label><input id="nsName" value="${esc(suggested)}" placeholder="e.g. 2026/2027" /></div><div style="display:flex;gap:10px;margin-top:12px;"><button class="btn btn-outline" id="nsX" style="flex:1;">Cancel</button><button class="btn btn-primary" id="nsGo" style="flex:1;">Confirm &amp; Promote</button></div>`);
    w.querySelector('#nsX').onclick = () => w.remove();
    w.querySelector('#nsGo').onclick = async () => {
      const nextSes = w.querySelector('#nsName').value.trim();
      if (!nextSes) return alert('Enter the new session name.');
      w.remove();
      showBusy('Promoting students & declaring new session…');
      try {
        const res = await api(`/schools/${sid}/semester`, { method: 'PUT', body: { semester: 'first', session: nextSes, declareNewSession: true } });
        hideBusy();
        toast(`Session ${nextSes} declared! ${res.promotedCount || 0} student(s) promoted.`);
        await loadPub();
        await loadSchool();
      } catch (e) {
        hideBusy();
        alert(e.message);
      }
    };
  };
  $('nfGo').onclick = () => call(`/schools/${sid}/faculties`, 'POST', { name: $('nfName').value }, () => loadSchool());
  $('ndGo').onclick = () => call(`/schools/${sid}/departments`, 'POST', { facultyId: $('ndF').value, name: $('ndName').value, years: $('ndY') ? $('ndY').value : 4 }, () => loadSchool());
  $('stGo').onclick = () => { const { schools, errs } = parseSchools($('stBulk').value, false); if (!schools[0].faculties.length) return msg('stMsg', 'Nothing found. ' + errs.map(esc).join('<br>')); call(`/schools/${sid}/structure`, 'POST', { faculties: schools[0].faculties }, async () => { toast('Added'); await loadSchool(); }); };
  document.querySelectorAll('[data-df]').forEach(b => arm(b, () => call(`/schools/${sid}/faculties/${b.dataset.df}`, 'DELETE', null, () => loadSchool())));
  document.querySelectorAll('[data-dean]').forEach(b => b.onclick = () => deanDlg(sid, d.school.faculties.find(f => f._id === b.dataset.dean), (d.deans || []).find(x => x.facultyId === b.dataset.dean)));
  $('ncAll').onchange = () => $('ncDeps').classList.toggle('hidden', $('ncAll').checked);
  $('ncGo').onclick = () => call('/courses', 'POST', { schoolId: sid, code: $('ncCode').value, title: $('ncTitle').value, units: $('ncUnits').value, semester: $('ncSem').value, departmentIds: $('ncAll').checked ? [] : [...document.querySelectorAll('.ncDc:checked')].map(x => x.value), level: $('ncL').value }, () => loadSchool());
  $('ncBGo').onclick = () => { const rows = $('ncBulk').value.split(/\r?\n/).map(l => l.split('|').map(x => x.trim())).filter(r => r[0]).map(r => ({ code: r[0], title: r[1], department: r[2] || '', level: r[3] || '', semester: /^(2|second)/i.test(r[4] || '') ? 'second' : 'first', units: r[5] })); call(`/schools/${sid}/courses/bulk`, 'POST', { courses: rows }, async (r) => { toast(r.createdCount + ' courses added'); await loadSchool(); if (r.errors.length) msg('ncMsg', 'Skipped:<br>' + r.errors.map(esc).join('<br>')); }); };
  document.querySelectorAll('[data-dc]').forEach(b => arm(b, () => call(`/courses/${b.dataset.dc}`, 'DELETE', null, () => loadSchool())));
  $('lcGo').onclick = () => call(`/schools/${sid}/lecturers`, 'POST', { name: $('lcName').value, email: $('lcEmail').value, phone: $('lcPhone').value, password: $('lcPass').value, rank: $('lcRank').value, facultyId: $('lcFac').value, courseIds: [...document.querySelectorAll('.lcC:checked')].map(x => x.value) }, async () => { toast('Lecturer account created'); await loadSchool(); });
  document.querySelectorAll('[data-lc]').forEach(b => b.onclick = () => {
    const l = d.lecturers.find(x => x.id === b.dataset.lc), w = infoDlg(`<h3>${esc(l.name)}</h3><div class="two"><div class="field"><label>Rank</label><select id="elRank">${RANK_OPTS.map(r => `<option ${r === (l.rank || 'Lecturer') ? 'selected' : ''}>${r}</option>`).join('')}</select></div><div class="field"><label>Faculty</label><select id="elFac">${d.school.faculties.map(f => `<option value="${f._id}" ${f._id === l.facultyId ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}</select></div></div><div class="field"><label>Approved courses</label><div class="cbgrid">${d.courses.map(c => `<label class="pick"><input type="checkbox" value="${c._id}" ${l.courseIds.includes(c._id) ? 'checked' : ''} /> ${esc(c.name)}</label>`).join('')}</div></div><div style="display:flex;gap:10px;margin-top:12px"><button class="btn btn-outline" id="cx" style="flex:1">Cancel</button><button class="btn btn-primary" id="cs" style="flex:1">Save</button></div>`);
    w.querySelector('#cx').onclick = () => w.remove(); w.querySelector('#cs').onclick = () => { const ids = [...w.querySelectorAll('.cbgrid input:checked')].map(x => x.value), rk = w.querySelector('#elRank').value, fc = w.querySelector('#elFac').value; w.remove(); call(`/schools/${sid}/lecturers/${l.id}`, 'PUT', { courseIds: ids, rank: rk, facultyId: fc }, () => loadSchool()); };
  });
  if ($('tmGo')) { $('tmGo').onclick = () => call('/admin/create-' + $('tmRole').value, 'POST', { schoolId: sid, name: $('tmName').value, email: $('tmEmail').value, phone: $('tmPhone').value, password: $('tmPass').value }, async () => { toast('Account created for this school'); await loadSchool(); }); $('scDel').onclick = () => deleteSchoolFlow(d.school); }
}
function deanDlg(sid, F, dean) {
  const w = infoDlg(`<h3>Dean of ${esc(F.name)}</h3><p class="muted" style="margin:0 0 8px">This account signs in with its email and password and controls the faculty.</p><div class="field"><label>Name</label><input id="dnName" value="${esc(dean ? dean.name : '')}" /></div><div class="field"><label>Email</label><input id="dnEmail" type="email" value="${esc(dean ? dean.email : '')}" /></div><div class="field"><label>Phone</label><input id="dnPhone" value="${esc(dean ? dean.phone : '')}" /></div><div class="field"><label>${dean ? 'New password (leave empty to keep)' : 'Password'}</label><input id="dnPass" type="password" /></div><div id="dnMsg"></div><div style="display:flex;gap:10px;margin-top:10px"><button class="btn btn-outline" id="dnX" style="flex:1">Cancel</button><button class="btn btn-primary" id="dnS" style="flex:1">Save</button></div>`);
  w.querySelector('#dnX').onclick = () => w.remove();
  w.querySelector('#dnS').onclick = async () => { try { await api(`/schools/${sid}/faculties/${F._id}/dean`, { method: 'POST', body: { name: w.querySelector('#dnName').value, email: w.querySelector('#dnEmail').value, phone: w.querySelector('#dnPhone').value, password: w.querySelector('#dnPass').value } }); w.remove(); toast('Dean account saved'); loadSchool(); } catch (e) { w.querySelector('#dnMsg').innerHTML = `<div class="error-box">${esc(e.message)}</div>`; } };
}
// ---------- dean: faculty page ----------
async function openFaculty() { state.fd = null; go('faculty'); try { state.fd = await api('/faculty/mine'); } catch (e) { alert(e.message); return go('dashboard'); } if (state.view === 'faculty') render(); }
function renderFaculty() {
  const d = state.fd; if (!d) return '<div class="loading">Loading…</div>'; const F = d.faculty, sem = d.school.semester;
  return `<div class="top-header"><div><div class="eyebrow">Dean</div><h1>${esc(F.name)}</h1></div></div><div class="perf-panel"><div class="tiles">${[[d.students, 'Students'], [d.lecturers.length, 'Lecturers'], [d.courses.length, 'Courses'], [d.pendingRanks, 'Rank requests']].map(x => `<div class="tile"><b>${x[0]}</b><small>${x[1]}</small></div>`).join('')}</div></div>
  <p class="muted">${esc(d.school.name)} is in the <b>${sem === 'first' ? 'first' : 'second'} semester</b>${d.school.session ? ' (' + esc(d.school.session) + ')' : ''}. The school account declares the semester.</p>
  <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn btn-outline" id="fcRanks"><i class="ic ic-rank"></i>Rank requests</button><button class="btn btn-outline" id="fcUsers"><i class="ic ic-users"></i>Students and lecturers</button></div>
  ${fold('Courses', d.courses.length, `<button class="btn btn-outline" id="fcViewCourses" style="width:100%"><i class="ic ic-books"></i>View, search and edit all ${d.courses.length} courses</button>`)}
  <details class="fold card"><summary><span>Add a course for my faculty</span></summary><div class="foldin"><div class="field"><label>Course code</label><input id="fcCode" placeholder="CHM 201" /></div><div class="field"><label>Course title</label><input id="fcTitle" /></div><div class="two"><div class="field"><label>Units</label><input id="fcUnits" type="number" min="0" max="12" value="3" /></div><div class="field"><label>Semester</label><select id="fcSem"><option value="first" ${sem === 'first' ? 'selected' : ''}>First semester</option><option value="second" ${sem === 'second' ? 'selected' : ''}>Second semester</option></select></div></div><div class="field"><label>Departments</label><label class="pick"><input type="checkbox" id="fcAll" checked /> All departments in my faculty</label><div id="fcDeps" class="cbgrid hidden">${F.departments.map(x => `<label class="pick"><input type="checkbox" class="fcD" value="${x._id}" /> ${esc(x.name)}</label>`).join('')}</div></div><div id="fcMsg"></div><button class="btn btn-primary" id="fcGo">Add course</button></div></details>
  ${fold('Lecturers', d.lecturers.length, d.lecturers.map(l => `<div class="mrow"><span><b>${esc(l.name)}</b> <span class="tag">${esc(l.rank || 'Lecturer')}</span><small class="muted">${esc(l.email)}</small></span></div>`).join('') || '<p class="muted">No lecturers in this faculty yet.</p>')}
  <button class="btn btn-ghost" id="backBtn">‹ Back</button>`;
}
function wireFaculty() {
  const d = state.fd; if (!d) return; const $ = id => document.getElementById(id); $('backBtn').onclick = () => go('dashboard'); $('fcRanks').onclick = openRanks; $('fcUsers').onclick = () => openUsers(state.user.schoolId);
  $('fcAll').onchange = () => $('fcDeps').classList.toggle('hidden', $('fcAll').checked);
  $('fcGo').onclick = async () => { try { await api('/courses', { method: 'POST', body: { code: $('fcCode').value, title: $('fcTitle').value, units: $('fcUnits').value, semester: $('fcSem').value, departmentIds: $('fcAll').checked ? [] : [...document.querySelectorAll('.fcD:checked')].map(x => x.value) } }); toast('Course added'); openFaculty(); } catch (e) { $('fcMsg').innerHTML = `<div class="error-box">${esc(e.message)}</div>`; } };
}
// ---------- ranks ----------
async function openRanks() { state.ranks = null; go('ranks'); try { state.ranks = await api('/ranks'); } catch (e) { alert(e.message); return go('dashboard'); } if (state.view === 'ranks') render(); }
function renderRanks() {
  const r = state.ranks; if (!r) return '<div class="top-header"><div><h1>Rank requests</h1></div></div><div class="loading">Loading…</div>';
  const pend = r.requests.filter(x => x.status === 'pending'), done = r.requests.filter(x => x.status !== 'pending');
  return `<div class="top-header"><div><div class="eyebrow">Lecturers</div><h1>Rank requests</h1></div></div>
  ${pend.map(x => `<div class="card"><div class="card-row"><h3>${esc(x.name)}</h3><small class="muted">${fmtDateTime(x.createdAt)}</small></div><p style="margin:4px 0"><span class="tag">${esc(x.from)}</span> to <span class="tag ok">${esc(x.to)}</span></p>${x.note ? `<p class="muted">${esc(x.note)}</p>` : ''}<div style="display:flex;gap:8px"><button class="btn btn-sm btn-primary" data-rk="${x._id}|1">Approve</button><button class="btn btn-sm btn-outline" data-rk="${x._id}|0">Decline</button></div></div>`).join('') || '<div class="empty-state">No requests waiting.</div>'}
  ${done.length ? fold('Decided', done.length, done.map(x => `<div class="mrow"><span><b>${esc(x.name)}</b><small class="muted">${esc(x.from)} to ${esc(x.to)} · ${x.status} by ${esc(x.decidedBy || '')}</small></span></div>`).join('')) : ''}
  <button class="btn btn-ghost" id="backBtn">‹ Back</button>`;
}
function wireRanks() { (document.getElementById('backBtn') || {}).onclick = () => go('dashboard'); document.querySelectorAll('[data-rk]').forEach(b => b.onclick = async () => { const [id, y] = b.dataset.rk.split('|'); try { await api('/ranks/' + id, { method: 'PUT', body: { approve: y === '1' } }); toast(y === '1' ? 'Approved' : 'Declined'); openRanks(); } catch (e) { alert(e.message); } }); }
function rankCard() { return '<div class="card" id="rankCard"><h3><i class="ic ic-rank"></i>Academic rank</h3><div id="rankBody" class="loading">Loading…</div></div>'; }
async function wireRankCard() {
  const body = document.getElementById('rankBody'); if (!body) return;
  try {
    const r = await api('/ranks'), pend = r.requests.find(x => x.status === 'pending'), cur = state.user.rank || 'Lecturer', last = r.requests.find(x => x.status !== 'pending'); body.className = '';
    body.innerHTML = `<p>Your rank: <span class="tag ok">${esc(cur)}</span></p>${pend ? `<div class="theory-box" style="margin-top:0">Waiting for approval: ${esc(pend.from)} to ${esc(pend.to)}. Your dean or school account will decide.</div>` : `${last ? `<p class="muted">Last request: ${esc(last.to)} was ${last.status}.</p>` : ''}<div class="field"><label>Request a change of rank</label><select id="rkNew">${RANK_OPTS.filter(x => x !== cur).map(x => `<option>${x}</option>`).join('')}</select></div><div class="field"><label>Note (optional)</label><input id="rkNote" placeholder="Reason or date of promotion" /></div><button class="btn btn-primary" id="rkGo">Send request</button>`}`;
    const g = document.getElementById('rkGo'); if (g) g.onclick = async () => { try { await api('/ranks', { method: 'POST', body: { rank: document.getElementById('rkNew').value, note: document.getElementById('rkNote').value } }); toast('Request sent'); wireRankCard(); } catch (e) { alert(e.message); } };
  } catch (e) { body.textContent = e.message; }
}
// ---------- e-mail (Master Admin) ----------
const MAIL_ROLES = [['student', 'Students'], ['lecturer', 'Lecturers'], ['dean', 'Deans'], ['staff', 'Staff'], ['school', 'School accounts'], ['admin', 'Admins']];
async function openEmail() { state.em = { school: '', faculty: '', roles: ['student'], list: null, srv: null }; await loadPub(); go('email'); loadEmailList(); }
async function loadEmailList() {
  const e = state.em;
  try {
    const [r, hist] = await Promise.all([
      api(`/admin/emails?school=${e.school}&faculty=${e.faculty}&roles=${e.roles.join(',')}`),
      api('/mail/history').catch(() => null)
    ]);
    e.list = r.recipients; e.log = r.log;
    if (hist) e.srv = hist;
  } catch (x) { e.list = []; }
  if (state.view === 'email') {
    const c = document.getElementById('emCount');
    if (c) {
      c.textContent = e.list.length;
      document.getElementById('emList').innerHTML = e.list.slice(0, 200).map(r => `<div class="mrow"><span>${esc(r.name)}<small class="muted">${esc(r.email)} · ${esc(r.role)}${r.school ? ' · ' + esc(r.school) : ''}</small></span></div>`).join('') || '<p class="muted">Nobody matches.</p>';
    } else render();
  }
}
function renderEmail() {
  const e = state.em, sc = pubSchoolOf(e.school), schools = state.pubSchools || [];
  const cfg = (e.srv && e.srv.config) || {};
  return `<div class="top-header"><div><div class="eyebrow">Master Admin</div><h1>Email &amp; SMTP Server</h1></div></div>
  <div class="card"><h3>Who receives it</h3><div class="field"><label>Schools</label><select id="emS"><option value="">All schools</option>${schools.map(s => `<option value="${s._id}" ${s._id === e.school ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></div>${sc ? `<div class="field"><label>Faculty</label><select id="emF"><option value="">Whole school</option>${(sc.faculties || []).map(f => `<option value="${f._id}" ${f._id === e.faculty ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}</select></div>` : ''}<div class="field"><label>Roles</label><div class="cbgrid" style="max-height:none">${MAIL_ROLES.map(r => `<label class="pick"><input type="checkbox" class="emR" value="${r[0]}" ${e.roles.includes(r[0]) ? 'checked' : ''} /> ${r[1]}</label>`).join('')}</div></div><p><b id="emCount">${e.list ? e.list.length : '…'}</b> recipient(s) <button class="btn btn-sm btn-outline" id="emCopy" style="margin-left:8px">Copy addresses</button></p><details class="fold"><summary>See the list</summary><div id="emList" class="foldin"></div></details></div>
  <div class="card"><h3>Message</h3><div class="field"><label>Subject</label><input id="emSub" /></div><div class="field"><label>Message</label><textarea id="emBody" rows="7"></textarea></div><div id="emMsg"></div><button class="btn btn-accent" id="emSend">Send email</button></div>
  <div class="card"><h3>SMTP Mail Server Configuration <span class="tag ${cfg.hasPassword ? 'ok' : ''}">${cfg.hasPassword ? 'SMTP Live' : 'Queue Mode'}</span></h3><p class="muted">Configure real SMTP credentials for automatic password-reset codes, academic calendar reminders, and broadcasts.</p>
    <div class="two"><div class="field"><label>SMTP Host</label><input id="smtpHost" value="${esc(cfg.host || 'smtp.gmail.com')}" /></div><div class="field"><label>Port</label><input id="smtpPort" type="number" value="${cfg.port || 587}" /></div></div>
    <div class="two"><div class="field"><label>Sender Email / Username</label><input id="smtpUser" value="${esc(cfg.user || '')}" /></div><div class="field"><label>App Password ${cfg.hasPassword ? '(saved — enter to update)' : ''}</label><input id="smtpPass" type="password" autocomplete="new-password" placeholder="SMTP password or Gmail App Password" /></div></div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;"><button class="btn btn-primary" id="smtpSave">Save SMTP Settings</button><button class="btn btn-outline" id="mailTest">Send Test Email to Me</button></div>
  </div>
  ${(e.log || []).length ? fold('Recently sent', e.log.length, e.log.map(l => `<div class="mrow"><span>${esc(l.subject)}<small class="muted">${esc(l.audience)} · ${l.count} · ${fmtDateTime(l.at)}</small></span></div>`).join('')) : ''}
  <button class="btn btn-ghost" id="backBtn">‹ Back</button>`;
}
function wireEmail() {
  const e = state.em, $ = id => document.getElementById(id); $('backBtn').onclick = () => go('dashboard');
  const re = () => { e.list = null; loadEmailList(); };
  $('emS').onchange = x => { e.school = x.target.value; e.faculty = ''; render(); re(); };
  if ($('emF')) $('emF').onchange = x => { e.faculty = x.target.value; re(); };
  document.querySelectorAll('.emR').forEach(c => c.onchange = () => { e.roles = [...document.querySelectorAll('.emR:checked')].map(i => i.value); re(); });
  if (e.list) loadEmailList();
  if ($('mailTest')) $('mailTest').onclick = sendTestMail;
  if ($('smtpSave')) $('smtpSave').onclick = async () => {
    try {
      await api('/mail/config', { method: 'POST', body: { host: $('smtpHost').value, port: Number($('smtpPort').value) || 587, user: $('smtpUser').value, pass: $('smtpPass').value } });
      $('smtpPass').value = '';
      toast('SMTP server settings saved.');
      loadEmailList();
    } catch (err) { alert(err.message); }
  };
  $('emCopy').onclick = async () => { try { await navigator.clipboard.writeText((e.list || []).map(r => r.email).join(', ')); toast('Addresses copied'); } catch (x) { toast('Could not copy'); } };
  $('emSend').onclick = async () => {
    const sub = $('emSub').value.trim(), text = $('emBody').value.trim(), list = e.list || [], msg = $('emMsg');
    if (!sub || !text) return msg.innerHTML = '<div class="error-box">Write a subject and a message.</div>'; if (!list.length) return msg.innerHTML = '<div class="error-box">Nobody matches the chosen audience.</div>'; if (!e.roles.length) return msg.innerHTML = '<div class="error-box">Tick at least one role.</div>';
    const aud = (pubSchoolOf(e.school) ? pubSchoolOf(e.school).name : 'All schools') + ' · ' + e.roles.join(', '), to = list.map(r => r.email);
    showBusy('Sending emails…');
    try {
      const res = await api('/mail', { method: 'POST', body: { to, subject: sub, text } });
      hideBusy();
      await api('/admin/mail-log', { method: 'POST', body: { subject: sub, audience: aud, count: to.length, method: res.status || 'server' } });
      toast(res.message || ('Dispatched to ' + to.length + ' recipient(s).'));
      openEmail();
    } catch (x) {
      hideBusy();
      msg.innerHTML = `<div class="error-box">${esc(x.message)}</div>`;
    }
  };
}
const quizHint = () => ({ lecturer: 'Only the students offering this course are notified.', dean: 'Every student in your faculty is notified.', school: 'Every student in the school is notified.', staff: 'Every student in the school is notified.' }[state.user.role] || '');
// ---------- start ----------

