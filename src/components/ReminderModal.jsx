import { useState } from "react";
import Modal from "./Modal";
import { fmtMoney } from "../lib/format";
import { todayISO, addDaysISO } from "../lib/dates";
import { logCollectionsReminder, REMINDER_CHANNELS } from "../lib/collections";
import { addTask } from "../lib/tasks";
import { HINTS } from "../lib/hints";

// "Log Reminder" (decision Dec 14 2026): records that the CSM chased a lab for payment — nothing is sent to the lab.
// Asks how it was sent (required) and a note (required), optionally the date the lab promised to pay, and can create a
// follow-up task for the lab's CSM (ticked by default when the lab is Due today / Overdue / Critical). Used on the Collections page
// and on each lab's Collections tab. Mount it with a `key` per lab so the form starts fresh each time.

export default function ReminderModal({ open, lab, outstanding, status, viewer, idByName, onClose, onSaved, showToast }) {
  // Pre-tick the follow-up (and make it High priority) once the money is due: Due today, Overdue or Critical.
  const late = status === "Due today" || status === "Overdue" || status === "Critical";
  const [channel, setChannel] = useState("");
  const [note, setNote] = useState("");
  const [promisedDate, setPromisedDate] = useState("");
  const [followUp, setFollowUp] = useState(late);
  const [followDue, setFollowDue] = useState(addDaysISO(todayISO(), 3));
  const [followDueTouched, setFollowDueTouched] = useState(false);
  const [followTime, setFollowTime] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  if (!lab) return null;
  const outstandingText = outstanding > 0 ? fmtMoney(outstanding, lab.region) : null;
  const me = viewer?.myName || viewer?.currentCSM || "";

  function pickPromised(v) {
    setPromisedDate(v);
    // The follow-up defaults to the promised date until the person picks their own.
    if (v && !followDueTouched) setFollowDue(v);
  }

  async function save() {
    if (!channel) { setError("Pick how the reminder was sent."); return; }
    if (!note.trim()) { setError("Add a note — what was said or agreed."); return; }
    if (followUp && !followDue) { setError("Pick a date for the follow-up task, or untick it."); return; }
    if (followUp && !lab.csm) { setError("This lab has no CSM to own a follow-up task — untick it."); return; }
    setError("");
    setSaving(true);
    try {
      await logCollectionsReminder(lab.id, idByName?.[me] || idByName?.[lab.csm] || null, {
        channel, note: note.trim(), promisedDate: promisedDate || null, outstanding: outstanding > 0 ? outstanding : null, outstandingText,
      });
      let taskNote = "";
      if (followUp) {
        try {
          await addTask({
            labId: lab.id, desc: "Payment follow-up", owners: [lab.csm], type: "collection",
            due: followDue, dueTime: followTime || null, idByName, assignedByName: me || lab.csm,
            priority: late ? "High" : "Medium",
            details: `Reminder via ${channel}${outstandingText ? ` · ${outstandingText} outstanding` : ""}${promisedDate ? ` · promised by ${promisedDate}` : ""}\n${note.trim()}`,
          });
          taskNote = " and a follow-up task added";
        } catch (err) {
          showToast?.(`Reminder logged, but the follow-up task couldn't be added — ${err.message}`);
          onSaved?.();
          return;
        }
      }
      showToast?.(`Reminder logged for ${lab.name}${taskNote}.`);
      onSaved?.();
    } catch (err) {
      setError(err.message || "Couldn't log the reminder.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open={open}
      title="Log payment reminder"
      onClose={onClose}
      actions={[
        { label: "Cancel", className: "btn-ghost", onClick: onClose },
        { label: saving ? "Saving…" : "Log Reminder", className: "btn-primary", onClick: save, disabled: saving },
      ]}
    >
      <div className="rm-lab">
        <div className="rm-lab-name">{lab.name}</div>
        <div className="rm-lab-due">{outstandingText ? <><b>{outstandingText}</b> outstanding</> : "Nothing outstanding"}</div>
        <div className="rm-lab-note">This only records that you chased the lab — nothing is sent to them.</div>
      </div>

      <div className="rm-field">
        <div className="rm-label">Sent via <span className="rm-req">*</span></div>
        <div className="rm-chips" role="radiogroup" aria-label="Sent via">
          {REMINDER_CHANNELS.map((c) => (
            <button key={c} type="button" role="radio" aria-checked={channel === c} className={`rm-chip${channel === c ? " on" : ""}`} onClick={() => setChannel(c)}>{c}</button>
          ))}
        </div>
      </div>

      <div className="rm-field">
        <div className="rm-label-row">
          <label className="rm-label" htmlFor="rm-note">Note <span className="rm-req">*</span></label>
          <span className="rm-count">{note.length}/500</span>
        </div>
        <textarea id="rm-note" rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder={HINTS.reminderNote} className="rm-input" style={{ resize: "vertical" }} />
      </div>

      <div className="rm-field">
        <label className="rm-label" htmlFor="rm-promised">Promised payment date <span className="rm-opt">(optional)</span></label>
        <input id="rm-promised" type="date" min={todayISO()} value={promisedDate} onChange={(e) => pickPromised(e.target.value)} className="rm-input" />
        <div className="rm-hint">If the lab named a date. The follow-up below moves to it.</div>
      </div>

      <div className={`rm-follow${followUp ? " on" : ""}`}>
        <label className="rm-follow-head">
          <input type="checkbox" checked={followUp} onChange={(e) => setFollowUp(e.target.checked)} />
          <span>
            <span className="rm-follow-title">Create a follow-up task</span>
            <span className="rm-follow-sub">"Payment follow-up" for {lab.csm || "the lab's CSM"}{late ? " · High priority" : ""}</span>
          </span>
        </label>
        {followUp && (
          <div className="rm-follow-grid">
            <div>
              <label className="rm-label" htmlFor="rm-fdate">Date</label>
              <input id="rm-fdate" type="date" min={todayISO()} value={followDue} onChange={(e) => { setFollowDue(e.target.value); setFollowDueTouched(true); }} className="rm-input" aria-label="Follow-up date" />
            </div>
            <div>
              <label className="rm-label" htmlFor="rm-ftime">Time <span className="rm-opt">(optional)</span></label>
              <input id="rm-ftime" type="time" value={followTime} onChange={(e) => setFollowTime(e.target.value)} className="rm-input" aria-label="Follow-up time (optional)" />
            </div>
          </div>
        )}
      </div>

      {error && <div className="rm-error" role="alert">{error}</div>}
    </Modal>
  );
}
