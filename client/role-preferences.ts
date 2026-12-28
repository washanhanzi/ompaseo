import type {
  AgentSelection,
  AgentSelections,
  Role,
} from "../shared/agents.ts";

export function preferencesFor(
  values: Record<string, Partial<AgentSelections>>,
  orchestrator: string,
  host: string,
) {
  const key = JSON.stringify([orchestrator, host]);
  const overrides = values[key];
  return {
    overrides,
    update(role: Role, { provider, modeId, thinkingOptionId }: AgentSelection) {
      // Replace the whole role so returning to Default removes old IDs.
      // Paseo settings require JSON, so omit undefined fields.
      return {
        ...values,
        [key]: {
          ...overrides,
          [role]: {
            provider,
            ...(modeId && { modeId }),
            ...(thinkingOptionId && { thinkingOptionId }),
          },
        },
      };
    },
    reset() {
      const next = { ...values };
      delete next[key];
      return next;
    },
  };
}
