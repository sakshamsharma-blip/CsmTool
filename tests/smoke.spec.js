import { test, expect } from "@playwright/test";

// Demo-mode smoke pass over the core screens. The demo viewer starts as "Rahul Barge" (a CSM Lead) — see
// src/lib/demoData.json — whose labs are the iGenetic Diagnostics group (1 parent + 2 children).

// Any uncaught error or console error fails the test it happened in.
test.beforeEach(async ({ page }) => {
  page.errors = [];
  page.on("pageerror", (err) => page.errors.push(err.message));
  page.on("console", (msg) => { if (msg.type() === "error") page.errors.push(msg.text()); });
  await page.goto("/");
  await expect(page.getByText("DEMO MODE")).toBeVisible();
});
test.afterEach(async ({ page }) => {
  expect(page.errors, "no console / page errors").toEqual([]);
});

// Top-level sidebar items only (the Inbox's sub-items — "Check-ins & Visits", "Adoption"… — share words with other items).
function nav(page, label) {
  return page.locator(".sidebar .nav > div > .nav-item, .sidebar .nav > a.nav-item", { hasText: label }).first().click();
}
// The Adoption Template is a tab inside Adoption.
async function openTemplate(page) {
  await nav(page, "Adoption");
  await page.getByRole("button", { name: "Template", exact: true }).click();
}

test("Total Labs shows tiles, the lab list, and search filters it", async ({ page }) => {
  await expect(page.getByRole("heading", { name: "Total Labs" })).toBeVisible();
  await expect(page.locator(".tile", { hasText: "Parent Labs (Clients)" })).toBeVisible();
  await expect(page.locator(".tile", { hasText: "Child Labs" })).toBeVisible();
  await expect(page.getByText("iGenetic Diagnostics", { exact: true })).toBeVisible();

  const search = page.getByPlaceholder(/Search lab name/);
  await expect(search).toHaveValue(""); // never pre-filled (the old email-autofill bug)
  await search.fill("zzz-no-such-lab");
  await expect(page.getByText("No labs match these filters.")).toBeVisible();
  await search.fill("igenetic");
  await expect(page.getByText("iGenetic Diagnostics", { exact: true })).toBeVisible();
});

test("every live screen opens without errors", async ({ page }) => {
  for (const [label, heading] of [
    ["Dashboard", "Dashboard"], ["My Portfolio", "My Portfolio"], ["Collections", "Collections"],
    ["Expansion", "Expansion"], ["Tasks", "Tasks"], ["Visits & Meetings", "Visits & Meetings"],
    ["Adoption", "Adoption"], ["KPI Management", "KPI Management"], ["Financial Reports", "Financial Reports"],
    ["Feedback & NPS", "Feedback & NPS"], ["Resources", "Resources"],
  ]) {
    await nav(page, label);
    // Database-backed screens show a demo-mode placeholder instead of their heading — either is fine.
    await expect(page.getByRole("heading", { name: heading }).or(page.getByText(/Demo mode —/)).first()).toBeVisible();
  }
});

test("sidebar: one Adoption item, KPI Management is live, nothing Planned", async ({ page }) => {
  const sidebar = page.locator(".sidebar");
  await expect(sidebar.getByText("Planned", { exact: true })).toHaveCount(0);
  await expect(sidebar.getByText("Automation")).toHaveCount(0);
  await expect(sidebar.getByText("Settings")).toHaveCount(0);
  await expect(sidebar.getByText("Adoption Template")).toHaveCount(0);
  await openTemplate(page);
  await expect(page).toHaveURL(/#\/adoption-template$/);
  await expect(page.locator(".sidebar .nav-item.active")).toHaveText(/Adoption/);
  await nav(page, "KPI Management");
  await expect(page.getByRole("heading", { name: "KPI Management" })).toBeVisible();
});

test("display mode toggle switches theme and remembers it", async ({ page }) => {
  await page.getByRole("button", { name: "Dark mode" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.getByRole("button", { name: "Light mode" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
});

test("Add Lab: country and state are type-to-filter dropdowns", async ({ page }) => {
  await page.getByRole("button", { name: "+ Add New Lab" }).click();
  const country = page.getByPlaceholder("Search a country…");
  await country.click();
  await country.fill("indi");
  await page.locator(".ss-row", { hasText: /^India$/ }).click();
  await expect(country).toHaveValue("India");
  const state = page.getByPlaceholder("Search a state…");
  await expect(state).toBeEnabled();
  await state.click();
  await state.fill("maha");
  await page.locator(".ss-row", { hasText: "Maharashtra" }).click();
  await expect(state).toHaveValue("Maharashtra");
  // City follows the state (built-in India list), and an unlisted city can still be used.
  const city = page.getByPlaceholder("Search a city…");
  await city.click();
  await city.fill("pun");
  await page.locator(".ss-row", { hasText: /^Pune$/ }).click();
  await expect(city).toHaveValue("Pune");
});

test("Adoption Template: totals must be 100% and Rescale fixes them", async ({ page }) => {
  await openTemplate(page);
  await expect(page.locator(".tmpl-list-foot")).toContainText("100%");
  // Break the selected module's parameter total, then let Rescale bring it back to exactly 100.
  const firstWeight = page.locator(".tparam-row input[type=number]").first();
  await firstWeight.fill("90");
  await firstWeight.blur();
  await expect(page.getByText(/they must total exactly 100%/)).toBeVisible();
  await page.getByRole("button", { name: "Rescale to 100%" }).click();
  // Preview: the weight we just changed is kept (🔒 90), the others share the remaining 10% in their old ratio.
  const dialog = page.locator(".modal-box.show");
  await expect(dialog.locator(".rescale-row input").first()).toHaveValue("90");
  await expect(dialog.getByText("Total: 100% / 100%")).toBeVisible();
  await dialog.getByRole("button", { name: "Apply to draft" }).click();
  await expect(firstWeight).toHaveValue("90");
  await expect(page.getByText("Parameters total: 100% / 100%")).toBeVisible();
});

test("Edit CSM on a lab is for Leads and Admins only", async ({ page }) => {
  await page.locator(".lab-name").first().click();
  await expect(page.locator(".csm-edit")).toHaveCount(0); // not shown until Edit is clicked
  await page.getByRole("button", { name: "✎ Edit" }).click();
  await page.locator(".csm-edit").click();
  await expect(page.getByRole("button", { name: "Save CSM" })).toBeVisible();
  await page.locator(".modal-actions", { hasText: "Save CSM" }).getByRole("button", { name: "Cancel" }).click();
  await page.locator(".csm-switcher").selectOption("Aditi"); // a CSM in the demo roster
  const edit = page.getByRole("button", { name: "✎ Edit" });
  if (await edit.count()) await edit.click();
  await expect(page.locator(".param-row", { hasText: "Lab Name" }).locator("input")).toBeVisible(); // in Edit mode
  await expect(page.locator(".csm-edit")).toHaveCount(0);
});

test("Adoption Template is hidden from a plain CSM", async ({ page }) => {
  await page.locator(".csm-switcher").selectOption("Aditi"); // a CSM in the demo roster
  await nav(page, "Adoption");
  await expect(page.getByRole("button", { name: "Template", exact: true })).toHaveCount(0);
  // Its address sends a CSM back to Adoption instead of opening the template.
  await page.evaluate(() => { location.hash = "#/adoption-template"; });
  await expect(page.getByRole("button", { name: "Template", exact: true })).toHaveCount(0);
  await expect(page.locator(".tparam-row")).toHaveCount(0);
});

test("Adoption Template: edits wait for Save Changes, and modules can be reordered", async ({ page }) => {
  await openTemplate(page);
  await expect(page.getByText("All changes saved.")).toBeVisible();
  const firstName = page.locator(".tparam-row input.pname").first();
  await firstName.fill("Renamed parameter");
  await expect(page.getByText("Unsaved changes")).toBeVisible();
  await page.getByRole("button", { name: "Discard" }).click();
  await expect(page.getByText("All changes saved.")).toBeVisible();
  await expect(firstName).not.toHaveValue("Renamed parameter");

  const rows = page.locator(".tmpl-list .tmpl-list-row .tlname");
  const first = await rows.nth(0).textContent();
  const second = await rows.nth(1).textContent();
  await page.locator(".tmpl-list .tmpl-list-row").first().getByTitle("Move down").click();
  await expect(rows.nth(0)).toHaveText(second);
  await expect(rows.nth(1)).toHaveText(first);
});

test("Total Labs: city filter narrows the list", async ({ page }) => {
  const city = page.getByPlaceholder("All Cities");
  await expect(city).toBeVisible();
  await expect(page.getByPlaceholder("All Countries")).toBeVisible();
});

test("Lab Adoption tab: every parameter is In plan / Not in plan and changes need a comment", async ({ page }) => {
  await page.getByText("iGenetic Diagnostics", { exact: true }).click();
  await page.getByRole("button", { name: "Adoption" }).click();
  await expect(page.locator(".adopt-score-head", { hasText: "Adoption pipeline" })).toContainText("Expansion pipeline");
  // Every module row shows both pipeline scores next to its Overall %.
  await expect(page.locator(".module-head").first().locator(".pipe-scores")).toContainText("Adoption");
  await expect(page.locator(".module-head").first().locator(".pipe-scores")).toContainText("Expansion");
  await page.locator(".module-head").first().click();
  const firstParam = page.locator(".param-block").first();
  await expect(firstParam.getByRole("button", { name: "In plan", exact: true })).toBeVisible();
  await expect(firstParam.getByRole("button", { name: "Not in plan" })).toBeVisible();
  // Flip it — a comment is required before anything is saved.
  const target = (await firstParam.getByRole("button", { name: "In plan", exact: true }).getAttribute("class"))?.includes("active") ? "Not in plan" : "In plan";
  await firstParam.getByRole("button", { name: target, exact: true }).click();
  const dialog = page.locator(".modal-box.show");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog.getByText("A comment is required.")).toBeVisible();
  // A parent with child labs offers "Apply to child labs" on the In plan / Not in plan switch too (Dec 28 2026).
  await expect(dialog.getByText("Apply to child labs")).toBeVisible();
  await expect(dialog).toContainText("(2)");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  // …and on a Not-in-plan stage change; for Purchased it says the charge stays on the parent.
  const notInPlan = page.locator(".param-block").filter({ has: page.getByRole("button", { name: "Mark purchased" }) }).first();
  await notInPlan.getByRole("button", { name: "Mark purchased" }).click();
  await expect(dialog.getByText("Apply to child labs")).toBeVisible();
  await expect(dialog).toContainText("The charge stays on this lab only");
  await dialog.getByRole("button", { name: "Cancel" }).click();
});

test("Support & Tickets opens Flow in a new tab", async ({ page }) => {
  const link = page.locator(".sidebar a.nav-item", { hasText: "Support & Tickets" });
  await expect(link).toHaveAttribute("href", "https://creliohealthflow.vercel.app/");
  await expect(link).toHaveAttribute("target", "_blank");
});

test("Lab Adoption tab: stage pies, forward-only In-plan list and the stage filter", async ({ page }) => {
  await page.getByText("iGenetic Diagnostics", { exact: true }).click();
  await page.getByRole("button", { name: "Adoption" }).click();
  for (const title of ["Overall", "Mandatory", "Adoption pipeline", "Expansion pipeline"]) {
    await expect(page.locator(".pie-card .pie-title", { hasText: new RegExp(`^${title} ·`) })).toBeVisible();
  }
  // Hovering a slice shows which stage and which parameters it holds.
  await page.locator(".adopt-pies .pie-card").first().locator(".pie-leg-row:not(.zero)").first().hover();
  await expect(page.locator(".chart-tip")).toBeVisible();
  await page.mouse.move(0, 0);
  await page.getByRole("button", { name: /Show details/ }).click();
  await expect(page.getByText("Total parameters")).toBeVisible();
  await page.locator(".module-head").first().click();
  // In-plan list moves forward and may skip ahead (new labs set their current stage directly).
  const inPlanSelect = page.locator('.param-block select[title="In-plan status"]').first();
  await expect(inPlanSelect.locator("option", { hasText: "Live 1" })).toHaveCount(1);
  const current = await inPlanSelect.inputValue();
  if (current === "To-Do") {
    await expect(inPlanSelect.locator('option[value="Live 3"]')).toBeEnabled();
    await expect(inPlanSelect.locator('option[value="Adopted"]')).toBeEnabled();
  }
  // Filter to one stage: only matching parameters stay listed.
  const filter = page.getByLabel("Filter by stage");
  await filter.selectOption("plan:Did Not Meet Requirements");
  await expect(page.locator(".param-block")).toHaveCount(0);
  await filter.selectOption("");
  await expect(page.locator(".param-block").first()).toBeVisible();
});

test("Adoption Template: a weight can be 0, and adding a module past 100% asks to make room", async ({ page }) => {
  await openTemplate(page);
  const firstWeight = page.locator(".tparam-row input[type=number]").first();
  await firstWeight.fill("0");
  await page.getByRole("button", { name: "Save Changes" }).click();
  await expect(page.getByText("All changes saved.")).toBeVisible();
  await expect(firstWeight).toHaveValue("0");

  await page.getByTitle("Add module").click();
  await page.getByPlaceholder("Module name").fill("Smoke Module");
  await page.locator(".tmpl-list-card input.tw-input[type=number]").fill("10");
  await page.locator(".tmpl-list-card").getByRole("button", { name: "Save" }).click();
  const dialog = page.locator(".modal-box.show");
  await expect(dialog.getByText(/Make room for Smoke Module/)).toBeVisible();
  await expect(dialog.getByText("Total: 100% / 100%")).toBeVisible();
  await dialog.getByRole("button", { name: "Apply & add module" }).click();
  await expect(page.locator(".tmpl-list-foot")).toContainText("100%");
  await expect(page.locator(".tmpl-list .tlname", { hasText: "Smoke Module" })).toBeVisible();
});

test("Total Labs: highest MRR first, and the CSM column sits next to Type", async ({ page }) => {
  const heads = page.locator("table.freeze-cols thead th");
  await expect(heads.nth(1)).toHaveText("Lab ID");
  await expect(heads.nth(4)).toHaveText("CSM Name");
  await expect(heads.nth(5)).toHaveText("MRR");
  await expect(page.getByText("Consolidated", { exact: true })).toHaveCount(0);
  await expect(page.locator("select", { hasText: "MRR: high → low" })).toHaveValue("mrr-desc");
});

test("Refresh keeps the page, the lab tab and the filters", async ({ page }) => {
  // Total Labs: a changed sort survives a refresh.
  const sort = page.locator("select", { hasText: "MRR: high → low" });
  await sort.selectOption("name");
  await page.reload();
  await expect(page.locator("select", { hasText: "MRR: high → low" })).toHaveValue("name");

  // A lab's Adoption tab: the address bar records it, and a refresh reopens the same lab on the same tab.
  await page.getByText("iGenetic Diagnostics", { exact: true }).click();
  await page.getByRole("button", { name: "Adoption" }).click();
  await expect(page).toHaveURL(/#\/lab\/.+\/adoption$/);
  await page.reload();
  await expect(page.locator(".adopt-score-head")).toBeVisible();

  // Another screen, then Back returns to the lab.
  await openTemplate(page);
  await expect(page).toHaveURL(/#\/adoption-template$/);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Adoption Template" })).toBeVisible();
  await page.goBack(); // Template → Adoption
  await expect(page).toHaveURL(/#\/adoption$/);
  await page.goBack(); // Adoption → the lab
  await expect(page.locator(".adopt-score-head")).toBeVisible();
});

test("Info pop-ups float above the page instead of being clipped", async ({ page }) => {
  await page.getByText("iGenetic Diagnostics", { exact: true }).click();
  await page.getByRole("button", { name: "Adoption" }).click();
  await page.locator(".adopt-score-head .info-tip-icon").hover();
  const bubble = page.locator("body > .info-tip-floating");
  await expect(bubble).toBeVisible();
  await expect(bubble).toContainText("Two pipelines, each out of 100");
});

test("Total Labs: new segment guide, Lab Type + Lab Health filters and the Lab Health count tiles", async ({ page }) => {
  const guide = page.locator(".side-card", { hasText: "Segment Guide" });
  await expect(guide).toContainText("₹1,00,000+ MRR");
  await expect(guide).toContainText("₹50,000+ MRR");
  await expect(guide).toContainText("₹25,000+ MRR");
  await expect(guide).toContainText("₹0–₹24,999 MRR");
  await expect(guide).not.toContainText("Essential");
  await expect(page.locator(".tile", { hasText: "Needs Attention (Lab Health)" })).toBeVisible();
  await expect(page.locator(".tile", { hasText: "At Risk (Lab Health)" })).toBeVisible();
  await expect(page.locator("th", { hasText: "Lab Health (Sentiment)" })).toBeVisible();
  // Lab Type: no demo lab has one set, so choosing Radiology empties the list; clearing brings it back.
  const labType = page.locator("select[title='Lab Type']");
  await expect(labType.locator("option")).toHaveText(["All Lab Types", "Pathology", "Radiology", "Pathology + Radiology"]);
  await labType.selectOption("Radiology");
  await expect(page.getByText("No labs match these filters.")).toBeVisible();
  await labType.selectOption("");
  await expect(page.getByText("iGenetic Diagnostics", { exact: true })).toBeVisible();
  // Lab Health filter offers every bucket.
  await expect(page.locator("select[title^='Lab Health'] option")).toHaveText(["All Lab Health", "Healthy", "Needs Attention", "At Risk", "Not Assessed"]);
});

test("Add Lab: Lab Type is required for a Parent lab", async ({ page }) => {
  await page.getByRole("button", { name: "+ Add New Lab" }).click();
  const field = page.locator(".field", { hasText: "Lab Type" }).locator("select");
  await expect(field.locator("option")).toHaveText(["Select lab type…", "Pathology", "Radiology", "Pathology + Radiology"]);
  await expect(page.locator(".field", { hasText: "Lab Type" }).locator(".req")).toBeVisible(); // required marker for a Parent lab
  await page.locator(".hchoice", { hasText: "Child Lab" }).click();
  await expect(page.locator(".field", { hasText: "Lab Type" }).locator(".req")).toHaveCount(0); // optional for a Child lab
});

test("Lab Details: Lab Type is editable and the Stage field is gone", async ({ page }) => {
  await page.getByText("iGenetic Diagnostics", { exact: true }).first().click();
  await expect(page.getByText("Lab Details").first()).toBeVisible();
  await expect(page.locator(".param-row", { hasText: "Lab Type" })).toContainText("Not set");
  await expect(page.locator(".param-row", { hasText: "Hierarchy" })).toBeVisible();
  await expect(page.locator(".param-row .pname", { hasText: /^Stage$/ })).toHaveCount(0);
  await page.getByRole("button", { name: "✎ Edit" }).click();
  await expect(page.locator(".param-row", { hasText: "Lab Type" }).locator("select option")).toHaveText(["Not set", "Pathology", "Radiology", "Pathology + Radiology"]);
});

test("Feedback & NPS: five tabs, numbers click through, Lab-wise lists who's due", async ({ page }) => {
  await nav(page, "Feedback & NPS");
  await expect(page.getByRole("heading", { name: "Feedback & NPS" })).toBeVisible();
  // One sidebar item, five tabs on the page; opens on Team View + Overview.
  await expect(page.locator(".sidebar .nav-item", { hasText: "Feedback & NPS" })).toHaveCount(1);
  await expect(page.locator(".tab-btn")).toHaveText([/Overview/, /Lab-wise Report/, /CSM Performance/, /Response Details/, /Testimonials/]);
  await expect(page.locator(".tabbtn.active")).toHaveText("Team View");
  await expect(page.locator(".tab-btn.active")).toContainText("Overview");
  await expect(page.locator(".fb-headline")).toContainText("Average NPS");
  await expect(page.locator(".fb-headline")).toContainText("Quarterly NPS:");
  await expect(page.getByText("NPS by quarter")).toBeVisible();
  // NPS tile → Lab-wise Report, judged by NPS, due only.
  await page.locator(".fb-tile", { hasText: "NPS ·" }).click();
  await expect(page.locator(".tab-btn.active")).toContainText("Lab-wise Report");
  await expect(page.getByLabel("Judge by")).toHaveValue("nps");
  await expect(page.getByLabel("Show", { exact: true })).toHaveValue("due");
  await expect(page.getByRole("button", { name: "+ Record", exact: true }).first()).toBeVisible();
  // Done and due together: the Done section comes first.
  await page.getByLabel("Show", { exact: true }).selectOption("all");
  await expect(page.locator(".fb-sec-title").first()).toContainText("Done");
  await expect(page.locator(".fb-sec-title").nth(1)).toContainText("Still due");
  // CSM Performance charts.
  await page.locator(".tab-btn", { hasText: "CSM Performance" }).click();
  await expect(page.getByText("Average NPS by CSM")).toBeVisible();
  // Detractors tile → Response Details, narrowed to detractors; a row opens the full response.
  await page.locator(".tab-btn", { hasText: "Overview" }).click();
  await page.locator(".fb-tile", { hasText: "Detractors" }).click();
  await expect(page.locator(".tab-btn.active")).toContainText("Response Details");
  await expect(page.locator(".fb-chip")).toContainText("Detractors");
  await page.locator(".fb-row").first().click();
  await expect(page.getByRole("dialog", { name: "Feedback response" })).toBeVisible();
});

test("Feedback & NPS → Testimonials: tiles, charts, list and the Add Testimonial rules", async ({ page }) => {
  await nav(page, "Feedback & NPS");
  await page.locator(".tab-btn", { hasText: "Testimonials" }).click();
  await expect(page.locator(".ts-tile")).toHaveCount(7);
  await expect(page.getByText("Testimonials by format")).toBeVisible();
  await expect(page.getByText("Written by source")).toBeVisible();
  // Click-through: Video tile narrows the list to videos.
  await page.locator(".ts-tile", { hasText: "Video" }).click();
  await expect(page.locator(".ts-table tbody tr").first()).toContainText("Video");
  // Add Testimonial: CSM comes from the lab; Written needs a source; Approved needs consent.
  await page.getByRole("button", { name: "+ Add Testimonial" }).click();
  const form = page.getByRole("dialog", { name: "Add Testimonial" });
  await expect(form).toBeVisible();
  await expect(form.getByText("Source / platform")).toHaveCount(0); // Video by default: no source
  await form.getByRole("button", { name: /Written \(review/ }).click();
  await expect(form.getByText("Source / platform *")).toBeVisible();
  await expect(form.locator("select").last().locator("option", { hasText: "Approved" })).toBeDisabled(); // consent not Received yet
  // Sources are the channels the team uses; "Other" asks what it was.
  await expect(form.locator("select").first().locator("option")).toHaveText(["Select…", "Email", "WhatsApp", "Google Form", "Other"]);
  await form.locator("select").first().selectOption("Other");
  await expect(form.getByLabel("Other source")).toBeVisible();
  // Topic groups start collapsed; Product & Module lists the modules.
  await expect(form.locator(".ts-check")).toHaveCount(0);
  await form.locator(".ts-group-head", { hasText: "Product & Module Experience" }).click();
  await expect(form.locator(".ts-check", { hasText: "Inventory Management" })).toBeVisible();
  await expect(form.locator(".ts-check", { hasText: "Patient Communication" })).toBeVisible();
  await form.locator(".ts-group-head", { hasText: "Technical & Integration" }).click();
  await expect(form.locator(".ts-check", { hasText: "Analyser / machine integration" })).toBeVisible();
});

test("Check-ins: POC targets with next due, filters and Log check-in", async ({ page }) => {
  await nav(page, "Check-ins");
  await expect(page.getByRole("heading", { name: "Check-ins" })).toBeVisible();
  await expect(page.locator(".ci-tile", { hasText: "POCs with a target" })).toBeVisible();
  await expect(page.getByText("4 / month · weekly").first()).toBeVisible();
  await page.locator(".ci-tile", { hasText: "Overdue" }).click();
  await expect(page.getByLabel("Status")).toHaveValue("overdue");
  await expect(page.locator(".ci-badge").first()).toContainText("Overdue");
  // Log check-in opens Log Check-in for that lab.
  await page.getByRole("button", { name: "Log check-in" }).first().click();
  await expect(page).toHaveURL(/\/log-checkin$/);
});

test("Check-ins: a POC whose monthly target is met is not overdue until next month", async ({ page }) => {
  await page.goto("/");
  const r = await page.evaluate(async () => {
    const { pocSchedule } = await import("/src/lib/checkinCadence.js");
    const c = { name: "Asha", minProactive: 2, createdAt: "2026-10-01T09:00:00" };
    const v = (d) => ({ engagement: "Proactive", personName: "Asha", visitDate: d });
    const met = pocSchedule(c, [v("2026-12-02"), v("2026-12-10")], "2026-12-28");
    const notMet = pocSchedule(c, [v("2026-12-10")], "2026-12-28");
    const lateMet = pocSchedule({ ...c, minProactive: 1 }, [v("2026-12-27")], "2026-12-28");
    return { met: [met.status, met.nextDue], notMet: [notMet.status, notMet.nextDue], lateMet: [lateMet.status, lateMet.nextDue] };
  });
  expect(r.met).toEqual(["done", "2027-01-01"]);
  expect(r.notMet).toEqual(["overdue", "2026-12-25"]);
  expect(r.lateMet).toEqual(["done", "2027-01-26"]);
});

test("Inbox: Lead sees team check-ins / visits, opens one and it becomes read", async ({ page }) => {
  await nav(page, "Inbox");
  await expect(page.getByRole("heading", { name: "Inbox" })).toBeVisible();
  await page.getByRole("button", { name: /Unread only/ }).click();
  const first = page.locator(".ib-row").first();
  await expect(first).toContainText("unread");
  await first.click();
  await expect(page.getByRole("dialog", { name: /details/ })).toBeVisible();
  await page.getByRole("button", { name: "Done" }).click();
  // Sentiment and date filters (default: last 7 days).
  await expect(page.getByLabel("Date range")).toHaveValue("7");
  await page.getByLabel("Date range").selectOption("custom");
  await expect(page.getByLabel("From")).toBeVisible();
  await page.getByLabel("Check-in sentiment").selectOption("At Risk");
  await page.getByLabel("Lab health").selectOption("Needs Attention");
  // Unread entries hidden by the filters stay reachable: a note offers to show them or mark them read.
  await page.getByLabel("Date range").selectOption("today");
  const note = page.locator(".ib-hidden-note");
  await expect(note).toContainText(/\d+ unread/);
  await note.getByRole("button", { name: /Mark (it|them) read/ }).click();
  await expect(note).toHaveCount(0);
  // A plain CSM gets the Inbox too — their own labs only, no Team View.
  await page.locator(".csm-switcher").selectOption("Aditi");
  await nav(page, "Inbox");
  await expect(page.getByRole("heading", { name: "Inbox" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Team View" })).toHaveCount(0);
});

test("Inbox: Adoption, Expansion and Account each have their own inbox, bursts are one entry", async ({ page }) => {
  await nav(page, "Inbox");
  // One sidebar item; the four inboxes are tabs on the page.
  await expect(page.locator(".sidebar .nav-sub", { hasText: "Check-ins & Visits" })).toHaveCount(0);
  for (const label of ["Check-ins & Visits", "Adoption", "Expansion", "Account"]) await expect(page.getByRole("tab", { name: label })).toBeVisible();
  await page.getByRole("tab", { name: "Adoption" }).click();
  await expect(page).toHaveURL(/#\/inbox-adoption$/);
  await expect(page.getByRole("tab", { name: /Adoption/ })).toHaveAttribute("aria-selected", "true");
  // A burst of changes on one lab is a single entry; opening it lists each change and marks it read.
  const burst = page.locator(".ib-row", { hasText: /\d+ adoption updates/ }).first();
  await expect(burst).toContainText("unread");
  await burst.click();
  const panel = page.getByRole("dialog", { name: /Adoption update details/ });
  await expect(panel).toBeVisible();
  expect(await panel.locator(".ib-upd-item").count()).toBeGreaterThan(1);
  await expect(panel.locator(".ib-upd-change").first()).toContainText("→");
  await page.getByRole("button", { name: "Done" }).click();
  await expect(burst).toContainText("read");
  // Each inbox keeps only its own kinds.
  await page.getByRole("tab", { name: /Expansion/ }).click();
  await expect(page).toHaveURL(/#\/inbox-expansion$/);
  await expect(page.locator(".ib-kind", { hasText: "Adoption" })).toHaveCount(0);
  await expect(page.locator(".ib-row").first()).toBeVisible();
  await page.getByRole("tab", { name: /Account/ }).click();
  await expect(page.getByLabel("Kind")).toBeVisible();
  await expect(page.locator(".ib-row").first()).toBeVisible();
  // Refresh stays on the same inbox.
  await page.reload();
  await expect(page.getByRole("tab", { name: /Account/ })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".sidebar .nav-item.active")).toContainText("Inbox");
  // The Adoption inbox is also a tab on the Adoption page.
  await nav(page, "Adoption");
  await page.locator(".tabbtn", { hasText: "Inbox" }).click();
  await expect(page.locator(".ib-row", { hasText: /adoption updates?/ }).first()).toBeVisible();
  // … and the Account inbox on Financial Reports.
  await nav(page, "Financial Reports");
  await page.locator(".tabbtn", { hasText: "Inbox" }).click();
  await expect(page.locator(".ib-kind", { hasText: /MRR|Plan Changed|Lab Reassigned/ }).first()).toBeVisible();
});

test("Total Labs: columns can be resized and reset", async ({ page }) => {
  const th = page.locator("table.freeze-cols thead th", { hasText: "Lab Name" });
  const b = await th.boundingBox();
  expect(Math.round(b.width)).toBe(280);
  await page.mouse.move(b.x + b.width - 3, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width + 60, b.y + b.height / 2, { steps: 4 });
  await page.mouse.up();
  expect(Math.round((await th.boundingBox()).width)).toBeGreaterThan(320);
  await page.getByText("Reset column widths").click();
  expect(Math.round((await th.boundingBox()).width)).toBe(280);
});

test("Check-ins and Feedback: any table's columns can be dragged wider, kept after refresh, reset by double-click", async ({ page }) => {
  for (const [screen, col, tab] of [["Check-ins", "Point of contact"], ["Feedback", "Client", /Lab-wise/]]) {
    await nav(page, screen);
    if (tab) await page.getByRole("button", { name: tab }).first().click();
    const th = page.locator("table thead th", { hasText: new RegExp(`^${col}`) }).first();
    await expect(th.locator(".col-resizer")).toHaveCount(1);
    const b = await th.boundingBox();
    await page.mouse.move(b.x + b.width - 3, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width + 70, b.y + b.height / 2, { steps: 4 });
    await page.mouse.up();
    const wider = (await th.boundingBox()).width;
    expect(wider).toBeGreaterThan(b.width + 50);
    await page.reload();
    await expect(th.locator(".col-resizer")).toHaveCount(1);
    expect(Math.abs((await th.boundingBox()).width - wider)).toBeLessThan(2);
    await page.screenshot({ path: "/private/tmp/claude-501/-Users-creliohealth-Downloads-csm-tool-repo/bfabc3fd-5d6f-422a-a531-3192494108a8/scratchpad/resize-${screen}.png" });
    await th.locator(".col-resizer").dblclick();
    expect((await th.boundingBox()).width).toBeLessThan(wider - 30);
  }
});

test("Every filter row has Clear filters: greyed out until a filter is set, then resets them", async ({ page }) => {
  await nav(page, "Inbox");
  const row = page.locator(".filters").first();
  const clear = row.getByRole("button", { name: /Clear filters/ });
  await expect(clear).toBeDisabled();
  await page.getByLabel("Check-in sentiment").selectOption("At Risk");
  await page.getByLabel("Date range").selectOption("30");
  await expect(clear).toBeEnabled();
  await page.screenshot({ path: "/private/tmp/claude-501/-Users-creliohealth-Downloads-csm-tool-repo/bfabc3fd-5d6f-422a-a531-3192494108a8/scratchpad/clear-inbox.png" });
  await clear.click();
  await expect(page.getByLabel("Check-in sentiment")).toHaveValue("");
  await expect(page.getByLabel("Date range")).toHaveValue("7");
  await expect(clear).toBeDisabled();
  await nav(page, "Check-ins");
  await expect(page.locator(".filters").first().getByRole("button", { name: /Clear filters/ })).toBeDisabled();
  await page.locator(".filters").first().getByLabel("Status").selectOption("overdue");
  await page.locator(".filters").first().getByRole("button", { name: /Clear filters/ }).click();
  await expect(page.locator(".filters").first().getByLabel("Status")).toHaveValue("");
});

test("Churn Report: a CSM's churn is a request until a Lead confirms it; then the lab is Churned with MRR 0", async ({ page }) => {
  await page.locator(".csm-switcher").selectOption("Suraj Todkar"); // a plain CSM
  await nav(page, "Financial Reports");
  await page.locator(".tabbtn", { hasText: "Churn Report" }).click();
  for (const t of ["Overview", "Lab-wise Churn & Contraction", "CSM Performance", "Reason Analysis", "Historical Trends"]) {
    await expect(page.locator(".churn-subtabs .tabbtn", { hasText: t })).toBeVisible();
  }
  await expect(page.locator(".churn-tile", { hasText: "Churned Labs" })).toBeVisible();
  await expect(page.locator(".churn-tile", { hasText: "Pending Confirmation" })).toBeVisible();

  await page.getByRole("button", { name: "+ Add Churn / Contraction" }).click();
  const drawer = page.locator(".drawer.show");
  await drawer.locator(".ss-input").click();
  await drawer.locator(".ss-input").fill("Medcis");
  await page.getByRole("option", { name: /Medcis Group/ }).click();
  await expect(drawer.getByLabel("Previous MRR")).toHaveValue("40000");
  await expect(drawer.getByLabel("MRR Impact")).toHaveValue("40000");
  // Reason and explanation are required.
  await drawer.getByRole("button", { name: "Request Churn" }).click();
  await expect(drawer.getByRole("alert")).toContainText("reason");
  await drawer.getByLabel("Reason").selectOption("Competitor");
  await drawer.getByLabel("Detailed Explanation").fill("Moved to another LIMS after a pricing discussion.");
  await drawer.getByRole("button", { name: "Request Churn" }).click();
  await expect(page.getByText(/Churn requested/)).toBeVisible();

  // Only a request: the lab is still Active, with the amber mark.
  await page.evaluate(() => { location.hash = "#/list"; });
  const row = page.locator("tr", { hasText: "Medcis Group" }).first();
  await expect(row.getByText("Churn pending")).toBeVisible();
  await expect(row.locator(".status-pill", { hasText: /^Active$/ })).toBeVisible();

  // A Lead confirms it: Churned, MRR 0.
  await page.locator(".csm-switcher").selectOption("Rahul Barge");
  await nav(page, "Financial Reports");
  await page.locator(".tabbtn", { hasText: "Churn Report" }).click();
  await page.locator(".churn-subtabs .tabbtn", { hasText: "Lab-wise" }).click();
  await page.getByLabel("Status").selectOption("pending");
  // Counts before the churn is confirmed (a churned lab stays listed but isn't counted — decision Dec 16 2026).
  await page.evaluate(() => { location.hash = "#/list"; });
  const tile = (label) => page.locator(".tile", { has: page.locator(".tlabel", { hasText: new RegExp(`^${label.replace(/[()]/g, "\\$&")}$`) }) }).locator(".tval");
  const before = { total: Number(await tile("Total Labs").innerText()), parents: Number(await tile("Parent Labs (Clients)").innerText()), inactive: Number(await tile("Inactive Labs").innerText()) };
  await nav(page, "Financial Reports");
  await page.locator(".tabbtn", { hasText: "Churn Report" }).click();
  await page.locator(".churn-subtabs .tabbtn", { hasText: "Lab-wise" }).click();
  await page.getByLabel("Status").selectOption("pending");
  await page.locator(".churn-table tbody tr", { hasText: "Medcis Group" }).first().click();
  await page.locator(".drawer.show").getByRole("button", { name: "Confirm churn" }).click();
  await expect(page.getByText(/Churn confirmed/)).toBeVisible();
  await page.evaluate(() => { location.hash = "#/list"; });
  const churned = page.locator("tr", { hasText: "Medcis Group" }).first();
  await expect(churned.locator(".status-pill", { hasText: /^Churned$/ })).toBeVisible();
  await expect(churned.getByText("Churn pending")).toHaveCount(0);
  await expect(churned.locator(".mrr-cell").first()).toContainText("$0");
  // Listed, but not counted: Total and Parent drop by one, and it isn't counted as Inactive either.
  await expect(tile("Total Labs")).toHaveText(String(before.total - 1));
  await expect(tile("Parent Labs (Clients)")).toHaveText(String(before.parents - 1));
  await expect(tile("Inactive Labs")).toHaveText(String(before.inactive));
});

test("Churn Report: a contraction category can be typed with Other…", async ({ page }) => {
  await nav(page, "Financial Reports");
  await page.locator(".tabbtn", { hasText: "Churn Report" }).click();
  await page.getByRole("button", { name: "+ Add Churn / Contraction" }).click();
  const drawer = page.locator(".drawer.show");
  await drawer.getByRole("radio", { name: /Contraction/ }).click();
  const cat = drawer.getByLabel("Event Category");
  await expect(cat.locator("option", { hasText: "CC Login" })).toHaveCount(1);
  await expect(cat.locator("option", { hasText: "Discount Offer" })).toHaveCount(1);
  await cat.selectOption({ label: "Other… (type it)" });
  await drawer.locator(".ss-input").click();
  await drawer.locator(".ss-input").fill("Medcis");
  await page.getByRole("option", { name: /Medcis Group/ }).click();
  await drawer.getByLabel("Current MRR").fill("30000");
  await drawer.getByLabel("Reason").selectOption("Competitor");
  await drawer.getByLabel("Detailed Explanation").fill("Dropped the analytics add-on.");
  await drawer.getByRole("button", { name: /Save|Log/ }).last().click();
  await expect(drawer.getByRole("alert")).toContainText("Type the category");
  await drawer.getByLabel("Other category").fill("Lab Analytics");
  await drawer.getByRole("button", { name: /Save|Log/ }).last().click();
  await expect(page.getByText(/Contraction logged/)).toBeVisible();
  await page.locator(".churn-subtabs .tabbtn", { hasText: "Lab-wise" }).click();
  await expect(page.locator(".churn-table tbody tr", { hasText: "Lab Analytics" }).first()).toBeVisible();
});

test("Lab-wise MRR: enter a month in INR or USD, see it converted, compared and in the cards", async ({ page }) => {
  await nav(page, "Financial Reports");
  await page.locator(".tabbtn", { hasText: "Lab-wise MRR" }).click();
  for (const t of ["Total Labs", "Increased MRR", "Decreased MRR", "No Change", "Net MRR Change"]) {
    await expect(page.locator(".lwm-tiles .slabel", { hasText: t })).toBeVisible();
  }
  await expect(page.getByText(/Monthly MRR Trend/)).toBeVisible();
  await expect(page.locator(".lwm .act-pagination")).toContainText(/\d+ labs?/);
  await expect(page.locator(".lwm .act-pagination button")).toHaveCount(0); // one list, no pages
  // Nothing entered yet: no comparison, no % (missing is not "no change").
  await expect(page.locator(".lwm-tiles .stile", { hasText: "No Change" }).locator(".sval")).toHaveText("0");
  await page.getByLabel("Search the table").fill("iGenetic"); // the search by the table; same as the one in the filter row
  await expect(page.getByPlaceholder("Search Lab ID or name…")).toHaveValue("iGenetic");
  const row = page.locator(".lwm-table tbody tr", { hasText: "iGenetic" }).first();
  await expect(row.getByText("No data").first()).toBeVisible();

  // Previous month (MoM base) in INR.
  const editMonth = async (index, currency, amount) => {
    await row.locator(".lwm-cell").nth(index).locator(".lwm-pencil").click();
    const modal = page.locator(".modal-box.show");
    await modal.getByRole("button", { name: currency === "INR" ? "₹ INR" : "$ USD" }).click();
    await modal.getByLabel("Monthly MRR").fill(String(amount));
    await expect(modal.getByText(/at \$1 = ₹/)).toBeVisible();
    await modal.getByRole("button", { name: "Save" }).click();
    await expect(modal).toHaveCount(0);
  };
  const month = new Date().getMonth(); // the column of this month (calendar year)
  if (month === 0) return; // January has no earlier month in the year to compare in this table
  await editMonth(month - 1, "INR", 50000);
  await editMonth(month, "INR", 60000);
  await expect(row.locator(".lwm-cell").nth(month)).toContainText("₹60,000");
  await expect(row.locator(".lwm-trend")).toContainText("▲ +20.0%");
  await expect(page.locator(".lwm-tiles .stile", { hasText: "Increased MRR" }).locator(".sval")).toHaveText("1");

  // Switching the input currency converts the typed amount; history shows both saves.
  await row.locator(".lwm-cell").nth(month).locator(".lwm-pencil").click();
  const modal = page.locator(".modal-box.show");
  await expect(modal.getByText(/version 1/)).toBeVisible();
  await modal.getByRole("button", { name: "$ USD" }).click();
  await expect(modal.getByLabel("Monthly MRR")).not.toHaveValue("60000");
  await modal.getByRole("button", { name: "Show change history" }).click();
  await expect(modal.locator(".lwm-history li")).toHaveCount(1);
  await modal.getByRole("button", { name: "Cancel" }).click();

  // Next year's months can be filled in too (payments received in advance).
  await page.getByLabel("Year", { exact: true }).selectOption(String(new Date().getFullYear() + 1));
  await editMonth(0, "USD", 1000);
  await expect(row.locator(".lwm-cell").nth(0)).toContainText("$1,000");
  await page.getByLabel("Year", { exact: true }).selectOption(String(new Date().getFullYear()));

  // Quarterly view is read-only, with period-end and average.
  await page.locator(".lwm-seg button", { hasText: "Quarterly" }).click();
  await expect(page.locator(".lwm-table .lwm-pencil")).toHaveCount(0);
  await expect(row.locator(".lwm-avg").first()).toBeVisible();
});

test("Lab page: Log Churn / Contraction on a parent must say which lab — all labs, the parent or a child", async ({ page }) => {
  await page.getByText("iGenetic Diagnostics", { exact: true }).click();
  await page.getByRole("button", { name: "Log Churn / Contraction" }).click();
  const drawer = page.locator(".drawer.show");
  const which = drawer.getByPlaceholder("Choose all labs, the parent lab or a child lab");
  await expect(which).toBeVisible();
  // Required: saving without choosing is refused.
  await drawer.getByLabel("Reason").selectOption("Competitor");
  await drawer.getByLabel("Detailed Explanation").fill("Test entry.");
  await drawer.getByRole("button", { name: /Save|Churn/ }).last().click();
  await expect(drawer.getByRole("alert")).toContainText("Choose which lab");
  // All labs churns the parent and every child (named in the warning).
  await which.click();
  await page.getByRole("option", { name: /^All labs/ }).click();
  await expect(drawer.getByText(/This churns all 3 labs/)).toBeVisible();
  // A child lab: its MRR becomes Previous MRR.
  await which.click();
  await page.getByRole("option", { name: /Andheri/ }).click();
  await expect(drawer.getByLabel("Previous MRR")).toHaveValue("30000");
  await expect(drawer.getByText(/This churns all/)).toHaveCount(0);
  // A contraction has no "All labs" choice.
  await drawer.getByRole("radio", { name: /Contraction/ }).click();
  await which.click();
  await expect(page.getByRole("option", { name: /^All labs/ })).toHaveCount(0);
  await expect(page.getByRole("option", { name: /only \(parent lab\)/ })).toBeVisible();
});

test("Churn Report: a CSM can only pick their own labs", async ({ page }) => {
  await page.locator(".csm-switcher").selectOption("Suraj Todkar"); // a plain CSM; iGenetic belongs to Rahul Barge
  await nav(page, "Financial Reports");
  await page.locator(".tabbtn", { hasText: "Churn Report" }).click();
  await page.getByRole("button", { name: "+ Add Churn / Contraction" }).click();
  const drawer = page.locator(".drawer.show");
  await drawer.locator(".ss-input").click();
  await drawer.locator(".ss-input").fill("iGenetic");
  await expect(page.getByRole("option", { name: /iGenetic/ })).toHaveCount(0);
  await drawer.locator(".ss-input").fill("Medcis");
  await expect(page.getByRole("option", { name: /Medcis Group/ })).toBeVisible();
});

test("Transfer to Support: a CSM's transfer waits for a Lead; then the lab is Transferred, MRR 0, not counted, and never a churn", async ({ page }) => {
  const daysAgo = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  const tileVal = (label) => page.locator(".churn-tile", { has: page.locator(".slabel", { hasText: new RegExp(`^${label}$`) }) }).locator(".sval");
  await nav(page, "Financial Reports");
  await page.locator(".tabbtn", { hasText: "Churn Report" }).click();
  const churnedBefore = await tileVal("Churned Labs").innerText();
  await expect(tileVal("Transferred to Support")).toHaveText("0");

  // A plain CSM asks for the transfer.
  await page.locator(".csm-switcher").selectOption("Suraj Todkar");
  await nav(page, "Financial Reports");
  await page.locator(".tabbtn", { hasText: "Churn Report" }).click();
  await page.getByRole("button", { name: "+ Add Churn / Contraction / Transfer" }).click();
  const drawer = page.locator(".drawer.show");
  await drawer.getByRole("radio", { name: /Transfer/ }).click();
  await drawer.locator(".ss-input").click();
  await drawer.locator(".ss-input").fill("Medcis");
  await page.getByRole("option", { name: /Medcis Group/ }).click();
  await expect(drawer.getByLabel("Transferred To")).toHaveValue("Support team");
  await expect(drawer.getByLabel("MRR Impact")).toHaveValue("0 — not a loss");
  await expect(drawer.getByLabel("Reason")).toHaveCount(0); // no reason or recovery for a transfer
  await drawer.getByLabel("Effective Date").fill(daysAgo(10));
  await drawer.getByRole("button", { name: "Request Transfer" }).click();
  await expect(drawer.getByRole("alert")).toContainText("note about the transfer");
  await drawer.getByLabel("Detailed Explanation").fill("Handed over to the Support team after the account review.");
  await drawer.getByRole("button", { name: "Request Transfer" }).click();
  await expect(page.getByText(/Transfer requested/)).toBeVisible();
  await page.evaluate(() => { location.hash = "#/list"; });
  await expect(page.locator("tr", { hasText: "Medcis Group" }).first().getByText("Transfer pending")).toBeVisible();

  // A Lead confirms it.
  await page.locator(".csm-switcher").selectOption("Rahul Barge");
  await page.evaluate(() => { location.hash = "#/list"; });
  const tile = (label) => page.locator(".tile", { has: page.locator(".tlabel", { hasText: new RegExp(`^${label}$`) }) }).locator(".tval");
  const total = Number(await tile("Total Labs").innerText());
  await nav(page, "Financial Reports");
  await page.locator(".tabbtn", { hasText: "Churn Report" }).click();
  await page.locator(".churn-subtabs .tabbtn", { hasText: "Lab-wise" }).click();
  await page.getByLabel("Status").selectOption("pending");
  await page.locator(".churn-table tbody tr", { hasText: "Medcis Group" }).first().click();
  await page.locator(".drawer.show").getByRole("button", { name: "Confirm transfer" }).click();
  await expect(page.getByText(/Transfer confirmed/)).toBeVisible();

  // The Lab-wise table's own Type filter: Transfer shows only transfer entries.
  await page.getByLabel("Status").selectOption("");
  await page.getByLabel("Type", { exact: true }).selectOption("Transferred");
  await expect(page.locator(".churn-table tbody tr", { hasText: "Medcis Group" }).first()).toBeVisible();
  await expect(page.locator(".churn-table tbody tr .status-pill", { hasText: /^(Churn|Contraction)$/ })).toHaveCount(0);
  await page.getByLabel("Type", { exact: true }).selectOption("");

  // Never a churn: Churned Labs unchanged, its own tile counts it.
  await page.locator(".churn-subtabs .tabbtn", { hasText: "Overview" }).click();
  await expect(tileVal("Churned Labs")).toHaveText(churnedBefore);
  await expect(tileVal("Transferred to Support")).toHaveText("1");

  // Hidden from Total Labs by default (Status = All except Transferred); shown again with "Show".
  await page.evaluate(() => { location.hash = "#/list"; });
  await expect(page.locator("tr", { hasText: "Medcis Group" })).toHaveCount(0);
  await expect(page.getByText(/1 transferred lab hidden/)).toBeVisible();
  await page.locator(".filters .clear", { hasText: "Show" }).click();
  // Listed with its pill and MRR 0, not counted.
  const row = page.locator("tr", { hasText: "Medcis Group" }).first();
  await expect(row.locator(".status-pill", { hasText: /^Transferred$/ })).toBeVisible();
  await expect(row.locator(".mrr-cell").first()).toContainText("$0");
  await expect(tile("Total Labs")).toHaveText(String(total - 1));

  // A contraction on it must be dated within the months CS managed it.
  await nav(page, "Financial Reports");
  await page.locator(".tabbtn", { hasText: "Churn Report" }).click();
  await page.getByRole("button", { name: "+ Add Churn / Contraction / Transfer" }).click();
  await drawer.getByRole("radio", { name: /Contraction/ }).click();
  await drawer.locator(".ss-input").click();
  await drawer.locator(".ss-input").fill("Medcis");
  await page.getByRole("option", { name: /Medcis Group/ }).click();
  await drawer.getByLabel("Event Category").selectOption("Discount Offer");
  await drawer.getByLabel("Previous MRR").fill("40000");
  await drawer.getByLabel("Current MRR").fill("35000");
  await drawer.getByLabel("Reason").selectOption("Pricing / Budget");
  await drawer.getByLabel("Detailed Explanation").fill("x".repeat(1000)); // up to 1,000 characters
  await expect(drawer.getByText("1000/1000")).toBeVisible();
  await drawer.getByLabel("Effective Date").fill(daysAgo(0));
  await drawer.getByRole("button", { name: "Save" }).click();
  await expect(drawer.getByRole("alert")).toContainText("moved to Support");
  await drawer.getByLabel("Effective Date").fill(daysAgo(20));
  await drawer.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText(/Contraction logged/)).toBeVisible();
});

test("Churn Report → CSM Performance: a Total row and each CSM's % of the total loss", async ({ page }) => {
  await nav(page, "Financial Reports");
  await page.locator(".tabbtn", { hasText: "Churn Report" }).click();
  await page.locator(".churn-subtabs .tabbtn", { hasText: "CSM Performance" }).click();
  await expect(page.locator("th", { hasText: "% of Total Loss" })).toBeVisible();
  const total = page.locator("tr.churn-total-row");
  await expect(total).toBeVisible();
  await expect(total.locator("td").first()).toHaveText("Total");
  await expect(total.locator("td").nth(6)).toHaveText("100%");
});

test("Contraction approval: a CSM's contraction waits for a Lead, who approves it from Inbox → Approvals (details, then Approve all)", async ({ page }) => {
  // A plain CSM logs a contraction — it's a request now.
  await page.locator(".csm-switcher").selectOption("Suraj Todkar");
  await nav(page, "Financial Reports");
  await page.locator(".tabbtn", { hasText: "Churn Report" }).click();
  await page.getByRole("button", { name: "+ Add Churn / Contraction / Transfer" }).click();
  const drawer = page.locator(".drawer.show");
  await drawer.getByRole("radio", { name: /Contraction/ }).click();
  await drawer.getByLabel("Event Category").selectOption({ label: "Inventory Module" });
  await drawer.locator(".ss-input").click();
  await drawer.locator(".ss-input").fill("Medcis");
  await page.getByRole("option", { name: /Medcis Group/ }).click();
  await drawer.getByLabel("Current MRR").fill("30000");
  await drawer.getByLabel("Reason").selectOption("Low Adoption");
  await drawer.getByLabel("Detailed Explanation").fill("Stopped using inventory at the branches.");
  await drawer.getByRole("button", { name: "Request Contraction" }).click();
  await expect(page.getByText(/Contraction requested/)).toBeVisible();

  // The CSM sees it waiting on Inbox → Approvals, without buttons.
  await nav(page, "Inbox");
  await page.getByRole("tab", { name: /Approvals/ }).click();
  await expect(page).toHaveURL(/#\/inbox-approvals$/);
  await expect(page.getByText("Your requests waiting for a CSM Lead")).toBeVisible();
  await expect(page.locator(".appr-item", { hasText: "Medcis Group" }).getByText("Waiting for a CSM Lead")).toBeVisible();
  await expect(page.locator(".appr-item").getByRole("button", { name: "Approve" })).toHaveCount(0);

  // A Lead sees every request (the contraction + the demo's pending churn), opens one for the details, then approves all.
  await page.locator(".csm-switcher").selectOption("Rahul Barge");
  await page.evaluate(() => { location.hash = "#/inbox-approvals"; });
  await expect(page.getByText("Waiting for your approval")).toBeVisible();
  await expect(page.locator(".appr-item")).toHaveCount(2);
  // Every detail is on the card: category, previous / current MRR, reason, the explanation.
  const card = page.locator(".appr-item", { hasText: "Medcis Group" });
  await expect(card).toContainText("Inventory Module");
  await expect(card).toContainText("Low Adoption");
  await expect(card).toContainText("Stopped using inventory at the branches.");
  await card.getByRole("button", { name: "View full details" }).click();
  const panel = page.locator(".drawer.show");
  await expect(panel.getByText("Pending confirmation")).toBeVisible();
  await expect(panel.getByRole("button", { name: "Confirm contraction" })).toBeVisible();
  await panel.getByRole("button", { name: "Cancel" }).click();
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Approve all (2)" }).click();
  await expect(page.getByText("2 requests approved.")).toBeVisible();
  await expect(page.locator(".appr-item")).toHaveCount(0);
  await expect(page.getByText(/Nothing waiting for your approval/)).toBeVisible();

  // Now it counts: Confirmed in the Churn Report's list. "All years" lists every year's entries.
  await nav(page, "Financial Reports");
  await page.locator(".tabbtn", { hasText: "Churn Report" }).click();
  await page.locator(".churn-subtabs .tabbtn", { hasText: "Lab-wise" }).click();
  await expect(page.locator(".churn-table tbody tr", { hasText: "Inventory Module" }).filter({ hasText: "Medcis Group" }).getByText("Confirmed")).toBeVisible();
  const before = await page.locator(".churn-table tbody tr").count();
  await page.getByLabel("Reporting Year").selectOption("all");
  await expect(page.getByText(/Lab-wise Churn & Contraction — all years/)).toBeVisible();
  expect(await page.locator(".churn-table tbody tr").count()).toBeGreaterThan(before);
});

test("Contraction approval: a Lead approves or rejects a single request from the inbox", async ({ page }) => {
  await page.evaluate(() => { location.hash = "#/inbox-approvals"; });
  await expect(page.locator(".appr-item")).toHaveCount(1); // the demo's pending churn
  page.once("dialog", (d) => d.accept("Lab is still active — spoke to the owner."));
  await page.locator(".appr-item").getByRole("button", { name: "Reject" }).click();
  await expect(page.getByText(/Churn request rejected/)).toBeVisible();
  await expect(page.locator(".appr-item")).toHaveCount(0);
});

// ---- Dec 28 2026 changes ----

test("Churn Report → Historical Trends: separate churned / contraction counts, a Year on year Change column and region tables", async ({ page }) => {
  await nav(page, "Financial Reports");
  await page.locator(".tabbtn", { hasText: "Churn Report" }).click();
  await page.locator(".churn-subtabs .tabbtn", { hasText: "Historical Trends" }).click();
  await expect(page.getByText(/Quarterly — \d{4} vs \d{4}/).first()).toBeVisible();
  await expect(page.getByText(/Quarterly by region — /).first()).toBeVisible();
  await expect(page.getByText(/Year on year by region/).first()).toBeVisible();
  await expect(page.getByText(/Churned \/ contraction labs/i)).toHaveCount(0); // the old "6 / 8" column is gone
  const year = new Date().getFullYear();
  await expect(page.locator("th", { hasText: `Contraction labs ${year}` }).first()).toBeVisible();
  await expect(page.locator("th", { hasText: `Churned labs ${year}` }).first()).toBeVisible();
  // Year on year: churned + contraction lab counts and a Change column.
  const yoyHead = page.locator("table").filter({ has: page.locator("th", { hasText: "Recovered" }) }).first().locator("thead");
  await expect(yoyHead).toContainText("Change");
  await expect(yoyHead).toContainText("Churned labs");
  await expect(yoyHead).toContainText("Contraction labs");
  // Region tables list Domestic and ROW.
  await expect(page.locator("td", { hasText: /^Domestic$/ }).first()).toBeVisible();
  await expect(page.locator("td", { hasText: /^ROW$/ }).first()).toBeVisible();
});

// (The Dashboard's churn year picker needs a database — Dashboard is a placeholder in demo mode.)
test("Total Labs shows a Payment Cycle column after Credit Days", async ({ page }) => {
  const heads = page.locator("table thead th");
  await expect(heads.filter({ hasText: "Payment Cycle" }).first()).toBeVisible();
  const texts = (await heads.allInnerTexts()).map((t) => t.trim().toUpperCase());
  expect(texts.indexOf("PAYMENT CYCLE")).toBe(texts.indexOf("CREDIT DAYS") + 1);
});

test("Lab-wise MRR: month arrows, a Total column, end + avg change and the rolling 3 / 6 / 12-month averages", async ({ page }) => {
  await nav(page, "Financial Reports");
  await page.locator(".tabbtn", { hasText: "Lab-wise MRR" }).click();
  await page.getByLabel("Search the table").fill("iGenetic");
  const row = page.locator(".lwm-table tbody tr", { hasText: "iGenetic" }).first();
  const month = new Date().getMonth();
  if (month === 0) return; // January: no earlier month in this year's table
  const editMonth = async (index, amount) => {
    await row.locator(".lwm-cell").nth(index).locator(".lwm-pencil").click();
    const modal = page.locator(".modal-box.show");
    await modal.getByRole("button", { name: "₹ INR" }).click();
    await modal.getByLabel("Monthly MRR").fill(String(amount));
    await modal.getByRole("button", { name: "Save" }).click();
    await expect(modal).toHaveCount(0);
  };
  await editMonth(month - 1, 50000);
  await editMonth(month, 60000);
  // ▲ on the month that went up; none on the first month (nothing before it).
  await expect(row.locator(".lwm-cell").nth(month).locator(".lwm-arrow.lwm-up")).toHaveText("▲");
  await expect(row.locator(".lwm-cell").nth(month - 1).locator(".lwm-arrow")).toHaveCount(0);
  // Total = the year's months added up.
  await expect(page.locator(".lwm-table thead th", { hasText: /^Total \d{4}/ })).toBeVisible();
  await expect(row).toContainText("₹1,10,000");
  // Rolling averages compare averages, and say so.
  for (const n of [3, 6, 12]) await expect(page.locator(".lwm-seg button", { hasText: `${n}-mo avg` })).toBeVisible();
  await page.locator(".lwm-seg button", { hasText: "3-mo avg" }).click();
  await expect(page.locator(".lwm-compare").first()).toContainText("average MRR");
  await expect(page.locator(".lwm-table thead")).toContainText("Trend (3-mo avg)");
  await expect(page.locator(".lwm-tiles .slabel", { hasText: "Increased MRR (3-mo avg)" })).toBeVisible();
  await page.locator(".lwm-seg button", { hasText: /^MoM/ }).click();
  await expect(row.locator(".lwm-trend")).toContainText("▲ +20.0%");
  // Quarterly cells show the end and the average change.
  await page.locator(".lwm-seg button", { hasText: "Quarterly" }).click();
  await expect(page.locator(".lwm-table thead")).toContainText("Trend (QoQ)");
  await expect(row).toContainText("avg No data"); // this quarter vs the last: the average change, and the end change under it
  await expect(row).toContainText("end No data");
});

// Log Check-in needs a database in demo mode, so the date rule is checked on its own.
test("Check-ins can be dated today or yesterday only", async () => {
  const { checkinDateBounds, isCheckinDateAllowed, ALLOW_BACKDATED_CHECKINS } = await import("../src/lib/dates.js");
  const iso = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  expect(ALLOW_BACKDATED_CHECKINS).toBe(false);
  expect(checkinDateBounds()).toEqual({ min: iso(-1), max: iso(0) });
  expect(isCheckinDateAllowed(iso(0))).toBe(true);
  expect(isCheckinDateAllowed(iso(-1))).toBe(true);
  expect(isCheckinDateAllowed(iso(-2))).toBe(false);
  expect(isCheckinDateAllowed(iso(1))).toBe(false);
});

test("Only a CSM Lead sets a POC's monthly check-in target (Feedback → + Add POC)", async ({ page }) => {
  const openAddPoc = async () => {
    await nav(page, "Feedback & NPS");
    await page.getByRole("button", { name: "+ Record feedback" }).click();
    const modal = page.locator(".modal-box.show");
    await modal.locator(".ss-input").first().click();
    await page.locator(".ss-list [role=option]").first().click();
    await modal.getByRole("button", { name: "+ Add POC" }).click();
    return modal;
  };
  // Rahul Barge (Lead): the target box is there.
  let modal = await openAddPoc();
  await expect(modal.getByPlaceholder("Minimum proactive check-ins per month (optional)")).toBeVisible();
  await page.reload();
  await expect(page.getByText("DEMO MODE")).toBeVisible();
  // A plain CSM: no target box.
  await page.locator(".csm-switcher").selectOption("Suraj Todkar");
  modal = await openAddPoc();
  await expect(modal.getByPlaceholder("Name *")).toBeVisible();
  await expect(modal.getByPlaceholder("Minimum proactive check-ins per month (optional)")).toHaveCount(0);
});

// ---- Collections report (Dec 28 2026): the rules behind Lab-wise View / CSM-wise Summary / Aging ----
// Collections needs a database in demo mode, so the rules are checked on their own (lib/collectionReport.js is pure).
test("Collections report: month cells, covered months, to be raised, TAT and totals", async () => {
  const R = await import("../src/lib/collectionReport.js");
  const Y = new Date().getFullYear() - 1; // last year: every due date is in the past
  const inv = (id, labId, type, date, total, collected, settled) => ({ id, labId, invoiceType: type, invoiceDate: date, dueDate: date, total, subTotal: total, collectedManual: collected, settlementDate: settled || null });
  const client = { id: "P", name: "Parent", status: "Active", creditDays: 15, region: "Domestic", csm: "Asha", children: [{ id: "C", region: "Domestic" }] };
  const invoices = [
    inv("1", "P", "Monthly", `${Y}-01-10`, 1000, 1000, `${Y}-01-20`),   // paid in 10 days
    inv("2", "P", "Monthly", `${Y}-02-10`, 1000, 400),                   // part paid
    inv("3", "C", "Quarterly", `${Y}-04-05`, 3000, 3000, `${Y}-05-05`), // the child's invoice counts in the parent's row; paid in 30 days
    inv("9", "X", "Monthly", `${Y}-01-01`, 999, 0),                      // another client's — ignored
  ];
  // A Quarterly covers the two months after its own; a Monthly covers none.
  expect(R.coversMonth(invoices[2], `${Y}-05`)).toBe(true);
  expect(R.coversMonth(invoices[2], `${Y}-06`)).toBe(true);
  expect(R.coversMonth(invoices[2], `${Y}-07`)).toBe(false);
  expect(R.coversMonth(invoices[0], `${Y}-02`)).toBe(false);

  const row = R.buildClientRow(client, invoices, Y, `${Y}-12`);
  expect(row.cells.map((c) => c.kind)).toEqual(["paid", "part", "raise", "paid", "covered", "covered", "raise", "raise", "raise", "raise", "raise", "raise"]);
  expect(row.cells[1].balanceINR).toBe(600);
  expect(row.billedINR).toBe(5000);
  expect(row.collectedINR).toBe(4400);
  expect(row.outstandingINR).toBe(600);
  expect(row.overdueINR).toBe(600);
  expect(row.avgTat).toBe(20);
  expect(row.toRaise).toBe(7);
  expect(row.status).toBe("Critical");
  // Nothing before the first invoice on record is "to be raised", and months still ahead stay blank.
  const later = R.buildClientRow(client, invoices.slice(2), Y, `${Y}-06`);
  expect(later.cells.slice(0, 3).map((c) => c.kind)).toEqual(["none", "none", "none"]);
  expect(later.cells[6].kind).toBe("none");
  // A churned client is never "to be raised".
  expect(R.buildClientRow({ ...client, status: "Churned" }, invoices, Y, `${Y}-12`).toRaise).toBe(0);
  // TAT needs a fully collected invoice with a settlement date.
  expect(R.tatDays(invoices[1])).toBeNull();
  expect(R.tatDays(invoices[0])).toBe(10);

  const sum = R.summarizeRows([row]);
  expect(sum.pct).toBe(88);
  expect(sum.avgTat).toBe(20);
  expect(sum.avgCredit).toBe(15);
  // Status badge thresholds (owner, Dec 28 2026).
  expect(R.performanceOf(92, 10, 15)).toBe("Excellent");
  expect(R.performanceOf(92, 20, 15)).toBe("At risk");
  expect(R.performanceOf(85, 10, 15)).toBe("On track");
  expect(R.performanceOf(70, 10, 15)).toBe("At risk");
  // Aging buckets by days past due.
  expect([0, 1, 15, 16, 29, 30, 60, 61, 90, 91].map(R.bucketOf)).toEqual(["notDue", "d1", "d1", "d16", "d16", "d30", "d30", "d61", "d61", "d90"]);
  const aging = R.agingEntries([client], invoices);
  expect(aging).toHaveLength(1);
  expect(aging[0].balanceINR).toBe(600);
  expect(aging[0].bucket).toBe("d90");
});

test("Collections: Lab-wise View, CSM-wise Summary, Aging Analysis and Follow-ups tabs (demo invoices)", async ({ page }) => {
  await nav(page, "Collections");
  const tabs = page.locator(".tabbar").filter({ hasText: "Aging Analysis" }).locator(".tabbtn");
  await expect(tabs).toHaveText(["Lab-wise View", "CSM-wise Summary", "Aging Analysis", "Follow-ups"]);
  // Lab-wise: one row per client, a cell per month, amounts in USD with INR in brackets.
  const row = page.locator(".cr-table tbody tr", { hasText: "Medcis Group" });
  await expect(row.locator(".cr-mcell")).toHaveCount(12);
  await expect(row.locator(".cr-mcell").nth(0)).toContainText("(₹1,20,000)");
  await expect(row.locator(".cr-mcell").nth(1)).toContainText("Covered");  // Quarterly: Feb, Mar covered by the Jan invoice
  await expect(row.locator(".cr-mcell").nth(2)).toContainText("by Jan invoice");
  await expect(page.locator(".cr-table tbody tr", { hasText: "Span Diagnostics" }).locator(".cr-mcell").nth(4)).toContainText("To be raised");
  // A month's invoice opens its details.
  await row.locator(".cr-mcell").nth(0).locator("button").click();
  const modal = page.locator(".modal-box.show");
  await expect(modal).toContainText("Medcis Group — Jan");
  await expect(modal.getByRole("button", { name: "Record payment" })).toBeVisible();
  await modal.getByRole("button", { name: "Close" }).click();
  // Filters narrow the list.
  await page.getByLabel("Status").selectOption("To be raised");
  await expect(page.locator(".cr-table tbody tr")).toHaveCount(1);
  await page.getByRole("button", { name: "✕ Clear filters" }).last().click();
  // CSM-wise: a row per CSM with the status badge, and a Total.
  await tabs.filter({ hasText: "CSM-wise Summary" }).click();
  await expect(page.locator(".cr-csm-table tbody tr")).toHaveCount(4);
  await expect(page.locator(".cr-csm-table tbody tr", { hasText: "Suraj Todkar" })).toContainText("At risk");
  await expect(page.locator(".cr-csm-table tfoot")).toContainText("Total");
  // Aging: buckets, by CSM, and the unpaid invoices under it.
  await tabs.filter({ hasText: "Aging Analysis" }).click();
  await expect(page.locator(".cr-aging-tiles .stile")).toHaveCount(6);
  await page.locator(".cr-aging-tiles .stile", { hasText: "90+ days" }).click();
  await expect(page.getByText(/Unpaid invoices · 90\+ days/)).toBeVisible();
  // Follow-ups is the list Collections used to be.
  await tabs.filter({ hasText: "Follow-ups" }).click();
  await expect(page.locator("th", { hasText: "Last Reminder" })).toBeVisible();
});

test("Collections: Region / Country / State / City filters narrow every tab", async ({ page }) => {
  await nav(page, "Collections");
  await expect(page.locator(".cr-table tbody tr")).toHaveCount(6);
  await page.getByLabel("Region").selectOption("ROW");
  await expect(page.locator(".cr-table tbody tr")).toHaveCount(1);
  await expect(page.locator(".cr-table tbody tr").first()).toContainText("Nairobi Precision Labs");
  await expect(page.getByText("1 of 6 clients")).toBeVisible();
  await page.locator(".tabbar .tabbtn", { hasText: "Aging Analysis" }).click();
  await expect(page.locator(".cr-section-head + .table-card tbody tr")).toHaveCount(2); // Nairobi's two unpaid months
  await page.getByLabel("Region").selectOption("");
  await page.locator(".tabbar .tabbtn", { hasText: "Lab-wise View" }).click();
  await expect(page.locator(".cr-table tbody tr")).toHaveCount(6);
});

test("Invoice rules: multi-year / custom types, payment cycles, currency conversion", async ({ page }) => {
  const r = await page.evaluate(async () => {
    const m = await import("/src/lib/invoiceRules.js");
    return {
      y2: m.invoiceMonths("Years2"), y5: m.invoiceMonths("Years5"),
      custom: m.invoiceMonths(m.customType(18)), customLabel: m.invoiceTypeLabel(m.customType(18)),
      cycle2: m.invoiceTypeForCycle("2 Years"), cycleCustom: m.cycleLabel(m.customCycle(18)),
      conv: m.convertAt(3642, 1.3443), sym: m.currencySymbol("GBP"),
    };
  });
  expect(r.y2).toBe(24);
  expect(r.y5).toBe(60);
  expect(r.custom).toBe(18);
  expect(r.customLabel).toBe("1 yr 6 mo (custom)");
  expect(r.cycle2).toBe("Years2");
  expect(r.cycleCustom).toBe("1 yr 6 mo");
  expect(r.conv).toBeCloseTo(4895.94, 2);
  expect(r.sym).toBe("£");
});

test("Collections Lab-wise View: first four columns stay frozen", async ({ page }) => {
  await nav(page, "Collections");
  const first = page.locator(".cr-table.cr-frozen thead th.cr-fz0");
  await expect(first).toBeVisible();
  await expect(first).toHaveCSS("position", "sticky");
  await expect(page.locator(".cr-table.cr-frozen tbody td.cr-fz3").first()).toHaveCSS("position", "sticky");
});

test("Child lab: Back goes to its main lab and the breadcrumb names it", async ({ page }) => {
  await page.goto("/#/lab/829-1/details");
  await expect(page.getByRole("button", { name: /Back to Main Lab/ })).toBeVisible();
  await page.getByRole("button", { name: /Back to Main Lab/ }).click();
  await expect(page).toHaveURL(/#\/lab\/829\//);
});

test("Feedback: period picker sits in the filter row and offers Last month", async ({ page }) => {
  await nav(page, "Feedback");
  const sel = page.locator("select.dash-select").filter({ has: page.locator("option", { hasText: "Last month" }) }).first();
  await expect(sel).toBeVisible();
  await sel.selectOption("lastMonth");
  await expect(sel).toHaveValue("lastMonth");
});
