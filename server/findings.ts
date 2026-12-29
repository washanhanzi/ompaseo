import type {
  Finding,
  Goal,
  Gap,
  Review,
  Verdict,
  IndexedEvidence,
} from "./model.ts";
import { currentPhase } from "./phases.ts";
import { currentEvidence } from "./model.ts";

export function unresolved(g: Goal) {
  return g.findings.filter((f) => f.revision === g.revision && !f.verifiedBy);
}

// Retrying a task can supersede its checks and those of downstream tasks.
// Revisit earlier checkpoints at integration, when their criteria are in scope.
export function reopenSuperseded(g: Goal) {
  const verified = g.findings.filter(
    (f) => f.revision === g.revision && f.verifiedBy,
  );
  if (!verified.length) return;
  const current = new Set(currentEvidence(g).map((e) => e.id));
  const phase = currentPhase(g);
  const reviews = new Map(g.reviews.map((r) => [r.id, r]));
  for (const f of verified) {
    if (phase && !phase.criteria.includes(f.latest.criterion)) continue;
    const resolution = reviews
      .get(f.verifiedBy!)
      ?.verdict?.resolutions?.find((r) => r.id === f.id);
    if (resolution && current.has(resolution.evidenceId)) continue;
    delete f.verifiedBy;
    f.superseded = true;
    f.evidenceFloor = g.evidence.length;
  }
}

function matches(f: Finding, e: IndexedEvidence) {
  return (
    e.regression?.findingId === f.id &&
    e.criterion === f.latest.criterion &&
    e.goalRevision === f.revision &&
    Number(e.id.slice(1)) > f.evidenceFloor
  );
}

export function findingSummary(g: Goal, evidence = currentEvidence(g)) {
  return unresolved(g).map((f) => {
    const proof = evidence.findLast((e) => matches(f, e));
    const assigned = g.attempts.some(
      (a) =>
        f.attempts.includes(a.id) &&
        ["running", "queued", "unknown"].includes(a.status),
    );
    return {
      ...f.latest,
      id: f.id,
      reports: f.reports.length,
      attempts: f.attempts.length,
      original: f.reports.length > 1 ? f.original : undefined,
      status: assigned
        ? "ASSIGNED"
        : proof?.regression?.dispute
          ? "DISPUTED"
          : proof
            ? "FIX_CLAIMED"
            : f.superseded || f.reports.length > 1
              ? "REOPENED"
              : "OPEN",
      evidenceId: proof?.id,
    };
  });
}

// Apply nothing until all resolutions and references in this verdict agree.
export function recordFindings(g: Goal, review: Review, result: Verdict) {
  const open = unresolved(g);
  const addressed = new Set<string>();
  for (const resolution of result.resolutions ?? []) {
    const f = open.find((f) => f.id === resolution.id);
    const e = review.snapshot.evidence.find(
      (e) => e.id === resolution.evidenceId,
    );
    if (!f || !e || !matches(f, e) || addressed.has(f.id)) return false;
    addressed.add(f.id);
  }
  if (result.verdict === "PASS" && open.some((f) => !addressed.has(f.id)))
    return false;
  const gaps = result.verdict === "REWORK" ? result.findings : [];
  const updates = new Map<Gap, Finding | undefined>();
  const seen = new Set<string>();
  for (const gap of gaps) {
    if (
      review.snapshot.phase &&
      !review.snapshot.criteria.includes(gap.criterion)
    )
      return false;
    const prior = g.findings.find(
      (f) =>
        f.revision === g.revision &&
        (gap.id
          ? f.id === gap.id
          : f.latest.criterion === gap.criterion &&
            (f.latest.gap === gap.gap || f.original.gap === gap.gap)),
    );
    if (gap.id && (!prior || prior.latest.criterion !== gap.criterion))
      return false;
    if (prior) {
      if (seen.has(prior.id) || addressed.has(prior.id)) return false;
      seen.add(prior.id);
    }
    updates.set(gap, prior);
  }
  for (const f of open)
    if (addressed.has(f.id)) {
      f.verifiedBy = review.id;
      delete f.superseded;
    }
  const previous = g.reviews.findLast(
    (r) =>
      r.snapshot.revision === g.revision &&
      !r.invalid &&
      (r.advice || r.verdict),
  );
  const lastDesign = g.reviews.findLastIndex((r) => !!r.advice);
  const sinceDesign = new Set(g.reviews.slice(lastDesign + 1).map((r) => r.id));
  for (const [gap, prior] of updates) {
    const f: Finding = prior ?? {
      id: "F" + (g.findings.length + 1),
      revision: g.revision,
      original: gap,
      latest: gap,
      attempts: [],
      reports: [],
      evidenceFloor: 0,
    };
    if (!prior) g.findings.push(f);
    gap.id = f.id;
    gap.mechanism ??= f.latest.mechanism;
    f.latest = gap;
    f.reports.push(review.id);
    f.evidenceFloor = g.evidence.length;
    const regression = !!f.verifiedBy;
    delete f.verifiedBy;
    const related =
      gap.mechanism &&
      previous?.verdict?.verdict === "REWORK" &&
      previous.verdict.findings.some(
        (other) => other.mechanism === gap.mechanism,
      );
    if (
      regression ||
      related ||
      f.reports.filter((id) => sinceDesign.has(id)).length >
        (g.config.designAfter ?? 2)
    )
      g.designPending = true;
  }
  return true;
}
