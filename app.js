"use strict";

(function () {
  const $ = (selector, scope) => (scope || document).querySelector(selector);
  const $$ = (selector, scope) => Array.from((scope || document).querySelectorAll(selector));
  const pages = ["home", "earn", "rewards", "history", "profile", "admin", "referrals"];
  const productionAppUrl = "https://zippy-sopapillas-2f3e39.netlify.app";
  const referralBaseUrl = window.location.protocol === "https:" ? window.location.origin : productionAppUrl;
  const referralCode = (() => {
    const code = new URLSearchParams(window.location.search).get("ref");
    return code && /^[0-9a-f]{32}$/i.test(code) ? code.toUpperCase() : "";
  })();
  const config = window.BITPAY_SUPABASE_CONFIG || {};
  const validUrl = (() => {
    try {
      const url = new URL(config.url);
      return url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname));
    } catch (error) {
      return false;
    }
  })();
  const hasConfig = validUrl && typeof config.anonKey === "string" && config.anonKey.length > 20;
  const supabaseSdk = window.supabase;
  const client = hasConfig && supabaseSdk && typeof supabaseSdk.createClient === "function"
    ? supabaseSdk.createClient(config.url, config.anonKey, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
    })
    : null;
  const state = {
    user: null,
    profile: null,
    passwordRecovery: new URLSearchParams(window.location.hash.slice(1)).get("type") === "recovery",
    points: 0,
    todayPoints: 0,
    checkedInToday: false,
    wheelSpinsUsed: 0,
    wheelStatusError: "",
    wheelPrize: null,
    wheelRotation: 0,
    spinning: false,
    requests: [],
    ledger: [],
    notificationsOpen: false,
    referralSummary: null,
    referralError: "",
    isAdmin: false,
    adminRequests: [],
    adminLogs: [],
    adminStats: null,
    historyFilter: "all",
    leaderboardPeriod: "today",
    leaderboardEntries: [],
    leaderboardError: "",
    backendReady: false,
    busy: false,
    refreshTimer: null
  };
  const toast = $("#toast");

  function isBackendReady() {
    return Boolean(client && state.backendReady);
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (character) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[character]);
  }

  function currency(points) {
    return (Number(points) * 0.5).toLocaleString("en-PH", { style: "currency", currency: "PHP" });
  }

  function php(amount) {
    return Number(amount).toLocaleString("en-PH", { style: "currency", currency: "PHP" });
  }

  function paymentMethodLabel(method) {
    return method === "paymaya" ? "PayMaya" : "GCash";
  }

  function manilaDate() {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Manila",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).formatToParts(new Date());
    const values = {};
    parts.forEach((part) => { values[part.type] = part.value; });
    return `${values.year}-${values.month}-${values.day}`;
  }

  function leaderboardPeriodLabel(period) {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Manila",
      year: "numeric",
      month: "numeric",
      day: "numeric"
    }).formatToParts(new Date());
    const values = {};
    parts.forEach((part) => { values[part.type] = Number(part.value); });
    const today = new Date(Date.UTC(values.year, values.month - 1, values.day));
    const format = (date, options) => new Intl.DateTimeFormat("en-PH", {
      timeZone: "UTC",
      ...options
    }).format(date);
    if (period === "today") {
      return `Today · ${format(today, { weekday: "long", month: "short", day: "numeric" })} · Manila time`;
    }
    if (period === "week") {
      const monday = new Date(today);
      monday.setUTCDate(today.getUTCDate() - ((today.getUTCDay() + 6) % 7));
      const sunday = new Date(monday);
      sunday.setUTCDate(monday.getUTCDate() + 6);
      return `Monday–Sunday · ${format(monday, { month: "short", day: "numeric" })}–${format(sunday, { month: "short", day: "numeric", year: "numeric" })} · Manila time`;
    }
    return `Calendar month · ${format(new Date(Date.UTC(values.year, values.month - 1, 1)), { month: "long", year: "numeric" })} · Manila time`;
  }

  function dateLabel(value) {
    return new Date(value).toLocaleString("en-PH", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "Asia/Manila"
    });
  }

  function toastMessage(message) {
    toast.textContent = message;
    toast.classList.add("show");
    clearTimeout(state.refreshTimer);
    state.refreshTimer = setTimeout(() => toast.classList.remove("show"), 2800);
  }

  function displayError(error, context) {
    console.error(context, error);
    const message = String(error && error.message ? error.message : error);
    const known = [
      ["email_not_confirmed", "This account still needs email verification. Use its confirmation link or ask the project owner to verify it."],
      ["email not confirmed", "This account still needs email verification. Use its confirmation link or ask the project owner to verify it."],
      ["invalid login credentials", "We couldn't sign you in. Check your email and password, or use Reset password to choose a new password."],
      ["email_exists", "An account with this email already exists. Log in or reset your password instead."],
      ["user already registered", "An account with this email already exists. Log in or reset your password instead."],
      ["email rate limit exceeded", "Too many emails were requested. Wait a while before trying again."],
      ["email signups are disabled", "Email signups are disabled in Supabase. Enable the Email provider and allow new users to sign up."],
      ["redirect_to_not_allowed", "Password recovery is not configured for this site. Add this site to Supabase Auth redirect URLs."],
      ["profiles_username_key", "That username is already taken. Choose another one."],
      ["checkin_already_claimed", "You have already claimed today’s check-in."],
      ["daily_spin_limit_reached", "You have used all five spins for today. Spins reset at midnight Manila time."],
      ["insufficient_points", "You need 100 available points to request a withdrawal."],
      ["redemption_already_open", "You already have a pending or accepted request."],
      ["referrals_required", "Invite five friends who confirm their email and complete a verified activity before requesting a withdrawal."],
      ["referral_summary_invalid", "Referral status could not be verified. Reload the page and try again."],
      ["gcash_number_invalid", "Enter a valid Filipino mobile number, such as 09XXXXXXXXX or +639XXXXXXXXX."],
      ["payment_number_invalid", "Enter a valid Filipino mobile number, such as 09XXXXXXXXX or +639XXXXXXXXX."],
      ["payment_method_invalid", "Choose GCash or PayMaya as your payment method."],
      ["administrator_required", "This action requires an authorized administrator account."],
      ["redemption_not_pending", "This request is no longer waiting for review. Refresh and try again."],
      ["redemption_not_accepted", "Only an accepted request can be marked Paid."],
      ["payment_reference_invalid", "Enter a valid payment transaction reference (4–100 characters)."],
      ["username_invalid", "Username must be 3–24 letters, numbers, or underscores."],
      ["display_name_invalid", "Enter a name between 1 and 40 characters."]
    ];
    const matched = known.find(([code]) => message.toLowerCase().includes(code));
    if (matched) return matched[1];
    if (error && (error.name === "AuthApiError" || error.name === "AuthRetryableFetchError") && message) return message;
    return "The request could not be completed. Check your connection and account setup, then try again.";
  }

  function setAuthMessage(message, isError) {
    const element = $("#auth-message");
    element.textContent = message || "";
    element.classList.toggle("error", Boolean(isError));
  }

  function setConnectionStatus(label, setupRequired) {
    const status = $("#connection-status");
    status.lastChild.textContent = ` ${label}`;
    $("#setup-notice").hidden = !setupRequired;
    $("#wallet-mode").textContent = setupRequired ? "SETUP REQUIRED" : "SECURE WALLET";
    $("#setup-title").textContent = hasConfig ? "Database setup needed:" : "Setup required:";
    $("#setup-message").textContent = hasConfig
      ? "Apply the Supabase database migration and enable Auth before member balances or redemption requests can load."
      : "Connect this site to your Supabase project before accounts, points, or redemption requests can go live.";
  }

  function setAuthMode(mode) {
    $$(".auth-tab").forEach((tab) => tab.classList.toggle("active", tab.dataset.authView === mode));
    $$("[data-auth-panel]").forEach((panel) => { panel.hidden = panel.dataset.authPanel !== mode; });
    setAuthMessage("");
  }

  function navigate(viewName, targetId) {
    if (!pages.includes(viewName)) return;
    if (viewName === "admin" && !state.isAdmin) {
      toastMessage("Administrator access is required.");
      return;
    }
    $$(".view-panel").forEach((panel) => panel.classList.toggle("active", panel.id === `view-${viewName}`));
    const activeView = viewName === "history" ? "profile" : viewName;
    $$(".nav-item").forEach((item) => item.classList.toggle("active", item.dataset.view === activeView));
    const target = targetId ? document.getElementById(targetId) : null;
    render();
    if (viewName === "earn" && client) loadLeaderboard();
    if (viewName === "admin" && state.isAdmin) refreshAccount();
    if (viewName === "referrals" && state.user) {
      refreshAccount().catch((error) => {
        state.referralError = displayError(error, "Could not refresh referral status");
        render();
      });
    }
    if (target) requestAnimationFrame(() => target.scrollIntoView({ behavior: "smooth", block: "start" }));
    else window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function renderEligibility() {
    const validInvites = state.referralSummary ? Number(state.referralSummary.valid_invites) : 0;
    const invitesRemaining = Math.max(0, 5 - validInvites);
    const qualified = state.points >= 100 && Boolean(state.referralSummary && state.referralSummary.withdrawals_unlocked);
    const element = $("#eligibility-card");
    element.className = `eligibility-card${qualified ? " qualified" : ""}`;
    const eyebrow = qualified ? "MILESTONE REACHED" : state.points >= 100 ? "INVITATIONS NEEDED" : "YOUR NEXT MILESTONE";
    const heading = qualified ? "CONGRATULATIONS!" : state.points >= 100 ? "ONE MORE STEP!" : "YOU'RE ALMOST THERE!";
    const description = qualified
      ? "You have enough available points and five valid friend referrals to request a ₱50 GCash or PayMaya withdrawal."
      : state.points >= 100
        ? `Invite ${invitesRemaining} more valid friend${invitesRemaining === 1 ? "" : "s"} to unlock withdrawals. Each valid friend earns 1,500 points.`
        : "Earn more verified points to unlock your ₱50 request. Five valid friend referrals are also required.";
    const badge = qualified ? "✦ WITHDRAWAL UNLOCKED" : state.points >= 100 ? `${invitesRemaining} INVITES LEFT` : "NOT QUALIFIED";
    element.innerHTML = `<div class="eligibility-main">
      <span class="eligibility-icon">${qualified ? "✦" : "◎"}</span>
      <div><p class="eyebrow">${eyebrow}</p>
      <h3>${heading}</h3>
      <p>${description}</p></div>
      <span class="eligibility-badge">${badge}</span>
    </div>`;
  }

  function renderReferrals() {
    const summary = state.referralSummary;
    const referralLink = $("#referral-link");
    const copyButton = $("#copy-referral");
    const shareButton = $("#share-referral");
    const signedIn = Boolean(state.user);
    const totalInvites = summary ? Number(summary.total_invites) : 0;
    const validInvites = summary ? Number(summary.valid_invites) : 0;
    const earnedPoints = summary ? Number(summary.points_earned) : 0;
    const withdrawalsUnlocked = Boolean(summary && summary.withdrawals_unlocked);
    const invitesRemaining = Math.max(0, 5 - validInvites);

    $("#referral-valid-count").textContent = `${validInvites} / 5`;
    $("#referral-total-count").textContent = `${validInvites} valid of ${totalInvites} invited`;
    $("#referral-points").textContent = earnedPoints.toLocaleString();
    $("#referral-status").textContent = state.referralError || (!signedIn
      ? "Sign in to get your personal invite link."
      : withdrawalsUnlocked
        ? "Withdrawals unlocked. You have completed five valid referrals."
        : `Invite ${invitesRemaining} more valid friend${invitesRemaining === 1 ? "" : "s"} to unlock withdrawals.`);

    if (!signedIn || !summary) {
      referralLink.removeAttribute("href");
      referralLink.removeAttribute("title");
      referralLink.setAttribute("aria-disabled", "true");
      referralLink.textContent = signedIn ? "Referral details unavailable" : "Sign in to get your invite link";
      copyButton.disabled = true;
      shareButton.disabled = true;
      return;
    }

    const inviteUrl = new URL(referralBaseUrl);
    inviteUrl.searchParams.set("ref", summary.referral_code);
    referralLink.href = inviteUrl.toString();
    referralLink.title = inviteUrl.toString();
    referralLink.textContent = "Open invite link ↗";
    referralLink.removeAttribute("aria-disabled");
    copyButton.disabled = false;
    shareButton.disabled = false;
  }

  function renderActivities() {
    $("#activity-count").textContent = "2 activities";
  }

  function renderWheel() {
    const signedIn = Boolean(state.user);
    const spinsRemaining = Math.max(0, 5 - state.wheelSpinsUsed);
    $("#wheel-remaining").textContent = spinsRemaining;
    $("#wheel-status").textContent = state.wheelStatusError || (!signedIn
      ? "Sign in to use your five daily spins."
      : "Five spins per day. Your allowance resets at 12:00 AM Manila time.");
    $("#wheel-result").textContent = state.wheelPrize
      ? `Your last spin won ${state.wheelPrize.toLocaleString()} points.`
      : "";
    $("#spin-button").disabled = !isBackendReady() || !signedIn || Boolean(state.wheelStatusError)
      || spinsRemaining === 0 || state.busy;
    $("#spin-button").textContent = !signedIn ? "Log in to spin"
      : state.wheelStatusError ? "Wheel unavailable"
        : state.spinning ? "Spinning…"
          : spinsRemaining === 0 ? "All spins used today"
            : `Spin the wheel · ${spinsRemaining} left`;
  }

  async function animateWheel(prizePoints) {
    const prizeAngles = { 20: 300, 50: 180, 1000: 60 };
    const wheel = $("#spin-wheel");
    const distance = (prizeAngles[prizePoints] - state.wheelRotation % 360 + 360) % 360;
    const nextRotation = state.wheelRotation + 1800 + distance;
    wheel.style.transform = `rotate(${nextRotation}deg)`;
    state.wheelRotation = nextRotation;

    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    await new Promise((resolve) => {
      let timeout;
      const finish = () => {
        window.clearTimeout(timeout);
        wheel.removeEventListener("transitionend", onTransitionEnd);
        resolve();
      };
      const onTransitionEnd = (event) => {
        if (event.propertyName === "transform") finish();
      };
      wheel.addEventListener("transitionend", onTransitionEnd);
      timeout = window.setTimeout(finish, 4500);
    });
  }

  function renderHistory() {
    const ledgerEntries = state.ledger.map((entry) => ({
      type: "points",
      at: entry.created_at,
      title: entry.source === "daily_checkin" ? "Daily check-in" :
        entry.source === "wheel_spin" ? "Spin the wheel" :
        entry.source === "referral_bonus" ? "Friend referral bonus" :
        entry.source === "redemption_paid" ? "Redemption points used" : "Account adjustment",
      detail: entry.reason || entry.source.replaceAll("_", " "),
      amount: Number(entry.points),
      id: entry.id
    }));
    const requestEntries = state.requests.map((request) => ({
      type: "redemption",
      at: request.created_at,
      title: `Redemption request · ${request.id.slice(0, 8).toUpperCase()}`,
      detail: `${request.points} points · ${paymentMethodLabel(request.payment_method)} · ${php(request.amount_php)} · ${request.status.toUpperCase()}`,
      status: request.status,
      amount: request.points,
      id: request.id
    }));
    const allEntries = ledgerEntries.concat(requestEntries).sort((a, b) => new Date(b.at) - new Date(a.at));
    const entries = state.historyFilter === "all" ? allEntries : allEntries.filter((entry) => entry.type === state.historyFilter);
    $("#history-list").innerHTML = entries.length ? entries.map((entry) => {
      const status = entry.type === "redemption"
        ? entry.status === "accepted" ? "APPROVED · NOT PAID" : entry.status.toUpperCase()
        : `${entry.amount > 0 ? "+" : ""}${entry.amount} PTS`;
      const className = entry.type === "redemption"
        ? entry.status === "declined" ? "declined-text" : "pending-text"
        : entry.amount < 0 ? "declined-text" : "";
      return `<article class="history-entry">
        <span class="history-icon ${entry.type === "redemption" ? "pending" : ""}">${entry.type === "redemption" ? "◷" : "✦"}</span>
        <span class="history-meta"><strong>${escapeHtml(entry.title)}</strong><small>${escapeHtml(dateLabel(entry.at))} · ${escapeHtml(entry.detail)}</small></span>
        <span class="history-value"><strong class="${className}">${escapeHtml(status)}</strong><small>${entry.type === "redemption" ? "Request record" : "Ledger entry"}</small></span>
      </article>`;
    }).join("") : `<div class="empty-state"><strong>Nothing to show just yet</strong>Your verified points and redemption records will appear here.</div>`;
    $("#history-total").textContent = state.points.toLocaleString();
    $("#history-requests").textContent = state.requests.length.toLocaleString();
  }

  function renderNotifications() {
    const panel = $("#notification-panel");
    const button = $(".notification-button");
    const dot = $(".notification-button i");
    panel.hidden = !state.notificationsOpen;
    button.setAttribute("aria-expanded", String(state.notificationsOpen));

    if (!state.user) {
      dot.hidden = true;
      button.setAttribute("aria-label", "Notifications");
      $("#notification-list").innerHTML = `<p class="notification-empty">Sign in to see your account notifications.</p>`;
      return;
    }

    const pointNotifications = state.ledger
      .filter((entry) => ["daily_checkin", "wheel_spin", "referral_bonus", "admin_adjustment"].includes(entry.source))
      .map((entry) => {
        const titles = {
          daily_checkin: "Daily check-in",
          wheel_spin: "Prize wheel",
          referral_bonus: "Referral reward",
          admin_adjustment: "Account adjustment"
        };
        const points = Number(entry.points);
        const detail = entry.reason || `${points > 0 ? "+" : ""}${points.toLocaleString()} points`;
        return {
          at: entry.created_at,
          title: titles[entry.source],
          detail,
          icon: points > 0 ? "✦" : "−",
          id: entry.id
        };
      });
    const requestNotifications = state.requests.map((request) => {
      const status = {
        pending: {
          title: "Withdrawal request submitted",
          detail: "Your ₱50 request is waiting for review.",
          at: request.created_at,
          icon: "◷"
        },
        accepted: {
          title: "Withdrawal request approved",
          detail: "Approved; the transfer is still manual and has not been recorded as paid.",
          at: request.reviewed_at || request.created_at,
          icon: "✓"
        },
        declined: {
          title: "Withdrawal request declined",
          detail: "Your request was declined and its reserved points are available again.",
          at: request.reviewed_at || request.created_at,
          icon: "!"
        },
        paid: {
          title: "Withdrawal paid",
          detail: "Your ₱50 manual transfer was recorded as paid.",
          at: request.paid_at || request.created_at,
          icon: "₱"
        }
      }[request.status];
      return status ? { ...status, id: request.id } : null;
    }).filter(Boolean);
    const notifications = pointNotifications.concat(requestNotifications)
      .sort((a, b) => new Date(b.at) - new Date(a.at))
      .slice(0, 10);

    dot.hidden = notifications.length === 0;
    button.setAttribute("aria-label", notifications.length
      ? `Notifications, ${notifications.length} recent updates`
      : "Notifications");
    $("#notification-list").innerHTML = notifications.length
      ? notifications.map((notification) => `<article class="notification-item">
          <span class="notification-item-icon" aria-hidden="true">${escapeHtml(notification.icon)}</span>
          <span class="notification-item-copy">
            <strong>${escapeHtml(notification.title)}</strong>
            <small>${escapeHtml(notification.detail)}</small>
            <time datetime="${escapeHtml(notification.at)}">${escapeHtml(dateLabel(notification.at))}</time>
          </span>
        </article>`).join("")
      : `<p class="notification-empty">No notifications yet. Your points and withdrawal updates will appear here.</p>`;
  }

  function renderAdmin() {
    $("#admin-requests").textContent = state.adminStats ? Number(state.adminStats.pending_requests).toLocaleString() : "—";
    $("#admin-points").textContent = state.adminStats ? Number(state.adminStats.total_points_issued).toLocaleString() : "—";
    $("#admin-paid").textContent = state.adminStats ? Number(state.adminStats.paid_requests).toLocaleString() : "—";
    $("#admin-redemptions").innerHTML = state.adminRequests.length ? state.adminRequests.map((request) => {
      const statusLabel = request.status === "accepted" ? "ACCEPTED · NOT PAID" : request.status.toUpperCase();
      const paymentMethod = paymentMethodLabel(request.payment_method);
      const controls = request.status === "pending"
        ? `<div class="admin-request-actions">
            <button class="request-status-action" type="button" data-review-status="accepted" data-request-id="${escapeHtml(request.request_id)}">Accept</button>
            <button class="request-status-action decline" type="button" data-review-status="declined" data-request-id="${escapeHtml(request.request_id)}">Decline</button>
          </div>`
        : request.status === "accepted"
          ? `<p class="admin-payment-number">Send ₱50 manually via ${escapeHtml(paymentMethod)} to <strong>${escapeHtml(request.payment_number || "Number unavailable")}</strong>.</p>
             <form class="record-payment-form" data-record-payment data-request-id="${escapeHtml(request.request_id)}">
               <label>${escapeHtml(paymentMethod)} transaction reference</label><input name="reference" minlength="4" maxlength="100" required />
               <label class="confirm-transfer"><input name="confirmed" type="checkbox" required /> I already sent this transfer to the number above.</label>
               <button class="request-status-action paid-action" type="submit">Record as Paid</button>
             </form>`
          : request.status === "paid"
            ? `<p class="admin-redemption-note">Manual payment recorded · ${escapeHtml(request.payment_reference || "reference unavailable")}</p>`
            : `<p class="admin-redemption-note">Request declined. The reserved points are available again.</p>`;
      return `<article class="admin-redemption-card">
        <div class="admin-redemption-top">
          <div><strong>${escapeHtml(request.username)} · ${escapeHtml(request.request_id.slice(0, 8).toUpperCase())}</strong><small>${request.points} points · ${php(request.amount_php)} · ${escapeHtml(dateLabel(request.created_at))}</small></div>
          <span class="request-status-badge ${escapeHtml(request.status)}">${statusLabel}</span>
        </div>${controls}
      </article>`;
    }).join("") : `<div class="empty-state"><strong>No redemption requests</strong>Submitted requests will appear here.</div>`;
    $("#admin-log").innerHTML = state.adminLogs.length ? state.adminLogs.map((entry) =>
      `<article class="admin-log-entry"><span><strong>${escapeHtml(entry.action.replaceAll("_", " "))}</strong><small>${escapeHtml(entry.entity_type)} · ${escapeHtml(entry.entity_id || "")}</small></span><time>${escapeHtml(dateLabel(entry.created_at))}</time></article>`
    ).join("") : `<div class="empty-state"><strong>No admin activity yet</strong>Server-recorded actions will appear here.</div>`;
  }

  function renderLeaderboard() {
    const results = $("#leaderboard-results");
    const retry = $("#leaderboard-retry");
    const label = $("#leaderboard-period");
    const tabs = $$(".leaderboard-tab");
    tabs.forEach((tab) => {
      const selected = tab.dataset.period === state.leaderboardPeriod;
      tab.classList.toggle("active", selected);
      tab.setAttribute("aria-selected", String(selected));
      if (selected) results.setAttribute("aria-labelledby", tab.id);
    });
    label.textContent = leaderboardPeriodLabel(state.leaderboardPeriod);
    retry.hidden = !state.leaderboardError;
    if (!client) {
      results.innerHTML = `<div class="leaderboard-state"><span class="leaderboard-state-icon">!</span><h2>Secure rankings not connected</h2><p>Connect the Supabase project to load verified points.</p></div>`;
      return;
    }
    if (state.leaderboardError) {
      results.innerHTML = `<div class="leaderboard-state"><span class="leaderboard-state-icon">!</span><h2>Rankings unavailable</h2><p>${escapeHtml(state.leaderboardError)}</p></div>`;
      return;
    }
    if (!state.leaderboardEntries.length) {
      results.innerHTML = `<div class="leaderboard-state"><span class="leaderboard-state-icon">♛</span><h2>No verified earners for this period yet</h2><p>Only points actually credited to the server ledger are shown.</p></div>`;
      return;
    }
    const sorted = state.leaderboardEntries.slice(0, 10);
    const podium = [sorted[1], sorted[0], sorted[2]].filter(Boolean).map((entry) => {
      const rank = sorted.indexOf(entry) + 1;
      return `<article class="podium-card rank-${rank}"><span class="podium-medal">${rank}</span><span class="leaderboard-avatar">${escapeHtml(entry.username.charAt(0).toUpperCase())}</span><strong class="podium-name">${escapeHtml(entry.username)}</strong><span class="podium-rank-label">${rank === 1 ? "Top earner" : `Rank ${rank}`}</span><span class="leaderboard-tier-badge">${escapeHtml(entry.tier)}</span><span class="podium-points">${Number(entry.points).toLocaleString()} pts</span><span class="podium-cash">Tier based on lifetime earned points</span></article>`;
    }).join("");
    const rest = sorted.slice(3).map((entry, index) =>
      `<article class="leaderboard-row"><span class="leaderboard-rank">${index + 4}</span><span class="leaderboard-avatar">${escapeHtml(entry.username.charAt(0).toUpperCase())}</span><span class="leaderboard-user"><strong>${escapeHtml(entry.username)}</strong><small>Tier based on lifetime earned points</small><span class="leaderboard-tier-badge">${escapeHtml(entry.tier)}</span></span><span class="leaderboard-earnings"><strong>${Number(entry.points).toLocaleString()} pts</strong><small>${currency(entry.points)} equivalent</small></span></article>`
    ).join("");
    results.innerHTML = `${podium ? `<div class="leaderboard-podium">${podium}</div>` : ""}${rest ? `<div class="leaderboard-list">${rest}</div>` : ""}`;
  }

  async function loadLeaderboard() {
    if (!client) {
      state.leaderboardError = "Supabase setup is required.";
      renderLeaderboard();
      return;
    }
    state.leaderboardError = "";
    state.leaderboardEntries = [];
    renderLeaderboard();
    const { data, error } = await client.rpc("leaderboard", { p_period: state.leaderboardPeriod });
    if (error) {
      state.leaderboardError = displayError(error, "Could not load verified leaderboard");
      renderLeaderboard();
      return;
    }
    const validTiers = new Set(["Unranked", "Elite", "Master", "Grandmaster", "Honor", "Savage"]);
    if (!Array.isArray(data) || data.some((entry) => !entry || typeof entry.username !== "string"
      || !Number.isFinite(Number(entry.points)) || !validTiers.has(entry.tier))) {
      console.error("Leaderboard returned invalid rank data", data);
      state.leaderboardError = "Leaderboard ranks need the latest database migration. Refresh after setup is updated.";
    } else {
      state.leaderboardEntries = data;
    }
    renderLeaderboard();
  }

  async function refreshWheelStatus() {
    if (!client || !state.user) return;
    try {
      const { data, error } = await client.rpc("wheel_status");
      const status = Array.isArray(data) ? data[0] : data;
      if (error) {
        state.wheelStatusError = displayError(error, "Could not load spin-wheel status");
      } else if (!status || !Number.isInteger(Number(status.spins_used))
        || !Number.isInteger(Number(status.spins_remaining))
        || Number(status.spins_used) < 0 || Number(status.spins_used) > 5
        || Number(status.spins_remaining) !== 5 - Number(status.spins_used)) {
        console.error("Spin-wheel status returned invalid data", data);
        state.wheelStatusError = "Spin count could not be verified. Reload the page and try again.";
      } else {
        state.wheelSpinsUsed = Number(status.spins_used);
        state.wheelStatusError = "";
      }
    } catch (error) {
      state.wheelStatusError = displayError(error, "Could not load spin-wheel status");
    }
    renderWheel();
  }

  function render() {
    const signedIn = Boolean(state.user);
    $(".hero-actions").hidden = signedIn;
    const activeRequests = state.requests.filter((request) => ["pending", "accepted"].includes(request.status));
    const openRequest = activeRequests.length > 0;
    const reservedPoints = activeRequests.reduce((total, request) => total + Number(request.points), 0);
    const latestRequest = state.requests[0];
    const validInvites = state.referralSummary ? Number(state.referralSummary.valid_invites) : 0;
    const invitesRemaining = Math.max(0, 5 - validInvites);
    const withdrawalsUnlocked = Boolean(state.referralSummary && state.referralSummary.withdrawals_unlocked);
    $("#points-balance").textContent = state.points.toLocaleString();
    $("#cash-equivalent").textContent = currency(state.points);
    $("#today-points").textContent = state.todayPoints.toLocaleString();
    $("#reward-balance").textContent = state.points.toLocaleString();
    $("#pending-points").textContent = `${reservedPoints.toLocaleString()} PTS`;
    $("#qualification-short").textContent = state.points >= 100
      ? withdrawalsUnlocked ? "Qualified" : `${invitesRemaining} invites needed`
      : "Not qualified";
    $("#progress-count").textContent = Math.min(state.points, 100).toLocaleString();
    $("#progress-fill").style.width = `${Math.min(state.points, 100)}%`;
    $("#progress-remaining").textContent = state.points >= 100
      ? withdrawalsUnlocked ? "Milestone reached" : `${invitesRemaining} valid invites left`
      : `${100 - state.points} pts to go`;
    $("#checkin-button").disabled = !isBackendReady() || !signedIn || state.checkedInToday || state.busy;
    $("#checkin-button").textContent = state.checkedInToday ? "Claimed today ✓" : !signedIn ? "Log in to check in" : "Check in ↗";
    $("#redemption-status-badge").className = `pending-badge${latestRequest && latestRequest.status === "declined" ? " declined-badge" : latestRequest && latestRequest.status === "paid" ? " paid-badge" : latestRequest && latestRequest.status === "accepted" ? " accepted-badge" : ""}`;
    $("#redemption-status-badge").innerHTML = `<i></i> ${latestRequest ? latestRequest.status === "accepted" ? "ACCEPTED · NOT PAID" : latestRequest.status.toUpperCase() : withdrawalsUnlocked ? "READY AT 100 PTS" : `${invitesRemaining} INVITES REQUIRED`}`;
    $("#redemption-result").textContent = latestRequest
      ? `Request ${latestRequest.id.slice(0, 8).toUpperCase()} · ${latestRequest.status === "accepted" ? "Approved. The transfer is still manual and has not been recorded as paid." : latestRequest.status.toUpperCase()}`
      : "";
    $("#redemption-button").disabled = !isBackendReady() || !signedIn || state.points < 100 || !withdrawalsUnlocked || openRequest || state.busy;
    $("#redemption-button").textContent = openRequest ? `Request ${latestRequest.status.toUpperCase()}`
      : !signedIn ? "Log in to request" : state.points < 100 ? "Earn 100 points to qualify"
        : !withdrawalsUnlocked ? `Invite ${invitesRemaining} more valid friends` : "Request ₱50 withdrawal →";
    $("#payment-method").disabled = !isBackendReady() || !signedIn || state.points < 100 || !withdrawalsUnlocked || openRequest || state.busy;
    $("#payment-number").disabled = !isBackendReady() || !signedIn || state.points < 100 || !withdrawalsUnlocked || openRequest || state.busy;
    $("#profile-card").hidden = !signedIn || state.passwordRecovery;
    $("#auth-card").hidden = signedIn && !state.passwordRecovery;
    $(".auth-tabs").hidden = state.passwordRecovery;
    $("#logout-button").disabled = !client || state.busy;
    $("#logout-button").textContent = state.busy ? "Signing out..." : "Log out";
    $("#profile-name").textContent = state.profile ? state.profile.display_name : "Member";
    $("#profile-email").textContent = state.user ? state.user.email || "" : "";
    $("#profile-username").textContent = state.profile ? `@${state.profile.username}` : "";
    $("#profile-id").textContent = state.user ? state.user.id.slice(0, 12).toUpperCase() : "";
    $("#profile-state").innerHTML = `<i></i> ${state.isAdmin ? "ADMINISTRATOR" : "MEMBER"}`;
    $$(".profile-avatar, .avatar-button").forEach((element) => {
      element.textContent = state.profile ? state.profile.display_name.charAt(0).toUpperCase() : "B";
    });
    $$(".welcome-name").forEach((element) => { element.textContent = state.profile ? state.profile.display_name : "friend"; });
    $("#nav-name").textContent = state.profile ? state.profile.display_name : "Explorer";
    $("#nav-state").textContent = state.user ? (state.isAdmin ? "Administrator" : "Member account") : hasConfig ? "Sign in" : "Setup required";
    $("#admin-entry").hidden = !state.isAdmin;
    $("#profile-edit-card").hidden = !signedIn || !state.editProfileOpen;
    if (!hasConfig) setConnectionStatus("SETUP REQUIRED", true);
    else if (!client) setConnectionStatus("SDK UNAVAILABLE", true);
    else if (!state.backendReady) setConnectionStatus("DATABASE SETUP NEEDED", true);
    else setConnectionStatus(signedIn ? "CONNECTED" : "SIGN IN", false);
    renderEligibility();
    renderWheel();
    renderActivities();
    renderHistory();
    renderNotifications();
    renderAdmin();
    renderLeaderboard();
    renderReferrals();
  }

  async function refreshAccount(user) {
    if (!client) return;
    if (user !== undefined) state.user = user;
    state.isAdmin = Boolean(state.user && state.user.app_metadata && state.user.app_metadata.role === "admin");
    if (!state.user) {
      state.notificationsOpen = false;
      state.passwordRecovery = false;
      state.profile = null;
      state.points = 0;
      state.todayPoints = 0;
      state.checkedInToday = false;
      state.wheelSpinsUsed = 0;
      state.wheelStatusError = "";
      state.wheelPrize = null;
      state.requests = [];
      state.ledger = [];
      state.referralSummary = null;
      state.referralError = "";
      state.adminRequests = [];
      state.adminLogs = [];
      state.adminStats = null;
      render();
      return;
    }

    const userId = state.user.id;
    const [profileResult, walletResult, requestsResult, ledgerResult, checkinResult, wheelResult, referralResult] = await Promise.all([
      client.from("profiles").select("id, username, display_name").eq("id", userId).single(),
      client.rpc("wallet_summary"),
      client.from("redemption_requests").select("id, points, amount_php, payment_method, status, created_at, reviewed_at, paid_at, payment_reference").order("created_at", { ascending: false }),
      client.from("points_ledger").select("id, points, source, reason, created_at, reference_id").order("created_at", { ascending: false }).limit(200),
      client.from("daily_checkins").select("checkin_date").eq("user_id", userId).eq("checkin_date", manilaDate()).maybeSingle(),
      client.rpc("wheel_status"),
      client.rpc("referral_summary")
    ]);
    const errors = [profileResult.error, walletResult.error, requestsResult.error, ledgerResult.error, checkinResult.error, referralResult.error].filter(Boolean);
    if (errors.length) throw errors[0];
    const wallet = Array.isArray(walletResult.data) ? walletResult.data[0] : walletResult.data;
    const referralSummary = Array.isArray(referralResult.data) ? referralResult.data[0] : referralResult.data;
    if (!referralSummary || typeof referralSummary.referral_code !== "string"
      || !/^[0-9A-F]{32}$/.test(referralSummary.referral_code)
      || !Number.isInteger(Number(referralSummary.total_invites)) || Number(referralSummary.total_invites) < 0
      || !Number.isInteger(Number(referralSummary.valid_invites)) || Number(referralSummary.valid_invites) < 0
      || !Number.isFinite(Number(referralSummary.points_earned))
      || typeof referralSummary.withdrawals_unlocked !== "boolean") {
      console.error("Referral summary returned invalid data", referralResult.data);
      throw new Error("referral_summary_invalid");
    }
    state.profile = profileResult.data;
    state.points = Number(wallet ? wallet.available_points : 0);
    state.todayPoints = Number(wallet ? wallet.today_points : 0);
    state.referralSummary = referralSummary;
    state.referralError = "";
    state.checkedInToday = Boolean(checkinResult.data);
    const wheelStatus = Array.isArray(wheelResult.data) ? wheelResult.data[0] : wheelResult.data;
    if (wheelResult.error) {
      state.wheelStatusError = displayError(wheelResult.error, "Could not load spin-wheel status");
    } else if (!wheelStatus || !Number.isInteger(Number(wheelStatus.spins_used))
      || !Number.isInteger(Number(wheelStatus.spins_remaining))
      || Number(wheelStatus.spins_used) < 0 || Number(wheelStatus.spins_used) > 5
      || Number(wheelStatus.spins_remaining) !== 5 - Number(wheelStatus.spins_used)) {
      console.error("Spin-wheel status returned invalid data", wheelResult.data);
      state.wheelStatusError = "Spin count could not be verified. Reload the page and try again.";
    } else {
      state.wheelSpinsUsed = Number(wheelStatus.spins_used);
      state.wheelStatusError = "";
    }
    state.requests = requestsResult.data || [];
    state.ledger = ledgerResult.data || [];

    if (state.isAdmin) {
      const [requests, logs, stats] = await Promise.all([
        client.rpc("admin_list_redemptions"),
        client.from("audit_logs").select("id, action, entity_type, entity_id, created_at").order("created_at", { ascending: false }).limit(60),
        client.rpc("admin_stats")
      ]);
      const adminErrors = [requests.error, logs.error, stats.error].filter(Boolean);
      if (adminErrors.length) throw adminErrors[0];
      state.adminRequests = requests.data || [];
      state.adminLogs = logs.data || [];
      state.adminStats = Array.isArray(stats.data) ? stats.data[0] : stats.data;
    } else {
      state.adminRequests = [];
      state.adminLogs = [];
      state.adminStats = null;
    }
    render();
  }

  async function initialize() {
    const conversion = [10, 20, 50, 100, 200, 500, 1000, 2000];
    $("#conversion-table").innerHTML = conversion.map((points) =>
      `<div class="conversion-item"><strong>${points.toLocaleString()} POINTS</strong><small>${currency(points)}</small></div>`
    ).join("");
    render();
    if (state.passwordRecovery) {
      navigate("profile");
      setAuthMode("update");
      setAuthMessage("Choose a new password for your account.", false);
    }
    if (!hasConfig) {
      setAuthMessage("Supabase URL and public anon key are required before account actions are available.", true);
      return;
    }
    if (!client) {
      setAuthMessage("The Supabase client library did not load. Check the network and reload.", true);
      return;
    }

    client.auth.onAuthStateChange((event) => {
      if (event === "PASSWORD_RECOVERY") {
        state.passwordRecovery = true;
        navigate("profile");
        setAuthMode("update");
        setAuthMessage("Choose a new password for your account.", false);
      }
    });

    const { error: schemaError } = await client.rpc("leaderboard", { p_period: "today" });
    if (schemaError) {
      setAuthMessage(displayError(schemaError, "Supabase database is not ready"), true);
      setConnectionStatus("DATABASE SETUP NEEDED", true);
      return;
    }
    state.backendReady = true;
    render();
    await loadLeaderboard();

    const { data, error } = await client.auth.getSession();
    if (error) {
      setAuthMessage(displayError(error, "Could not restore sign-in"), true);
      setConnectionStatus("CONNECTION ERROR", true);
      return;
    }
    if (state.passwordRecovery && !data.session) {
      state.passwordRecovery = false;
      navigate("profile");
      setAuthMode("reset");
      setAuthMessage("That password reset link is invalid or expired. Request a new one.", true);
      return;
    }
    try {
      await refreshAccount(data.session ? data.session.user : null);
    } catch (refreshError) {
      setAuthMessage(displayError(refreshError, "Could not load secure account data"), true);
      setConnectionStatus("DATABASE SETUP NEEDED", true);
    }

  }

  document.addEventListener("click", (event) => {
    const viewButton = event.target.closest("[data-view]");
    if (viewButton) {
      event.preventDefault();
      navigate(viewButton.dataset.view, viewButton.dataset.target);
      return;
    }

    const action = event.target.closest("[data-action]");
    if (action) {
      navigate("profile");
      setAuthMode(action.dataset.action === "create-account" ? "register" : "login");
      return;
    }

    const authTab = event.target.closest("[data-auth-view]");
    if (authTab) {
      setAuthMode(authTab.dataset.authView);
      return;
    }

    const historyTab = event.target.closest(".history-tab");
    if (historyTab) {
      state.historyFilter = historyTab.dataset.filter;
      $$(".history-tab").forEach((tab) => tab.classList.toggle("active", tab === historyTab));
      renderHistory();
      return;
    }

    const leaderboardTab = event.target.closest(".leaderboard-tab");
    if (leaderboardTab) {
      state.leaderboardPeriod = leaderboardTab.dataset.period;
      loadLeaderboard();
      return;
    }

    const reviewButton = event.target.closest("[data-review-status]");
    if (reviewButton) {
      reviewRedemption(reviewButton.dataset.requestId, reviewButton.dataset.reviewStatus);
      return;
    }
  });

  $("#update-password-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!isBackendReady()) {
      setAuthMessage("Supabase must be configured and the database migration applied before updating your password.", true);
      return;
    }
    const password = $("#new-password").value;
    if (password.length < 10) {
      setAuthMessage("Choose a password with at least 10 characters.", true);
      return;
    }
    try {
      const { data, error } = await client.auth.updateUser({ password });
      if (error) throw error;
      state.passwordRecovery = false;
      try {
        await refreshAccount(data.user);
      } catch (refreshError) {
        displayError(refreshError, "Password updated but account data could not be loaded");
        render();
        toastMessage("Password updated. Your account data could not load; refresh the page to try again.");
        return;
      }
      $("#new-password").value = "";
      render();
      toastMessage("Password updated successfully. You are signed in.");
    } catch (error) {
      setAuthMessage(displayError(error, "Password update failed"), true);
    }
  });

  $("#register-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!isBackendReady()) {
      setAuthMessage("Supabase must be configured and the database migration applied before creating an account.", true);
      return;
    }
    if (state.busy) return;
    const username = $("#register-username").value.trim().toLowerCase();
    const displayName = $("#register-name").value.trim();
    const email = $("#register-email").value.trim();
    const password = $("#register-password").value;
    if (!/^[a-z0-9_]{3,24}$/.test(username)) {
      setAuthMessage("Username must be 3–24 letters, numbers, or underscores.", true);
      return;
    }
    if (displayName.length < 1 || displayName.length > 40 || password.length < 10) {
      setAuthMessage("Enter a name of 1–40 characters and a password of at least 10 characters.", true);
      return;
    }
    state.busy = true;
    try {
      const { data, error } = await client.auth.signUp({
        email,
        password,
        options: { data: { username, display_name: displayName, ...(referralCode ? { referral_code: referralCode } : {}) } }
      });
      if (error) throw error;
      if (data.session) {
        try {
          await refreshAccount(data.session.user);
        } catch (refreshError) {
          displayError(refreshError, "Account created but account data could not be loaded");
          render();
          toastMessage("Account created and signed in, but account data could not load. Refresh the page to try again.");
          return;
        }
        toastMessage("Account created and signed in.");
      } else {
        setAuthMessage("Account created. Try logging in now; follow a confirmation link only if the project asks you to verify your email.", false);
      }
    } catch (error) {
      setAuthMessage(displayError(error, "Account registration failed"), true);
    } finally {
      state.busy = false;
      render();
    }
  });

  $("#login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!isBackendReady()) {
      setAuthMessage("Supabase must be configured and the database migration applied before signing in.", true);
      return;
    }
    if (state.busy) return;
    state.busy = true;
    try {
      const { data, error } = await client.auth.signInWithPassword({
        email: $("#login-email").value.trim(),
        password: $("#login-password").value
      });
      if (error) throw error;
      state.passwordRecovery = false;
      try {
        await refreshAccount(data.user);
      } catch (refreshError) {
        displayError(refreshError, "Sign-in succeeded but account data could not be loaded");
        render();
        toastMessage("Signed in, but your account data could not load. Refresh the page to try again.");
        return;
      }
      toastMessage("Signed in securely.");
    } catch (error) {
      setAuthMessage(displayError(error, "Sign-in failed"), true);
    } finally {
      state.busy = false;
      render();
    }
  });

  $("#reset-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!isBackendReady()) {
      setAuthMessage("Supabase must be configured and the database migration applied before account recovery.", true);
      return;
    }
    if (state.busy) return;
    state.busy = true;
    try {
      const { error } = await client.auth.resetPasswordForEmail($("#reset-email").value.trim(), {
        redirectTo: `${window.location.origin}${window.location.pathname}`
      });
      if (error) throw error;
      setAuthMessage("If that account exists, a recovery email has been sent.", false);
    } catch (error) {
      setAuthMessage(displayError(error, "Password recovery failed"), true);
    } finally {
      state.busy = false;
    }
  });

  $("#logout-button").addEventListener("click", async () => {
    if (!client || state.busy) return;
    state.busy = true;
    render();
    try {
      const { data, error: sessionError } = await client.auth.getSession();
      if (sessionError) throw sessionError;
      if (data.session) {
        const { error } = await client.auth.signOut();
        if (error && error.name !== "AuthSessionMissingError") throw error;
      }
      await refreshAccount(null);
      navigate("home");
      toastMessage(data.session ? "You have been signed out." : "You were already signed out.");
    } catch (error) {
      toastMessage(displayError(error, "Sign-out failed"));
    } finally {
      state.busy = false;
      render();
    }
  });

  $("#checkin-button").addEventListener("click", async () => {
    if (!client || !state.user || state.checkedInToday || state.busy) return;
    state.busy = true;
    render();
    try {
      const { error } = await client.rpc("claim_daily_checkin");
      if (error) throw error;
      await refreshAccount();
      toastMessage("+10 verified points credited to your wallet.");
    } catch (error) {
      toastMessage(displayError(error, "Daily check-in failed"));
    } finally {
      state.busy = false;
      render();
    }
  });

  $("#spin-button").addEventListener("click", async () => {
    if (!client || !state.user || state.wheelStatusError || state.wheelSpinsUsed >= 5 || state.busy) return;
    state.busy = true;
    state.spinning = true;
    state.wheelPrize = null;
    render();
    try {
      const { data, error } = await client.rpc("spin_wheel");
      if (error) throw error;
      const spin = Array.isArray(data) ? data[0] : data;
      const prizePoints = Number(spin && spin.prize_points);
      const spinsUsed = Number(spin && spin.spins_used);
      const spinsRemaining = Number(spin && spin.spins_remaining);
      if (![20, 50, 1000].includes(prizePoints) || !Number.isInteger(spinsUsed)
        || spinsUsed < 1 || spinsUsed > 5 || spinsRemaining !== 5 - spinsUsed) {
        throw new Error("spin_result_invalid");
      }

      state.wheelSpinsUsed = spinsUsed;
      state.wheelPrize = prizePoints;
      state.wheelStatusError = "";
      await animateWheel(prizePoints);
      render();
      try {
        await refreshAccount();
      } catch (refreshError) {
        displayError(refreshError, "Wheel prize credited but wallet refresh failed");
        toastMessage(`You won ${prizePoints.toLocaleString()} points. Reload to refresh your wallet.`);
        return;
      }
      toastMessage(`You won ${prizePoints.toLocaleString()} points!`);
    } catch (error) {
      toastMessage(displayError(error, "Spin-wheel request failed"));
      if (String(error && error.message ? error.message : error).includes("daily_spin_limit_reached")) {
        refreshWheelStatus();
      }
    } finally {
      state.busy = false;
      state.spinning = false;
      render();
    }
  });

  $("#redemption-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!client || !state.user || state.points < 100 || state.busy) return;
    const paymentMethod = $("#payment-method").value;
    state.busy = true;
    render();
    try {
      const { error } = await client.rpc("submit_redemption", {
        p_payment_method: paymentMethod,
        p_payment_number: $("#payment-number").value.trim()
      });
      if (error) throw error;
      $("#payment-number").value = "";
      await refreshAccount();
      toastMessage(`${paymentMethodLabel(paymentMethod)} request submitted as Pending for admin review.`);
    } catch (error) {
      toastMessage(displayError(error, "Redemption submission failed"));
    } finally {
      state.busy = false;
      render();
    }
  });

  async function reviewRedemption(requestId, status) {
    if (!client || !state.isAdmin || !["accepted", "declined"].includes(status)) return;
    try {
      const { error } = await client.rpc("admin_review_redemption", {
        p_request_id: requestId,
        p_status: status
      });
      if (error) throw error;
      await refreshAccount();
      toastMessage(status === "accepted" ? "Request approved. Send the selected GCash or PayMaya transfer manually before marking it Paid." : "Request declined; the points are available again.");
    } catch (error) {
      toastMessage(displayError(error, "Redemption review failed"));
    }
  }

  $("#admin-redemptions").addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-record-payment]");
    if (!form || !state.isAdmin || !client) return;
    event.preventDefault();
    const confirmed = form.querySelector('[name="confirmed"]');
    if (!confirmed.checked) return;
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const { error } = await client.rpc("admin_record_manual_payment", {
        p_request_id: form.dataset.requestId,
        p_reference: form.elements.reference.value.trim()
      });
      if (error) throw error;
      await refreshAccount();
      toastMessage("Manual transfer recorded as Paid.");
    } catch (error) {
      toastMessage(displayError(error, "Could not record manual payment"));
      button.disabled = false;
    }
  });

  $("#profile-edit-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!client || !state.user) return;
    const displayName = $("#display-name").value.trim();
    if (displayName.length < 1 || displayName.length > 40) {
      setAuthMessage("Display name must be 1–40 characters.", true);
      return;
    }
    const { error } = await client.from("profiles").update({ display_name: displayName }).eq("id", state.user.id);
    if (error) {
      setAuthMessage(displayError(error, "Profile update failed"), true);
      return;
    }
    await refreshAccount();
    state.editProfileOpen = false;
    $("#profile-edit-card").hidden = true;
    toastMessage("Profile updated.");
  });

  $("#edit-profile").addEventListener("click", () => {
    state.editProfileOpen = !state.editProfileOpen;
    $("#profile-edit-card").hidden = !state.editProfileOpen;
    $("#display-name").value = state.profile ? state.profile.display_name : "";
  });

  $(".notification-button").addEventListener("click", async () => {
    state.notificationsOpen = !state.notificationsOpen;
    renderNotifications();
    if (!state.notificationsOpen || !state.user || !isBackendReady()) return;
    try {
      await refreshAccount();
    } catch (error) {
      toastMessage(displayError(error, "Could not refresh notifications"));
    }
  });
  $("#notification-close").addEventListener("click", () => {
    state.notificationsOpen = false;
    renderNotifications();
    $(".notification-button").focus();
  });
  document.addEventListener("click", (event) => {
    if (!state.notificationsOpen || event.target.closest(".notification-panel, .notification-button")) return;
    state.notificationsOpen = false;
    renderNotifications();
  });
  $("#leaderboard-retry").addEventListener("click", loadLeaderboard);

  async function copyReferralLink() {
    const referralLink = $("#referral-link");
    const feedback = $("#copy-feedback");
    if (!state.user || !referralLink.href) {
      feedback.textContent = "Sign in to copy your personal invite link.";
      return false;
    }
    if (!navigator.clipboard || typeof navigator.clipboard.writeText !== "function") {
      feedback.textContent = "Copy is unavailable here. Select and copy the invite link above.";
      return false;
    }
    try {
      await navigator.clipboard.writeText(referralLink.href);
      feedback.textContent = "Invite link copied.";
      return true;
    } catch (error) {
      console.error("Could not copy referral link", error);
      feedback.textContent = "Copy failed. Select and copy the invite link above.";
      return false;
    }
  }

  $("#copy-referral").addEventListener("click", copyReferralLink);

  $("#share-referral").addEventListener("click", async () => {
    const referralLink = $("#referral-link");
    const feedback = $("#copy-feedback");
    if (!state.user || !referralLink.href) {
      feedback.textContent = "Sign in to share your personal invite link.";
      return;
    }
    if (typeof navigator.share !== "function") {
      await copyReferralLink();
      return;
    }
    try {
      await navigator.share({
        title: "Join me on BitPay",
        text: "Come here, collect points, and earn money. Paldo!",
        url: referralLink.href
      });
      feedback.textContent = "Invite shared.";
    } catch (error) {
      if (error && error.name === "AbortError") {
        feedback.textContent = "Sharing cancelled.";
        return;
      }
      console.error("Could not share referral link", error);
      feedback.textContent = "Sharing failed. Copy the invite link instead.";
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && state.notificationsOpen) {
      state.notificationsOpen = false;
      renderNotifications();
      $(".notification-button").focus();
      return;
    }
    const currentTab = event.target.closest(".leaderboard-tab");
    if (!currentTab || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
    const tabs = $$(".leaderboard-tab");
    const index = tabs.indexOf(currentTab);
    const offset = event.key === "ArrowRight" ? 1 : -1;
    const next = tabs[(index + offset + tabs.length) % tabs.length];
    event.preventDefault();
    next.focus();
    next.click();
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && $("#view-earn").classList.contains("active")) {
      loadLeaderboard();
      refreshWheelStatus();
    }
  });
  window.setInterval(() => {
    if (client && document.visibilityState === "visible" && $("#view-earn").classList.contains("active")) {
      loadLeaderboard();
      refreshWheelStatus();
    }
  }, 60000);

  initialize();
})();
