import type { PaseoProviderSnapshotResult } from "@getpaseo/client";
import { roleLabels } from "./roles.ts";
import { z } from "zod";

export type Role = keyof typeof roleLabels;

export const providerModel = z
  .string()
  .trim()
  .regex(/^[^/]+\/.+$/, "Expected provider/model");
const id = z.string().min(1);
const selection = z.object({
  provider: providerModel,
  thinkingOptionId: id.optional(),
  modeId: id.optional(),
});
export const agentSelections = z.object({
  coordinator: selection,
  worker: selection,
  verifier: selection,
});
export type AgentSelection = z.infer<typeof selection>;
export type AgentSelections = z.infer<typeof agentSelections>;

export function agentProviders(
  entries: PaseoProviderSnapshotResult["entries"],
) {
  return entries
    .filter((e) => e.enabled && e.status === "ready")
    .map((e) => ({
      ...e,
      models: (e.models ?? []).filter((m) => m.isSelectable !== false),
    }))
    .filter((e) => e.models.length > 0);
}

type Provider = ReturnType<typeof agentProviders>[number];

export function defaults(
  provider: Provider,
  model = provider.models.find((m) => m.isDefault) ?? provider.models[0],
): AgentSelection {
  // An unattended mode always requires an explicit choice, even if it is the host default.
  const modes = provider.modes?.filter(
    (m) => m.colorTier !== "dangerous" && !m.isUnattended,
  );
  const mode =
    modes?.find((m) => m.id === provider.defaultModeId) ?? modes?.[0];
  return {
    provider: provider.provider + "/" + model.id,
    thinkingOptionId:
      model.defaultThinkingOptionId ??
      model.thinkingOptions?.find((o) => o.isDefault)?.id,
    modeId: provider.provider === "codex" ? undefined : mode?.id,
  };
}

function roleSettings(
  role: Role,
  providers: Provider[],
  configured: string | AgentSelection,
) {
  const id = typeof configured === "string" ? configured : configured.provider;
  const provider = providers.find((p) => id.startsWith(p.provider + "/"));
  const model = provider?.models.find(
    (m) => provider.provider + "/" + m.id === id,
  );
  const selection =
    typeof configured !== "string"
      ? configured
      : provider && model
        ? defaults(provider, model)
        : { provider: id };
  const thinking = model?.thinkingOptions ?? [];
  const modes = provider?.modes ?? [];
  const access = modes.find((m) => m.id === selection.modeId);
  let error: string | undefined;
  if (!model)
    error = `${roleLabels[role]} model ${id} is unavailable on this host.`;
  else if (
    selection.thinkingOptionId &&
    !thinking.some((o) => o.id === selection.thinkingOptionId)
  )
    error = `Choose a supported thinking level for the ${role}.`;
  else if (
    !access &&
    (selection.modeId || (provider?.provider !== "codex" && modes.length))
  )
    error = `Choose a supported access mode for the ${role}.`;
  return { role, provider, model, selection, thinking, modes, access, error };
}

// Resolve the same defaults in the composer and for dispatches from older clients.
export function teamSettings(
  providers: Provider[],
  home: Record<Role, string>,
  overrides: Partial<AgentSelections> = {},
) {
  const resolve = (role: Role) =>
    roleSettings(role, providers, overrides[role] ?? home[role]);
  const coordinator = resolve("coordinator");
  const worker = resolve("worker");
  const verifier = resolve("verifier");
  const rows = [coordinator, worker, verifier];
  const error = rows.find((r) => r.error)?.error;
  return {
    rows,
    error,
    agents: {
      coordinator: coordinator.selection,
      worker: worker.selection,
      verifier: verifier.selection,
    },
  };
}
