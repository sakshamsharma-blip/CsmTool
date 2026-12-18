import { useMemo } from "react";
import { useScopedCsm } from "../lib/useScopedCsm";
import { filterLabsByLabType } from "../lib/labs";
import ScopeToggle from "../components/ScopeToggle";
import InboxTabs from "../components/InboxTabs";
import ApprovalsPanel from "../components/ApprovalsPanel";

// Inbox → Approvals (decision Dec 17 2026, #/inbox-approvals): its own tab next to the four inboxes. Every churn, contraction
// and transfer request waiting for a CSM Lead, each with its full details, Approve / Reject, and Approve all
// (components/ApprovalsPanel.jsx). The tab count is what's waiting (a Lead only; `useInboxUnread`).
export default function ApprovalsView({ labs: allLabs, viewer, idByName, onOpenLab, onPatchLab, showToast, counts, onNavigate }) {
  const { isHead, scope, setScope, csmFilter, setCsmFilter, teamNames, scopeCsm, labType, setLabType } = useScopedCsm(viewer, "inbox-approvals");
  const labIds = useMemo(() => new Set(filterLabsByLabType(allLabs, labType).filter((l) => !scopeCsm || l.csm === scopeCsm).map((l) => l.id)), [allLabs, labType, scopeCsm]);
  return (
    <div>
      <h1 className="page-title">Inbox</h1>
      <p className="page-sub">{isHead ? "Churn, contraction and transfer requests from CSMs that need a CSM Lead's approval." : "Your churn, contraction and transfer requests waiting for a CSM Lead."} Nothing counts in the Churn Report until it's approved.</p>
      <InboxTabs view="inbox-approvals" counts={counts} onNavigate={onNavigate} />
      <ScopeToggle isHead={isHead} scope={scope} setScope={setScope} csmFilter={csmFilter} setCsmFilter={setCsmFilter} csmNames={teamNames} labType={labType} setLabType={setLabType} />
      <ApprovalsPanel allLabs={allLabs} labIds={labIds} viewer={viewer} idByName={idByName} onOpenLab={onOpenLab} onPatchLab={onPatchLab} showToast={showToast} />
    </div>
  );
}
