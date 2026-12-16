/* ACC Schedule Manager — Trade Center (1:1 swaps only)
 *
 * Settled rules (do not soften them here):
 * - Every trade is a 1:1 swap. No one-way handoffs.
 * - Regular-shift trades are only for a CLOSED quarter: a scheduling
 *   period with active = false whose period_end has passed. While a
 *   quarter is open, the regular proposer is not offered.
 * - A swap moves only schedule code + work_site. Leave and Admin hours
 *   stay with the person on their original date (the accept RPC never
 *   touches those tables).
 * - A trade moves only when the target accepts. Admins are notified only
 *   on acceptance (via the accept RPC); the target is notified on request
 *   (DB trigger on insert); the holder is notified on decline (decline RPC).
 * - A swap is blocked if either person already works the other person's
 *   day (worked = code 12, A4, or numeric > 0; a leave-only day does not
 *   block). Acceptance re-checks everything in the RPC.
 * - External workers never get Trade Center (they only sign up for
 *   additional shifts). View-as mode never shows it either.
 * - Everything here fails soft: a trade load error must never break the
 *   dashboard, the schedule grid, or the calendar.
 */
(function () {
  'use strict';
  const VERSION = '2026.10.23.1';
  console.info(`[ACC Schedule Manager] trade center loaded: ${VERSION}`);
  const TABLE = 'schedule_trade_requests';

  const esc = v => String(v ?? '').replace(/[&<>\"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const role = () => { try { return currentProfile?.role || ''; } catch (_) { return ''; } };
  const isAdmin = () => role() === 'admin';
  const isExternal = () => role() === 'external';
  const isViewAs = () => { try { return Boolean(window.viewAsActive); } catch (_) { return false; } };
  const eligible = () => !isExternal() && !isViewAs() && ['admin', 'manager', 'medical_director', 'provider'].includes(role());
  const me = () => { try { return currentUser?.id || null; } catch (_) { return null; } };
  const todayKey = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const localDate = k => { const [y, m, d] = String(k).slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d); };
  const fmtDate = k => { if (!k) return '—'; try { return new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }).format(localDate(k)); } catch (_) { return String(k); } };
  const weekLabel = ws => { const s = localDate(ws), e = new Date(s); e.setDate(e.getDate() + 6); const f = d => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' }).format(d); return `Week of ${f(s)} – ${f(e)}`; };
  const personName = p => { if (!p) return 'Unknown'; try { return getProfileName(p); } catch (_) { return [p.first_name, p.last_name].filter(Boolean).join(' ') || 'Unknown'; } };
  const personById = id => { try { return (profiles || []).find(p => p.id === id) || null; } catch (_) { return null; } };
  const codeHours = code => { if (code === '12') return 12; if (code === 'A4') return 4; const n = Number(code); return Number.isFinite(n) && n >= 0 && n <= 12 ? n : 0; };
  const isWorked = code => codeHours(code) > 0;
  const codeLabel = code => code === 'A4' ? 'Admin' : code === '12' ? '12 hours' : `${code} hours`;
  const siteLabel = (site, person) => site || (person?.clinic_site || '—');

  /* ---- Quarters: a quarter is CLOSED for trades once every picker
   * has submitted — every active provider with a pick order has
   * closed_at set and is not open. Non-picker access rows (manager /
   * staff / admin, null pick order) never submit and don't block.
   * Quarters entirely in the past drop off the list. ---- */
  async function loadPeriods() {
    try {
      if (Array.isArray(allSchedulingPeriods) && allSchedulingPeriods.length) return allSchedulingPeriods;
    } catch (_) {}
    try {
      const { data, error } = await supabaseClient.from('scheduling_periods')
        .select('id,name,period_start,period_end,active').order('period_start');
      if (!error) return data || [];
    } catch (_) {}
    return [];
  }
  async function loadClosedPeriods(periods) {
    try {
      const { data, error } = await supabaseClient
        .from('scheduling_period_access')
        .select('period_id,user_id,is_open,closed_at,pick_order');
      if (error) return [];
      const pickerIds = new Set((profiles || [])
        .filter(p => p.active && p.role === 'provider')
        .map(p => p.id));
      const byPeriod = new Map();
      (data || []).forEach(row => {
        if (row.pick_order === null || row.pick_order === undefined) return;
        if (!pickerIds.has(row.user_id)) return;
        if (!byPeriod.has(row.period_id)) byPeriod.set(row.period_id, []);
        byPeriod.get(row.period_id).push(row);
      });
      return (periods || []).filter(p => {
        if (!p.period_end || String(p.period_end).slice(0, 10) < todayKey()) return false;
        const rows = byPeriod.get(p.id) || [];
        return rows.length > 0 && rows.every(r => !r.is_open && r.closed_at);
      }).sort((a, b) => String(b.period_end).localeCompare(String(a.period_end)));
    } catch (_) { return []; }
  }

  function eligiblePeople() {
    try {
      return (profiles || [])
        .filter(p => p.active && p.role === 'provider' && p.id !== me())
        .slice().sort((a, b) => personName(a).localeCompare(personName(b)));
    } catch (_) { return []; }
  }

  async function loadWorkedDays(userId, period) {
    const { data, error } = await supabaseClient.from('schedules')
      .select('schedule_date,schedule_code,work_site')
      .eq('user_id', userId)
      .gte('schedule_date', period.period_start)
      .lte('schedule_date', period.period_end)
      .order('schedule_date');
    if (error) throw error;
    const person = personById(userId);
    return (data || [])
      // Legacy Admin (A4) days are not tradeable: Admin hours stay
      // with the person on their original date, like leave.
      .filter(r => isWorked(r.schedule_code) && r.schedule_code !== 'A4')
      .map(r => ({
        date: r.schedule_date,
        code: r.schedule_code,
        // A stored null site on a 12-hour shift counts as the holder's
        // primary clinic (same rule the schedule grid uses on display).
        site: r.work_site || (r.schedule_code === '12' ? (person?.clinic_site || null) : null),
        label: `${fmtDate(r.schedule_date)} · ${codeLabel(r.schedule_code)} · ${siteLabel(r.work_site || (r.schedule_code === '12' ? (person?.clinic_site || null) : null), person)}`
      }));
  }

  async function loadTrades() {
    const uid = me();
    if (!uid) return [];
    try {
      const { data, error } = await supabaseClient.from(TABLE)
        .select('*').or(`from_user_id.eq.${uid},to_user_id.eq.${uid}`)
        .order('created_at', { ascending: false }).limit(100);
      if (error) throw error;
      return data || [];
    } catch (e) {
      console.warn('Trade Center load failed:', e);
      return [];
    }
  }

  /* ---- Holiday trades: pending requests live in Trade Center only.
   * Turfland providers propose from My Holidays; incoming/outgoing
   * requests are managed here. Acceptance runs the holiday accept RPC,
   * which swaps the two days on the schedule immediately. ---- */
  const isTurflandEmployee = () => { try { return !isViewAs() && currentProfile?.role === 'provider' && currentProfile?.clinic_site === 'Turfland'; } catch (_) { return false; } };

  async function loadHolidayTrades() {
    const uid = me();
    if (!uid) return { trades: [], names: {} };
    try {
      const [tRes, dRes] = await Promise.all([
        supabaseClient.from('holiday_trades')
          .select('id,year,from_user_id,from_holiday_key,to_user_id,to_holiday_key,status,responded_at,created_at')
          .or(`from_user_id.eq.${uid},to_user_id.eq.${uid}`)
          .order('created_at', { ascending: false }).limit(100),
        supabaseClient.from('holiday_definitions').select('key,name')
      ]);
      if (tRes.error) throw tRes.error;
      const names = {};
      (dRes.data || []).forEach(d => { names[d.key] = d.name; });
      return { trades: tRes.data || [], names };
    } catch (e) {
      console.warn('Holiday trade load failed:', e);
      return { trades: [], names: {} };
    }
  }

  function holidayTradeCard(t, direction, names) {
    const otherId = direction === 'incoming' ? t.from_user_id : t.to_user_id;
    const other = personName(personById(otherId));
    const yourKey = direction === 'incoming' ? t.to_holiday_key : t.from_holiday_key;
    const theirKey = direction === 'incoming' ? t.from_holiday_key : t.to_holiday_key;
    const yourSide = `${names[yourKey] || yourKey} (${t.year})`;
    const theirSide = `${names[theirKey] || theirKey} (${t.year})`;
    let actions = '';
    if (t.status === 'pending' && direction === 'incoming') {
      actions = `<div class="trade-card-actions"><button class="modal-button save-button" type="button" data-holiday-accept="${esc(t.id)}">Accept Trade</button><button class="modal-button cancel-button" type="button" data-holiday-decline="${esc(t.id)}">Decline</button></div>`;
    } else if (t.status === 'pending' && direction === 'outgoing') {
      actions = `<div class="trade-card-actions"><button class="modal-button cancel-button" type="button" data-holiday-cancel="${esc(t.id)}">Cancel Request</button></div>`;
    }
    return `<div class="trade-card" data-trade-id="${esc(t.id)}"><div class="trade-card-title">Holiday swap · <span class="trade-status ${esc(t.status)}">Pending</span></div><div class="trade-card-body">With <strong>${esc(other)}</strong><br>Your side: <strong>${esc(yourSide)}</strong><br>Their side: <strong>${esc(theirSide)}</strong></div><div class="trade-card-meta">Requested ${esc(fmtDate(String(t.created_at).slice(0, 10)))}${t.responded_at ? ` · Responded ${esc(fmtDate(String(t.responded_at).slice(0, 10)))}` : ''}</div>${actions}</div>`;
  }

  function sideLabel(t, which) {
    if (t.trade_type === 'critical_labs') {
      const w = which === 'from' ? t.from_week_start : t.to_week_start;
      return weekLabel(w);
    }
    const d = which === 'from' ? t.from_date : t.to_date;
    const c = which === 'from' ? t.from_code : t.to_code;
    const s = which === 'from' ? t.from_site : t.to_site;
    const person = personById(which === 'from' ? t.from_user_id : t.to_user_id);
    const confirmed = which === 'from' ? t.to_confirmed_code : t.from_confirmed_code;
    const base = `${fmtDate(d)} · ${codeLabel(c)} · ${siteLabel(s, person)}`;
    return confirmed && confirmed !== c ? `${base} (confirmed ${codeLabel(confirmed)})` : base;
  }

  function tradeCard(t, direction) {
    const otherId = direction === 'incoming' ? t.from_user_id : t.to_user_id;
    const other = personName(personById(otherId));
    const status = t.status;
    const statusText = { pending: 'Pending', accepted: 'Accepted', declined: 'Declined', cancelled: 'Cancelled' }[status] || status;
    const typeText = t.trade_type === 'critical_labs' ? 'After-Hours Call coverage swap' : 'Regular shift swap';
    const periodName = (() => { try { return (allSchedulingPeriods || []).find(p => p.id === t.period_id)?.name || ''; } catch (_) { return ''; } })();
    let actions = '';
    if (status === 'pending' && direction === 'incoming') {
      actions = `<div class="trade-card-actions"><button class="modal-button save-button" type="button" data-trade-accept="${esc(t.id)}">Accept Trade</button><button class="modal-button cancel-button" type="button" data-trade-decline="${esc(t.id)}">Decline</button></div>`;
    } else if (status === 'pending' && direction === 'outgoing') {
      actions = `<div class="trade-card-actions"><button class="modal-button cancel-button" type="button" data-trade-cancel="${esc(t.id)}">Cancel Request</button></div>`;
    }
    return `<div class="trade-card" data-trade-id="${esc(t.id)}"><div class="trade-card-title">${esc(typeText)} · <span class="trade-status ${esc(status)}">${esc(statusText)}</span></div><div class="trade-card-body">With <strong>${esc(other)}</strong>${periodName ? ` · ${esc(periodName)}` : ''}<br>Your side: <strong>${esc(sideLabel(t, direction === 'incoming' ? 'to' : 'from'))}</strong><br>Their side: <strong>${esc(sideLabel(t, direction === 'incoming' ? 'from' : 'to'))}</strong></div><div class="trade-card-meta">Requested ${esc(fmtDate(String(t.created_at).slice(0, 10)))}${t.responded_at ? ` · Responded ${esc(fmtDate(String(t.responded_at).slice(0, 10)))}` : ''}</div>${actions}</div>`;
  }

  function installStyles() {
    if (document.getElementById('tradeCenterStyles')) return;
    const s = document.createElement('style');
    s.id = 'tradeCenterStyles';
    s.textContent = `
      #tradeCenterModal .trade-card{border:1px solid #e2e8f0;border-radius:9px;padding:12px;margin-bottom:10px;background:#fff}
      #tradeCenterModal .trade-card-title{font-weight:800;color:#17365d;margin-bottom:4px}
      #tradeCenterModal .trade-card-body{font-size:12px;line-height:1.55;color:#475569}
      #tradeCenterModal .trade-card-meta{font-size:10px;color:#94a3b8;margin-top:7px}
      #tradeCenterModal .trade-card-actions{display:flex;gap:7px;flex-wrap:wrap;margin-top:9px}
      #tradeCenterModal .trade-status{font-size:10px;font-weight:850;border-radius:999px;padding:3px 8px;background:#f1f5f9;color:#64748b}
      #tradeCenterModal .trade-status.pending{background:#fef3c7;color:#92400e}
      #tradeCenterModal .trade-status.accepted{background:#dcfce7;color:#166534}
      #tradeCenterModal .trade-status.declined,#tradeCenterModal .trade-status.cancelled{background:#fee2e2;color:#991b1b}
      #tradeCenterModal .trade-form label{font-size:12px;font-weight:700;color:#475569}
      #tradeCenterModal .trade-form select,#tradeCenterModal .trade-form input{width:100%;margin-top:5px;margin-bottom:12px;padding:8px;border:1px solid #cbd5e1;border-radius:7px;background:#fff;color:#17365d;font-weight:700}
      #tradeCenterModal .trade-message{border-radius:7px;padding:10px;margin-bottom:12px;font-size:12px;font-weight:700;display:none}
      #tradeCenterModal .trade-message.error{display:block;background:#fee2e2;color:#991b1b}
      #tradeCenterModal .trade-message.success{display:block;background:#dcfce7;color:#166534}
      #tradeCenterModal .trade-empty{padding:20px;text-align:center;color:#64748b;border:1px dashed #cbd5e1;border-radius:8px}
      .acc-nav-item#navTradeCenter{border-color:#ddd6fe}
    `;
    document.head.appendChild(s);
  }

  function ensureModal() {
    let m = document.getElementById('tradeCenterModal');
    if (m) return m;
    m = document.createElement('div');
    m.id = 'tradeCenterModal';
    m.className = 'modal-overlay';
    m.innerHTML = `<div class="modal modal-wide"><div class="modal-header"><div class="modal-title">Trade Center</div><button class="modal-close" type="button">×</button></div><div class="modal-body modal-scroll"><div id="tradeCenterMessage" class="trade-message"></div><p style="color:#475569;font-size:13px;margin:0 0 12px">All trades are 1:1 swaps — you give a day and take a day. A trade only moves when the other person accepts it. Admins are notified when a trade is accepted.</p><div id="tradeCenterProposeWrap" style="margin-bottom:14px"></div><h3 style="color:#17365d;font-size:14px;margin:14px 0 8px">Incoming requests</h3><div id="tradeCenterIncoming"></div><h3 style="color:#17365d;font-size:14px;margin:14px 0 8px">Outgoing requests</h3><div id="tradeCenterOutgoing"></div><div id="tradeCenterHolidaySection"><h3 style="color:#17365d;font-size:14px;margin:14px 0 8px">Holiday trades</h3><p style="color:#475569;font-size:13px;margin:0 0 12px">Holiday swaps are 1:1 like other trades. Propose one from My Holidays; on acceptance the two days swap on the schedule right away.</p><h4 style="color:#17365d;font-size:13px;margin:10px 0 8px">Incoming</h4><div id="tradeCenterHolidayIncoming"></div><h4 style="color:#17365d;font-size:13px;margin:10px 0 8px">Outgoing</h4><div id="tradeCenterHolidayOutgoing"></div></div></div><div class="modal-footer"><button class="modal-button cancel-button" id="tradeCenterClose" type="button">Close</button></div></div>`;
    document.body.appendChild(m);
    m.querySelector('.modal-close').onclick = () => m.classList.remove('show');
    m.querySelector('#tradeCenterClose').onclick = () => m.classList.remove('show');
    return m;
  }

  function showMessage(msg, kind) {
    const el = document.getElementById('tradeCenterMessage');
    if (!el) return;
    el.textContent = msg || '';
    el.className = `trade-message ${kind || ''}`;
  }

  async function refreshLists() {
    const incomingBox = document.getElementById('tradeCenterIncoming');
    const outgoingBox = document.getElementById('tradeCenterOutgoing');
    if (!incomingBox || !outgoingBox) return;
    incomingBox.innerHTML = '<div class="trade-empty">Loading…</div>';
    outgoingBox.innerHTML = '<div class="trade-empty">Loading…</div>';
    const trades = await loadTrades();
    tradeCache = trades;
    const uid = me();
    const incoming = trades.filter(t => t.to_user_id === uid);
    const outgoing = trades.filter(t => t.from_user_id === uid);
    incomingBox.innerHTML = incoming.length ? incoming.map(t => tradeCard(t, 'incoming')).join('') : '<div class="trade-empty">No incoming trade requests.</div>';
    outgoingBox.innerHTML = outgoing.length ? outgoing.map(t => tradeCard(t, 'outgoing')).join('') : '<div class="trade-empty">No outgoing trade requests.</div>';
    const holSection = document.getElementById('tradeCenterHolidaySection');
    if (holSection) {
      if (!isTurflandEmployee()) {
        holSection.style.display = 'none';
      } else {
        holSection.style.display = '';
        const holIn = document.getElementById('tradeCenterHolidayIncoming');
        const holOut = document.getElementById('tradeCenterHolidayOutgoing');
        if (holIn) holIn.innerHTML = '<div class="trade-empty">Loading…</div>';
        if (holOut) holOut.innerHTML = '<div class="trade-empty">Loading…</div>';
        const { trades: holTrades, names } = await loadHolidayTrades();
        const holIncoming = holTrades.filter(t => t.to_user_id === uid && t.status === 'pending');
        const holOutgoing = holTrades.filter(t => t.from_user_id === uid && t.status === 'pending');
        if (holIn) holIn.innerHTML = holIncoming.length ? holIncoming.map(t => holidayTradeCard(t, 'incoming', names)).join('') : '<div class="trade-empty">No incoming holiday requests.</div>';
        if (holOut) holOut.innerHTML = holOutgoing.length ? holOutgoing.map(t => holidayTradeCard(t, 'outgoing', names)).join('') : '<div class="trade-empty">No outgoing holiday requests.</div>';
      }
    }
    const modal = document.getElementById('tradeCenterModal');
    if (!modal) return;
    modal.querySelectorAll('[data-trade-accept]').forEach(b => b.onclick = () => actOnTrade(b.dataset.tradeAccept, 'accept'));
    modal.querySelectorAll('[data-trade-decline]').forEach(b => b.onclick = () => actOnTrade(b.dataset.tradeDecline, 'decline'));
    modal.querySelectorAll('[data-trade-cancel]').forEach(b => b.onclick = () => actOnTrade(b.dataset.tradeCancel, 'cancel'));
    modal.querySelectorAll('[data-holiday-accept]').forEach(b => b.onclick = () => actOnHolidayTrade(b.dataset.holidayAccept, 'accept'));
    modal.querySelectorAll('[data-holiday-decline]').forEach(b => b.onclick = () => actOnHolidayTrade(b.dataset.holidayDecline, 'decline'));
    modal.querySelectorAll('[data-holiday-cancel]').forEach(b => b.onclick = () => actOnHolidayTrade(b.dataset.holidayCancel, 'cancel'));
  }

  // Non-holiday partial: numeric code under 12 that is not a locked
  // holiday prefill. Those trades reconfirm working hours (Skyler,
  // Dec 16 2026); holiday partials stay as offered.
  function isNonHolidayPartial(userId, dateKey, code) {
    const n = Number(code);
    if (!Number.isFinite(n) || n <= 0 || n >= 12) return false;
    try {
      if (typeof window.holidayPrefillFor === 'function' && window.holidayPrefillFor(userId, dateKey)) return false;
    } catch (_) {}
    return true;
  }
  function isHolidayPartial(userId, dateKey, code) {
    const n = Number(code);
    if (!Number.isFinite(n) || n <= 0 || n >= 12) return false;
    try {
      return typeof window.holidayPrefillFor === 'function' && Boolean(window.holidayPrefillFor(userId, dateKey));
    } catch (_) { return false; }
  }
  // Each person confirms the hours for the day THEY receive, but only
  // when the trade involves a non-holiday partial and the day they
  // receive is not itself a holiday partial (holiday 8s stay 8, even
  // in a mixed trade against a non-holiday partial).
  function needsConfirm(receivedHolderId, receivedDate, receivedCode, otherUserId, otherDate, otherCode) {
    const involvesPartial =
      isNonHolidayPartial(receivedHolderId, receivedDate, receivedCode) ||
      isNonHolidayPartial(otherUserId, otherDate, otherCode);
    return involvesPartial && !isHolidayPartial(receivedHolderId, receivedDate, receivedCode);
  }
  let tradeCache = [];

  async function actOnTrade(id, action) {
    showMessage('', '');
    try {
      if (action === 'accept') {
        const t = tradeCache.find(x => x.id === id);
        let confirmed = null;
        if (t && t.trade_type === 'regular_shift' &&
            needsConfirm(t.from_user_id, t.from_date, t.from_code,
                         t.to_user_id, t.to_date, t.to_code)) {
          const answer = window.prompt(
            `This trade involves a partial day. Confirm the hours you will work on ${fmtDate(t.from_date)} (1–12):`,
            String(Number(t.from_code) || 12));
          if (answer === null) return;
          const hrs = Number(answer);
          if (!Number.isFinite(hrs) || hrs <= 0 || hrs > 12) {
            showMessage('Confirmed working hours must be between 1 and 12.', 'error');
            return;
          }
          confirmed = String(hrs);
        }
        const { data, error } = await supabaseClient.rpc('accept_trade_request', { p_trade_id: id, p_confirmed_code: confirmed });
        if (error) throw error;
        if (data && data.ok === false) { showMessage(data.error || 'This trade could no longer be accepted.', 'error'); await refreshLists(); return; }
        showMessage('Trade accepted. Both schedules have been swapped.', 'success');
      } else if (action === 'decline') {
        const { data, error } = await supabaseClient.rpc('decline_trade_request', { p_trade_id: id });
        if (error) throw error;
        if (data && data.ok === false) { showMessage(data.error || 'This trade could not be declined.', 'error'); await refreshLists(); return; }
        showMessage('Trade declined.', 'success');
      } else {
        const { error } = await supabaseClient.from(TABLE).update({ status: 'cancelled', responded_at: new Date().toISOString() })
          .eq('id', id).eq('from_user_id', me()).eq('status', 'pending');
        if (error) throw error;
        showMessage('Trade request cancelled.', 'success');
      }
      await refreshLists();
      // A swap changes the schedule grid (and, for After-Hours Call, the
      // banner/calendar on next load), so reload the current week.
      try { if (typeof loadWeek === 'function') await loadWeek(); } catch (_) {}
    } catch (e) {
      console.warn('Trade action failed:', e);
      // Until the schema file is applied, these calls fail with a
      // missing-table/function error — say so plainly, don't crash.
      showMessage(/relation .* does not exist|function .* does not exist|Could not find/i.test(String(e?.message || e))
        ? 'Trade requests are not set up yet — the Trade Center database tables still need to be applied.'
        : (e?.message || 'That trade action could not be completed.'));
      await refreshLists();
    }
  }

  async function actOnHolidayTrade(id, action) {
    showMessage('', '');
    try {
      if (action === 'accept') {
        const { error } = await supabaseClient.rpc('accept_holiday_trade', { p_trade_id: id });
        if (error) throw error;
        showMessage('Holiday trade accepted. Both days have been swapped.', 'success');
      } else if (action === 'decline') {
        const { error } = await supabaseClient.from('holiday_trades')
          .update({ status: 'declined', responded_at: new Date().toISOString() })
          .eq('id', id).eq('to_user_id', me()).eq('status', 'pending');
        if (error) throw error;
        showMessage('Holiday trade declined.', 'success');
      } else {
        const { error } = await supabaseClient.from('holiday_trades')
          .delete().eq('id', id).eq('from_user_id', me()).eq('status', 'pending');
        if (error) throw error;
        showMessage('Holiday trade request cancelled.', 'success');
      }
      await refreshLists();
      try { if (typeof loadWeek === 'function') await loadWeek(); } catch (_) {}
    } catch (e) {
      console.warn('Holiday trade action failed:', e);
      showMessage(/relation .* does not exist|function .* does not exist|Could not find/i.test(String(e?.message || e))
        ? 'Holiday trades are not set up yet — the holiday database tables still need to be applied.'
        : (e?.message || 'That holiday trade action could not be completed.'));
      await refreshLists();
    }
  }

  /* ---- Propose a regular-shift trade (closed quarters only) ---- */
  async function openProposeDialog() {
    if (role() !== 'provider') return;
    const modal = ensureModal();
    const wrap = document.getElementById('tradeCenterProposeWrap');
    if (!wrap) return;
    wrap.innerHTML = '<div class="trade-empty">Loading closed quarters…</div>';
    const periods = await loadPeriods();
    const closed = await loadClosedPeriods(periods);
    if (!closed.length) {
      wrap.innerHTML = '<div class="trade-empty">No closed quarters yet. Regular-shift trades open once everyone in a quarter has submitted.</div>';
      return;
    }
    wrap.innerHTML = `<div class="trade-form"><label for="tradePeriod">Closed quarter</label><select id="tradePeriod">${closed.map(p => `<option value="${esc(p.id)}">${esc(p.name)} (${esc(p.period_start)} – ${esc(p.period_end)})</option>`).join('')}</select><label for="tradeMyDay">Your day (worked days in this quarter)</label><select id="tradeMyDay"><option value="">Choose a quarter first</option></select><label for="tradePerson">Trade with</label><select id="tradePerson"><option value="">Choose a person</option>${eligiblePeople().map(p => `<option value="${esc(p.id)}">${esc(personName(p))} (${esc(p.clinic_site || '')})</option>`).join('')}</select><label for="tradeTheirDay">Their day (same week, same clinic)</label><select id="tradeTheirDay"><option value="">Choose a person first</option></select><div id="tradeConfirmWrap" style="display:none"><label for="tradeConfirmHours" id="tradeConfirmLabel">Hours you will work</label><input id="tradeConfirmHours" type="number" min="1" max="12" step="0.5"><p style="color:#64748b;font-size:12px;margin:0 0 12px">This trade involves a partial day, so confirm your working hours for the day you are taking. Leave stays on its original date — adjust it separately if needed. They will confirm their own hours when they accept.</p></div><div id="tradeProposeError" class="trade-message error" style="display:none"></div><button class="modal-button save-button" id="tradeProposeConfirm" type="button">Propose 1:1 Trade</button></div>`;
    const periodSel = wrap.querySelector('#tradePeriod');
    const myDaySel = wrap.querySelector('#tradeMyDay');
    const personSel = wrap.querySelector('#tradePerson');
    const theirDaySel = wrap.querySelector('#tradeTheirDay');
    const errBox = wrap.querySelector('#tradeProposeError');
    let myDays = [], theirDays = [];
    const setErr = msg => { if (!errBox) return; errBox.textContent = msg || ''; errBox.style.display = msg ? 'block' : 'none'; };
    const fillDays = async () => {
      const period = closed.find(p => p.id === periodSel.value);
      if (!period) return;
      try {
        myDays = await loadWorkedDays(me(), period);
        myDaySel.innerHTML = myDays.length
          ? '<option value="">Choose your day</option>' + myDays.map((d, i) => `<option value="${i}">${esc(d.label)}</option>`).join('')
          : '<option value="">No worked days in this quarter</option>';
      } catch (e) {
        console.warn('Trade day load failed:', e);
        myDaySel.innerHTML = '<option value="">Could not load your days</option>';
      }
      await fillTheirDays();
    };
    // Trades must stay within one Sunday–Saturday week (Skyler,
    // Dec 16 2026), so their-day choices filter to your day's week.
    const weekStartKey = dateKey => {
      const d = new Date(dateKey + 'T12:00:00');
      d.setDate(d.getDate() - d.getDay());
      return d.toISOString().slice(0, 10);
    };
    const fillTheirDays = async () => {
      const period = closed.find(p => p.id === periodSel.value);
      const personId = personSel.value;
      const myDay = myDays[Number(myDaySel.value)];
      if (!period || !personId) { theirDaySel.innerHTML = '<option value="">Choose a person first</option>'; theirDays = []; return; }
      if (!myDay) { theirDaySel.innerHTML = '<option value="">Choose your day first</option>'; theirDays = []; return; }
      try {
        const all = await loadWorkedDays(personId, period);
        theirDays = all.filter(d => weekStartKey(d.date) === weekStartKey(myDay.date) && d.site === myDay.site);
        theirDaySel.innerHTML = theirDays.length
          ? '<option value="">Choose their day</option>' + theirDays.map((d, i) => `<option value="${i}">${esc(d.label)}</option>`).join('')
          : '<option value="">No worked days that week at that clinic</option>';
      } catch (e) {
        console.warn('Trade day load failed:', e);
        theirDaySel.innerHTML = '<option value="">Could not load their days</option>';
      }
    };
    const updateConfirm = () => {
      const myDay = myDays[Number(myDaySel.value)];
      const theirDay = theirDays[Number(theirDaySel.value)];
      const wrapEl = wrap.querySelector('#tradeConfirmWrap');
      const needs = myDay && theirDay &&
        needsConfirm(personSel.value, theirDay.date, theirDay.code,
                     me(), myDay.date, myDay.code);
      wrapEl.style.display = needs ? '' : 'none';
      if (needs) {
        wrap.querySelector('#tradeConfirmLabel').textContent =
          `Hours you will work on ${fmtDate(theirDay.date)}`;
        const input = wrap.querySelector('#tradeConfirmHours');
        input.value = Number(theirDay.code) || 12;
      }
    };
    periodSel.onchange = fillDays;
    personSel.onchange = async () => { await fillTheirDays(); updateConfirm(); };
    myDaySel.onchange = async () => { await fillTheirDays(); updateConfirm(); };
    theirDaySel.onchange = updateConfirm;
    await fillDays();
    wrap.querySelector('#tradeProposeConfirm').onclick = async () => {
      setErr('');
      const period = closed.find(p => p.id === periodSel.value);
      const myDay = myDays[Number(myDaySel.value)];
      const theirDay = theirDays[Number(theirDaySel.value)];
      const personId = personSel.value;
      if (!period || !myDay || !theirDay || !personId) { setErr('Choose a quarter, your day, a person, and their day.'); return; }
      if (myDay.date === theirDay.date) { setErr('A swap needs two different dates — you cannot trade a day with itself.'); return; }
      if (weekStartKey(myDay.date) !== weekStartKey(theirDay.date)) { setErr('Trades must be within the same week.'); return; }
      if (myDay.site !== theirDay.site) { setErr('Trades must be for the same clinic — a Turfland shift for a Turfland shift, Fountain Court for Fountain Court.'); return; }
      // Conflict check (re-checked authoritatively by the accept RPC):
      // neither person may already work the other person's day.
      const myOnTheirDate = myDays.find(d => d.date === theirDay.date);
      const theirOnMyDate = theirDays.find(d => d.date === myDay.date);
      if (myOnTheirDate || theirOnMyDate) {
        setErr('This swap cannot go through — someone already works the other day.');
        return;
      }
      let confirmedCode = null;
      if (needsConfirm(personId, theirDay.date, theirDay.code,
                       me(), myDay.date, myDay.code)) {
        const hrs = Number(wrap.querySelector('#tradeConfirmHours')?.value);
        if (!Number.isFinite(hrs) || hrs <= 0 || hrs > 12) {
          setErr('Confirm the hours you will work on their day (1–12).');
          return;
        }
        confirmedCode = String(hrs);
      }
      try {
        const { error } = await supabaseClient.from(TABLE).insert({
          trade_type: 'regular_shift',
          period_id: period.id,
          from_user_id: me(),
          to_user_id: personId,
          from_date: myDay.date, from_code: myDay.code, from_site: myDay.site,
          to_date: theirDay.date, to_code: theirDay.code, to_site: theirDay.site,
          from_confirmed_code: confirmedCode,
          status: 'pending'
        });
        if (error) throw error;
        showMessage('Trade proposed. It will only move if the other person accepts it.', 'success');
        wrap.innerHTML = '';
        await refreshLists();
      } catch (e) {
        console.warn('Trade propose failed:', e);
        setErr(/relation .* does not exist/i.test(String(e?.message || e))
          ? 'Trade requests are not set up yet — the Trade Center database tables still need to be applied.'
          : (e?.message || 'That trade could not be proposed.'));
      }
    };
  }

  window.openTradeCenter = async function () {
    if (!eligible()) return;
    installStyles();
    const modal = ensureModal();
    modal.classList.add('show');
    const wrap = document.getElementById('tradeCenterProposeWrap');
    if (wrap) {
      if (role() === 'provider') {
        wrap.innerHTML = '<button class="modal-button save-button" id="tradeCenterProposeBtn" type="button">Propose a Trade (regular shift, closed quarter)</button>';
        wrap.querySelector('#tradeCenterProposeBtn').onclick = openProposeDialog;
      } else {
        wrap.innerHTML = '<div class="trade-empty">You\'ll be notified when a trade is accepted. Proposing a trade needs a provider schedule, so no proposer is shown here.</div>';
      }
    }
    showMessage('', '');
    await refreshLists();
  };

  /* ---- After-Hours Call 1:1 swap picker (opened from the banner) ---- */
  window.openCriticalLabsTradePicker = async function (bannerWeek) {
    if (isViewAs() || role() !== 'provider') return;
    installStyles();
    const modal = ensureModal();
    modal.classList.add('show');
    const wrap = document.getElementById('tradeCenterProposeWrap');
    if (wrap) wrap.innerHTML = '<div class="trade-empty">Loading After-Hours Call coverage…</div>';
    showMessage('', '');
    await refreshLists();
    if (!wrap) return;
    let coverage = [];
    try {
      const { data, error } = await supabaseClient.from('schedule_critical_labs_coverage')
        .select('week_start,user_id').order('week_start');
      if (error) throw error;
      coverage = data || [];
    } catch (e) {
      console.warn('After-Hours Call trade load failed:', e);
      wrap.innerHTML = '<div class="trade-empty">After-Hours Call coverage could not be loaded.</div>';
      return;
    }
    const byPerson = new Map();
    coverage.forEach(r => {
      if (r.user_id === me()) return;
      if (!byPerson.has(r.user_id)) byPerson.set(r.user_id, []);
      byPerson.get(r.user_id).push(r.week_start);
    });
    const holders = [...byPerson.entries()]
      .map(([id, weeks]) => ({ id, weeks: weeks.sort() }))
      .filter(h => h.weeks.length)
      .sort((a, b) => personName(personById(a.id)).localeCompare(personName(personById(b.id))));
    if (!holders.length) {
      wrap.innerHTML = '<div class="trade-empty">Nobody else holds a After-Hours Call week to swap with, so a 1:1 After-Hours Call trade is not possible right now.</div>';
      return;
    }
    wrap.innerHTML = `<div class="trade-form"><p style="color:#475569;font-size:13px;margin:0 0 12px">Swap your week <strong>${esc(weekLabel(bannerWeek))}</strong> for one of their coverage weeks. Both weeks move — neither person ends up without coverage.</p><label for="tradeLabsPerson">Swap with</label><select id="tradeLabsPerson">${holders.map(h => `<option value="${esc(h.id)}">${esc(personName(personById(h.id)))} (${esc(h.weeks.length)} week${h.weeks.length === 1 ? '' : 's'})</option>`).join('')}</select><label for="tradeLabsWeek">Their week you would take</label><select id="tradeLabsWeek"></select><div id="tradeLabsError" class="trade-message error" style="display:none"></div><button class="modal-button save-button" id="tradeLabsConfirm" type="button">Propose Coverage Swap</button></div>`;
    const personSel = wrap.querySelector('#tradeLabsPerson');
    const weekSel = wrap.querySelector('#tradeLabsWeek');
    const errBox = wrap.querySelector('#tradeLabsError');
    const setErr = msg => { if (!errBox) return; errBox.textContent = msg || ''; errBox.style.display = msg ? 'block' : 'none'; };
    const fillWeeks = () => {
      const holder = holders.find(h => h.id === personSel.value);
      weekSel.innerHTML = (holder?.weeks || []).map(w => `<option value="${esc(w)}">${esc(weekLabel(w))}</option>`).join('') || '<option value="">No weeks</option>';
    };
    personSel.onchange = fillWeeks;
    fillWeeks();
    wrap.querySelector('#tradeLabsConfirm').onclick = async () => {
      setErr('');
      const theirWeek = weekSel.value;
      if (!theirWeek || theirWeek === bannerWeek) { setErr('Choose one of their coverage weeks.'); return; }
      try {
        const { error } = await supabaseClient.from(TABLE).insert({
          trade_type: 'critical_labs',
          period_id: null,
          from_user_id: me(),
          to_user_id: personSel.value,
          from_week_start: bannerWeek,
          to_week_start: theirWeek,
          status: 'pending'
        });
        if (error) throw error;
        showMessage('Coverage swap proposed. It will only move if the other person accepts it.', 'success');
        wrap.innerHTML = '';
        await refreshLists();
      } catch (e) {
        console.warn('After-Hours Call trade propose failed:', e);
        setErr(/relation .* does not exist/i.test(String(e?.message || e))
          ? 'Trade requests are not set up yet — the Trade Center database tables still need to be applied.'
          : (e?.message || 'That swap could not be proposed.'));
      }
    };
  };

})();
