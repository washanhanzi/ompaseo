import type { PaseoAgentConfig } from "@getpaseo/client";
import type { Role } from "../shared/agents.ts";
import type { Goal } from "./model.ts";

export function launchConfig(goal: Goal, role: Role): PaseoAgentConfig {
  const selection = goal.agents?.[role] ?? { provider: goal.config[role] };
  const { provider, modeId } = selection;
  // Native Paseo modes own their approval policy. Do not override them with Codex sandbox settings.
  if (modeId || !provider.startsWith("codex/")) return selection;
  const worker = role === "worker";
  return {
    ...selection,
    options: {
      sandbox_mode: worker ? "workspace-write" : "read-only",
      approval_policy: worker ? "on-request" : "never",
      ...(worker
        ? {
            sandbox_workspace_write: {
              network_access: false,
              writable_roots: [],
              exclude_slash_tmp: true,
              exclude_tmpdir_env_var: true,
            },
          }
        : {}),
      web_search: "disabled",
      features: { multi_agent_v2: false },
    },
    toolPolicy: { preapproved: [], unmatched: worker ? "ask" : "deny" },
  };
}
