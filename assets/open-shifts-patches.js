/*
 * ACC Schedule Manager - Open Shifts workflow
 * Admins publish remaining 12-hour opportunities and can manually add
 * extra shifts (Turfland / Fountain Court / Remote) on selected days;
 * providers may claim non-overlapping blocks, minimum 2 hours.
 * Remote shifts (typically 6-10 PM) may be claimed on a day the
 * provider already works; clinic shifts may not.
 */
(function () {
  "use strict";

  const VERSION = "2026.08.14.2";
  const CLINICS = ["Turfland", "Fountain Court"];
  console.info(`[ACC Schedule Manager] open shifts patch loaded: ${VERSION}`);

  function isAdmin() {
    return Boolean(currentProfile && currentProfile.role === "admin");
  }

  function isProvider() {
    return Boolean(currentProfile && currentProfile.role === "provider" && currentProfile.active !== false);
  }

  function esc(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  function localDate(key) {
    const [y,m,d] = String(key).split("-").map(Number);
    return new Date(y, m - 1, d);
  }

  function fmtDate(key) {
    return new Intl.DateTimeFormat("en-US", {
      weekday: "short", month: "short", day: "numeric", year: "numeric"
    }).format(localDate(key));
  }

  function fmtHour(hour) {
    const h = Number(hour);
    if (!Number.isFinite(h)) return "—";
    if (h === 0 || h === 24) return "12 AM";
    if (h === 12) return "12 PM";
    return h < 12 ? `${h} AM` : `${h - 12} PM`;
  }

  function profileName(id) {
    const p = (typeof profiles !== "undefined" ? profiles : []).find(x => x.id === id);
    if (!p) return "Unknown employee";
    if (typeof getProfileName === "function") return getProfileName(p);
    return `${p.first_name || ""} ${p.last_name || ""}`.trim() || "Unknown employee";
  }

  function defaultCapacity(clinic, dateKey) {
    const day = localDate(dateKey).getDay();
    if (clinic === "Turfland") return day >= 1 && day <= 4 ? 3 : 2;
    if (clinic === "Fountain Court") return day === 2 || day === 3 ? 2 : 1;
    return 0;
  }

  function periodList() {
    return typeof allSchedulingPeriods !== "undefined" ? allSchedulingPeriods : [];
  }

  /* Provider-first week (Skyler, Dec 16 2026): a quarter's additional
     shifts are providers-only until Skyler starts the 7-day countdown
     in Build/Publish; after it runs out, external workers can see,
     claim, and are notified. Mid-quarter adds after release open to
     everyone immediately. Enforced in the database (RLS + claim
     guard); this is the admin control + status badge. */
  let releaseState = { periodId: null, releaseAt: undefined };
  async function fetchRelease(periodId) {
    try {
      const { data, error } = await supabaseClient.from("scheduling_periods")
        .select("external_release_at").eq("id", periodId).maybeSingle();
      if (error) throw error;
      releaseState = { periodId, releaseAt: data?.external_release_at || null };
    } catch (_) {
      releaseState = { periodId, releaseAt: undefined };
    }
    return releaseState.releaseAt;
  }
  function releaseBadge() {
    if (!isAdmin() || releaseState.releaseAt === undefined) return "";
    if (!releaseState.releaseAt) return `<span class="open-shift-location" style="background:#fef3c7;color:#92400e">Providers only — countdown not started</span>`;
    const when = new Date(releaseState.releaseAt);
    if (when > new Date()) return `<span class="open-shift-location" style="background:#fef3c7;color:#92400e">Providers only until ${esc(when.toLocaleDateString("en-US",{month:"short",day:"numeric"}))}</span>`;
    return "";
  }
  function releasePanelHtml() {
    const at = releaseState.releaseAt;
    let status, buttons = "";
    if (at === undefined) status = "External release status unavailable.";
    else if (!at) {
      status = "Additional shifts this quarter are <strong>providers only</strong>. External workers cannot see or claim them yet.";
      buttons = `<button id="startExternalCountdown" class="modal-button save-button" type="button">Start 7-day external countdown</button>
                 <button id="openExternalNow" class="modal-button cancel-button" type="button">Open to externals now</button>`;
    } else if (new Date(at) > new Date()) {
      status = `Providers-only week is running. External workers get access <strong>${esc(new Date(at).toLocaleString("en-US",{weekday:"short",month:"short",day:"numeric",hour:"numeric",minute:"2-digit"}))}</strong>.`;
      buttons = `<button id="openExternalNow" class="modal-button cancel-button" type="button">Open to externals now</button>`;
    } else {
      status = "Additional shifts this quarter are <strong>open to external workers</strong>. New shifts you add open to everyone immediately.";
    }
    return `<div class="open-shift-manual" style="margin-bottom:14px"><h3>External worker access</h3>
      <div class="manual-help">${status}</div>
      ${buttons ? `<div class="open-shift-manual-actions">${buttons}</div>` : ""}</div>`;
  }
  function wireReleasePanel(periodId) {
    const setRelease = async (iso, label) => {
      const { error } = await supabaseClient.from("scheduling_periods")
        .update({ external_release_at: iso }).eq("id", periodId);
      if (error) return setMessage("error", error.message);
      setMessage("success", label);
      await fetchRelease(periodId);
      await renderBuild();
    };
    document.getElementById("startExternalCountdown")?.addEventListener("click", () => {
      const when = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
      if (!confirm(`Start the countdown? External workers get access ${when.toLocaleString()} (7 days from now).`)) return;
      setRelease(when.toISOString(), "Countdown started — externals get access in 7 days.");
    });
    document.getElementById("openExternalNow")?.addEventListener("click", () => {
      if (!confirm("Open this quarter's additional shifts to external workers right now?")) return;
      setRelease(new Date().toISOString(), "Additional shifts are now open to external workers.");
    });
  }

  function selectedDefaultPeriodId() {
    if (typeof viewSchedulingPeriodId !== "undefined" && viewSchedulingPeriodId) return viewSchedulingPeriodId;
    if (typeof adminSchedulingPeriodId !== "undefined" && adminSchedulingPeriodId) return adminSchedulingPeriodId;
    if (typeof activeSchedulingPeriod !== "undefined" && activeSchedulingPeriod?.id) return activeSchedulingPeriod.id;
    return periodList()[0]?.id || "";
  }

  function ensureStyles() {
    if (document.getElementById("openShiftStyles")) return;
    const style = document.createElement("style");
    style.id = "openShiftStyles";
    style.textContent = `
      #openShiftsModal .open-shift-toolbar{display:flex;gap:10px;align-items:end;flex-wrap:wrap;margin-bottom:14px}
      #openShiftsModal .open-shift-toolbar .form-group{margin:0;min-width:220px;flex:1}
      .open-shift-tabs{display:flex;gap:6px;margin-bottom:14px;flex-wrap:wrap}
      .open-shift-tab{border:1px solid #cbd5e1;background:white;padding:8px 12px;border-radius:6px;font-weight:700;cursor:pointer}
      .open-shift-tab.active{background:#17365d;color:white;border-color:#17365d}
      .open-shift-card{border:1px solid #e2e8f0;border-radius:10px;background:white;padding:14px;margin-bottom:10px}
      .open-shift-card-head{display:flex;justify-content:space-between;gap:10px;align-items:flex-start;flex-wrap:wrap}
      .open-shift-date{font-weight:700;color:#17365d;font-size:15px}
      .open-shift-site{font-size:12px;color:#64748b;margin-top:2px}
      .open-shift-meter{font-size:12px;font-weight:700;color:#475569}
      .open-shift-claims{margin-top:10px;border-top:1px solid #e5e7eb;padding-top:8px}
      .open-shift-line{display:flex;justify-content:space-between;gap:10px;padding:6px 0;font-size:12px;border-bottom:1px dashed #e5e7eb}
      .open-shift-line:last-child{border-bottom:0}
      .open-shift-available{color:#166534;font-weight:700}
      .open-shift-covered{color:#334155}
      .open-shift-signup{display:grid;grid-template-columns:1fr 1fr auto;gap:7px;align-items:end;margin-top:8px;padding:9px;background:#f8fafc;border-radius:7px}
      .open-shift-signup label{display:block;font-size:10px;font-weight:700;color:#64748b;margin-bottom:3px}
      .open-shift-signup select{width:100%;min-height:38px;border:1px solid #cbd5e1;border-radius:5px;background:white;padding:6px}
      .open-shift-admin-actions{display:flex;gap:6px;flex-wrap:wrap;margin-top:10px}
      .open-shift-builder-row{display:grid;grid-template-columns:auto 1.2fr 1fr auto;gap:10px;align-items:center;padding:9px;border-bottom:1px solid #e5e7eb;font-size:12px}
      .open-shift-builder-row:first-child{border-top:1px solid #e5e7eb}
      .open-shift-builder-row input[type=checkbox]{width:20px;height:20px}
      .open-shift-builder-count{display:flex;gap:6px;align-items:center;font-size:12px;color:#475569;white-space:nowrap}
      .open-shift-builder-count input[type=number]{width:64px;padding:6px;border:1px solid #cbd5e1;border-radius:5px;font-size:14px}
      .open-shift-builder-count input[type=number]:disabled{opacity:.5}
      .open-shift-empty{padding:24px;text-align:center;color:#64748b}
      .open-shift-manual{border:1px solid #dbeafe;background:#f8fbff;border-radius:10px;padding:14px;margin-bottom:16px}
      .open-shift-manual h3{margin:0 0 4px;color:#17365d;font-size:15px}
      .open-shift-manual .manual-help{font-size:12px;color:#64748b;margin-bottom:10px}
      .open-shift-manual-grid{display:grid;grid-template-columns:1fr 1fr 1fr 1fr;gap:8px;align-items:end;margin-bottom:10px}
      .open-shift-manual-grid label{display:block;font-size:10px;font-weight:700;color:#64748b;margin-bottom:3px}
      .open-shift-manual-grid select,.open-shift-manual-grid input{width:100%;min-height:38px;border:1px solid #cbd5e1;border-radius:5px;background:white;padding:6px;box-sizing:border-box}
      .manual-cal-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:6px}
      .manual-cal-title{font-weight:800;color:#17365d;font-size:13px}
      .manual-cal-nav{display:flex;gap:6px}
      .manual-cal-grid{display:grid;grid-template-columns:repeat(7,1fr);gap:4px}
      .manual-cal-dow{font-size:10px;font-weight:800;color:#64748b;text-align:center;padding:2px 0}
      .manual-cal-day{position:relative;border:1px solid #dbe3ee;background:white;border-radius:7px;min-height:38px;font-size:12px;font-weight:700;color:#334155;cursor:pointer;padding:4px 0 8px}
      .manual-cal-day:hover{border-color:#93c5fd}
      .manual-cal-day.selected{background:#17365d;color:white;border-color:#17365d}
      .manual-cal-day.outside{opacity:.35;cursor:default;background:#f8fafc}
      .manual-cal-day .manual-dot{position:absolute;left:50%;bottom:3px;transform:translateX(-50%);width:5px;height:5px;border-radius:50%;background:#f59e0b}
      .manual-cal-day.selected .manual-dot{background:#fbbf24}
      .open-shift-manual-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:10px}
      .manual-selected-count{font-size:12px;color:#475569;font-weight:700}
      @media(max-width:760px){.open-shift-manual-grid{grid-template-columns:1fr 1fr}}
      .open-shift-error{background:#fee2e2;color:#991b1b;padding:10px;border-radius:6px;margin-bottom:10px;display:none}
      .open-shift-success{background:#dcfce7;color:#166534;padding:10px;border-radius:6px;margin-bottom:10px;display:none}
      @media(max-width:760px){
        #openShiftsModal .open-shift-toolbar{display:grid;grid-template-columns:1fr}
        #openShiftsModal .open-shift-toolbar .form-group{min-width:0;width:100%}
        .open-shift-tabs{display:grid;grid-template-columns:1fr 1fr}
        .open-shift-tab{width:100%}
        .open-shift-signup{grid-template-columns:1fr 1fr;gap:6px}
        .open-shift-signup button{grid-column:1/-1;width:100%}
        .open-shift-builder-row{grid-template-columns:auto 1fr;gap:5px 9px}
        .open-shift-builder-row .builder-site,.open-shift-builder-row .builder-slot{grid-column:2}
        .open-shift-admin-actions .modal-button{flex:1 1 45%}
      }
    `;
    document.head.appendChild(style);
  }

  function ensureModal() {
    let modal = document.getElementById("openShiftsModal");
    if (modal) return modal;
    modal = document.createElement("div");
    modal.id = "openShiftsModal";
    modal.className = "modal-overlay";
    modal.innerHTML = `
      <div class="modal modal-wide">
        <div class="modal-header">
          <div class="modal-title">Open Shifts</div>
          <button class="modal-close" id="closeOpenShifts" type="button">×</button>
        </div>
        <div class="modal-body modal-scroll">
          <div id="openShiftError" class="open-shift-error"></div>
          <div id="openShiftSuccess" class="open-shift-success"></div>
          <div class="open-shift-toolbar">
            <div class="form-group">
              <label for="openShiftPeriodSelect">Quarter</label>
              <select id="openShiftPeriodSelect"></select>
            </div>
            <button id="refreshOpenShifts" class="modal-button cancel-button" type="button">Refresh</button>
          </div>
          <div id="openShiftTabs" class="open-shift-tabs"></div>
          <div id="openShiftContent"></div>
        </div>
        <div class="modal-footer">
          <button id="closeOpenShiftsFooter" class="modal-button cancel-button" type="button">Close</button>
        </div>
      </div>`;
    document.body.appendChild(modal);
    modal.querySelector("#closeOpenShifts").onclick = closeModal;
    modal.querySelector("#closeOpenShiftsFooter").onclick = closeModal;
    modal.querySelector("#refreshOpenShifts").onclick = renderCurrentTab;
    modal.querySelector("#openShiftPeriodSelect").addEventListener("change", renderCurrentTab);
    return modal;
  }

  let currentTab = "published";

  function setMessage(type, text) {
    const error = document.getElementById("openShiftError");
    const success = document.getElementById("openShiftSuccess");
    if (!error || !success) return;
    error.style.display = "none";
    success.style.display = "none";
    if (!text) return;
    const el = type === "error" ? error : success;
    el.textContent = text;
    el.style.display = "block";
  }

  function populatePeriods() {
    const select = document.getElementById("openShiftPeriodSelect");
    if (!select) return;
    const previous = select.value || selectedDefaultPeriodId();
    select.innerHTML = "";
    periodList().slice().sort((a,b) => String(a.period_start).localeCompare(String(b.period_start))).forEach(p => {
      const option = document.createElement("option");
      option.value = p.id;
      option.textContent = `${p.name} (${p.period_start} – ${p.period_end})`;
      if (p.id === previous) option.selected = true;
      select.appendChild(option);
    });
  }

  function renderTabs() {
    const tabs = document.getElementById("openShiftTabs");
    if (!tabs) return;
    const items = [{id:"published",label:"Available Shifts"}];
    if (isAdmin()) items.push({id:"build",label:"Build / Publish"});
    tabs.innerHTML = items.map(x => `<button type="button" class="open-shift-tab ${currentTab===x.id?"active":""}" data-tab="${x.id}">${x.label}</button>`).join("");
    tabs.querySelectorAll("button").forEach(btn => btn.onclick = () => {
      currentTab = btn.dataset.tab;
      renderTabs();
      renderCurrentTab();
    });
  }

  function closeModal() {
    document.getElementById("openShiftsModal")?.classList.remove("show");
  }

  async function fetchOpenShiftData(periodId, includeClosed=false) {
    let oq = supabaseClient.from("open_shift_opportunities")
      .select("id,period_id,shift_date,clinic_site,slot_number,start_hour,end_hour,status,created_at")
      .eq("period_id", periodId)
      .order("shift_date", {ascending:true})
      .order("clinic_site", {ascending:true})
      .order("slot_number", {ascending:true});
    if (!includeClosed) oq = oq.eq("status", "published");
    const {data: opps, error: oppErr} = await oq;
    if (oppErr) throw oppErr;
    const ids = (opps || []).map(o => o.id);
    let claims = [];
    if (ids.length) {
      const {data, error} = await supabaseClient.from("open_shift_claims")
        .select("id,opportunity_id,user_id,start_hour,end_hour,created_at")
        .in("opportunity_id", ids)
        .order("start_hour", {ascending:true});
      if (error) throw error;
      claims = data || [];
    }
    return {opps: opps || [], claims};
  }

  function claimsFor(opportunity, claims) {
    return claims.filter(c => c.opportunity_id === opportunity.id).sort((a,b)=>a.start_hour-b.start_hour);
  }

  function gapsFor(opportunity, claims) {
    const rows = claimsFor(opportunity, claims);
    const gaps = [];
    let cursor = opportunity.start_hour;
    rows.forEach(c => {
      if (c.start_hour > cursor) gaps.push([cursor, c.start_hour]);
      cursor = Math.max(cursor, c.end_hour);
    });
    if (cursor < opportunity.end_hour) gaps.push([cursor, opportunity.end_hour]);
    return gaps;
  }

  function hoursCovered(opportunity, claims) {
    return claimsFor(opportunity, claims).reduce((sum,c)=>sum+(c.end_hour-c.start_hour),0);
  }

  function options(from, to, selected) {
    let html = "";
    for (let h=from; h<=to; h++) html += `<option value="${h}" ${h===selected?"selected":""}>${fmtHour(h)}</option>`;
    return html;
  }

  function publishedCard(op, claims) {
    const rows = claimsFor(op, claims);
    const gaps = gapsFor(op, claims);
    const covered = hoursCovered(op, claims);
    const total = op.end_hour - op.start_hour;
    const lines = [];
    const combined = [
      ...rows.map(c=>({type:"claim",start:c.start_hour,end:c.end_hour,claim:c})),
      ...gaps.map(g=>({type:"gap",start:g[0],end:g[1]}))
    ].sort((a,b)=>a.start-b.start);
    combined.forEach(item => {
      if (item.type === "claim") {
        const c = item.claim;
        const cancel = (isAdmin() || c.user_id === currentUser.id)
          ? `<button class="modal-button cancel-button cancel-open-claim" data-id="${c.id}" type="button">Remove</button>` : "";
        lines.push(`<div class="open-shift-line"><span class="open-shift-covered">${fmtHour(c.start_hour)}–${fmtHour(c.end_hour)} — ${esc(profileName(c.user_id))}</span>${cancel}</div>`);
      } else if (op.status === "closed") {
        // Closed shifts keep their claims visible, but uncovered hours
        // are not available and get no signup box (Skyler, Dec 29).
        lines.push(`<div class="open-shift-line"><span class="open-shift-covered">${fmtHour(item.start)}–${fmtHour(item.end)} — Closed</span></div>`);
      } else {
        lines.push(`<div class="open-shift-line"><span class="open-shift-available">${fmtHour(item.start)}–${fmtHour(item.end)} — Available</span></div>`);
        if (isProvider() && item.end-item.start >= 2) {
          lines.push(`<div class="open-shift-signup" data-opp="${op.id}" data-min="${item.start}" data-max="${item.end}">
            <div><label>Start</label><select class="open-start">${options(item.start,item.end-2,item.start)}</select></div>
            <div><label>End</label><select class="open-end">${options(item.start+2,item.end,item.end)}</select></div>
            <button class="modal-button save-button claim-open-shift" type="button">Sign Up</button>
          </div>`);
        }
      }
    });
    const adminActions = isAdmin() ? `<div class="open-shift-admin-actions">
      <button class="modal-button cancel-button toggle-open-shift" data-id="${op.id}" data-status="${op.status}" type="button">${op.status==="published"?"Close Shift":"Reopen Shift"}</button>
      ${rows.length===0 ? `<button class="modal-button deactivate-button delete-open-shift" data-id="${op.id}" type="button">Remove Shift</button>` : ""}
    </div>` : "";
    return `<div class="open-shift-card" data-opp-id="${op.id}">
      <div class="open-shift-card-head">
        <div class="open-shift-head-main"><div class="open-shift-date">${esc(fmtDate(op.shift_date))}</div><span class="open-shift-location ${op.clinic_site === "Remote" ? "remote" : "clinic"}">${op.clinic_site === "Remote" ? "💻 Remote" : `🏥 ${esc(op.clinic_site)}`}</span><span class="open-shift-time">${fmtHour(op.start_hour)}–${fmtHour(op.end_hour)}</span><span class="open-shift-site">${op.slot_number >= 100 ? "Added shift" : `Open Shift ${op.slot_number}`}</span>${releaseBadge()}</div>
        <div class="open-shift-meter">${covered}/${total} hours covered${op.status==="closed"?" · CLOSED":""}</div>
      </div>
      <div class="open-shift-claims">${lines.join("")}</div>${adminActions}
    </div>`;
  }

  let locationFilter = "All";
  let publishedCache = null;

  function renderPublishedList() {
    const content = document.getElementById("openShiftContent");
    if (!content || !publishedCache) return;
    // Keep the list where the person left it (e.g. after signing up
    // for a shift far down the list) instead of jumping to the top.
    const scroller = content.closest(".modal-body");
    const keepScroll = scroller ? scroller.scrollTop : 0;
    const {opps, claims} = publishedCache;
    const visible = isAdmin() ? opps : opps.filter(o=>o.status==="published");
    const locations = ["All", ...new Set(visible.map(o=>o.clinic_site))];
    if (!locations.includes(locationFilter)) locationFilter = "All";
    const shown = locationFilter === "All" ? visible : visible.filter(o=>o.clinic_site===locationFilter);
    const filterBar = `<div class="open-shift-location-filter">${locations.map(loc => {
      const count = loc === "All" ? visible.length : visible.filter(o=>o.clinic_site===loc).length;
      const label = loc === "Remote" ? "💻 Remote" : loc === "All" ? "All locations" : `🏥 ${esc(loc)}`;
      return `<button type="button" class="open-shift-filter-chip ${locationFilter===loc?"active":""}" data-location="${esc(loc)}">${label} (${count})</button>`;
    }).join("")}</div>`;
    content.innerHTML = filterBar + (shown.length
      ? shown.map(o=>publishedCard(o,claims)).join("")
      : `<div class="open-shift-empty">No ${locationFilter==="All"?"":esc(locationFilter)+" "}shifts are published for this quarter.</div>`);
    content.querySelectorAll(".open-shift-filter-chip").forEach(btn => btn.onclick = () => {
      locationFilter = btn.dataset.location;
      renderPublishedList();
    });
    wirePublishedActions();
    if (scroller && keepScroll) scroller.scrollTop = keepScroll;
  }

  async function renderPublished() {
    const content = document.getElementById("openShiftContent");
    const periodId = document.getElementById("openShiftPeriodSelect")?.value;
    if (!content || !periodId) return;
    const scroller = content.closest(".modal-body");
    const keepScroll = scroller ? scroller.scrollTop : 0;
    content.innerHTML = `<div class="open-shift-empty">Loading open shifts...</div>`;
    try {
      await fetchRelease(periodId);
      publishedCache = await fetchOpenShiftData(periodId, isAdmin());
      renderPublishedList();
      if (scroller && keepScroll) scroller.scrollTop = keepScroll;
    } catch (e) {
      console.error(e); setMessage("error", e.message || "Unable to load open shifts.");
    }
  }

  function wirePublishedActions() {
    document.querySelectorAll(".claim-open-shift").forEach(btn => btn.onclick = claimOpenShift);
    document.querySelectorAll(".cancel-open-claim").forEach(btn => btn.onclick = cancelClaim);
    document.querySelectorAll(".toggle-open-shift").forEach(btn => btn.onclick = toggleShift);
    document.querySelectorAll(".delete-open-shift").forEach(btn => btn.onclick = deleteShift);
    document.querySelectorAll(".open-shift-signup").forEach(box => {
      const start = box.querySelector(".open-start");
      const end = box.querySelector(".open-end");
      start.addEventListener("change", () => {
        const minEnd = Number(start.value)+2;
        const max = Number(box.dataset.max);
        const previous = Number(end.value);
        end.innerHTML = options(minEnd,max,Math.max(previous,minEnd));
      });
    });
  }

  function scheduledWorkedHours(code) {
    if (code === "12") return 12;
    if (code === "A4") return 0; // Admin day: signup allowed
    const n = Number(code);
    return Number.isFinite(n) && n >= 0 && n <= 12 ? n : 0;
  }

  async function claimOpenShift(event) {
    const box = event.currentTarget.closest(".open-shift-signup");
    const start = Number(box.querySelector(".open-start").value);
    const end = Number(box.querySelector(".open-end").value);
    event.currentTarget.disabled = true;
    try {
      // Same-day block (the pay-period warning handler enforces this
      // too; this covers the case where it is not the handler that
      // runs): no additional-shift claim on a day the employee is
      // already scheduled to work.
      const oppResult = await supabaseClient
        .from("open_shift_opportunities")
        .select("shift_date,clinic_site")
        .eq("id", box.dataset.opp)
        .single();
      if (oppResult.error) throw oppResult.error;
      if (oppResult.data.clinic_site === "Remote") {
        // Remote evening shifts may be claimed on a day already
        // worked; the only guard is overlapping another additional
        // shift claimed that day.
        const myClaims = await supabaseClient
          .from("open_shift_claims")
          .select("opportunity_id,start_hour,end_hour")
          .eq("user_id", currentUser.id);
        if (myClaims.error) throw myClaims.error;
        const claimRows = myClaims.data || [];
        if (claimRows.length) {
          const oppRows = await supabaseClient
            .from("open_shift_opportunities")
            .select("id,shift_date,clinic_site")
            .in("id", claimRows.map(c => c.opportunity_id))
            .eq("shift_date", oppResult.data.shift_date);
          if (oppRows.error) throw oppRows.error;
          const sameDayIds = new Set((oppRows.data || []).map(o => o.id));
          const overlap = claimRows.find(c =>
            sameDayIds.has(c.opportunity_id) &&
            c.start_hour < end && start < c.end_hour);
          if (overlap) {
            throw new Error(`Signup blocked: this overlaps another additional shift you already claimed on ${fmtDate(oppResult.data.shift_date)} (${fmtHour(overlap.start_hour)}–${fmtHour(overlap.end_hour)}).`);
          }
        }
      } else {
      const schedResult = await supabaseClient
        .from("schedules")
        .select("schedule_code")
        .eq("user_id", currentUser.id)
        .eq("schedule_date", oppResult.data.shift_date)
        .maybeSingle();
      if (schedResult.error) throw schedResult.error;
      // Admin hours do not block signup (Skyler, Dec 16 2026); only
      // scheduled clinic hours that day do.
      const worked = scheduledWorkedHours(schedResult.data?.schedule_code || "0");
      if (worked > 0) {
        throw new Error(`Signup blocked: you are already scheduled to work ${worked} hour${worked === 1 ? "" : "s"} on ${fmtDate(oppResult.data.shift_date)}, so you cannot sign up for an additional shift that day.`);
      }
      }
      const {error} = await supabaseClient.from("open_shift_claims").insert({
        opportunity_id: box.dataset.opp,
        user_id: currentUser.id,
        start_hour: start,
        end_hour: end
      });
      if (error) throw error;
      setMessage("success", `Signed up for ${fmtHour(start)}–${fmtHour(end)}.`);
      await renderPublished();
    } catch (e) {
      console.error(e); setMessage("error", e.message || "Unable to claim those hours. They may have just been taken by someone else.");
      event.currentTarget.disabled = false;
    }
  }

  async function cancelClaim(event) {
    if (!confirm("Remove this open-shift signup?")) return;
    const {error} = await supabaseClient.from("open_shift_claims").delete().eq("id", event.currentTarget.dataset.id);
    if (error) return setMessage("error", error.message);
    setMessage("success", "Signup removed; those hours are available again.");
    await renderPublished();
  }

  async function toggleShift(event) {
    const btn = event.currentTarget;
    const status = btn.dataset.status === "published" ? "closed" : "published";
    const {error} = await supabaseClient.from("open_shift_opportunities").update({status,updated_at:new Date().toISOString()}).eq("id",btn.dataset.id);
    if (error) return setMessage("error", error.message);
    setMessage("success", status === "published" ? "Open shift reopened." : "Open shift closed.");
    await renderPublished();
  }

  async function deleteShift(event) {
    if (!confirm("Remove this unclaimed open shift?")) return;
    const {error} = await supabaseClient.from("open_shift_opportunities").delete().eq("id",event.currentTarget.dataset.id);
    if (error) return setMessage("error", error.message);
    setMessage("success", "Open shift removed.");
    await renderPublished();
  }

  async function buildCandidates(periodId) {
    const period = periodList().find(p=>p.id===periodId);
    if (!period) return [];
    const [{data:schedules,error:sErr},{data:capacities,error:cErr},{data:existing,error:oErr},{data:leaveRows,error:lErr}] = await Promise.all([
      window.accFetchAll(()=>supabaseClient.from("schedules").select("user_id,schedule_date,schedule_code,work_site").gte("schedule_date",period.period_start).lte("schedule_date",period.period_end).order("schedule_date").order("user_id")),
      window.accFetchAll(()=>supabaseClient.from("clinic_capacity").select("clinic_site,capacity_date,shift_capacity").gte("capacity_date",period.period_start).lte("capacity_date",period.period_end).order("capacity_date").order("clinic_site")),
      window.accFetchAll(()=>supabaseClient.from("open_shift_opportunities").select("shift_date,clinic_site,slot_number").eq("period_id",periodId).order("shift_date").order("clinic_site").order("slot_number")),
      window.accFetchAll(()=>supabaseClient.from("schedule_leave_hours").select("user_id,leave_date,vacation_hours,professional_leave_hours,tdl_hours,holiday_hours").gte("leave_date",period.period_start).lte("leave_date",period.period_end).order("leave_date").order("user_id"))
    ]);
    if (sErr) throw sErr; if (cErr) throw cErr; if (oErr) throw oErr; if (lErr) throw lErr;
    const leaveMap = new Map((leaveRows||[]).map(x=>[`${x.user_id}|${x.leave_date}`,Number(x.vacation_hours||0)+Number(x.professional_leave_hours||0)+Number(x.tdl_hours||0)+Number(x.holiday_hours||0)]));
    const pmap = new Map((typeof profiles !== "undefined" ? profiles : []).map(p=>[p.id,p]));
    const counts = new Map();
    (schedules||[]).forEach(s=>{
      // Any worked hours fill a slot (Skyler, Dec 16 2026),
      // unless the person is on full-day (12h) leave that day.
      if (!(Number(s.schedule_code) > 0)) return;
      if ((leaveMap.get(`${s.user_id}|${s.schedule_date}`)||0) >= 12) return;
      const profile = pmap.get(s.user_id);
      const site = s.work_site || profile?.clinic_site;
      if (!site) return;
      const key = `${s.schedule_date}|${site}`;
      counts.set(key,(counts.get(key)||0)+1);
    });
    const capMap = new Map((capacities||[]).map(c=>[`${c.capacity_date}|${c.clinic_site}`,Number(c.shift_capacity)]));
    const existingSet = new Set((existing||[]).map(o=>`${o.shift_date}|${o.clinic_site}|${o.slot_number}`));
    const candidates=[];
    let d=localDate(period.period_start), end=localDate(period.period_end);
    while(d<=end){
      const key=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
      CLINICS.forEach(site=>{
        const capacity=capMap.has(`${key}|${site}`)?capMap.get(`${key}|${site}`):defaultCapacity(site,key);
        const scheduled=counts.get(`${key}|${site}`)||0;
        const remaining=Math.max(0,capacity-scheduled);
        for(let slot=1;slot<=remaining;slot++){
          const identity=`${key}|${site}|${slot}`;
          if(!existingSet.has(identity)) candidates.push({shift_date:key,clinic_site:site,slot_number:slot,capacity,scheduled});
        }
      });
      d.setDate(d.getDate()+1);
    }
    return candidates;
  }

  /* ---- Manual extra shifts (admin) ----
   * Extra coverage beyond remaining capacity, including Remote
   * evening shifts. Manual shifts use slot numbers from 101 up so
   * they never collide with remaining-shift slots (1..capacity)
   * under the (period, date, site, slot) unique constraint. */
  const MANUAL_SITES = ["Turfland", "Fountain Court", "Remote"];
  const manualState = {
    periodId: null,
    site: "Remote",
    startHour: 18,
    endHour: 22,
    qty: 1,
    monthOffset: 0,
    selected: new Set()
  };
  let manualExisting = [];

  function dateKeyOf(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  async function fetchExistingOpportunities(periodId) {
    const { data, error } = await supabaseClient
      .from("open_shift_opportunities")
      .select("shift_date,clinic_site,slot_number,status")
      .eq("period_id", periodId);
    if (error) throw error;
    return data || [];
  }

  function periodMonths(period) {
    const months = [];
    const cursor = localDate(period.period_start);
    cursor.setDate(1);
    const end = localDate(period.period_end);
    while (cursor <= end) {
      months.push(new Date(cursor));
      cursor.setMonth(cursor.getMonth() + 1);
    }
    return months;
  }

  function manualFormHtml(period) {
    const months = periodMonths(period);
    manualState.monthOffset = Math.max(0, Math.min(months.length - 1, manualState.monthOffset));
    const monthStart = months[manualState.monthOffset];
    const monthLabel = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric" }).format(monthStart);
    const publishedAtSite = new Set(
      manualExisting
        .filter(o => o.status === "published" && o.clinic_site === manualState.site)
        .map(o => o.shift_date)
    );
    const gridStart = new Date(monthStart);
    gridStart.setDate(gridStart.getDate() - gridStart.getDay());
    let cells = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"]
      .map(d => `<div class="manual-cal-dow">${d}</div>`).join("");
    for (let i = 0; i < 42; i++) {
      const d = new Date(gridStart);
      d.setDate(d.getDate() + i);
      const key = dateKeyOf(d);
      const inMonth = d.getMonth() === monthStart.getMonth();
      const inPeriod = key >= period.period_start && key <= period.period_end;
      if (!inMonth) {
        cells += `<div class="manual-cal-day outside">${d.getDate()}</div>`;
      } else if (!inPeriod) {
        cells += `<div class="manual-cal-day outside" title="Outside this quarter">${d.getDate()}</div>`;
      } else {
        const selected = manualState.selected.has(key) ? " selected" : "";
        const dot = publishedAtSite.has(key) ? `<span class="manual-dot" title="Already has a published ${esc(manualState.site)} shift"></span>` : "";
        cells += `<button type="button" class="manual-cal-day${selected}" data-date="${key}">${d.getDate()}${dot}</button>`;
      }
    }
    const siteOptions = MANUAL_SITES
      .map(site => `<option value="${site}" ${site === manualState.site ? "selected" : ""}>${site}</option>`)
      .join("");
    return `
      <div class="open-shift-manual">
        <h3>Add shifts manually</h3>
        <div class="manual-help">Extra coverage beyond the remaining shifts below, or Remote evening shifts. Pick a location and time window, click the days, then add. A dot means that day already has a published shift at the chosen location.</div>
        <div class="open-shift-manual-grid">
          <div><label for="manualSite">Location</label><select id="manualSite">${siteOptions}</select></div>
          <div><label for="manualStart">Start</label><select id="manualStart">${options(0, 22, manualState.startHour)}</select></div>
          <div><label for="manualEnd">End</label><select id="manualEnd">${options(2, 24, manualState.endHour)}</select></div>
          <div><label for="manualQty">How many per day?</label><input id="manualQty" type="number" min="1" max="10" value="${manualState.qty}"></div>
        </div>
        <div class="manual-cal-head">
          <span class="manual-cal-title">${esc(monthLabel)}</span>
          <span class="manual-cal-nav">
            <button id="manualPrevMonth" class="modal-button cancel-button" type="button" ${manualState.monthOffset === 0 ? "disabled" : ""}>← Prev</button>
            <button id="manualNextMonth" class="modal-button cancel-button" type="button" ${manualState.monthOffset >= months.length - 1 ? "disabled" : ""}>Next →</button>
          </span>
        </div>
        <div class="manual-cal-grid">${cells}</div>
        <div class="open-shift-manual-actions">
          <button id="manualAddShifts" class="modal-button save-button" type="button">Add Shifts</button>
          <button id="manualClearDays" class="modal-button cancel-button" type="button">Clear Days</button>
          <span class="manual-selected-count" id="manualSelectedCount">${manualState.selected.size} day${manualState.selected.size === 1 ? "" : "s"} selected</span>
        </div>
      </div>`;
  }

  function wireManualForm(periodId) {
    const site = document.getElementById("manualSite");
    const start = document.getElementById("manualStart");
    const end = document.getElementById("manualEnd");
    const qty = document.getElementById("manualQty");
    if (!site) return;
    site.onchange = () => {
      manualState.site = site.value;
      if (site.value === "Remote") {
        manualState.startHour = 18;
        manualState.endHour = 22;
      } else {
        manualState.startHour = 8;
        manualState.endHour = 20;
      }
      renderBuild();
    };
    start.onchange = () => { manualState.startHour = Number(start.value); };
    end.onchange = () => { manualState.endHour = Number(end.value); };
    qty.onchange = () => {
      const n = parseInt(qty.value, 10);
      manualState.qty = Number.isFinite(n) ? Math.max(1, Math.min(10, n)) : 1;
      qty.value = manualState.qty;
    };
    document.getElementById("manualPrevMonth").onclick = () => { manualState.monthOffset--; renderBuild(); };
    document.getElementById("manualNextMonth").onclick = () => { manualState.monthOffset++; renderBuild(); };
    document.querySelectorAll(".manual-cal-day[data-date]").forEach(btn => {
      btn.onclick = () => {
        const key = btn.dataset.date;
        if (manualState.selected.has(key)) manualState.selected.delete(key);
        else manualState.selected.add(key);
        btn.classList.toggle("selected");
        const count = document.getElementById("manualSelectedCount");
        if (count) count.textContent = `${manualState.selected.size} day${manualState.selected.size === 1 ? "" : "s"} selected`;
      };
    });
    document.getElementById("manualClearDays").onclick = () => {
      manualState.selected.clear();
      renderBuild();
    };
    document.getElementById("manualAddShifts").onclick = () => addManualShifts(periodId);
  }

  function nextManualSlot(dateKey, site) {
    let max = 100;
    manualExisting.forEach(o => {
      if (o.shift_date === dateKey && o.clinic_site === site) {
        max = Math.max(max, Number(o.slot_number) || 0);
      }
    });
    return max + 1;
  }

  async function addManualShifts(periodId) {
    const { site, startHour, endHour, qty, selected } = manualState;
    if (!selected.size) return setMessage("error", "Click at least one day on the calendar first.");
    if (endHour - startHour < 2) return setMessage("error", "The time window must be at least 2 hours.");
    const rows = [];
    [...selected].sort().forEach(dateKey => {
      let slot = nextManualSlot(dateKey, site);
      for (let i = 0; i < qty; i++) {
        rows.push({
          period_id: periodId,
          shift_date: dateKey,
          clinic_site: site,
          slot_number: slot++,
          start_hour: startHour,
          end_hour: endHour,
          status: "published",
          created_by: currentUser.id
        });
      }
    });
    const { error } = await supabaseClient.from("open_shift_opportunities").insert(rows);
    if (error) return setMessage("error", error.message);
    setMessage("success", `${rows.length} ${site} shift${rows.length === 1 ? "" : "s"} added (${fmtHour(startHour)}–${fmtHour(endHour)}).`);
    manualState.selected.clear();
    currentTab = "published";
    renderTabs();
    await renderPublished();
  }

  async function renderBuild() {
    if (!isAdmin()) { currentTab="published"; renderTabs(); return renderPublished(); }
    const content=document.getElementById("openShiftContent");
    const periodId=document.getElementById("openShiftPeriodSelect")?.value;
    if(!content||!periodId)return;
    content.innerHTML=`<div class="open-shift-empty">Calculating remaining shifts...</div>`;
    try{
      const period=periodList().find(p=>p.id===periodId);
      const [candidates,existing]=await Promise.all([
        buildCandidates(periodId),
        fetchExistingOpportunities(periodId)
      ]);
      manualExisting=existing;
      await fetchRelease(periodId);
      if(manualState.periodId!==periodId){
        manualState.periodId=periodId;
        manualState.selected.clear();
        manualState.monthOffset=0;
      }
      const manualHtml=releasePanelHtml()+(period?manualFormHtml(period):"");
      if(!candidates.length){
        content.innerHTML=manualHtml+`<div class="open-shift-empty">No unpublished remaining shifts were found for this quarter.</div>`;
        wireReleasePanel(periodId);
        wireManualForm(periodId);
        return;
      }
      // Group by date + clinic (Oct 21 2026): buildCandidates emits one row per
      // remaining slot, so a day/clinic with 3 open slots appeared 3 times
      // (Open Shift 1, 2, 3). Grouping keeps one row per day/clinic, and the
      // quantity field is how many of that group's open slots to publish.
      // Slot numbers are preserved in group order, so publishing N of a group
      // publishes its first N not-yet-existing slots.
      const groups=[];const groupByKey=new Map();
      candidates.forEach(c=>{
        const key=`${c.shift_date}|${c.clinic_site}`;
        if(!groupByKey.has(key)){const g={shift_date:c.shift_date,clinic_site:c.clinic_site,capacity:c.capacity,scheduled:c.scheduled,candidates:[]};groupByKey.set(key,g);groups.push(g);}
        groupByKey.get(key).candidates.push(c);
      });
      content.innerHTML=manualHtml+`
        <div style="margin-bottom:10px;color:#475569;font-size:12px;">Select a day/clinic, then choose how many of its open shifts to publish. Published shifts become immediately visible for signup.</div>
        <div style="display:flex;gap:7px;flex-wrap:wrap;margin-bottom:10px;"><button id="selectAllOpenCandidates" class="modal-button cancel-button" type="button">Select All</button><button id="clearOpenCandidates" class="modal-button cancel-button" type="button">Clear</button><button id="publishOpenCandidates" class="modal-button save-button" type="button">Publish Selected Shifts</button></div>
        <div>${groups.map((g,gi)=>`<div class="open-shift-builder-row"><input type="checkbox" class="open-candidate" data-group="${gi}"><span><strong>${esc(fmtDate(g.shift_date))}</strong><br><span style="color:#64748b">${g.scheduled} scheduled / ${g.capacity} capacity · ${g.candidates.length} open shift${g.candidates.length===1?"":"s"} available</span></span><span class="builder-site">${esc(g.clinic_site)}</span><span class="open-shift-builder-count"><label>How many? <input type="number" class="open-candidate-count" data-group="${gi}" min="1" max="${g.candidates.length}" value="${g.candidates.length}" disabled></label></span></div>`).join("")}</div>`;
      const syncCount=(box)=>{const count=document.querySelector(`.open-candidate-count[data-group="${box.dataset.group}"]`);if(count)count.disabled=!box.checked;};
      document.querySelectorAll(".open-candidate").forEach(box=>box.addEventListener("change",()=>syncCount(box)));
      document.getElementById("selectAllOpenCandidates").onclick=()=>{document.querySelectorAll(".open-candidate").forEach(box=>{box.checked=true;const count=document.querySelector(`.open-candidate-count[data-group="${box.dataset.group}"]`);if(count){count.value=count.max;count.disabled=false;}});};
      document.getElementById("clearOpenCandidates").onclick=()=>{document.querySelectorAll(".open-candidate").forEach(box=>{box.checked=false;const count=document.querySelector(`.open-candidate-count[data-group="${box.dataset.group}"]`);if(count)count.disabled=true;});};
      document.getElementById("publishOpenCandidates").onclick=()=>publishCandidates(groups,periodId);
      wireReleasePanel(periodId);
      wireManualForm(periodId);
    }catch(e){console.error(e);setMessage("error",e.message||"Unable to build remaining shifts.");}
  }

  async function publishCandidates(groups,periodId){
    const selected=[];
    document.querySelectorAll(".open-candidate:checked").forEach(box=>{
      const group=groups[Number(box.dataset.group)];
      if(!group)return;
      const countInput=document.querySelector(`.open-candidate-count[data-group="${box.dataset.group}"]`);
      const wanted=countInput?parseInt(countInput.value,10):group.candidates.length;
      const n=Math.max(1,Math.min(group.candidates.length,Number.isFinite(wanted)?wanted:group.candidates.length));
      selected.push(...group.candidates.slice(0,n));
    });
    if(!selected.length)return setMessage("error","Select at least one shift to publish.");
    const rows=selected.map(c=>({period_id:periodId,shift_date:c.shift_date,clinic_site:c.clinic_site,slot_number:c.slot_number,start_hour:8,end_hour:20,status:"published",created_by:currentUser.id}));
    const {error}=await supabaseClient.from("open_shift_opportunities").insert(rows);
    if(error)return setMessage("error",error.message);
    setMessage("success",`${rows.length} open shift${rows.length===1?"":"s"} published.`);
    currentTab="published";renderTabs();await renderPublished();
  }

  async function renderCurrentTab(){
    setMessage("","");
    if(currentTab==="build")return renderBuild();
    return renderPublished();
  }

  window.openOpenShifts = async function(){
    ensureStyles();
    const modal=ensureModal();
    populatePeriods();
    if(!isAdmin() && currentTab==="build")currentTab="published";
    renderTabs();
    modal.classList.add("show");
    await renderCurrentTab();
  };

  function installButton(){
    if(!currentUser)return;
    if(document.getElementById("openShiftsTopButton"))return;
    const accountButton=[...document.querySelectorAll(".topbar-user button")].find(b=>b.textContent.trim()==="Account");
    if(!accountButton)return;
    const button=document.createElement("button");
    button.id="openShiftsTopButton";
    button.className="topbar-button";
    button.type="button";
    button.textContent="Open Shifts";
    button.onclick=window.openOpenShifts;
    accountButton.insertAdjacentElement("beforebegin",button);
  }

  if(typeof updateUserHeader==="function"){
    const original=updateUserHeader;
    updateUserHeader=function(...args){const result=original.apply(this,args);setTimeout(installButton,0);return result;};
  }
  setTimeout(installButton,0);
})();
