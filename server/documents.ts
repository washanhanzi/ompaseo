import { join } from "node:path";
import { currentEvidence, type Goal, type Plan } from "./model.ts";
import { currentPhase } from "./phases.ts";
import { occupied } from "./scheduler.ts";
import { findingSummary } from "./findings.ts";

export function documentDirectory(g: Goal, revision = g.revision) {
  return join(g.config.home, "goals", g.id, "r" + revision);
}

export function phaseFile(index: number) {
  return "PHASE-" + (index + 1) + ".md";
}

const generated = ["REQUEST.md", "STATUS.md", "CRITERIA.md", "DECISIONS.md"];

// Notes are the only editable part of a page. Validate the entire batch before
// accepting any of the plan, including edits accompanying new checkpoints.
export function documentError(g: Goal, plan: Plan) {
  const phases = plan.phases ?? g.phases;
  for (const { id } of plan.documents ?? []) {
    if (generated.includes(id)) return id + " is maintained by the daemon.";
    if (id.startsWith("PHASE-") && !phases?.some((_, i) => phaseFile(i) === id))
      return "Unknown phase page " + id;
  }
}

export function updateDocuments(
  g: Goal,
  updates: NonNullable<Plan["documents"]>,
) {
  const notes = (g.notes ??= {});
  for (const { id, markdown, append } of updates)
    notes[id] = append && notes[id] ? notes[id] + "\n\n" + markdown : markdown;
}

function link(id: string) {
  return "[" + id + "](" + id + ")";
}

function section(title: string, lines: string[]) {
  return lines.length ? ["", "## " + title, "", ...lines] : [];
}

function page(...lines: string[]) {
  return lines.join("\n") + "\n";
}

// The same state produces the local Markdown and paged remote reads. Keep
// long reports and checks behind record IDs, including on automatic review.
export function documents(g: Goal): Record<string, string> {
  const notes = g.notes ?? {};
  const pages: Record<string, string> = { ...notes };
  const active = g.phaseIndex ?? 0;
  const ids = new Map(g.criterionIndex.map((c) => [c.text, c.id]));
  const evidence = currentEvidence(g);
  const byCriterion = new Map(g.criteria.map((text) => [text, [] as string[]]));
  for (const entry of evidence)
    byCriterion.get(entry.criterion)?.push(entry.id);
  const criteria = (items: string[]) =>
    items.map((text) => {
      const refs = byCriterion.get(text) ?? [];
      return (
        "- " +
        ids.get(text) +
        " " +
        text +
        (refs.length ? " (" + refs.join(", ") + ")" : "")
      );
    });
  const tasks = g.attempts.filter((a) => a.revision === g.revision);
  const reviews = g.reviews.filter(
    (r) =>
      !r.invalid &&
      r.snapshot.revision === g.revision &&
      (r.verdict || r.advice),
  );
  const phaseLinks = (g.phases ?? []).map(({ name, criteria: items }, i) => {
    const file = phaseFile(i);
    const status = i < active ? "PASS" : i === active ? "Current" : "Planned";
    const review = reviews.findLast(
      (r) => r.snapshot.phase === name && r.verdict,
    );
    pages[file] = page(
      "# " + name,
      "",
      status + (review ? " · Review " + review.id : ""),
      ...section("Criteria and current evidence", criteria(items)),
      ...section("Notes", notes[file] ? [notes[file]] : []),
      ...section(
        "Assignments",
        tasks
          .filter((a) => a.phaseIndex === i)
          .map(
            (a) =>
              "- " +
              a.taskId +
              " " +
              a.task +
              " (" +
              (a.outcome ?? a.status) +
              ")" +
              (a.result ? "\n\n" + a.result : ""),
          ),
      ),
    );
    return "- " + link(file) + " " + status + " · " + name;
  });
  const questions = g.questions.filter(
    (q) => q.revision === g.revision && !q.invalid && !q.deliveryTurnId,
  );
  const findings = findingSummary(g, evidence);
  const pinned = new Set(g.pinnedDecisions);
  const latest = reviews.at(-1);
  pages["REQUEST.md"] = page(
    "# Original request",
    "",
    g.request,
    ...g.amendments.flatMap((text, i) =>
      section("Amendment " + (i + 1), [text]),
    ),
  );
  pages["CRITERIA.md"] = page(
    "# Criteria and current evidence",
    "",
    ...criteria(g.criteria),
  );
  pages["DECISIONS.md"] = page(
    "# Decisions",
    ...g.decisions.flatMap((d, i) => {
      const id = "D" + (i + 1);
      return section(id + (pinned.has(id) ? " (pinned)" : ""), [d]);
    }),
  );
  pages["STATUS.md"] = page(
    "# Execution · revision " + g.revision,
    "",
    "Automatic review " +
      !!g.reviewWhenComplete +
      " · Scoped rework " +
      !!g.allowScopedRework,
    ...(g.wake ? ["Scheduled check " + JSON.stringify(g.wake)] : []),
    ...(latest
      ? [
          "Latest review " +
            latest.id +
            " " +
            (latest.verdict?.verdict ?? "design advice"),
        ]
      : []),
    ...section(
      "Pending questions",
      questions.map((q) => "- " + JSON.stringify(q)),
    ),
    ...section(
      "Open findings",
      findings.map((f) => "- " + JSON.stringify(f)),
    ),
    ...section(
      "Queued jobs",
      g.backlog.map((j) => "- " + j.taskId + " " + j.task),
    ),
    ...section(
      "Tasks (use get_task for details)",
      g.tasks
        .filter(
          (t) =>
            occupied(t) ||
            (t.revision === g.revision &&
              !["completed", "verified", "reported"].includes(t.status)),
        )
        .map(
          (t) => "- " + t.id + " " + t.status + " " + t.task + " · " + t.owner,
        ),
    ),
    ...section("Skills", Object.keys(g.skillInstructions)),
  );
  const other = Object.keys(notes).filter(
    (id) => id !== "PLAN.md" && !id.startsWith("PHASE-"),
  );
  const focus = currentPhase(g)
    ? link(phaseFile(active))
    : g.phases
      ? "Final integration"
      : link("CRITERIA.md");
  pages["PLAN.md"] = page(
    "# Goal " + g.id + " · revision " + g.revision,
    "",
    "Current work · " + focus + " · " + g.status,
    "",
    generated
      .filter((id) => id !== "STATUS.md")
      .map(link)
      .join(" · "),
    "",
    link("STATUS.md") +
      " · " +
      questions.length +
      " pending questions · " +
      findings.length +
      " open findings · " +
      g.tasks.length +
      " tasks",
    ...(pinned.size ? ["Pinned decisions " + [...pinned].join(", ")] : []),
    ...section("Plan", notes["PLAN.md"] ? [notes["PLAN.md"]] : []),
    ...section(
      "References",
      other.map((id) => "- " + link(id)),
    ),
    ...section("Phases", phaseLinks),
    ...section(
      "Superseded revisions",
      Object.keys(g.archivedDocuments ?? {}).map(
        (r) => "- [r" + r + "/PLAN.md](../r" + r + "/PLAN.md)",
      ),
    ),
  );
  return pages;
}

export function readDocument(g: Goal, id: string) {
  const prior = /^r([1-9]\d*)\/(.+)$/.exec(id);
  const pages = prior ? g.archivedDocuments?.[Number(prior[1])] : documents(g);
  const file = prior?.[2] ?? id;
  if (pages && Object.hasOwn(pages, file)) return pages[file];
}
