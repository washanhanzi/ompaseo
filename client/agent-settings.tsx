import { usePaseo, useSettings } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  agentProviders,
  defaults,
  teamSettings,
  type AgentSelection,
  type Role,
} from "../shared/agents.ts";
import { rolePreferences, type Board } from "../shared/inbox.ts";
import { roleLabels } from "../shared/roles.ts";
import { Button, Setting, row, type Colors } from "./controls.tsx";
import { preferencesFor } from "./role-preferences.ts";

type Home = Board["homes"][number];
export function useAgentSettings(
  host: string,
  cwd: string | undefined,
  home: Home | undefined,
  live: boolean,
) {
  const paseo = usePaseo();
  const preferences = useSettings(rolePreferences);
  const saved =
    home && preferences.status === "ready"
      ? preferencesFor(preferences.values, home.name, host)
      : undefined;
  const catalog = useQuery({
    queryKey: ["ompaseo", "providers", host, cwd],
    enabled: live,
    retry: false,
    queryFn: async () => {
      const api = host === "local" ? paseo : await paseo.hosts.client(host);
      try {
        const { entries } = await api.providers.waitForReady({ cwd });
        return agentProviders(entries);
      } finally {
        if (api !== paseo) await api.dispose();
      }
    },
  });
  const providers = catalog.data ?? [];
  const team = home && saved && teamSettings(providers, home, saved.overrides);
  return {
    catalog,
    preferences,
    providers,
    rows: team?.rows ?? [],
    agents:
      !team ||
      catalog.error ||
      team.error ||
      preferences.saving ||
      preferences.saveError
        ? undefined
        : team.agents,
    host,
    reset:
      saved?.overrides && preferences.status === "ready"
        ? () => void preferences.save(saved.reset(), preferences.revision)
        : undefined,
    update(role: Role, next: AgentSelection) {
      if (saved && preferences.status === "ready" && !preferences.saving)
        void preferences.save(saved.update(role, next), preferences.revision);
    },
  };
}

export function AgentSettings({
  settings,
  c,
  compact,
  saving,
}: {
  settings: ReturnType<typeof useAgentSettings>;
  c: Colors;
  compact: boolean;
  saving: boolean;
}) {
  const { catalog, preferences, providers, rows, update, host, reset } =
    settings;
  const [narrow, setNarrow] = useState(false);
  const stacked = compact || narrow;
  const muted = { fontSize: 13, color: c.foregroundMuted };
  if (catalog.isPending || preferences.status === "loading")
    return <Text style={muted}>Loading agent settings…</Text>;
  if (preferences.status !== "ready" || catalog.error || !providers.length)
    return (
      <View style={{ gap: 6, alignItems: "flex-start" }}>
        <Text style={{ ...muted, color: c.statusDanger }}>
          {preferences.status !== "ready"
            ? preferences.error
            : (catalog.error?.message ??
              "No available provider models on this host.")}
        </Text>
        <Button
          c={c}
          compact={compact}
          label="Retry"
          onPress={() =>
            preferences.status !== "ready"
              ? void preferences.reload()
              : void catalog.refetch()
          }
        />
      </View>
    );

  return (
    <View
      onLayout={(e) => setNarrow(e.nativeEvent.layout.width < 705)}
      style={{
        borderTopWidth: 1,
        borderColor: c.border,
        paddingTop: 8,
        gap: stacked ? 10 : 2,
      }}
    >
      {!stacked && (
        <Columns stacked={false}>
          <Text style={muted}>Role</Text>
          <Text style={muted}>Provider</Text>
          <Text style={muted}>Model</Text>
          <Text style={muted}>Thinking level</Text>
          <Text style={muted}>Access</Text>
        </Columns>
      )}
      {rows.map(
        ({
          role,
          provider,
          model,
          selection,
          thinking,
          modes,
          access,
          error,
        }) => {
          const label = role === "worker" ? "Workers" : roleLabels[role];
          const common = {
            c,
            compact,
            disabled: saving || preferences.saving,
            scope: label,
          };
          const codex = provider?.provider === "codex";
          const roleMode = role === "worker" ? "Workspace write" : "Read-only";
          const dangerous =
            access?.colorTier === "dangerous" || access?.isUnattended;
          return (
            <View key={role} style={{ gap: 2 }}>
              <Columns stacked={stacked}>
                <Text
                  style={{
                    color: c.foreground,
                    fontSize: 13,
                    fontWeight: "500",
                  }}
                >
                  {label}
                </Text>
                <Setting
                  {...common}
                  title="Provider"
                  icon="Bot"
                  providerIcons
                  hostId={host === "local" ? undefined : host}
                  value={provider?.provider ?? ""}
                  options={providers.map((p) => ({
                    id: p.provider,
                    label: p.label ?? p.provider,
                  }))}
                  onSelect={(id) => {
                    const p = providers.find((p) => p.provider === id)!;
                    if (p !== provider) update(role, defaults(p));
                  }}
                />
                <Setting
                  {...common}
                  title="Model"
                  icon="Box"
                  value={model?.id ?? ""}
                  options={provider?.models ?? []}
                  onSelect={(id) => {
                    const next = provider!.models.find((m) => m.id === id)!;
                    if (next !== model)
                      update(role, {
                        ...defaults(provider!, next),
                        modeId: selection.modeId,
                      });
                  }}
                />
                <Setting
                  {...common}
                  title="Thinking level"
                  icon="Brain"
                  value={selection.thinkingOptionId ?? ""}
                  options={[{ id: "", label: "Default" }, ...thinking]}
                  onSelect={(id) =>
                    update(role, {
                      ...selection,
                      thinkingOptionId: id || undefined,
                    })
                  }
                />
                <Setting
                  {...common}
                  title="Access"
                  icon={access?.icon ?? "Shield"}
                  value={selection.modeId ?? ""}
                  options={[
                    ...(codex
                      ? [
                          {
                            id: "",
                            label: roleMode,
                            description: "Goal inbox role permissions",
                          },
                        ]
                      : !modes.length
                        ? [{ id: "", label: "Default" }]
                        : []),
                    ...modes,
                  ]}
                  onSelect={(id) =>
                    update(role, { ...selection, modeId: id || undefined })
                  }
                />
              </Columns>
              {error && (
                <Text style={{ ...muted, color: c.statusDanger }}>{error}</Text>
              )}
              {dangerous && (
                <Text style={{ ...muted, color: c.statusWarning }}>
                  {roleLabels[role]} ·{" "}
                  {access.description ??
                    "This mode can run tools without approval."}
                </Text>
              )}
            </View>
          );
        },
      )}
      {preferences.saveError ? (
        <View style={row}>
          <Text style={{ ...muted, flex: 1, color: c.statusDanger }}>
            Change not saved. {preferences.saveError}
          </Text>
          <Button
            c={c}
            compact={compact}
            label="Reload"
            onPress={() => void preferences.reload()}
          />
        </View>
      ) : (
        <View style={{ ...row, minHeight: compact ? 44 : 32 }}>
          <Text style={{ ...muted, flex: 1 }}>
            {preferences.saving
              ? "Saving…"
              : reset
                ? "Saved for this orchestrator and host"
                : "Changes save automatically for this orchestrator and host"}
          </Text>
          {reset && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Reset role settings"
              disabled={saving || preferences.saving}
              onPress={reset}
              style={{ justifyContent: "center", minHeight: compact ? 44 : 32 }}
            >
              <Text style={{ fontSize: 13, color: c.accent }}>Reset roles</Text>
            </Pressable>
          )}
        </View>
      )}
    </View>
  );
}

function Columns({
  stacked,
  children: [label, provider, model, thinking, access],
}: {
  stacked: boolean;
  children: [
    React.ReactNode,
    React.ReactNode,
    React.ReactNode,
    React.ReactNode,
    React.ReactNode,
  ];
}) {
  const small = { flex: 1, minWidth: 0 };
  const large = { flex: 1.4, minWidth: 0 };
  return (
    <View style={stacked ? {} : row}>
      <View style={{ width: 100 }}>{label}</View>
      <View style={{ ...row, ...(stacked ? {} : { flex: 1.15 }) }}>
        <View style={small}>{provider}</View>
        <View style={large}>{model}</View>
      </View>
      <View style={{ ...row, ...(stacked ? {} : { flex: 1 }) }}>
        <View style={small}>{thinking}</View>
        <View style={large}>{access}</View>
      </View>
    </View>
  );
}
