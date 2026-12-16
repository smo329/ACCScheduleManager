/* ACC Schedule Manager — Jeopardy Call (one backup person per day) */
(function () {
  'use strict';

  // Table: public.schedule_jeopardy_call
  //   call_date date PRIMARY KEY, user_id -> profiles(id),
  //   updated_by -> profiles(id), updated_at
  // Jeopardy is the daily backup if somebody calls out. Only admins and
  // the lead APP (profiles.is_lead_app) can assign it; every signed-in
  // staff member can see it. It does NOT count as worked hours, does not
  // change weekly totals, and does not block picking or sign-ups.
  const TABLE = 'schedule_jeopardy_call';

  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const isAdmin = () => { try { return currentProfile?.role === 'admin'; } catch (_) { return false; } };
  const isLeadApp = () => { try { return currentProfile?.is_lead_app === true; } catch (_) { return false; } };
  const isViewAs = () => { try { return Boolean(window.viewAsActive); } catch (_) { return false; } };
  const canManage = () => (isAdmin() || isLeadApp()) && !isViewAs();

  function keyOf(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
  function localDate(k) { const [y, m, d] = String(k).slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d); }
  function personName(p) {
    if (!p) return 'Unknown';
    try { return getProfileName(p); } catch (_) { return [p.first_name, p.last_name].filter(Boolean).join(' ') || 'Unknown'; }
  }
  function nameById(id) {
    try {
      const p = (profiles || []).find(x => x.id === id);
      return p ? personName(p) : 'Unknown';
    } catch (_) { return 'Unknown'; }
  }
  function eligiblePeople() {
    try {
      return (profiles || [])
        .filter(p => p.active && p.role === 'provider')
        .slice().sort((a, b) => personName(a).localeCompare(personName(b)));
    } catch (_) { return []; }
  }

  async function loadJeopardy(start, end) {
    // Returns Map call_date -> user_id. Fails soft: a jeopardy query
    // error must never break the schedule.
    const map = new Map();
    try {
      if (!supabaseClient) return map;
      const { data, error } = await supabaseClient.from(TABLE)
        .select('call_date,user_id').gte('call_date', start).lte('call_date', end);
      if (error) { console.warn('Jeopardy Call load failed:', error); return map; }
      (data || []).forEach(r => map.set(String(r.call_date).slice(0, 10), r.user_id));
    } catch (e) { console.warn('Jeopardy Call load failed:', e); }
    return map;
  }

  /* ---- Weekly strip above the clinic panels ---- */
  function ensureStripEl() {
    let el = document.getElementById('jeopardyStrip');
    if (el) return el;
    const grid = document.querySelector('.clinic-grid');
    if (!grid || !grid.parentNode) return null;
    el = document.createElement('div');
    el.id = 'jeopardyStrip';
    grid.parentNode.insertBefore(el, grid);
    return el;
  }

  async function refreshStrip() {
    const el = ensureStripEl();
    if (!el) return;
    let dates = null;
    try {
      if (typeof getWeekDates === 'function') dates = getWeekDates();
    } catch (_) {}
    if (!dates || !dates.length) { el.innerHTML = ''; return; }
    const keys = dates.map(d => keyOf(d));
    const map = await loadJeopardy(keys[0], keys[keys.length - 1]);
    const todayKey = keyOf(new Date());
    let uid = null;
    try { uid = currentUser?.id || null; } catch (_) {}
    const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const cells = keys.map((k, i) => {
      const assigned = map.get(k);
      const isToday = k === todayKey;
      const isMine = assigned && uid && assigned === uid;
      const name = assigned ? nameById(assigned) : '—';
      return `<div style="flex:1;min-width:0;text-align:center;padding:6px 2px;border-radius:8px;${isToday ? 'background:#fff7ed;border:1px solid #fdba74;' : 'border:1px solid transparent;'}">
        <div style="font-size:11px;font-weight:700;color:#9a3412;text-transform:uppercase;letter-spacing:.04em">${dayNames[i]} ${dates[i].getDate()}</div>
        <div style="font-size:13px;font-weight:${isMine ? '900' : '650'};color:${assigned ? '#7c2d12' : '#cbd5e1'};white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="${esc(name)}">${esc(name)}</div>
      </div>`;
    }).join('');
    el.innerHTML = `<div style="display:flex;align-items:center;gap:10px;margin:10px 0;padding:10px 14px;border-radius:10px;background:#fff7ed;border:1px solid #fed7aa">
      <div style="flex:none;font-weight:900;font-size:13px;color:#9a3412">🎯 Jeopardy Call</div>
      <div style="flex:1;display:flex;gap:4px;min-width:0">${cells}</div>
    </div>`;
  }

  // Refresh the strip after the weekly schedule loads.
  if (typeof loadWeek === 'function') {
    const origLoadWeek = loadWeek;
    loadWeek = async function (...args) {
      const r = await origLoadWeek.apply(this, args);
      try { await refreshStrip(); } catch (_) {}
      return r;
    };
  }

  /* ---- Assignment tool: month view, admins + lead APP only ---- */
  function ensureModal() {
    let m = document.getElementById('jeopardyModal');
    if (m) return m;
    m = document.createElement('div');
    m.id = 'jeopardyModal';
    m.className = 'modal-overlay';
    m.innerHTML = `<div class="modal modal-wide"><div class="modal-header"><div class="modal-title">Jeopardy Call</div><button class="modal-close" type="button">×</button></div><div class="modal-body modal-scroll"><div id="jeopardyMessage" class="person-editor-message"></div><p style="color:#475569;font-size:13px;margin:0 0 12px">One backup person per day, in case somebody calls out. Only admins and the lead APP can change this. People already scheduled to work a day are not listed for that day. Jeopardy shows on the weekly schedule and on everybody's Calendar &amp; Print; it does not count as worked hours.</p><div style="display:flex;align-items:center;gap:10px;margin-bottom:10px"><button type="button" id="jeopardyPrev" class="modal-button cancel-button">← Previous</button><div id="jeopardyMonthLabel" style="font-weight:850;color:#17365d;font-size:15px;min-width:170px;text-align:center"></div><button type="button" id="jeopardyNext" class="modal-button cancel-button">Next →</button></div><div style="display:flex;gap:14px;align-items:flex-start;flex-wrap:wrap"><div id="jeopardyGrid" style="flex:1 1 520px;min-width:0"></div><div id="jeopardyCounts" style="flex:0 1 190px;min-width:160px"></div></div></div><div class="modal-footer"><button class="modal-button save-button" id="jeopardySave" type="button">Save Jeopardy</button><button class="modal-button cancel-button" id="jeopardyClose" type="button">Close</button></div></div>`;
    document.body.appendChild(m);
    m.querySelector('.modal-close').onclick = () => m.classList.remove('show');
    m.querySelector('#jeopardyClose').onclick = () => m.classList.remove('show');
    return m;
  }

  // Tool state: loaded = what the database had when last rendered,
  // pending = unsaved picks (kept across month switches).
  let toolYear = null;
  let toolMonth = null; // 0-based
  let toolLoaded = new Map();
  let toolPending = new Map();
  let toolBusy = new Map(); // "userId|dateKey" -> 'working' | 'leave'
  // People already scheduled to work a day are not offered as that
  // day's jeopardy option at all (Skyler, Dec 16 2026). The current
  // assignee stays listed so an existing assignment is never hidden
  // or silently changed; full-day leave still only warns.

  function monthRange(year, month) {
    const first = new Date(year, month, 1);
    const last = new Date(year, month + 1, 0);
    return { first, last, startKey: keyOf(first), endKey: keyOf(last) };
  }

  async function loadBusy(startKey, endKey) {
    // Who is already working, or on full-day leave, each day — working
    // people are excluded from that day's options; leave only warns.
    // Fails soft to everyone listed, no warnings.
    const busy = new Map();
    try {
      const [sRes, lRes] = await Promise.all([
        supabaseClient.from('schedules')
          .select('user_id,schedule_date,schedule_code')
          .gte('schedule_date', startKey).lte('schedule_date', endKey),
        supabaseClient.from('schedule_leave_hours')
          .select('user_id,leave_date,vacation_hours,professional_leave_hours,tdl_hours,holiday_hours')
          .gte('leave_date', startKey).lte('leave_date', endKey)
      ]);
      if (!sRes.error) {
        (sRes.data || []).forEach(r => {
          const code = String(r.schedule_code ?? '0');
          const n = Number(code);
          const working = code === 'A4' || (Number.isFinite(n) && n > 0);
          if (working) busy.set(`${r.user_id}|${String(r.schedule_date).slice(0, 10)}`, 'working');
        });
      }
      if (!lRes.error) {
        (lRes.data || []).forEach(r => {
          const total = Number(r.vacation_hours || 0) + Number(r.professional_leave_hours || 0) +
            Number(r.tdl_hours || 0) + Number(r.holiday_hours || 0);
          const k = `${r.user_id}|${String(r.leave_date).slice(0, 10)}`;
          if (total >= 12 && !busy.has(k)) busy.set(k, 'leave');
        });
      }
    } catch (e) { console.warn('Jeopardy busy check load failed:', e); }
    return busy;
  }

  window.openJeopardyManager = async function () {
    if (!canManage()) return;
    const m = ensureModal();
    const msg = m.querySelector('#jeopardyMessage');
    const grid = m.querySelector('#jeopardyGrid');
    const countsEl = m.querySelector('#jeopardyCounts');
    const label = m.querySelector('#jeopardyMonthLabel');
    if (toolYear === null) {
      const now = new Date();
      toolYear = now.getFullYear();
      toolMonth = now.getMonth();
    }
    toolLoaded = new Map();
    toolPending = new Map();
    msg.className = 'person-editor-message'; msg.textContent = '';

    function warningFor(userId, dateKey) {
      if (!userId) return '';
      const state = toolBusy.get(`${userId}|${dateKey}`);
      if (state === 'working') return '⚠️ Already working this day';
      if (state === 'leave') return '⚠️ On leave this day';
      return '';
    }

    function renderCounts() {
      // Per-person totals for the displayed month, including unsaved
      // picks, so uneven spread is visible while assigning.
      if (!countsEl) return;
      const { first, last } = monthRange(toolYear, toolMonth);
      const counts = new Map();
      for (let d = new Date(first); d <= last; d.setDate(d.getDate() + 1)) {
        const k = keyOf(d);
        const id = toolPending.has(k) ? toolPending.get(k) : (toolLoaded.get(k) || '');
        if (id) counts.set(id, (counts.get(id) || 0) + 1);
      }
      const rows = eligiblePeople()
        .map(p => ({ name: personName(p), n: counts.get(p.id) || 0 }))
        .sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
      const max = rows.length ? rows[0].n : 0;
      countsEl.innerHTML = `<div style="font-weight:850;color:#17365d;font-size:13px;margin-bottom:6px">Jeopardy totals</div>` +
        rows.map(r => `<div style="display:flex;justify-content:space-between;gap:8px;padding:3px 6px;border-radius:6px;font-size:12px;${r.n === max && max > 0 ? 'background:#fff7ed;font-weight:800;color:#9a3412;' : r.n === 0 ? 'color:#94a3b8;' : 'color:#334155;'}"><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(r.name)}</span><span>${r.n}</span></div>`).join('') +
        `<div style="font-size:11px;color:#94a3b8;margin-top:6px">This month, including unsaved picks.</div>`;
    }

    async function renderMonth() {
      const { first, last, startKey, endKey } = monthRange(toolYear, toolMonth);
      label.textContent = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' }).format(first);
      grid.innerHTML = '<div class="my-schedule-empty">Loading jeopardy…</div>';
      const [fetched, busy] = await Promise.all([
        loadJeopardy(startKey, endKey),
        loadBusy(startKey, endKey)
      ]);
      toolBusy = busy;
      for (let d = new Date(first); d <= last; d.setDate(d.getDate() + 1)) {
        const k = keyOf(d);
        toolLoaded.set(k, fetched.get(k) || '');
      }
      const people = eligiblePeople();
      const todayKey = keyOf(new Date());
      const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      let cells = dayNames.map(n =>
        `<div style="text-align:center;font-size:11px;font-weight:800;color:#64748b;text-transform:uppercase;letter-spacing:.04em;padding:4px 0">${n}</div>`
      ).join('');
      for (let i = 0; i < first.getDay(); i++) cells += '<div></div>';
      for (let d = new Date(first); d <= last; d.setDate(d.getDate() + 1)) {
        const k = keyOf(d);
        const currentId = toolPending.has(k) ? toolPending.get(k) : (toolLoaded.get(k) || '');
        const dayPeople = people.filter(p =>
          p.id === currentId || toolBusy.get(`${p.id}|${k}`) !== 'working');
        const opts = [`<option value="">— No jeopardy —</option>`].concat(dayPeople.map(p =>
          `<option value="${esc(p.id)}" ${p.id === currentId ? 'selected' : ''}>${esc(personName(p))} (${esc(p.clinic_site || '')})</option>`)).join('');
        const warn = warningFor(currentId, k);
        cells += `<div style="border:1px solid ${k === todayKey ? '#fdba74' : '#e2e8f0'};border-radius:9px;padding:6px;min-width:0;${k === todayKey ? 'background:#fff7ed;' : ''}">
          <div style="font-weight:850;color:#17365d;font-size:13px;margin-bottom:4px">${d.getDate()}</div>
          <select data-date="${esc(k)}" style="width:100%;min-height:34px;border:1px solid #d4dfeb;border-radius:8px;padding:4px 6px;color:#17365d;font-weight:650;font-size:12px">${opts}</select>
          <div data-warn="${esc(k)}" style="font-size:11px;font-weight:700;color:#b45309;margin-top:4px;min-height:14px">${esc(warn)}</div>
        </div>`;
      }
      grid.innerHTML = `<div style="display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:6px">${cells}</div>`;
      grid.querySelectorAll('select[data-date]').forEach(sel => {
        sel.onchange = () => {
          const date = sel.dataset.date, val = sel.value, old = toolLoaded.get(date) || '';
          if (val === old) toolPending.delete(date); else toolPending.set(date, val);
          const warnEl = grid.querySelector(`[data-warn="${date}"]`);
          if (warnEl) warnEl.textContent = warningFor(val, date);
          renderCounts();
        };
      });
      renderCounts();
    }

    m.querySelector('#jeopardyPrev').onclick = async () => {
      toolMonth--; if (toolMonth < 0) { toolMonth = 11; toolYear--; }
      await renderMonth();
    };
    m.querySelector('#jeopardyNext').onclick = async () => {
      toolMonth++; if (toolMonth > 11) { toolMonth = 0; toolYear++; }
      await renderMonth();
    };
    m.querySelector('#jeopardySave').onclick = async function () {
      const btn = this; btn.disabled = true; btn.textContent = 'Saving…';
      try {
        // Save only what changed — days not touched are never rewritten.
        let changed = 0;
        for (const [date, val] of [...toolPending.entries()]) {
          changed++;
          if (!val) {
            const { error } = await supabaseClient.from(TABLE).delete().eq('call_date', date);
            if (error) throw error;
          } else {
            const { error } = await supabaseClient.from(TABLE).upsert(
              { call_date: date, user_id: val, updated_by: currentUser?.id || null, updated_at: new Date().toISOString() },
              { onConflict: 'call_date' }
            );
            if (error) throw error;
          }
        }
        toolPending = new Map();
        msg.className = 'person-editor-message success';
        msg.textContent = changed ? 'Jeopardy Call saved.' : 'No changes to save.';
        await renderMonth();
        try { await refreshStrip(); } catch (_) {}
      } catch (e) {
        console.error(e);
        msg.className = 'person-editor-message error';
        msg.textContent = e.message || 'Unable to save jeopardy.';
      } finally { btn.disabled = false; btn.textContent = 'Save Jeopardy'; }
    };

    m.classList.add('show');
    await renderMonth();
  };

  /* ---- Provider view: "My Jeopardy Call" — every day I am backup ---- */
  window.openMyJeopardyCall = async function () {
    const meId = (isViewAs() && window.viewAsProfile?.id) || currentUser?.id;
    let m = document.getElementById('myJeopardyModal');
    if (!m) {
      m = document.createElement('div');
      m.id = 'myJeopardyModal';
      m.className = 'modal-overlay';
      m.innerHTML = `<div class="modal modal-wide"><div class="modal-header"><div class="modal-title">My Jeopardy Call</div><button class="modal-close" type="button">×</button></div><div class="modal-body modal-scroll"><p style="color:#475569;font-size:13px;margin:0 0 12px">Days you are the Jeopardy Call backup — the person called if somebody calls out. Jeopardy does not count as worked hours.</p><div id="myJeopardyDays"></div></div><div class="modal-footer"><button class="modal-button cancel-button" id="myJeopardyClose" type="button">Close</button></div></div>`;
      document.body.appendChild(m);
      const close = () => m.classList.remove('show');
      m.querySelector('.modal-close').onclick = close;
      m.querySelector('#myJeopardyClose').onclick = close;
    }
    const box = m.querySelector('#myJeopardyDays');
    box.innerHTML = '<p style="color:#64748b;font-size:13px">Loading…</p>';
    m.classList.add('show');
    try {
      const { data, error } = await supabaseClient.from(TABLE)
        .select('call_date').eq('user_id', meId).order('call_date', { ascending: true });
      if (error) throw error;
      const today = keyOf(new Date());
      const fmt = k => localDate(k).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
      const upcoming = (data || []).map(r => String(r.call_date).slice(0, 10)).filter(k => k >= today);
      const past = (data || []).map(r => String(r.call_date).slice(0, 10)).filter(k => k < today).reverse();
      const line = k => `<div style="display:flex;justify-content:space-between;padding:8px 3px;border-bottom:1px dashed #e5e7eb;font-size:13px"><span style="font-weight:700;color:#17365d">🃏 ${esc(fmt(k))}</span>${k === today ? '<span style="font-weight:800;color:#b45309">Today</span>' : ''}</div>`;
      box.innerHTML =
        (upcoming.length ? upcoming.map(line).join('') : '<p style="color:#64748b;font-size:13px">No upcoming Jeopardy Call days assigned to you.</p>') +
        (past.length ? `<p style="color:#64748b;font-size:12px;font-weight:800;text-transform:uppercase;letter-spacing:.05em;margin:16px 0 4px">Previous days</p>` + past.map(line).join('') : '');
    } catch (e) {
      box.innerHTML = `<p style="color:#b91c1c;font-size:13px">Could not load your Jeopardy Call days: ${esc(e.message || e)}</p>`;
    }
  };
})();
