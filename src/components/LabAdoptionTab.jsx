import { useEffect, useMemo, useState } from "react";
import { useSessionState } from "../lib/useSessionState";
import { SUPABASE_CONFIGURED } from "../supabaseClient";
import { fmtMoney, nativeCurrency } from "../lib/format";
import {
  STATUS_ORDER, STATUS_ACTIVE, fetchLabAdoption, computeLabScores, fetchParamChanges, setParamInPlan, setParamStatus, statusOptions,
} from "../lib/adoption";
import { fetchLabPitchStatus, applyPitchStageChange, pitchOptionsFor, PITCH_STATUSES } from "../lib/pitch";
import { fetchAllCollectionsItems, convertItemToChargeable } from "../lib/collections";
import { fetchLabPurchases, mergeCharges, addPurchaseCharges, fetchActivePurchase } from "../lib/purchases";
import Modal from "./Modal";
import InfoTip from "./InfoTip";
import PitchStageModal from "./PitchStageModal";
import TaskDueField from "./TaskDueField";
import ModuleResources from "./ModuleResources";
import AdoptionPies from "./AdoptionPies";
import PipelineScores from "./PipelineScores";
import { fetchModuleResources } from "../lib/moduleResources";
import { HINTS } from "../lib/hints";
import ClearFilters from "./ClearFilters";

// Apply to child labs, Not-in-plan stages: the open ladder (a child further along is left alone) and the closed stages
// (never overwritten from the parent).
const PITCH_RANK = { "To-Do": 0, Pitching: 1, Trial: 2 };
const PITCH_CLOSED = ["Not Required", "Not Applicable", "Lost in Expansion", "Lost after Purchase"];

const field = { width: "100%", border: "1px solid var(--border)", borderRadius: 7, padding: "8px 10px", fontSize: 13, fontFamily: "inherit" };
const pct = (v) => (v == null ? "—" : `${Math.round(v)}%`);
const barColor = (v) => (v == null ? "var(--surface-3)" : v >= 85 ? "var(--ok)" : v >= 70 ? "var(--accent)" : v >= 30 ? "var(--warn)" : "var(--bad)");

// A lab's Adoption tab (adoption model v2 — see lib/adoption.js). Every module and parameter of the template is
// listed in the template's order. Per parameter the CSM sets In plan / Not in plan; In-plan (and purchased)
// parameters move through the In-plan statuses, Not-in-plan ones through the Expansion stages until purchased.
// EVERY change asks for a comment and saves immediately; the newest comment shows under the parameter and
// clicking the parameter name opens its full audit trail.
export default function LabAdoptionTab({ lab, modules, plans, idByName, currentCSM, myProfileId, isHead, showToast, onPatchLab, onChanged, childLabs = [] }) {
  const plan = plans.find((p) => p.id === lab.plan) || plans[0];
  const csmId = idByName?.[currentCSM] || idByName?.[lab.csm];
  const nameById = useMemo(() => Object.fromEntries(Object.entries(idByName || {}).map(([n, id]) => [id, n])), [idByName]);

  const [adoption, setAdoption] = useState(SUPABASE_CONFIGURED ? null : { paramState: {} });
  const [pitch, setPitch] = useState({});
  const [changes, setChanges] = useState([]);
  const [collItems, setCollItems] = useState([]);
  const [resources, setResources] = useState([]); // shared docs / training links per module
  const [loading, setLoading] = useState(SUPABASE_CONFIGURED);
  const [error, setError] = useState(null);
  const [openModules, setOpenModules] = useState({});
  // Stage filter: "" = everything, otherwise "plan:<status>" (In-plan / purchased track) or "exp:<stage>".
  const [stageFilter, setStageFilter] = useSessionState("labAdoption.stageFilter", "");

  const [pendingComment, setPendingComment] = useState(null); // { title, change, apply(comment) }
  const [pendingPitch, setPendingPitch] = useState(null);     // { target, from, to }
  const [trailFor, setTrailFor] = useState(null);             // resolved param whose audit trail is open
  const [chargeItem, setChargeItem] = useState(null);         // trial purchase (or older Collections entry) getting charges

  // What each purchased feature costs: its purchase record (Expansion tab), or — for features bought before purchases
  // got their own record — the old Collections entry.
  async function loadCharges() {
    const [purchases, legacy] = await Promise.all([
      fetchLabPurchases(lab.id).catch(() => []), // table may not exist before migration 0042
      fetchAllCollectionsItems().then((all) => all.filter((i) => i.labId === lab.id)),
    ]);
    return mergeCharges(purchases, legacy);
  }

  async function reload(alsoCollections = false) {
    const [a, p, ch, items] = await Promise.all([
      fetchLabAdoption(lab.id),
      fetchLabPitchStatus(lab.id),
      fetchParamChanges(lab.id).catch(() => []), // audit-trail table may not exist before migration 0034
      alsoCollections || !collItems.length ? loadCharges() : Promise.resolve(collItems),
    ]);
    setAdoption(a); setPitch(p); setChanges(ch); setCollItems(items);
  }
  // The parent renders this with key={lab.id}, so a different lab always starts from a fresh component.
  useEffect(() => {
    if (!SUPABASE_CONFIGURED) return;
    let cancelled = false;
    Promise.all([
      fetchLabAdoption(lab.id),
      fetchLabPitchStatus(lab.id),
      fetchParamChanges(lab.id).catch(() => []),
      loadCharges(),
      fetchModuleResources().catch(() => []), // table may not exist before migration 0036
    ])
      .then(([a, p, ch, items, res]) => { if (!cancelled) { setAdoption(a); setPitch(p); setChanges(ch); setCollItems(items); setResources(res); } })
      .catch((err) => { if (!cancelled) setError(err.message || "Failed to load adoption data."); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lab.id]);

  const scores = useMemo(() => computeLabScores(modules, plan, adoption, pitch), [modules, plan, adoption, pitch]);

  if (loading) return <div style={{ padding: 30, textAlign: "center", color: "var(--text-faint)" }}>Loading adoption data…</div>;
  if (error) return <div className="error-banner">Couldn't load adoption data — {error}</div>;

  const latestByParam = {};
  changes.forEach((c) => { const k = `${c.moduleKey}|${c.paramName}`; if (!latestByParam[k]) latestByParam[k] = c; });
  const charge = (moduleKey, paramName) => collItems.find((i) => i.moduleKey === moduleKey && i.paramName === paramName) || null;

  const all = scores.moduleResults.flatMap((m) => m.params);
  const onPlanTrack = (r) => (r.inPlan || r.purchased) && !r.lost;
  const matchesStage = (r) => {
    if (!stageFilter) return true;
    const [track, value] = [stageFilter.slice(0, stageFilter.indexOf(":")), stageFilter.slice(stageFilter.indexOf(":") + 1)];
    return track === "plan" ? onPlanTrack(r) && r.status === value : !onPlanTrack(r) && !r.inPlan && r.pitch === value;
  };

  async function afterChange(message, alsoCollections) {
    await reload(alsoCollections);
    onChanged?.();
    if (message) showToast(message);
  }

  // ---- the three kinds of change ----
  function askInPlan(r, inPlan) {
    if (r.inPlan === inPlan) return;
    setPendingComment({
      title: `${r.def.name}: ${inPlan ? "Not in plan → In plan" : "In plan → Not in plan"}`,
      hint: inPlan ? "It becomes part of this lab's plan (Adoption) and is tracked by rollout status." : "It becomes an add-on (Expansion) that can be pitched and purchased.",
      childCount: childLabs.length,
      childNote: `the same switch and comment on each child lab. Children already ${inPlan ? "In plan" : "Not in plan"}, or where it was purchased or lost, are skipped; only this lab gets a task.`,
      apply: async (comment, _due, toChildren) => {
        await setParamInPlan(lab.id, r, inPlan, comment, csmId);
        const done = `${r.def.name} is now ${inPlan ? "In plan" : "Not in plan"}`;
        if (!toChildren || !childLabs.length) { await afterChange(`${done}.`); return; }
        const res = await forEachChild(r, async (child, cr) => {
          if (cr.inPlan === inPlan) return `already ${inPlan ? "In plan" : "Not in plan"}`;
          if (cr.purchased || cr.lost) return cr.lost ? "lost" : "purchased";
          await setParamInPlan(child.id, cr, inPlan, comment, csmId, { noNewTask: true });
          return null;
        });
        await afterChange(childSummary(done, res));
      },
    });
  }
  // Runs `step(child, childParam)` for every child lab with that child's own resolved parameter. `step` returns null when it
  // applied the change, or the reason it skipped the child. Errors skip that child and carry on.
  async function forEachChild(r, step) {
    const applied = [], skipped = [];
    for (const child of childLabs) {
      try {
        const [a, p] = await Promise.all([fetchLabAdoption(child.id), fetchLabPitchStatus(child.id)]);
        const childPlan = plans.find((x) => x.id === child.plan) || plans[0];
        const cr = computeLabScores(modules, childPlan, a, p).moduleResults.flatMap((m) => m.params).find((x) => x.key === r.key);
        const why = cr ? await step(child, cr) : "not in its template";
        if (why) skipped.push({ lab: child, why }); else applied.push(child);
      } catch (err) {
        skipped.push({ lab: child, why: err.message || "couldn't save" });
      }
    }
    return { applied, skipped };
  }
  const childSummary = (done, res) => {
    const skipped = res.skipped.length ? ` Skipped ${res.skipped.length}: ${res.skipped.map((x) => `${x.lab.name} (${x.why})`).join(", ")}.` : "";
    return `${done} — also on ${res.applied.length} of ${childLabs.length} child lab${childLabs.length === 1 ? "" : "s"}.${skipped}`;
  };
  function askStatus(r, status) {
    if (r.status === status) return;
    setPendingComment({
      title: `${r.def.name}: ${r.status} → ${status}`,
      label: status === "Adopted" ? "Adoption note — how it's being used" : undefined,
      askDue: STATUS_ACTIVE.includes(status),
      childCount: childLabs.length,
      apply: async (comment, due, toChildren) => {
        await setParamStatus(lab.id, r, status, comment, csmId, { canStepBack: isHead, due });
        if (!toChildren || !childLabs.length) { await afterChange(`${r.def.name}: ${status}.`); return; }
        const res = await applyStatusToChildren(r, status, comment);
        const skipped = res.skipped.length ? ` Skipped ${res.skipped.length}: ${res.skipped.map((x) => `${x.lab.name} (${x.why})`).join(", ")}.` : "";
        await afterChange(`${r.def.name}: ${status} — also set on ${res.applied.length} of ${childLabs.length} child lab${childLabs.length === 1 ? "" : "s"}.${skipped}`);
      },
    });
  }
  // "Apply to child labs" (decision Dec 28 2026): the same stage and comment on every child lab, each with its own history and
  // Lab History entry. A child is skipped when the item is Not in plan there (or lost), it's already at that stage, or it's
  // further ahead (the stage only moves forward — never stepped back from here). Children get no new item task: only the
  // parent has one; a task a child already has is updated or closed as usual.
  async function applyStatusToChildren(r, status, comment) {
    const applied = [], skipped = [];
    for (const child of childLabs) {
      try {
        const [a, p] = await Promise.all([fetchLabAdoption(child.id), fetchLabPitchStatus(child.id)]);
        const childPlan = plans.find((x) => x.id === child.plan) || plans[0];
        const cr = computeLabScores(modules, childPlan, a, p).moduleResults.flatMap((m) => m.params).find((x) => x.key === r.key);
        if (!cr || !((cr.inPlan || cr.purchased) && !cr.lost)) { skipped.push({ lab: child, why: "Not in plan" }); continue; }
        if (cr.status === status) { skipped.push({ lab: child, why: "already there" }); continue; }
        const opt = statusOptions(cr, { canStepBack: false }).find((o) => o.value === status);
        if (!opt || opt.disabled) { skipped.push({ lab: child, why: `already at ${cr.status}` }); continue; }
        await setParamStatus(child.id, cr, status, comment, csmId, { canStepBack: false, noNewTask: true });
        applied.push(child);
      } catch (err) {
        skipped.push({ lab: child, why: err.message || "couldn't save" });
      }
    }
    return { applied, skipped };
  }
  function askPitch(r, to, mod) {
    if (r.pitch === to) return;
    setPendingPitch({
      target: { labId: lab.id, moduleKey: mod.key, paramName: r.def.name, level: "param", label: r.def.name, existingParamState: r.state, region: lab.region },
      from: r.pitch, to, r,
    });
  }
  async function confirmPitch({ comment, amount, isTrial, due, reason, toChildren }) {
    const { target, from, to, r } = pendingPitch;
    try {
      const res = await applyPitchStageChange(target, { from, to, comment, amount, isTrial, csmId, due, reason, isLead: isHead });
      if (res.newMrr != null) onPatchLab?.(lab.id, { mrr: res.newMrr });
      setPendingPitch(null);
      let message = res.message;
      if (toChildren && childLabs.length) {
        const kids = await forEachChild(r, (child, cr) => pitchToChild(child, cr, target, to, { comment, reason }));
        message = childSummary(res.message.replace(/\.$/, ""), kids);
      }
      await afterChange(message, to === "Purchased" || to === "Lost after Purchase");
    } catch (err) { showToast(`⚠ ${err.message}`); }
  }
  // Apply to child labs for a Not-in-plan stage (decision Dec 28 2026). Only children where it's Not in plan too. A stage
  // already reached, a closed stage (Lost / Not Required / Not Applicable) or a purchase is never overwritten — except
  // Lost after Purchase, which goes only to children where it was purchased. Purchased gives the child no charge and Lost
  // after Purchase no Contraction (both stay on the parent); a child with its own priced charge is skipped for Lost after
  // Purchase so its loss isn't missed — mark it on that lab.
  async function pitchToChild(child, cr, target, to, { comment, reason }) {
    if (cr.inPlan) return "In plan there";
    if (cr.pitch === to) return "already there";
    if (to === "Lost after Purchase") {
      if (!cr.purchased || cr.lost) return cr.lost ? "already lost" : "not purchased";
      const own = await fetchActivePurchase(child.id, target.moduleKey, target.paramName);
      if (own && !own.isTrial && own.monthlyCharge > 0) return "has its own charge — mark it on that lab";
    } else {
      if (cr.purchased || cr.lost) return cr.lost ? "lost" : "already purchased";
      if (PITCH_CLOSED.includes(cr.pitch)) return `at ${cr.pitch}`;
      if (PITCH_RANK[to] != null && PITCH_RANK[cr.pitch] > PITCH_RANK[to]) return `already at ${cr.pitch}`;
    }
    await applyPitchStageChange({ ...target, labId: child.id, existingParamState: cr.state, region: child.region },
      { from: cr.pitch, to, comment, amount: 0, isTrial: false, csmId, reason, isLead: isHead, fromParent: lab.name });
    return null;
  }

  return (
    <div>
      <div className="adopt-score-head">
        <span>
          Overall <b>{Math.round(scores.overallPct)}%</b> · Adoption pipeline <b>{scores.adoptionPct == null ? "—" : `${Math.round(scores.adoptionPct)}%`}</b>
          {" "}· Expansion pipeline <b>{scores.expansionPct == null ? "—" : `${Math.round(scores.expansionPct)}%`}</b> · Mandatory <b>{Math.round(scores.mandatoryPct)}%</b>
        </span>
        <InfoTip>Two pipelines, each out of 100. Adoption pipeline (In plan, plus purchased add-ons): To-Do 0, In Discussion / Demo 10, Trial 15, Onboarding / Setup 35, Live 1 50, Live 2 60, Live 3 70, Live 4 80, Adopted 100, Did Not Meet Requirements 0. Expansion pipeline (Not in plan): To-Do 0, Pitching 10, Trial 15, Purchased 100, Lost 0 — a purchased add-on then also joins the Adoption pipeline at Onboarding / Setup (35). Not Required and Not Applicable are left out. Overall = the average of the two pipelines. Modules average their parameters (by weight); the lab averages its modules (by weight). The In-plan list only moves forward (skipping steps is fine); only a CSM Lead or Admin can move an item back.</InfoTip>
      </div>
      <AdoptionPies scores={scores} />

      <div className="adopt-note" style={{ margin: "0 0 12px" }}>
        {lab.name} is on <b>{plan?.name || "—"}</b>. Every template parameter is listed; mark each <b>In plan</b> or <b>Not in plan</b>.
        Every change asks for a comment and saves straight away. Click a parameter's name to see its history.
      </div>

      <div className="filters" style={{ marginBottom: 12 }}>
        <select value={stageFilter} onChange={(e) => setStageFilter(e.target.value)} aria-label="Filter by stage">
          <option value="">All stages</option>
          <optgroup label="In plan / purchased">
            {STATUS_ORDER.map((st) => <option key={st} value={`plan:${st}`}>{st}</option>)}
          </optgroup>
          <optgroup label="Not in plan">
            {PITCH_STATUSES.filter((st) => st !== "Purchased").map((st) => <option key={st} value={`exp:${st}`}>{st}</option>)}
          </optgroup>
        </select>
        <ClearFilters active={!!(stageFilter)} onClear={() => setStageFilter("")} />
        {stageFilter && <span style={{ fontSize: 12, color: "var(--text-dim)" }}>{all.filter(matchesStage).length} parameter(s)</span>}
      </div>

      {scores.moduleResults.map(({ mod, params: allParams, overallPct, adoptionPct, expansionPct }) => {
        const params = allParams.filter(matchesStage);
        if (stageFilter && !params.length) return null;
        const isOpen = !!openModules[mod.key] || !!stageFilter;
        const inPlanCount = params.filter((r) => r.inPlan).length;
        return (
          <div key={mod.key} className="module-row">
            <div className="module-head" onClick={() => setOpenModules((o) => ({ ...o, [mod.key]: !o[mod.key] }))}>
              <span className="mtoggle">{isOpen ? "▾" : "▸"}</span>
              <span>{mod.icon}</span>
              <span className="mname">{mod.name}{mod.description ? <InfoTip pre label={`About ${mod.name}`}>{mod.description}</InfoTip> : null}</span>
              <span className="mtag">{stageFilter ? `${params.length} match` : `${inPlanCount}/${params.length} in plan`}</span>
              {resources.some((r) => r.moduleKey === mod.key) && <span className="mres-badge" title="Docs & training videos">📚 {resources.filter((r) => r.moduleKey === mod.key).length}</span>}
              <div className="bar-track"><div className="bar-fill" style={{ width: `${overallPct || 0}%`, background: barColor(overallPct) }}></div></div>
              <span className="mpct" title="Overall (average of the two pipelines)">{pct(overallPct)}</span>
              <PipelineScores adoption={adoptionPct} expansion={expansionPct} />
            </div>
            <div className={`module-body${isOpen ? " open" : ""}`}>
              {SUPABASE_CONFIGURED && (
                <div style={{ padding: "0 14px" }}>
                  <ModuleResources moduleKey={mod.key} moduleName={mod.name} resources={resources} myProfileId={myProfileId} isHead={isHead}
                    showToast={showToast} onChanged={async () => setResources(await fetchModuleResources())} />
                </div>
              )}
              {params.map((r) => {
                const latest = latestByParam[r.key];
                // A feature lost after purchase is over: no rollout to track and nothing to charge for.
                const lost = r.lost;
                const c = r.purchased && !lost ? charge(mod.key, r.def.name) : null;
                return (
                  <div key={r.key} className="param-block">
                    <div className="param-row">
                      <span className={`param-type ${r.def.type}`}>{r.def.type === "M" ? "Mandatory" : "Optional"}</span>
                      <span className="pname">
                        <span className="param-link" title="Show this parameter's history" onClick={() => setTrailFor(r)}>{r.def.name}</span>
                        {r.def.description ? <InfoTip pre label={`About ${r.def.name}`}>{r.def.description}</InfoTip> : null}
                      </span>
                      <span className="param-weight">{r.def.weight}%</span>
                      <span className="plan-toggle" role="group" aria-label="In plan or not">
                        <button type="button" className={r.inPlan ? "active" : ""} onClick={() => askInPlan(r, true)}>In plan</button>
                        <button type="button" className={!r.inPlan ? "active exp" : ""} onClick={() => askInPlan(r, false)}>Not in plan</button>
                      </span>
                      <span className={`cat-tag cat-${r.category}`}>{r.category}</span>
                      {(r.inPlan || r.purchased) && !lost ? (
                        <select className="status-select" value={r.status} onChange={(e) => askStatus(r, e.target.value)} title="In-plan status">
                          {statusOptions(r, { canStepBack: isHead }).map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.value}{o.note ? ` — ${o.note}` : ""}</option>)}
                        </select>
                      ) : null}
                      {!r.inPlan && (
                        <select className="status-select" value={r.pitch} onChange={(e) => askPitch(r, e.target.value, mod)} title={r.purchased ? "Purchased — only Lost after Purchase is left here" : "Expansion stage"}>
                          {pitchOptionsFor(r.purchased, r.pitch).map((st) => <option key={st} value={st}>{st}</option>)}
                        </select>
                      )}
                      {!r.inPlan && !r.purchased && (
                        <button type="button" className="mark-purchased" onClick={() => askPitch(r, "Purchased", mod)}>Mark purchased</button>
                      )}
                      {lost && r.purchased && <span className="cat-tag cat-Warn" title="Change the stage back if this was a mistake">Lost after purchase</span>}
                      {c && (c.isTrial ? (
                        <span className="cat-tag cat-Warn" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                          Trial <button type="button" className="mark-purchased" style={{ fontSize: 10.5 }} onClick={() => setChargeItem(c)}>Add charges</button>
                        </span>
                      ) : <span className="cat-tag cat-Adoption">Priced {fmtMoney(c.amount, lab.region)}/mo</span>)}
                      <span className="param-score" title={r.purchased && !lost ? `Adoption pipeline ${r.adoptionScore ?? "n/a"} · Expansion pipeline ${r.expansionScore}` : "This parameter's score"}>{r.score == null ? "n/a" : r.score}</span>
                    </div>
                    {latest && (
                      <div className="param-latest" onClick={() => setTrailFor(r)} title="Show full history">
                        “{latest.comment}” — {nameById[latest.csmId] || "—"}, {new Date(latest.createdAt).toLocaleDateString(undefined, { day: "numeric", month: "short" })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}

      {pendingComment && (
        <CommentRequiredModal
          title={pendingComment.title}
          hint={pendingComment.hint}
          label={pendingComment.label}
          askDue={pendingComment.askDue}
          childCount={pendingComment.childCount || 0}
          childNote={pendingComment.childNote}
          onClose={() => setPendingComment(null)}
          onConfirm={async (comment, due, toChildren) => {
            try { await pendingComment.apply(comment, due, toChildren); setPendingComment(null); }
            catch (err) { showToast(`⚠ ${err.message}`); }
          }}
        />
      )}
      {pendingPitch && (
        <PitchStageModal target={pendingPitch.target} fromStatus={pendingPitch.from} toStatus={pendingPitch.to} onClose={() => setPendingPitch(null)} onConfirm={confirmPitch} childCount={childLabs.length} />
      )}
      {trailFor && (
        <Modal open title={`History — ${trailFor.def.name}`} onClose={() => setTrailFor(null)} actions={[{ label: "Close", className: "btn-primary", onClick: () => setTrailFor(null) }]}>
          {(() => {
            const rows = changes.filter((c) => `${c.moduleKey}|${c.paramName}` === trailFor.key);
            return (
              <div style={{ maxHeight: 360, overflowY: "auto" }}>
                <div style={{ fontSize: 12, color: "var(--text-dim)", marginBottom: 10 }}>
                  Now: <b>{trailFor.inPlan ? "In plan" : trailFor.purchased ? "Not in plan · purchased" : `Not in plan · ${trailFor.pitch}`}</b>
                  {(trailFor.inPlan || trailFor.purchased) ? <> · <b>{trailFor.status}</b></> : null}
                </div>
                {!rows.length ? <div style={{ fontSize: 12.5, color: "var(--text-faint)" }}>No changes recorded yet.</div> : rows.map((c) => (
                  <div key={c.id} style={{ padding: "8px 0", borderTop: "1px solid var(--border)" }}>
                    <div style={{ fontSize: 12.5, fontWeight: 600 }}>{c.change}</div>
                    <div style={{ fontSize: 12.5, margin: "2px 0" }}>“{c.comment}”</div>
                    <div style={{ fontSize: 11, color: "var(--text-faint)" }}>{nameById[c.csmId] || "—"} · {new Date(c.createdAt).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}</div>
                  </div>
                ))}
              </div>
            );
          })()}
        </Modal>
      )}
      {chargeItem && (
        <AddChargesModal
          item={chargeItem} region={lab.region}
          onClose={() => setChargeItem(null)}
          onConfirm={async (amount) => {
            try {
              if (chargeItem.kind === "purchase") await addPurchaseCharges(chargeItem.id, amount, lab.id, csmId, chargeItem.label, lab.region);
              else await convertItemToChargeable(chargeItem.id, amount, lab.id, csmId, chargeItem.label, lab.region); // bought before purchases had their own record
              setChargeItem(null);
              await afterChange(`Charges added for ${chargeItem.label}. The lab's MRR is set on Lab Details.`, true);
            } catch (err) { showToast(`⚠ ${err.message}`); }
          }}
        />
      )}
    </div>
  );
}

function CommentRequiredModal({ title, hint, label, askDue, childCount = 0, childNote, onClose, onConfirm }) {
  const [comment, setComment] = useState("");
  const [due, setDue] = useState("");
  const [toChildren, setToChildren] = useState(false); // "Apply to child labs" — optional, off by default
  const [error, setError] = useState(false);
  const [saving, setSaving] = useState(false);
  async function confirm() {
    if (!comment.trim()) { setError(true); return; }
    setSaving(true);
    try { await onConfirm(comment.trim(), askDue ? due || null : null, childCount > 0 && toChildren); } finally { setSaving(false); }
  }
  return (
    <Modal open title={title} onClose={saving ? () => {} : onClose} actions={[
      { label: "Cancel", className: "btn-ghost", onClick: onClose, disabled: saving },
      { label: saving ? "Saving…" : "Save", className: "btn-primary", onClick: confirm, disabled: saving },
    ]}>
      {hint && <div style={{ fontSize: 12, color: "var(--text-dim)", marginBottom: 10 }}>{hint}</div>}
      <div className="tmpl-field">
        <label>{label || "Comment"} <span style={{ color: "var(--bad)" }}>*</span></label>
        <textarea rows="3" autoFocus style={{ ...field, resize: "vertical" }} value={comment} onChange={(e) => { setComment(e.target.value); setError(false); }}
          placeholder={HINTS.adoptionComment} />
      </div>
      {askDue && <TaskDueField value={due} onChange={setDue} style={field} />}
      {childCount > 0 && (
        <label className="apply-children">
          <input type="checkbox" checked={toChildren} onChange={(e) => setToChildren(e.target.checked)} />
          <span><b>Apply to child labs</b> ({childCount}) — {childNote || "the same stage and comment on each child lab. Children where it's Not in plan, already there or further ahead are skipped; only this lab gets a task."}</span>
        </label>
      )}
      {error && <div style={{ color: "var(--bad)", fontSize: 12, marginTop: 8 }}>A comment is required.</div>}
      <div style={{ fontSize: 11, color: "var(--text-faint)", marginTop: 8 }}>Saved to this parameter's history and the lab's Lab History.</div>
    </Modal>
  );
}

function AddChargesModal({ item, region, onClose, onConfirm }) {
  const [amount, setAmount] = useState("");
  const sym = nativeCurrency(region) === "USD" ? "$" : "₹";
  return (
    <Modal open title="Add Charges" onClose={onClose} actions={[
      { label: "Cancel", className: "btn-ghost", onClick: onClose },
      { label: "Add Charges", className: "btn-primary", onClick: () => { const n = parseFloat(amount); if (Number.isFinite(n) && n > 0) onConfirm(n); } },
    ]}>
      <div className="tmpl-field">
        <label>{item.label} — Monthly Charge ({sym})</label>
        <input type="number" min="0" step="0.01" autoFocus style={field} value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="e.g. 5000" />
      </div>
      <div style={{ fontSize: 11.5, color: "var(--text-faint)", marginTop: 6 }}>Moves this trial to priced. MRR updates when the invoice comes in.</div>
    </Modal>
  );
}
