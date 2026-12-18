import { useState } from "react";
import { supabase, SUPABASE_CONFIGURED } from "../supabaseClient";
import { roleLabel } from "../lib/roles";
import NavIcon from "./NavIcons";

// Customer Master is a group (Total Labs + Add New Lab), matching the prototype's expandable nav — everything else is a
// flat item. Adoption keeps everything of its own (analytics, CSM performance, module-wise, the template) as tabs inside.
const LIVE_NAV = [
  { key: "dashboard", icon: "dashboard", color: "primary", label: "Dashboard" },
  { key: "portfolio", icon: "portfolio", color: "purple", label: "My Portfolio" },
  {
    key: "customer-master", icon: "customers", color: "teal", label: "Customer Master",
    children: [
      { key: "list", label: "Total Labs" },
      { key: "__add-lab", label: "+ Add New Lab" },
    ],
  },
  { key: "collections", icon: "collections", color: "warning", label: "Collections" },
  { key: "expansion", icon: "expansion", color: "success", label: "Expansion" },
  { key: "tasks", icon: "tasks", color: "purple", label: "Tasks" },
  { key: "visits", icon: "visits", color: "pink", label: "Visits & Meetings" },
  { key: "checkins", icon: "checkins", color: "teal", label: "Check-ins" },
  // One item (decision Nov 27 2026): the inboxes (Check-ins & Visits, Adoption, Expansion, Account, Approvals) are tabs on the page.
  { key: "inbox", icon: "inbox", color: "sky", label: "Inbox", alsoActive: ["inbox-adoption", "inbox-expansion", "inbox-account", "inbox-approvals"] },
  { key: "adoption", icon: "adoption", color: "sky", label: "Adoption", alsoActive: ["adoption-template"] },
  { key: "kpi", icon: "kpi", color: "red", label: "KPI Management" },
  { key: "reports", icon: "reports", color: "success", label: "Financial Reports" },
  { key: "feedback", icon: "feedback", color: "purple", label: "Feedback & NPS" },
  { key: "resources", icon: "resources", color: "primary", label: "Resources" },
  // Support & Tickets lives in a separate tool (Flow, CrelioHealth's CS ↔ Product escalation tracker) — this item
  // opens it in a new tab rather than a screen inside the console.
  { key: "__support", icon: "support", color: "orange", label: "Support & Tickets", href: "https://creliohealthflow.vercel.app/" },
];
// "Manage Users" (the old "CSM Setup") moved to the top bar, matching the reference
// tool — it's Admin/Lead-only, not a regular nav item everyone sees in the sidebar.

function readCollapsed() {
  try { return localStorage.getItem("csm_sidebar_collapsed") === "1"; } catch { return false; }
}
function writeCollapsed(v) {
  try { localStorage.setItem("csm_sidebar_collapsed", v ? "1" : "0"); } catch { /* ignore */ }
}

export default function Sidebar({ view, setView, viewer, setCurrentCSM, onOpenAddDrawer, newTaskCount = 0, inboxCounts = {} }) {
  const { csmDirectory, currentCSM, myName, isAdmin } = viewer;
  const initials = (name) => (name || "").split(" ").slice(0, 2).map((w) => w[0]).join("").toUpperCase();
  const role = currentCSM ? roleLabel(csmDirectory.find((c) => c.name === currentCSM)?.role) : "";
  // Admin (myName's own real role, not currentCSM's — currentCSM may be swapped away from
  // it below) gets the same "viewing as" switcher demo mode always had, so one person can
  // test the CSM Lead view and the plain-CSM view without needing separate logins.
  const isAdminPreviewing = SUPABASE_CONFIGURED && isAdmin;

  const [collapsed, setCollapsed] = useState(readCollapsed);
  function toggleCollapsed() {
    setCollapsed((c) => { writeCollapsed(!c); return !c; });
  }

  const [expanded, setExpanded] = useState(() => {
    const init = {};
    LIVE_NAV.forEach((i) => { if (i.children && i.children.some((c) => c.key === view)) init[i.key] = true; });
    return init;
  });

  function handleClick(item) {
    if (item.children) {
      if (collapsed) { setView(item.children[0].key); return; } // no room to show a submenu while collapsed — go straight to its main screen
      setExpanded((e) => ({ ...e, [item.key]: !e[item.key] }));
      return;
    }
    setView(item.key);
  }
  function handleChildClick(child) {
    if (child.key === "__add-lab") { onOpenAddDrawer?.(); return; }
    setView(child.key);
  }

  return (
    <div className={`sidebar${collapsed ? " collapsed" : ""}`}>
      <div className="brand">
        <div className="brand-id">
          <img className="mark" src="/brand/crelio-mark.png" alt="CrelioHealth" />
          <div>
            <div className="name">CrelioHealth</div>
            <div className="sub">CSM 360</div>
          </div>
        </div>
        <button
          type="button"
          className="sidebar-collapse-btn"
          onClick={toggleCollapsed}
          title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        >
          {collapsed ? "›" : "‹"}
        </button>
      </div>
      <div className="nav">
        {LIVE_NAV.filter((item) => !item.leadOnly || viewer.isHead).map((item) => item.href ? (
          <a
            key={item.key}
            className="nav-item"
            href={item.href}
            target="_blank"
            rel="noopener noreferrer"
            title={collapsed ? `${item.label} (opens Flow in a new tab)` : "Opens Flow in a new tab"}
            style={{ textDecoration: "none" }}
          >
            <NavIcon name={item.icon} color={item.color} />
            <span className="lbl">{item.label}</span>
            {!collapsed && <span className="nav-caret" aria-hidden="true">↗</span>}
          </a>
        ) : (
          <div key={item.key}>
            <div
              className={`nav-item${(view === item.key || item.alsoActive?.includes(view) || (item.children && item.children.some((c) => c.key === view))) ? " active" : ""}`}
              onClick={() => handleClick(item)}
              title={collapsed ? item.label : undefined}
            >
              <NavIcon name={item.icon} color={item.color} />
              <span className="lbl">{item.label}</span>
              {item.key === "tasks" && newTaskCount > 0 && (
                <span className="nav-count" title={`${newTaskCount} new task${newTaskCount === 1 ? "" : "s"} since you last opened Tasks`}>{newTaskCount > 99 ? "99+" : newTaskCount}</span>
              )}
              {item.key === "inbox" && inboxCounts.total > 0 && (
                <span className="nav-count" title={`${inboxCounts.total} unread across the inboxes`}>{inboxCounts.total > 99 ? "99+" : inboxCounts.total}</span>
              )}
              {item.children && <span className="nav-caret">{expanded[item.key] ? "▾" : "▸"}</span>}
            </div>
            {item.children && expanded[item.key] && !collapsed && (
              <div className="nav-sub">
                {item.children.map((c) => (
                  <div key={c.key} className={`nav-item${view === c.key ? " active" : ""}`} onClick={() => handleChildClick(c)}>
                    <span className="lbl">{c.label}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="sidebar-foot">
        <div className="avatar">{initials(currentCSM)}</div>
        <div className="who">
          {!SUPABASE_CONFIGURED || isAdminPreviewing ? (
            <>
              <select
                className="csm-switcher"
                value={currentCSM}
                onChange={(e) => setCurrentCSM(e.target.value)}
                title={SUPABASE_CONFIGURED ? "Admin — previewing as" : "Demo mode — viewing as"}
              >
                {/* Real mode: only offer to preview as someone who actually has a real login
                    linked (profiles.linked — see lib/profiles.js) — previewing as a roster
                    entry nobody's ever signed into yet isn't a real preview. Always keep your
                    own name in the list even before that's true for you. Demo mode has no such
                    concept (nothing there is a real login), so it keeps listing everyone. */}
                {(SUPABASE_CONFIGURED ? csmDirectory.filter((c) => c.linked || c.name === myName) : csmDirectory).map((c) => (
                  <option key={c.name} value={c.name}>{c.name}</option>
                ))}
              </select>
              <span>{role}{SUPABASE_CONFIGURED ? (currentCSM !== myName ? " (previewing)" : " · you") : " (demo)"}</span>
            </>
          ) : (
            <>
              <span className="who-name" title={currentCSM}>{currentCSM}</span>
              <span>{role}</span>
            </>
          )}
        </div>
        <span
          onClick={() => supabase && supabase.auth.signOut().then(() => location.reload())}
          title="Sign out"
          style={{ cursor: "pointer", color: "var(--text-faint)", fontSize: 11, textDecoration: "underline", flex: "none" }}
        >
          Sign out
        </span>
      </div>
    </div>
  );
}
