// ===== v12: Institutional Academic Session Calendar, Adjustments, Reminders & PDF Export =====
const CAL_CATS = {
  holiday: { label: 'Public / School Holiday', color: '#059669' },
  break: { label: 'Mid-Semester / Session Break', color: '#0284C7' },
  test: { label: 'Continuous Assessment / Test', color: '#D97706' },
  examination: { label: 'Semester Examination', color: '#DC2626' },
  lecture: { label: 'Lectures / Resumption', color: '#4F46E5' },
  other: { label: 'Academic Event', color: '#475569' }
};

function canManageCal() {
  return !!(state.user && ['masterAdmin', 'admin', 'school', 'staff', 'dean'].includes(state.user.role));
}

async function openCalendar(schoolId) {
  const defSid = schoolId || (state.user && (state.user.schoolId || (state.user.viewAs && state.user.viewAs.schoolId))) || '';
  state.cal = {
    schoolId: defSid,
    category: '',
    session: '',
    semester: '',
    events: null,
    school: null,
    today: new Date().toISOString().slice(0, 10)
  };
  go('calendar');
  await loadPub();
  if (!state.cal.schoolId && isPlat() && state.pubSchools && state.pubSchools.length) {
    state.cal.schoolId = state.pubSchools[0]._id;
  }
  await loadCalendar();
}

async function loadCalendar() {
  const c = state.cal || (state.cal = { schoolId: '', category: '', session: '', semester: '', events: null });
  const qs = new URLSearchParams();
  if (c.schoolId) qs.set('schoolId', c.schoolId);
  if (c.category) qs.set('category', c.category);
  if (c.session) qs.set('session', c.session);
  if (c.semester) qs.set('semester', c.semester);
  try {
    const r = await api('/calendar' + (qs.toString() ? '?' + qs.toString() : ''));
    c.events = r.events || [];
    c.school = r.school || null;
    c.today = r.today || new Date().toISOString().slice(0, 10);
    if (!c.category && !c.session && !c.semester && !c.schoolId || (c.schoolId === (state.user && state.user.schoolId))) {
      state.calendarEvents = c.events;
    }
  } catch (e) {
    c.events = [];
    toast(e.message || 'Could not load academic calendar.');
  }
  if (state.view === 'calendar') render();
}

function calCatBadge(cat) {
  const m = CAL_CATS[cat] || CAL_CATS.other;
  return `<span class="tag" style="background:${m.color}18;color:${m.color};border:1px solid ${m.color}40">${esc(m.label)}</span>`;
}

function calStatusBadge(ev) {
  if (ev.isToday) return '<span class="tag" style="background:#FEE2E2;color:#B91C1C">HAPPENING TODAY</span>';
  if (ev.isPast) return '<span class="tag" style="opacity:0.7">Completed</span>';
  if (ev.daysUntil === 1) return '<span class="tag ok">Tomorrow</span>';
  if (ev.daysUntil > 1 && ev.daysUntil <= 7) return `<span class="tag ok">In ${ev.daysUntil} days</span>`;
  return `<span class="tag">In ${ev.daysUntil} days</span>`;
}

function renderCalendar() {
  const c = state.cal || {};
  const sc = c.school || (c.schoolId ? pubSchoolOf(c.schoolId) : null) || {};
  const schools = state.pubSchools || [];
  const manage = canManageCal();
  const events = c.events;
  const sessions = [...new Set([...(events || []).map(x => x.session).filter(Boolean), sc.session || ''].filter(Boolean))].sort().reverse();
  const upcoming = (events || []).filter(e => !e.isPast);
  const examsCnt = (events || []).filter(e => e.category === 'examination' || e.category === 'test').length;
  const holsCnt = (events || []).filter(e => e.category === 'holiday' || e.category === 'break').length;
  const lvOpts = sc.type === 'university' ? ['100', '200', '300', '400', '500'] : ['ND1', 'ND2', 'HND'];
  const notifBlocked = typeof Notification !== 'undefined' && Notification.permission === 'default';

  return `
    <div class="top-header">
      <div>
        <div class="eyebrow">${esc(sc.name || 'Institution')} · ${esc(sc.session || '2025/2026')} (${sc.semester === 'second' ? 'Second' : 'First'} Semester)</div>
        <h1>Academic Session Calendar</h1>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        ${notifBlocked ? '<button class="btn btn-sm btn-outline" id="calPushBtn"><i class="ic ic-bell"></i>Enable Date Alerts</button>' : ''}
        <button class="btn btn-sm btn-outline" id="calPdf"><i class="ic ic-download"></i>Calendar PDF</button>
      </div>
    </div>

    ${events ? `
      <div class="stat-grid">
        <div class="stat-box"><div class="stat-num">${events.length}</div><div class="stat-label">Scheduled Dates</div></div>
        <div class="stat-box"><div class="stat-num">${upcoming.length}</div><div class="stat-label">Upcoming / Active</div></div>
        <div class="stat-box"><div class="stat-num">${examsCnt}</div><div class="stat-label">Tests &amp; Exams</div></div>
        <div class="stat-box"><div class="stat-num">${holsCnt}</div><div class="stat-label">Holidays &amp; Breaks</div></div>
      </div>
    ` : ''}

    <div class="card">
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        ${isPlat() && schools.length ? `
          <select id="calSchool" style="flex:1 1 180px">
            <option value="">All schools</option>
            ${schools.map(s => `<option value="${s._id}" ${c.schoolId === s._id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
          </select>
        ` : ''}
        <select id="calCat" style="flex:1 1 150px">
          <option value="">All categories</option>
          ${Object.entries(CAL_CATS).map(([k, v]) => `<option value="${k}" ${c.category === k ? 'selected' : ''}>${esc(v.label)}</option>`).join('')}
        </select>
        <select id="calSem" style="flex:1 1 130px">
          <option value="">Both semesters</option>
          <option value="first" ${c.semester === 'first' ? 'selected' : ''}>First semester</option>
          <option value="second" ${c.semester === 'second' ? 'selected' : ''}>Second semester</option>
        </select>
        ${sessions.length ? `
          <select id="calSes" style="flex:1 1 130px">
            <option value="">All sessions</option>
            ${sessions.map(s => `<option value="${esc(s)}" ${c.session === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}
          </select>
        ` : ''}
      </div>
    </div>

    ${manage && c.schoolId ? `
      <details class="fold card" id="calAddFold">
        <summary><span><i class="ic ic-calendar"></i> Schedule New Calendar Date (Holiday, Test, Examination, Break)</span><b>+ Add</b></summary>
        <div class="foldin">
          <form id="calAddForm">
            <div class="two">
              <div class="field"><label>Title / Purpose</label><input name="title" placeholder="e.g. First Semester Examinations" required /></div>
              <div class="field"><label>Category</label>
                <select name="category">
                  <option value="holiday">Public / School Holiday</option>
                  <option value="break">Mid-Semester / Session Break</option>
                  <option value="test">Continuous Assessment / Test</option>
                  <option value="examination">Semester Examination</option>
                  <option value="lecture">Lectures / Resumption</option>
                  <option value="other">Other Academic Event</option>
                </select>
              </div>
            </div>
            <div class="two">
              <div class="field"><label>Start Date</label><input type="date" name="startDate" value="${esc(c.today)}" required /></div>
              <div class="field"><label>End Date (optional)</label><input type="date" name="endDate" value="${esc(c.today)}" /></div>
            </div>
            <div class="two">
              <div class="field"><label>Semester</label>
                <select name="semester">
                  <option value="first" ${sc.semester !== 'second' ? 'selected' : ''}>First semester</option>
                  <option value="second" ${sc.semester === 'second' ? 'selected' : ''}>Second semester</option>
                </select>
              </div>
              <div class="field"><label>Target Level (optional)</label>
                <select name="level">
                  <option value="">All levels</option>
                  ${lvOpts.map(l => `<option value="${l}">${l} Level</option>`).join('')}
                </select>
              </div>
            </div>
            <div class="field"><label>Purpose &amp; Student Reminder Notes</label><textarea name="description" rows="2" placeholder="Describe the purpose and instructions sent to students as reminders..."></textarea></div>
            <div id="calAddMsg"></div>
            <button class="btn btn-primary" type="submit">Save &amp; Notify Students</button>
          </form>
        </div>
      </details>
    ` : ''}

    ${!events ? '<div class="loading">Loading academic calendar…</div>' : (
      events.length ? events.map(ev => {
        const span = ev.endDate && ev.endDate !== ev.startDate ? `${ev.startDate} to ${ev.endDate}` : ev.startDate;
        return `
          <div class="card qrow">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap">
              <div>
                <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px">${calCatBadge(ev.category)} ${calStatusBadge(ev)} ${ev.level ? `<span class="tag">${esc(ev.level)} Level</span>` : ''}</div>
                <div class="qtxt" style="font-size:17px">${esc(ev.title)}</div>
                <small class="muted"><i class="ic ic-calendar"></i> <b>${esc(span)}</b> · ${esc(ev.session || '')}${ev.semester ? ' · ' + (ev.semester === 'second' ? 'Second' : 'First') + ' Semester' : ''}${ev.schoolName ? ' · ' + esc(ev.schoolName) : ''}</small>
                ${ev.description ? `<p style="margin:8px 0 0;font-size:14px">${esc(ev.description)}</p>` : ''}
                ${ev.adjustedBy ? `<small class="muted" style="display:block;margin-top:4px">Adjusted by ${esc(ev.adjustedBy)}</small>` : ''}
              </div>
            </div>
            ${manage ? `
              <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">
                <button class="btn btn-sm btn-outline" data-caledit="${ev._id}"><i class="ic ic-pencil"></i> Adjust Date / Details</button>
                <button class="btn btn-sm btn-primary" data-calrem="${ev._id}"><i class="ic ic-bell"></i> Send Reminder Now</button>
                <button class="btn btn-sm btn-danger" data-caldel="${ev._id}">Delete</button>
              </div>
            ` : ''}
          </div>
        `;
      }).join('') : '<div class="empty-state">No dates added to the academic calendar yet.</div>'
    )}

    <button class="btn btn-ghost" id="backBtn">‹ Back to dashboard</button>
  `;
}

function calEditDlg(ev) {
  const sc = pubSchoolOf(ev.schoolId) || {};
  const lvOpts = sc.type === 'university' ? ['100', '200', '300', '400', '500'] : ['ND1', 'ND2', 'HND'];
  const d = infoDlg(`
    <h3>Adjust Calendar Date</h3>
    <p class="muted" style="margin:0 0 10px">Updating dates or details notifies affected students automatically.</p>
    <div class="field"><label>Title</label><input id="ceT" value="${esc(ev.title)}" /></div>
    <div class="two">
      <div class="field"><label>Category</label>
        <select id="ceC">
          ${Object.entries(CAL_CATS).map(([k, v]) => `<option value="${k}" ${ev.category === k ? 'selected' : ''}>${esc(v.label)}</option>`).join('')}
        </select>
      </div>
      <div class="field"><label>Level</label>
        <select id="ceL"><option value="">All levels</option>${lvOpts.map(l => `<option value="${l}" ${String(ev.level) === l ? 'selected' : ''}>${l}</option>`).join('')}</select>
      </div>
    </div>
    <div class="two">
      <div class="field"><label>Start Date</label><input type="date" id="ceS" value="${esc(ev.startDate)}" /></div>
      <div class="field"><label>End Date</label><input type="date" id="ceE" value="${esc(ev.endDate || ev.startDate)}" /></div>
    </div>
    <div class="field"><label>Semester</label>
      <select id="ceSem">
        <option value="first" ${ev.semester === 'first' ? 'selected' : ''}>First semester</option>
        <option value="second" ${ev.semester === 'second' ? 'selected' : ''}>Second semester</option>
      </select>
    </div>
    <div class="field"><label>Purpose / Description</label><textarea id="ceD" rows="3">${esc(ev.description || '')}</textarea></div>
    <div id="ceMsg"></div>
    <div style="display:flex;gap:10px;margin-top:10px">
      <button class="btn btn-outline" id="ceX" style="flex:1">Cancel</button>
      <button class="btn btn-primary" id="ceOk" style="flex:1">Save Adjustment</button>
    </div>
  `);
  const $ = q => d.querySelector(q);
  $('#ceX').onclick = () => d.remove();
  $('#ceOk').onclick = async () => {
    try {
      await api('/calendar/' + ev._id, {
        method: 'PUT',
        body: {
          title: $('#ceT').value,
          category: $('#ceC').value,
          startDate: $('#ceS').value,
          endDate: $('#ceE').value,
          semester: $('#ceSem').value,
          level: $('#ceL').value,
          description: $('#ceD').value
        }
      });
      d.remove();
      toast('Calendar updated and students notified');
      await loadCalendar();
    } catch (err) {
      $('#ceMsg').innerHTML = `<div class="error-box">${esc(err.message)}</div>`;
    }
  };
}

function wireCalendar() {
  const c = state.cal || {};
  const $ = id => document.getElementById(id);
  $('backBtn').onclick = () => go('dashboard');
  if ($('calSchool')) $('calSchool').onchange = e => { c.schoolId = e.target.value; loadCalendar(); };
  if ($('calCat')) $('calCat').onchange = e => { c.category = e.target.value; loadCalendar(); };
  if ($('calSem')) $('calSem').onchange = e => { c.semester = e.target.value; loadCalendar(); };
  if ($('calSes')) $('calSes').onchange = e => { c.session = e.target.value; loadCalendar(); };

  if ($('calPushBtn')) {
    $('calPushBtn').onclick = async () => {
      if (typeof Notification === 'undefined') return;
      const perm = await Notification.requestPermission();
      toast(perm === 'granted' ? 'Calendar date alerts enabled!' : 'Browser alerts dismissed.');
      render();
    };
  }

  if ($('calPdf')) {
    $('calPdf').onclick = async () => {
      const sc = c.school || (c.schoolId ? pubSchoolOf(c.schoolId) : null) || {};
      const rows = (c.events || []).map((ev, i) => [
        i + 1,
        ev.endDate && ev.endDate !== ev.startDate ? `${ev.startDate} - ${ev.endDate}` : ev.startDate,
        (CAL_CATS[ev.category] || CAL_CATS.other).label,
        ev.title,
        ev.level ? `${ev.level}L` : 'All',
        ev.semester ? (ev.semester === 'second' ? '2nd' : '1st') : 'All',
        ev.description || '-'
      ]);
      const blob = pdfBuild([{
        title: `ACADEMIC SESSION CALENDAR (${sc.session || 'CURRENT SESSION'})`,
        subtitle: `${rows.length} official dates · ${sc.semester === 'second' ? 'Second' : 'First'} Semester`,
        cols: ['S/N', 'Date(s)', 'Category', 'Event / Milestone', 'Level', 'Sem', 'Purpose'],
        widths: [0.05, 0.17, 0.14, 0.22, 0.07, 0.06, 0.29],
        rows
      }], {
        school: sc.name || 'INSTITUTIONAL ACADEMIC REGISTRY',
        title: 'OFFICIAL ACADEMIC SESSION CALENDAR',
        subtitle: `SESSION: ${sc.session || '2025/2026'}  ·  SEMESTER: ${sc.semester === 'second' ? 'SECOND' : 'FIRST'}  ·  PRINTED: ${new Date().toLocaleDateString()}`
      });
      await saveFile((sc.name || 'academic').replace(/\W+/g, '-') + '-session-calendar.pdf', blob);
    };
  }

  if ($('calAddForm')) {
    $('calAddForm').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        await api('/calendar', {
          method: 'POST',
          body: {
            schoolId: c.schoolId,
            title: fd.get('title'),
            category: fd.get('category'),
            startDate: fd.get('startDate'),
            endDate: fd.get('endDate') || fd.get('startDate'),
            semester: fd.get('semester'),
            level: fd.get('level'),
            description: fd.get('description')
          }
        });
        toast('Calendar date saved & students notified');
        await loadCalendar();
      } catch (err) {
        $('calAddMsg').innerHTML = `<div class="error-box">${esc(err.message)}</div>`;
      }
    };
  }

  document.querySelectorAll('[data-caledit]').forEach(b => {
    b.onclick = () => {
      const ev = (c.events || []).find(x => x._id === b.dataset.caledit);
      if (ev) calEditDlg(ev);
    };
  });

  document.querySelectorAll('[data-calrem]').forEach(b => {
    b.onclick = async () => {
      showBusy('Sending reminders to students…');
      try {
        const r = await api('/calendar/' + b.dataset.calrem + '/remind', { method: 'POST' });
        hideBusy();
        toast(`Reminder sent (${r.notified || 0} in-app${r.emailed ? ', ' + r.emailed + ' email(s)' : ''})`);
      } catch (err) {
        hideBusy();
        alert(err.message);
      }
    };
  });

  document.querySelectorAll('[data-caldel]').forEach(b => {
    b.onclick = () => confirmBox('Remove this event from the academic calendar?', 'Delete', async () => {
      try {
        await api('/calendar/' + b.dataset.caldel, { method: 'DELETE' });
        toast('Calendar event removed');
        await loadCalendar();
      } catch (err) { alert(err.message); }
    });
  });
}
