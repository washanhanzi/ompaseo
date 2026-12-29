# Goal inbox for Paseo

Open **Goal inbox** in the Paseo sidebar. Describe the outcome, choose an orchestrator and host, then select **Choose project directory**. Browse folders or paste an absolute path on that host and press Enter to open it. Select **Use directory** and check the path below the composer before dispatching. You can choose a folder that has never been opened in Paseo.

Goal inbox saves the unfinished goal text, project directory and **Existing folder** or **New worktree** choice on the daemon for each orchestrator and host. Reopening the inbox restores the last pair and its draft. Switching to another pair loads its own draft. A successful dispatch clears the text and keeps the folder and mode for the next goal. A failed dispatch preserves the draft. Other clients authorized on this daemon can read these drafts.

Set **Provider**, **Model**, **Thinking level** and **Access** separately for **Coordinator**, **Workers** and **Verifier**. All workers on a goal share the Workers settings. The orchestrator supplies the starting models, and Paseo supplies the choices available on the selected host. Changing providers resets the model, thinking level and access for that role. Changing models resets the thinking level. Search long model lists by name or ID.

Goal inbox automatically saves each role you change for the selected orchestrator and host, even before dispatch. These choices apply across project directories and connected devices, including any elevated access you select. **Reset roles** clears the saved choices for this pair and restores the orchestrator and provider defaults. Existing goals keep their original settings for retries and recovery.

Codex starts with **Read-only** for the coordinator and verifier and **Workspace write** for workers. Selecting a Paseo access mode replaces those sandbox and approval settings for that role. Check the permissions before dispatch, especially for the verifier.

Choose where the goal should run.

- **Existing folder** uses the selected directory directly. Two goals in the same folder share files, including uncommitted changes.
- **New worktree** asks Paseo to create a separate Git checkout from the selected repository. Paseo chooses the base and branch using its defaults. Commit any project instructions or skills that the new checkout needs.

For an existing local directory, enter any additional Git checkout roots as absolute paths, one per line. The daemon resolves these paths at dispatch. Include only repositories intended for this goal. Tracking leaves provider permissions unchanged. Additional roots are unavailable for remote and worktree goals.

**Dispatch goal** creates a new standard Paseo workspace on the selected host. The workspace title comes from the goal. The coordinator, workers and verifier run together there, with access to the checkout's `AGENTS.md`, skills and settings. Provider trust rules and the selected access settings still apply. Use **Open workspace** on the goal or find it in the Paseo sidebar. You can close the app after dispatch. Keep the Linux daemon running.

Look for **🎯 Coordinator**, **🎯 Worker 1** and **🎯 Verifier 1** in the agent tabs. Each title ends with the first eight characters of the goal ID. Workers and verifiers are numbered within each goal. On hosts running the plugin, managed agents also show a **Goal inbox** pill above the composer. It displays the role even after a rename. Press it to open the inbox. Ordinary agents in the same workspace stay unmarked.

In managed agent chats, Goal inbox summarizes prompts, plans, worker reports and verdicts. It shows questions, dependencies and review findings in plain language and flags malformed plans. Worker reports show the outcome used by the scheduler. Select a heading to see details such as checks and concerns, then select **Show original** to read the exact prompt or JSON reply. This works for saved conversations too. The daemon still receives the original messages.

The coordinator decides what to handle directly and what to delegate. It can edit the project when its access permits and no worker assignments are outstanding. Read-only coordinators delegate changes. The daemon schedules the requested jobs and collects their reports. A fresh verifier inspects the result even when the coordinator handles everything directly. Only a validated PASS can close a goal. Expand a goal under **Active goals** or **History** to see activity, the verdict and evidence. The expanded view shows phase progress, worker attempts, independent and design review counts, recurring findings, stalls and tracked Git roots. Select **Show findings** for reproduction details, proposed corrections and verified resolutions. Local cancellations with recorded changes include a **Show cancellation report** button. History, findings, cancellation and evidence load in pages of ten. Activity shows worker questions awaiting the coordinator and answers queued for delivery. The coordinator resolves worker questions and replans around blocked work autonomously. Provider permissions remain enforced by the named agent. Use **Amend** to change a goal. Direct edits to the files in the home do not change goal state.

**Pause** prevents new starts. An already running turn may finish. **Resume** reconciles saved progress before dispatching. **Cancel** is terminal and requests cancellation of outstanding owned turns. Failed stop requests remain on disk for retry.

## Setup

Use a trusted single-owner Linux daemon with plugins enabled, Paseo 0.23.0 or later, an authenticated Paseo provider on the destination host and Node 22.18+ for development. This local plugin runs unsandboxed with the daemon owner's privileges. Only allow trusted users to access the inbox and dispatch goals. Use dedicated target directories.

```sh
npm ci
npm run typecheck
npm test
paseo plugin install "$PWD"
paseo plugin ls ompaseo
```

After edits, typecheck and run `paseo plugin reload ompaseo`. Inspect failures with `paseo plugin logs ompaseo`. Keep this checkout in place. No registry, extra coordination service or profile parameter is required.

The plugin creates `$PASEO_HOME/ompaseo/homes.json` on first load. The default daemon home is `~/.paseo`. Each entry needs a unique name and an absolute home path on the Linux daemon. Edit the array and reload to configure future goals. Existing goals retain their saved configuration. Set each role to a `provider/model` available on the target host. If a configured model is unavailable, choose a replacement in the composer before dispatch.

```json
[
  {
    "name": "Personal",
    "home": "/home/frank/.paseo/ompaseo/personal",
    "coordinator": "codex/gpt-6.2-sol",
    "worker": "codex/gpt-6.2-sol",
    "verifier": "codex/gpt-6.2-sol",
    "settleMs": 5000,
    "silentMs": 1800000,
    "maxWorkers": 8,
    "maxStalls": 2
  }
]
```

The orchestrator home holds the goal records. Local coordinators also receive the home path to read its `AGENTS.md`, `skills/` and `references/`. Remote coordinators use the project on the selected host. The plugin does not copy the home to that host. The daemon mirrors the brief, criteria and evidence index into `goals/<id>/{brief,criteria,evidence}.json`. Keep homes separate from targets. The plugin rejects local directory overlap after resolving symlinks. The authoritative records live in `$PASEO_HOME/ompaseo/state/<id>.json`. Back them up as private data. They contain prompts, decisions, worker reports, evidence and verdicts. The plugin does not prune history automatically.

### Git tracking and cancellation

For local Git checkout roots, the daemon records the starting HEAD and dirty paths before work starts. Review fingerprints include all declared roots, their Git index entries and HEADs. Coordinator and worker reports can include `changes` entries with a repository, full commit IDs and relative files. The daemon saves these claims with the reporting turn and attempt. The home’s `brief.json` contains the baselines, reported changes and cancellation report.

Cancellation compares reachable commits and working-tree status after stop requests have succeeded. It lists interrupted assignments, pre-existing files, reported commits and unattributed work. Attribution is based on agent reports and may be incomplete, especially for interrupted work, history rewrites or simultaneous edits. It never resets files or changes the index. Old goals without baselines and remote goals do not have this Git comparison.

## Usage history

Goals run without a turn budget. The daemon ignores legacy `maxTurns` and remaining budget values, including for existing goals. Previously paused goals stay paused until you resume them. Silence, repeated rework without progress, invalid verdicts and permission checks still apply.

Expand an active goal or a goal in **History** to see scheduled turns by role. A coordinator can take many turns on one agent. Each new message scheduled by the orchestrator counts once, even when delivery needs retries. The total includes queued and voided turns. Use the per-turn phase to distinguish them from finished work.

Each orchestrator home mirrors `goals/<id>/usage.json` from the private goal state on startup and after changes. This command summarizes the default home, including older goals.

```sh
jq -s 'map({goalId, status, agents, scheduled,
  completed: ([.turns[] | select(.phase == "ended")] | length),
  rework: ([.turns[] | select(.verdict == "REWORK")] | length)
})' "${PASEO_HOME:-$HOME/.paseo}"/ompaseo/personal/goals/*/usage.json
```

- `history` records changes to status, reason, revision, scheduled turns and evidence. `turns` records agent and message IDs, role settings, task or review outcome, prompt bytes and lifecycle times. Daemon timestamps are Unix milliseconds. `sentAt` is the first observed delivery acknowledgement and `closedAt` is when the daemon observed completion or voided the turn. These can include polling delays.
- When the timeline is available, `receipt` includes provider turn ID, ISO timestamps for the user message and last activity, unique tool calls and final response bytes. `lastUsage` preserves the latest provider snapshot when the managed message is still the latest on its agent. Providers may report input, cached input, output, context size or cost in USD. Snapshots can be cumulative or cover only the latest model call. **Do not sum them as billed totals.**
- `summary` groups coordinator prompt and response bytes with sample counts, peak reported context use, session rotations, wake reasons, worker reuse, questions by task, lookups, rework and verified elapsed time. Each lookup page counts as one retrieval. For automatic corrections, compare `automaticRepairs.passed` against `automaticRepairs.reviewed` to avoid counting pending work as a failure.
- Missing fields mean unknown, including for older turns, interrupted work and unsupported provider metrics. Resuming a goal preserves its prior records. Back up the daemon state directory to keep this history. Where a one-time timeline backfill was performed, also preserve the adjacent `legacy-receipts.json`. Its `receipts` map uses the same turn IDs as `usage.json`. These are measurements for existing turns, so count each ID only once.

## How the loop works

- `server/reduce.ts` applies the coordinator’s plan. It accepts controls, observations, delivery acknowledgements and stop receipts. A goal, an attempt and an agent turn have separate lifetimes. The coordinator can request jobs, criteria, a timed check, or review. Workers can report outcomes, evidence, blockers and questions. Each role returns a final JSON object validated with Zod.
- `server/engine.ts` serializes each goal and saves state via a synced temporary file and atomic rename before sending. The pending turn includes the prompt and deterministic agent and message IDs. Recovery looks for the agent, queued message and paginated timeline receipt before replay. Creates reuse the idempotency key. Resumes reuse the message ID. A control arriving during observation takes priority. Run one plugin instance per daemon.
- `index.server.ts` owns scheduling. Local turn hooks, agent directory subscriptions, remote streams, host changes, startup and a 30-second recovery timer request reconciliation. Client subscriptions only display state. Ordinary polls make no model calls. The daemon coalesces overlapping polls, shares in-flight agent directory scans per host and skips unchanged mirror writes.
- Agents use representative inputs for acceptance checks. A stress test can block a goal when a requirement covers the tested limit or supported usage can trigger the failure. Otherwise agents record the observation separately and continue.
- The coordinator gets the original goal on its first turn. Follow-ups carry new reports and evidence, amendments, answers, timed checks or review findings. The daemon keeps execution records and project documents for recovery. Conversation rewind removes earlier coordinator messages from the Paseo tab. A daemon restart reuses the coordinator session when it still exists.
- Reports sent to the coordinator include evidence IDs, check counts when supplied, outstanding concerns and a summary. The verifier receives the actual evidence. Local coordinators can request details with `get_document`, `list_tasks`, `get_task`, `get_evidence`, `get_decision` and `get_review` when the host and provider allow plugin tools. The same requests work in a final JSON reply such as `{"inspect":{"tool":"get_evidence","id":"E1"}}` on any host. Continue a page with its `nextOffset` as `offset`.
- Coordinators can reference active criterion IDs, decision IDs such as `D1` in `job.decisions` and reusable skill names in `job.skillIds` from the plan's `skillInstructions` map. The daemon expands these before dispatch.
- Workers receive a self-contained assignment with a brief, scope, applicable criteria, checks and skill instructions. The coordinator must include relevant constraints and decisions in each job. The daemon omits the original goal, other assignments and project-wide criteria from worker prompts.
- Each logical task keeps an ID across attempts. Reports distinguish completed work from partial, blocked, failed and decision-dependent outcomes. Non-success outcomes wake the coordinator even when other workers are busy. The daemon records evidence with its source and goal revision. After an amendment, revalidate the work and submit evidence for the new revision. A retry supersedes earlier worker evidence unless the worker explicitly revalidates it. Changes to upstream tasks also invalidate dependent checks and require replanning. The previous evidence remains in history.
- A worker can use `ask_coordinator` or `report_blocker` during a turn. If tools are unavailable it can finish the turn with `{"question":"Which interface?","blocking":true}`. The coordinator uses `answer_question` or returns `{"answers":[{"questionId":"Q1","answer":"Use the existing interface."}]}`. Local plugin tools require a supported provider and host policy. The daemon records each question and answer before scheduling delivery. A worker may keep doing independent work in the meantime. Once its turn ends and all answers are available, the daemon resumes it for the complete report. A missing session gets a new copy of its assignment and answers. Unanswered questions prevent review. Amendments supersede outstanding questions.
- A plan can include up to 64 jobs. Assign each a `taskId` such as `T1` and specify `dependsOn` with earlier or later IDs from the graph. A dependent worker gets summaries for its direct prerequisites and starts only after they explicitly complete. Unknown references and cycles reject the plan. Failed prerequisites return affected tasks to the coordinator for replanning. `replacePending: true` discards unstarted jobs. Amendments also clear unstarted jobs.
- The daemon limits active workers per goal with `maxWorkers` (default 8). Use literal project-relative paths for disjoint scopes. Ambiguous and overlapping scopes run sequentially. This scheduling check does not enforce filesystem permissions.
- A retry of the same task in the same scope and goal revision reuses its idle worker. Use `fresh: true` on a job to start independently. Missing, failed, repeatedly unsuccessful or context-heavy sessions get a fresh assignment. Worker questions can span several turns in one attempt. A retry creates a separate attempt even when it reuses the agent.
- Routine reports wait until the last worker finishes. Amendments, failed turns and due checks can wake the coordinator earlier with any buffered reports.
- The reducer checks live descendants, background work, queues and scheduled wakes before review. An idle tree with unfinished work or an empty plan qualifies after settling. Explicit readiness skips the delay. Active work still wins. After prolonged silence a second timeline probe checks for movement before pausing.
- Every review has a fresh agent ID and frozen snapshot. The verifier receives the original goal, amendments, current criteria and indexed evidence matching those criteria. The daemon keeps superseded evidence and planning history on disk. The key includes goal, criteria and evidence revisions, latest task outcomes and the observed project directory digest. Agent IDs, clocks, chat and review activity are excluded. The adapter only accepts the response associated with the review's own message. PASS requires a finding and indexed evidence for every criterion. The verifier must independently compare those criteria to the original request.
- The coordinator may authorize `reviewWhenComplete: true` in its plan. When every current task explicitly reports completion and there are no outstanding concerns, the daemon goes directly to independent review. Notes on a completed assignment travel with its report and the coordinator assesses them together when the batch finishes. Failed or skipped checks still make a claimed completion partial and block its dependents. With `allowScopedRework: true`, the daemon can route one REWORK back to a single owner when every gap names the same task and matches its unique criterion ownership and exact file scope. The worker receives its original assignment and findings. A fresh verifier must still pass the result.
- Ambiguous or repeated REWORK returns specific gaps to the coordinator. An unchanged snapshot reuses the findings. Two consecutive returns without new evidence or changed local files pause by default. Three malformed or missing verdicts pause after fresh retries. Verifiers return only PASS or REWORK. A dependency returns to the coordinator with an actionable alternative. Legacy goals waiting on a decision re-enter planning on startup. Pausing, cancelling, amendments, new activity and changed snapshots invalidate pending reviews.

### Project documents and coordinator context

Each goal revision has a Markdown directory under `goals/<id>/r<revision>/` in the orchestrator home. Start at `PLAN.md`. It links to the active phase, supporting documents and superseded revisions. The coordinator can read code where a decision requires it. Workers handle implementation and a fresh verifier decides acceptance.

| File | Contents |
| --- | --- |
| `PLAN.md` | Coordinator's plan, current work, phase progress, pinned decision IDs and links |
| `PHASE-1.md`, `PHASE-2.md`, … | Phase criteria, notes, worker summaries, evidence references and checkpoint review ID |
| `DESIGN.md`, `PRINCIPLES.md` or other named pages | Coordinator-authored references created as needed |
| `REQUEST.md` | Original request and amendments |
| `STATUS.md` | Live tasks, queued work, pending questions, open findings and latest review ID |
| `CRITERIA.md`, `DECISIONS.md` | Active criteria with current evidence IDs and the decision log |

The coordinator updates notes in its normal JSON plans. It can also save documents alone and continue planning. This works with read-only project access. An example plan fragment follows.

```json
{
  "documents": [
    { "id": "PLAN.md", "markdown": "Build storage first, then expose the API." },
    { "id": "DESIGN.md", "markdown": "Keep the daemon as the single writer.", "append": true }
  ]
}
```

Use uppercase names starting with a letter, followed by letters, digits, underscores or hyphens, and the extension `.md`. A write replaces the coordinator's notes for that page unless `append` is true. The daemon owns the index, progress, phase results and four generated reference pages. It validates the entire plan before saving notes in the private state and mirroring the files. Direct edits to these mirrors will be overwritten. Amendments archive the previous revision and start a new plan.

A replacement coordinator starts with the location of the documents and the current event. It can read the plan and follow specific references without replaying prior conversations. On any host the coordinator or verifier can return `{"inspect":{"tool":"get_document","id":"PLAN.md"}}` alone. The daemon returns a Markdown page with an optional `nextOffset`. Pass that value as `offset` to continue. Use `r1/PLAN.md` for an archived revision. Verifier lookups stay in the same review and remain subject to snapshot validation. The request and amendments take precedence over notes.

The daemon resets coordinator context between phases, on a coordinator plan with `resetContext: true`, or at 70% measured occupancy. Resets take effect on the next coordinator turn. When the idle agent supports [conversation rewind](https://paseo.sh/docs/reference/sdk.md#change-a-running-agent) and its user messages all belong to the goal, the daemon clears that conversation and reuses the agent ID. This leaves files and other agents alone. If the provider rejects rewind, the timeline contains a manual message, or the session is unavailable, the daemon starts a new agent. It persists the next dispatch before attempting rewind and never rewinds on a delivery retry.

### Phase checkpoints

For phased requests the coordinator declares an ordered `phases` array with a unique name and exact criteria for each phase before scheduling work. The phases must cover the full goal. The daemon rejects jobs outside the active checkpoint. Each phase receives a fresh review of its own criteria and evidence. A phase PASS advances planning with clean coordinator context. The final checkpoint starts a separate integration review covering the full request. A validated integration PASS closes the goal directly. Integration defects return to a coordinator with clean context. Amendments reset checkpoints.

### Resolving review findings

Each REWORK gap receives a persistent ID such as `F1`. Use `job.findingIds` to send the original counterexample to a worker. Each correction needs a current evidence entry with `regression` containing `findingId`, `reproduction`, `result` and `preservation` for neighboring behavior. Include a `dispute` with contrary evidence when appropriate. A fresh verifier resolves a finding with its ID, the linked evidence ID and independent verification. Only a PASS that covers every criterion and all remaining findings can finish the goal. Reopened findings require fresh checks. Retrying a task reopens any finding whose proof the retry supersedes, including dependent checks. Earlier phase checks are reassessed at integration.

The daemon schedules an independent read-only design review when two consecutive reviews identify the same mechanism, a verified issue recurs or the same defect survives two corrections (configure the latter threshold with `designAfter`). The coordinator receives the cause, alternatives, recommendation and checks before planning the next correction. A design review cannot accept work. The evidence mirror retains the history.

## Design choices and limits

1. The installed 0.23.0 plugin types expose the SDK in handlers and hooks. The background loop uses the public Node client over the local owner socket recorded in `paseo.pid`. This transport depends on the daemon's local PID-file format. The release has no general plugin transaction store. Private JSON files let a single daemon process persist its outbox and state together.
2. A goal targets a host and a project directory. The picker reads folders on that host and checks the directory again at dispatch. Local paths resolve symlinks before selection. You can browse through ancestors of orchestrator homes and storage, but cannot select overlapping directories. The daemon saves the goal before creating a workspace, reuses the goal ID as the creation idempotency key and stores the returned workspace ID and directory before launching agents. Goals saved before this feature keep their original placement. The plugin creates each agent independently inside the workspace and records parentage itself. Use the inbox to pause or cancel a goal. Finishing or cancelling leaves its workspace available in Paseo.
3. Use `paseo host ls` to check daemon registrations. Connections configured only in a mobile or desktop app do not populate this list. Remote agent calls use `hosts.client(serverId)`. The picker uses a short-lived host channel for file explorer requests and accepts absolute paths on the destination, including Windows drive paths. A missing connection suspends decisions. The verifier runs on the same host as the artifacts. Remote evidence and relevant instructions cross hosts as prompt and result text. A remote stop uses archive for running agents because the routed high-level API lacks a turn-cancel method. A stop event missed while disconnected may be indistinguishable from an ordinary idle turn. Use inbox controls for durable pause and cancellation.
4. The daemon defers hashing the local checkout until a review or rework comparison needs it. Each local review check hashes file contents, paths, modes and symlink targets, skipping `.git`, `node_modules`, `.venv`, `target` and `__pycache__`. Large directories can slow reconciliation. The snapshot freezes the evidence index. The verifier reads the live filesystem. On remote hosts independent inspection and reported revisions replace the local digest. Out-of-band remote edits and edits to skipped paths can escape automatic invalidation. Use **Amend** to record such changes before accepting review.
5. With the default Goal inbox permissions, Codex runs the coordinator and verifier read-only with approval escalation disabled and unmatched permission requests denied. Workers use workspace-write, restricted temporary roots, network disabled in the sandbox and on-request approvals. These defaults disable web search and Codex multi-agent v2. Other providers and explicit Paseo access modes use their own permissions. The composer requires an explicit choice for modes marked dangerous or unattended. Paseo tool policy covers only requests the provider forwards. Provider-native integrations and already authorized MCP tools are outside that guarantee. The worker scope and ban on verifier delegation also rely on instructions. Use isolated provider accounts without privileged integrations for untrusted work. The plugin cannot enforce per-file authorization or prohibit every external side effect.
6. The coordinator supplies the plan and copies relevant skill instructions into worker briefs. It must represent external CI checks and retries with a named timed wake. There is no direct CI integration or arbitrary process monitor. Explicit provider permission requests block immediately. The coordinator resolves other dependencies within its existing authority. The plugin does not cap turns, tokens or cost.

## Reproduce the review path

Choose an empty project directory in Goal inbox and dispatch this integration goal. It consumes real provider turns.

> Deliver hello.txt with exactly HELLO followed by one newline, and proof.txt with the actual byte comparison command and outcome. Use two criteria, “greeting” and “proof”. First delegate only hello.txt. After the worker reports, end the coordinator turn with no jobs, no wake and ready false. Leave proof.txt absent for independent review. On REWORK, delegate the missing proof to a new worker, index evidence for both criteria and request verification. Do not commit or publish.

The expected sequence is a reported greeting, quiet coordinator, REWORK for missing proof, a second worker, and a fresh PASS. The deterministic tests exercise this path without a provider. They also cover crash recovery, duplicate events, disconnection, stale verdicts, usage history, blockers, user controls and nested work.

## References

The design draws on [FirstMate](https://paseo.sh/plugins/gpambrozio/firstmate) for persistent homes, Follow-up's [agent instructions](https://github.com/tomgrin10/paseo-follow-up/blob/main/shared/agent-text.mjs), [task nudges](https://github.com/tomgrin10/paseo-follow-up/blob/main/shared/task-nudges.ts) and [send decisions](https://github.com/tomgrin10/paseo-follow-up/blob/main/shared/send-decision.ts) for quiet periods, and [Orca](https://github.com/stablyai/orca/blob/main/src/cli/skills/guides/orchestration.md) for self-contained assignments. Paperclip's [watchdog](https://github.com/paperclipai/paperclip/blob/master/doc/TASK-WATCHDOG.md) and [mandate](https://github.com/paperclipai/paperclip/blob/master/packages/adapter-utils/src/server-utils.ts) informed stopped-tree review. Here the verifier can only return findings.

For Paseo contracts see [Handoff](https://github.com/getpaseo/paseo/blob/main/skills/paseo-handoff/SKILL.md), [Advisor](https://github.com/getpaseo/paseo/blob/main/skills/paseo-advisor/SKILL.md), [plugin authoring](https://github.com/getpaseo/paseo/blob/main/skills/paseo-plugin/SKILL.md), [hooks](https://paseo.sh/docs/reference/plugins#hooks), the [SDK](https://paseo.sh/docs/reference/sdk) and [connected hosts](https://paseo.sh/docs/server/connected-hosts). Check the installed package types when the website describes a newer release.
