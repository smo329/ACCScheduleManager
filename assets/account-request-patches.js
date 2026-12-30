/* ACC Schedule Manager - account requests + admin UI hotfix */
(function () {
  "use strict";

  const VERSION = "2026.08.14.2";
  let pendingRequests = [];
  let submittedEmail = "";

  console.info(`[ACC Schedule Manager] account request patch loaded: ${VERSION}`);

  function isAdmin() {
    return Boolean(currentProfile && currentProfile.role === "admin");
  }

  function esc(value) {
    if (typeof escapeHtml === "function") return escapeHtml(value);
    const div = document.createElement("div");
    div.textContent = String(value ?? "");
    return div.innerHTML;
  }

  /* ---------------------------------------------------------
     NEW USER REQUEST
  --------------------------------------------------------- */
  function ensureRequestAccessButton() {
    const loginButton = document.getElementById("loginButton");
    if (!loginButton || document.getElementById("requestAccessButton")) return;

    const button = document.createElement("button");
    button.id = "requestAccessButton";
    button.type = "button";
    button.textContent = "New user? Request access";
    button.style.cssText = "width:100%;margin-top:10px;padding:10px 12px;border:1px solid #cbd5e1;border-radius:6px;background:white;color:#17365d;font-weight:700;cursor:pointer;";
    button.onclick = openRequestAccessModal;
    loginButton.insertAdjacentElement("afterend", button);
  }

  function ensureRequestAccessModal() {
    let overlay = document.getElementById("requestAccessModal");
    if (overlay) return overlay;

    overlay = document.createElement("div");
    overlay.id = "requestAccessModal";
    overlay.className = "modal-overlay";
    overlay.innerHTML = `
      <div class="modal">
        <div class="modal-header">
          <div class="modal-title">Request Account Access</div>
          <button class="modal-close" type="button" id="requestAccessClose">×</button>
        </div>
        <div class="modal-body">
          <div id="requestAccessMessage" class="account-message"></div>
          <div id="requestAccessError" class="login-error"></div>
          <p style="margin-top:0;color:#64748b;font-size:13px;">
            Submit your name and email. This does not create an account automatically. An administrator will review your request.
          </p>
          <div class="form-group"><label for="requestFirstName">First Name</label><input id="requestFirstName" type="text"></div>
          <div class="form-group"><label for="requestLastName">Last Name</label><input id="requestLastName" type="text"></div>
          <div class="form-group"><label for="requestEmail">Email</label><input id="requestEmail" type="email"></div>
        </div>
        <div class="modal-footer">
          <button class="modal-button cancel-button" type="button" id="requestAccessCancel">Cancel</button>
          <button class="modal-button save-button" type="button" id="requestAccessSubmit">Submit Request</button>
        </div>
      </div>`;

    document.body.appendChild(overlay);
    overlay.querySelector("#requestAccessClose").onclick = closeRequestAccessModal;
    overlay.querySelector("#requestAccessCancel").onclick = closeRequestAccessModal;
    overlay.querySelector("#requestAccessSubmit").onclick = submitAccessRequest;
    return overlay;
  }

  function setRequestFormVisible(show) {
    const modal = document.getElementById("requestAccessModal");
    if (!modal) return;
    modal.querySelectorAll(".modal-body .form-group, .modal-body > p").forEach(el => { el.style.display = show ? "" : "none"; });
    const submit = modal.querySelector("#requestAccessSubmit");
    if (submit) submit.style.display = show ? "" : "none";
    const cancel = modal.querySelector("#requestAccessCancel");
    if (cancel) cancel.textContent = show ? "Cancel" : "Done";
  }

  function showRequestConfirmation(text) {
    const modal = document.getElementById("requestAccessModal");
    if (!modal) return;
    const messageBox = modal.querySelector("#requestAccessMessage");
    messageBox.textContent = text;
    messageBox.style.display = "block";
    modal.querySelector("#requestAccessError").style.display = "none";
    setRequestFormVisible(false);
  }

  function openRequestAccessModal() {
    const modal = ensureRequestAccessModal();
    modal.style.display = "flex";
    if (submittedEmail) {
      showRequestConfirmation("✓ Request already submitted for " + submittedEmail + ". An administrator will review it. You do not need to submit again.");
      return;
    }
    setRequestFormVisible(true);
    modal.querySelector("#requestFirstName").value = "";
    modal.querySelector("#requestLastName").value = "";
    const loginEmail = document.getElementById("email")?.value?.trim() || "";
    modal.querySelector("#requestEmail").value = loginEmail;
    modal.querySelector("#requestAccessMessage").style.display = "none";
    modal.querySelector("#requestAccessError").style.display = "none";
  }

  function closeRequestAccessModal() {
    const modal = document.getElementById("requestAccessModal");
    if (modal) modal.style.display = "none";
  }

  async function submitAccessRequest() {
    const firstName = document.getElementById("requestFirstName").value.trim();
    const lastName = document.getElementById("requestLastName").value.trim();
    const email = document.getElementById("requestEmail").value.trim();
    const errorBox = document.getElementById("requestAccessError");
    const messageBox = document.getElementById("requestAccessMessage");
    const button = document.getElementById("requestAccessSubmit");

    errorBox.style.display = "none";
    messageBox.style.display = "none";

    if (!firstName || !lastName || !email) {
      errorBox.textContent = "Please enter your first name, last name, and email.";
      errorBox.style.display = "block";
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      errorBox.textContent = "Please enter a valid email address.";
      errorBox.style.display = "block";
      return;
    }

    if (submittedEmail && email.toLowerCase() === submittedEmail) {
      showRequestConfirmation("✓ Request already submitted for " + submittedEmail + ". An administrator will review it. You do not need to submit again.");
      return;
    }

    button.disabled = true;
    button.textContent = "Submitting...";
    try {
      const { data, error } = await supabaseClient.functions.invoke("request-account-access", {
        body: { first_name: firstName, last_name: lastName, email }
      });
      if (error || data?.error) throw new Error(data?.error || error?.message || "Unable to submit request.");

      submittedEmail = email.toLowerCase();
      document.getElementById("requestFirstName").value = "";
      document.getElementById("requestLastName").value = "";
      document.getElementById("requestEmail").value = "";
      if (data?.already_pending) {
        showRequestConfirmation("✓ A request for " + email + " is already pending review. You do not need to submit again.");
      } else {
        showRequestConfirmation("✓ Request submitted for " + email + ". An administrator will review it. You do not need to submit again.");
      }
    } catch (error) {
      console.error(error);
      errorBox.textContent = "Unable to submit access request: " + (error.message || "Unknown error");
      errorBox.style.display = "block";
      button.disabled = false;
      button.textContent = "Submit Request";
    }
  }

  /* ---------------------------------------------------------
     ADMIN TOP BUTTONS
  --------------------------------------------------------- */
  function ensureAdminButtons() {
    if (!isAdmin()) return;

    const oldButton = document.getElementById("adminButton");
    const accountButton = [...document.querySelectorAll(".topbar-button")]
      .find(button => button.textContent.trim() === "Account");
    const host = accountButton?.parentElement;
    if (!host) return;

    if (oldButton) oldButton.style.display = "none";

    let people = document.getElementById("managePeopleTopButton");
    if (!people) {
      people = document.createElement("button");
      people.id = "managePeopleTopButton";
      people.className = "topbar-button";
      people.type = "button";
      people.textContent = "Manage People";
      people.onclick = () => {
        if (typeof window.openPeopleManagement === "function") window.openPeopleManagement();
        else if (typeof openAdmin === "function") openAdmin();
      };
      accountButton.insertAdjacentElement("beforebegin", people);
    }
    people.style.display = "inline-block";

    let dashboard = document.getElementById("quarterDashboardTopButton");
    if (!dashboard) {
      dashboard = document.createElement("button");
      dashboard.id = "quarterDashboardTopButton";
      dashboard.className = "topbar-button";
      dashboard.type = "button";
      dashboard.textContent = "Quarter Dashboard";
      dashboard.onclick = () => {
        if (typeof window.openQuarterDashboardPanel === "function") window.openQuarterDashboardPanel();
        else if (typeof openAdmin === "function") openAdmin();
      };
      accountButton.insertAdjacentElement("beforebegin", dashboard);
    }
    dashboard.style.display = "inline-block";
  }

  /* ---------------------------------------------------------
     ADMIN BELL / REQUEST INBOX
  --------------------------------------------------------- */
  function ensureAdminBell() {
    if (!isAdmin()) {
      document.getElementById("accountRequestBell")?.remove();
      return null;
    }

    let bell = document.getElementById("accountRequestBell");
    if (bell) return bell;

    const accountButton = [...document.querySelectorAll(".topbar-button")]
      .find(button => button.textContent.trim() === "Account");
    if (!accountButton) return null;

    bell = document.createElement("button");
    bell.id = "accountRequestBell";
    bell.className = "topbar-button account-request-bell";
    bell.type = "button";
    bell.title = "Pending account access requests";
    bell.innerHTML = `<span aria-hidden="true">🔔</span><span id="accountRequestBadge" class="account-request-badge" style="display:none;">0</span>`;
    bell.onclick = openAccountRequestInbox;
    accountButton.insertAdjacentElement("beforebegin", bell);
    return bell;
  }

  async function loadPendingRequests() {
    if (!isAdmin()) return [];
    const { data, error } = await supabaseClient
      .from("account_access_requests")
      .select("id,first_name,last_name,email,status,requested_at")
      .eq("status", "pending")
      .order("requested_at", { ascending: true });

    if (error) {
      console.warn("Unable to load account access requests:", error);
      return [];
    }
    pendingRequests = data || [];
    updateBellBadge();
    return pendingRequests;
  }

  function updateBellBadge() {
    const bell = ensureAdminBell();
    if (!bell) return;
    const badge = bell.querySelector("#accountRequestBadge");
    const count = pendingRequests.length;
    badge.textContent = String(count);
    badge.style.display = count > 0 ? "inline-flex" : "none";
    bell.classList.toggle("has-pending", count > 0);
  }

  function ensureRequestInboxModal() {
    let overlay = document.getElementById("accountRequestInboxModal");
    if (overlay) return overlay;

    overlay = document.createElement("div");
    overlay.id = "accountRequestInboxModal";
    overlay.className = "modal-overlay";
    overlay.innerHTML = `
      <div class="modal modal-wide" style="max-width:780px;">
        <div class="modal-header">
          <div class="modal-title">Account Access Requests</div>
          <button class="modal-close" type="button" id="accountRequestInboxClose">×</button>
        </div>
        <div class="modal-body modal-scroll"><div id="accountRequestInboxContent"></div></div>
        <div class="modal-footer"><button class="modal-button cancel-button" type="button" id="accountRequestInboxCloseBottom">Close</button></div>
      </div>`;
    document.body.appendChild(overlay);
    const close = () => overlay.style.display = "none";
    overlay.querySelector("#accountRequestInboxClose").onclick = close;
    overlay.querySelector("#accountRequestInboxCloseBottom").onclick = close;
    return overlay;
  }

  async function openAccountRequestInbox() {
    const modal = ensureRequestInboxModal();
    modal.style.display = "flex";
    modal.querySelector("#accountRequestInboxContent").innerHTML = `<div style="color:#64748b;">Loading requests...</div>`;
    await loadPendingRequests();
    renderRequestInbox();
  }

  function renderRequestInbox() {
    const content = document.getElementById("accountRequestInboxContent");
    if (!content) return;
    if (!pendingRequests.length) {
      content.innerHTML = `<div style="padding:28px;text-align:center;color:#64748b;">No pending account access requests.</div>`;
      return;
    }

    content.innerHTML = "";
    pendingRequests.forEach(request => {
      const card = document.createElement("div");
      card.className = "account-request-card";
      const requested = new Date(request.requested_at).toLocaleString();
      card.innerHTML = `
        <div class="account-request-main">
          <strong>${esc(request.first_name)} ${esc(request.last_name)}</strong>
          <div>${esc(request.email)}</div>
          <small>Requested ${esc(requested)}</small>
        </div>
        <div class="account-request-actions">
          <button class="modal-button save-button request-review-button" type="button">Review / Add Person</button>
          <button class="modal-button deactivate-button request-dismiss-button" type="button">Dismiss</button>
        </div>`;
      card.querySelector(".request-review-button").onclick = () => reviewAccessRequest(request);
      card.querySelector(".request-dismiss-button").onclick = () => dismissAccessRequest(request);
      content.appendChild(card);
    });
  }

  /* Reviewing no longer clears the notification. It remains pending until
     the admin deliberately dismisses it. This lets an admin open the form,
     close it, and come back later without losing the request. */
  async function reviewAccessRequest(request) {
    const inbox = document.getElementById("accountRequestInboxModal");
    if (inbox) inbox.style.display = "none";

    if (typeof window.openPeopleManagement === "function") window.openPeopleManagement();
    else if (typeof openAdmin === "function") openAdmin();

    if (typeof openAddEmployeeSection === "function") openAddEmployeeSection();

    setTimeout(() => {
      const first = document.getElementById("newFirstName");
      const last = document.getElementById("newLastName");
      const email = document.getElementById("newEmail");
      const role = document.getElementById("newRole");
      if (first) first.value = request.first_name;
      if (last) last.value = request.last_name;
      if (email) email.value = request.email;
      if (role) role.value = "provider";
    }, 0);
  }

  async function dismissAccessRequest(request) {
    if (!confirm(`Dismiss the access request from ${request.first_name} ${request.last_name}?`)) return;
    const { error } = await supabaseClient
      .from("account_access_requests")
      .update({ status: "dismissed", reviewed_at: new Date().toISOString(), reviewed_by: currentUser.id })
      .eq("id", request.id);
    if (error) {
      alert("Unable to dismiss request: " + error.message);
      return;
    }
    await loadPendingRequests();
    renderRequestInbox();
  }

  /* ---------------------------------------------------------
     COMPACT SUBMISSION STATUS
     Remove the wide Submission Status column. For admins the employee
     name cell carries the status color instead, and a small legend is
     added to the Schedule Codes section.
  --------------------------------------------------------- */
  function applyCompactSubmissionStatus() {
    if (!isAdmin()) return;

    [["turflandHeader", "turflandBody"], ["floaterHeader", "floaterBody"], ["fountainHeader", "fountainBody"]]
      .forEach(([headerId, bodyId]) => {
        const headerRow = document.querySelector(`#${headerId} tr`);
        const body = document.getElementById(bodyId);
        if (!headerRow || !body) return;

        const headers = Array.from(headerRow.children);
        const statusIndex = headers.findIndex(th =>
          th.textContent.replace(/\s/g, "").includes("SubmissionStatus")
        );

        if (statusIndex >= 0) {
          headers[statusIndex].remove();
          Array.from(body.rows).forEach(row => {
            if (row.cells[statusIndex]) row.cells[statusIndex].remove();
          });
        }

        Array.from(body.rows).forEach(row => {
          const nameCell = row.querySelector(".employee-name");
          if (!nameCell) return;
          const profile = profiles.find(p => getProfileName(p) === nameCell.childNodes[0]?.textContent?.trim()) ||
            profiles.find(p => getProfileName(p) === nameCell.textContent.replace(" • Former", "").trim());
          if (!profile) return;

          nameCell.classList.remove("submission-name-submitted", "submission-name-resubmit", "submission-name-pending");
          const submission = weeklySubmissions[profile.id];
          if (submission?.status === "submitted") {
            nameCell.classList.add("submission-name-submitted");
            nameCell.title = "Week submitted";
          } else if (submission?.status === "needs_resubmission") {
            nameCell.classList.add("submission-name-resubmit");
            nameCell.title = "Week needs resubmission";
          } else {
            nameCell.classList.add("submission-name-pending");
            nameCell.title = "Week not submitted";
          }
        });
      });

    ensureSubmissionLegend();
  }

  function ensureSubmissionLegend() {
    const legend = document.querySelector(".legend");
    if (!legend || document.getElementById("submissionStatusLegend")) return;

    const block = document.createElement("div");
    block.id = "submissionStatusLegend";
    block.className = "submission-status-legend";
    block.innerHTML = `
      <strong>Submission Status:</strong>
      <span><i class="submission-swatch submitted"></i> Submitted</span>
      <span><i class="submission-swatch resubmit"></i> Needs Resubmission</span>
      <span><i class="submission-swatch pending"></i> Not Submitted</span>`;
    legend.appendChild(block);
  }

  /* ---------------------------------------------------------
     HOOKS
  --------------------------------------------------------- */
  if (typeof updateUserHeader === "function") {
    const originalUpdateUserHeader = updateUserHeader;
    updateUserHeader = function (...args) {
      const result = originalUpdateUserHeader.apply(this, args);
      if (isAdmin()) {
        ensureAdminButtons();
        ensureAdminBell();
        loadPendingRequests().catch(error => console.warn("Account request refresh failed:", error));
      }
      return result;
    };
  }

  if (typeof renderSchedule === "function") {
    const originalRenderSchedule = renderSchedule;
    renderSchedule = function (...args) {
      const result = originalRenderSchedule.apply(this, args);
      applyCompactSubmissionStatus();
      return result;
    };
  }

  setInterval(() => {
    if (isAdmin() && document.getElementById("app")?.style.display !== "none") {
      ensureAdminButtons();
      loadPendingRequests().catch(() => {});
    }
  }, 60000);

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && isAdmin()) {
      ensureAdminButtons();
      loadPendingRequests().catch(() => {});
    }
  });

  const style = document.createElement("style");
  style.id = "accountRequestPatchStyles";
  style.textContent = `
    .account-message{display:none;margin-bottom:15px;padding:12px;border-radius:6px;background:#dcfce7;color:#166534;font-weight:700;text-align:center}
    .account-request-bell{position:relative;min-width:42px;padding-left:10px;padding-right:10px}
    .account-request-badge{position:absolute;top:-5px;right:-5px;min-width:18px;height:18px;padding:0 5px;align-items:center;justify-content:center;border-radius:999px;background:#dc2626;color:#fff;font-size:10px;font-weight:800;border:2px solid #17365d}
    .account-request-card{display:flex;justify-content:space-between;gap:16px;align-items:center;padding:14px;margin-bottom:10px;border:1px solid #e2e8f0;border-radius:8px;background:#fff}
    .account-request-main{min-width:0}.account-request-main strong{display:block;color:#1e293b;margin-bottom:3px}.account-request-main div{color:#475569;word-break:break-word}.account-request-main small{display:block;color:#94a3b8;margin-top:5px}.account-request-actions{display:flex;flex-wrap:wrap;gap:7px;justify-content:flex-end}
    .submission-name-submitted{background:#dcfce7!important;color:#166534!important;border-left:4px solid #22c55e!important}
    .submission-name-resubmit{background:#fef3c7!important;color:#92400e!important;border-left:4px solid #f59e0b!important}
    .submission-name-pending{border-left:4px solid #cbd5e1!important}
    .submission-status-legend{display:flex;align-items:center;flex-wrap:wrap;gap:12px;margin-top:12px;padding-top:12px;border-top:1px solid #e5e7eb;font-size:12px;color:#475569}
    .submission-status-legend span{display:inline-flex;align-items:center;gap:5px}.submission-swatch{display:inline-block;width:14px;height:14px;border-radius:3px;border:1px solid rgba(0,0,0,.08)}.submission-swatch.submitted{background:#dcfce7;border-left:4px solid #22c55e}.submission-swatch.resubmit{background:#fef3c7;border-left:4px solid #f59e0b}.submission-swatch.pending{background:#fff;border-left:4px solid #cbd5e1}
    .acc-dark .account-request-card{background:#0f172a;border-color:#334155}.acc-dark .account-request-main strong{color:#f8fafc}.acc-dark .account-request-main div{color:#cbd5e1}
    @media(max-width:650px){.account-request-card{align-items:stretch;flex-direction:column}.account-request-actions{justify-content:flex-start}}
  `;
  document.head.appendChild(style);

  ensureRequestAccessButton();
  setTimeout(() => {
    if (isAdmin()) {
      ensureAdminButtons();
      ensureAdminBell();
      applyCompactSubmissionStatus();
    }
  }, 250);
})();