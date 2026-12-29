import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import {
  dispatch,
  goalDrafts,
  type Board,
  type GoalDrafts,
} from "../shared/inbox.ts";
import { Button, Setting, row, wrap, type Colors } from "./controls.tsx";
import { AgentSettings, useAgentSettings } from "./agent-settings.tsx";
import { draftFor, draftRpc, draftWriter } from "./drafts.ts";
import { DirectoryPicker } from "./directory-picker.tsx";

const locations = [
  { mode: "directory", label: "Existing folder", icon: "FolderOpen" },
  { mode: "worktree", label: "New worktree", icon: "GitBranch" },
] as const;

type Props = {
  board: Board;
  c: Colors;
  compact: boolean;
  live: boolean;
};

export function Composer(props: Props) {
  const read = useRpc(draftRpc.read);
  const { data, error, dataUpdatedAt, refetch } = useQuery({
    queryKey: ["ompaseo", "goal-drafts"],
    queryFn: async () => {
      const result = await read({});
      if (result.status !== "ready") throw Error(result.error);
      return {
        values: goalDrafts.schema.parse(result.values),
        revision: result.revision,
      };
    },
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  if (error)
    return (
      <View style={row}>
        <Text style={{ flex: 1, color: props.c.statusDanger }}>
          Could not load your draft. {error.message}
        </Text>
        <Button
          c={props.c}
          compact={props.compact}
          label="Retry"
          onPress={() => void refetch()}
        />
      </View>
    );
  if (!data || !props.board.homes.length)
    return (
      <Text style={{ color: props.c.foregroundMuted }}>
        Loading goal draft…
      </Text>
    );
  return (
    <DraftComposer
      key={dataUpdatedAt}
      {...props}
      initial={data.values}
      revision={data.revision}
      reload={() => void refetch()}
    />
  );
}

function DraftComposer({
  board,
  c,
  compact,
  live,
  initial,
  revision,
  reload,
}: Props & {
  initial: GoalDrafts;
  revision: string;
  reload: () => void;
}) {
  const send = useRpc(dispatch);
  const write = useRpc(draftRpc.write);
  const [values, setValues] = useState(initial);
  const [draftError, setDraftError] = useState("");
  const [writer] = useState(() => draftWriter(revision, write, setDraftError));
  useEffect(
    () => () => {
      void writer.flush();
    },
    [writer],
  );
  const { home, host } = values;
  const [picking, showPicker] = useState(false);
  const [error, fail] = useState("");
  const [saving, save] = useState(false);
  const [focused, focus] = useState(false);
  const profile = home
    ? board.homes.find((h) => h.name === home)
    : board.homes[0];
  const name = profile?.name ?? "";
  const {
    draft: { cwd, mode, request, repositories = "" },
    edit,
  } = draftFor(values, name);
  function change(next: GoalDrafts, typing = false) {
    setValues(next);
    writer.queue(next, typing);
    fail("");
  }
  const available = board.hosts.some((h) => h.host === host);
  const settings = useAgentSettings(host, cwd, profile, live && available);
  async function submit() {
    if (!cwd || !name || !available || saving || !settings.agents) return;
    save(true);
    fail("");
    try {
      await send({
        name,
        request,
        host,
        cwd,
        mode,
        repositories:
          host === "local" && mode === "directory"
            ? repositories
                .split("\n")
                .map((s) => s.trim())
                .filter(Boolean)
            : undefined,
        agents: settings.agents,
      });
      change(edit({ request: "" }));
    } catch (e) {
      fail(String(e));
    } finally {
      save(false);
    }
  }
  return (
    <View style={{ gap: 10 }}>
      <View
        style={{
          ...wrap,
          justifyContent: "space-between",
          paddingHorizontal: 4,
        }}
      >
        <Text style={{ fontSize: 21, fontWeight: "600", color: c.foreground }}>
          New goal
        </Text>
        <View style={{ ...row, gap: 18, maxWidth: "100%" }}>
          <Setting
            c={c}
            compact={compact}
            title="Orchestrator"
            icon="Bot"
            disabled={saving}
            value={name}
            options={board.homes.map((h) => ({ id: h.name, label: h.name }))}
            onSelect={(next) => {
              if (next !== name) {
                change({ ...values, home: next });
              }
            }}
          />
          <Setting
            c={c}
            compact={compact}
            title="Host"
            icon="Monitor"
            disabled={saving || !name}
            value={host}
            options={board.hosts.map((h) => ({ id: h.host, label: h.label }))}
            onSelect={(next) => {
              if (next !== host) {
                change({ ...values, home: name, host: next });
              }
            }}
          />
        </View>
      </View>
      <View
        style={{
          gap: 10,
          backgroundColor: c.surface1,
          borderColor: focused ? c.accent : c.border,
          borderWidth: 1,
          padding: 12,
          borderRadius: 16,
        }}
      >
        <TextInput
          accessibilityLabel="Goal"
          editable={!saving && !!name}
          onFocus={() => focus(true)}
          onBlur={() => {
            focus(false);
            void writer.flush();
          }}
          value={request}
          onChangeText={(request) => change(edit({ request }), true)}
          multiline
          textAlignVertical="top"
          maxLength={8000}
          style={{
            padding: 4,
            outlineWidth: 0,
            fontSize: 16,
            lineHeight: 23,
            color: c.foreground,
            minHeight: 86,
            maxHeight: 240,
          }}
          placeholderTextColor={c.foregroundMuted}
          placeholder="What should the team accomplish?"
        />
        {cwd && host === "local" && mode === "directory" && (
          <TextInput
            multiline
            editable={!saving}
            value={repositories}
            maxLength={8000}
            accessibilityLabel="Additional Git repositories"
            placeholder="Additional Git roots, one absolute path per line (optional)"
            placeholderTextColor={c.foregroundMuted}
            style={{
              padding: 6,
              color: c.foreground,
              fontSize: 14,
              lineHeight: 20,
              maxHeight: 110,
              borderColor: c.border,
              borderWidth: 1,
              borderRadius: 8,
            }}
            onChangeText={(repositories) =>
              change(edit({ repositories }), true)
            }
          />
        )}
        <AgentSettings
          settings={settings}
          c={c}
          compact={compact}
          saving={saving}
        />
        {cwd && (
          <View
            style={{
              ...row,
              alignSelf: "flex-start",
              maxWidth: "100%",
              gap: 2,
              padding: 3,
              borderRadius: 12,
              backgroundColor: c.surface2,
            }}
          >
            {locations.map((location) => {
              const selected = location.mode === mode;
              const color = selected ? c.foreground : c.foregroundMuted;
              return (
                <Pressable
                  key={location.mode}
                  accessibilityRole="radio"
                  accessibilityLabel={location.label}
                  accessibilityState={{ checked: selected, disabled: saving }}
                  disabled={saving}
                  onPress={() => {
                    change(edit({ mode: location.mode }));
                  }}
                  style={({ pressed }) => ({
                    ...row,
                    flexShrink: 1,
                    gap: 6,
                    borderRadius: 9,
                    minHeight: compact ? 44 : 32,
                    paddingHorizontal: compact ? 8 : 12,
                    backgroundColor:
                      selected || pressed ? c.surface0 : c.surface2,
                  })}
                >
                  <Icon name={location.icon} color={color} size={15} />
                  <Text
                    style={{
                      fontSize: 13,
                      fontWeight: selected ? "600" : "400",
                      color,
                      flexShrink: 1,
                    }}
                  >
                    {location.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        )}
        <View style={{ ...row, justifyContent: "space-between" }}>
          <View
            style={{
              flexShrink: 1,
              minWidth: 0,
              maxWidth: "100%",
              alignItems: "flex-start",
              flex: 1,
            }}
          >
            <Button
              compact={compact}
              c={c}
              icon="Folder"
              variant="picker"
              disabled={!live || !available || !name || saving}
              label={
                cwd?.split(/[\\/]/).pop() || cwd || "Choose project directory"
              }
              hint={
                cwd
                  ? "Change project directory, " + cwd
                  : "Choose project directory"
              }
              onPress={() => showPicker(true)}
            />
          </View>
          <View style={{ marginLeft: "auto" }}>
            <Button
              compact={compact}
              c={c}
              variant="primary"
              icon="ArrowUp"
              iconOnly={compact}
              label={saving ? "Dispatching…" : "Dispatch goal"}
              disabled={
                !live ||
                saving ||
                !available ||
                !name ||
                !settings.agents ||
                !cwd ||
                !request.trim()
              }
              onPress={submit}
            />
          </View>
        </View>
      </View>
      {cwd && (
        <Text
          numberOfLines={1}
          ellipsizeMode="middle"
          style={{
            paddingHorizontal: 4,
            color: c.foregroundMuted,
            fontSize: 13,
          }}
        >
          {cwd}
        </Text>
      )}
      {!!draftError && (
        <View style={wrap}>
          <Text style={{ color: c.statusDanger, flex: 1 }}>
            Draft not saved. {draftError}
          </Text>
          <Button
            c={c}
            compact={compact}
            label="Retry"
            onPress={() => void writer.flush()}
          />
          <Button
            c={c}
            compact={compact}
            label="Discard edits"
            onPress={() => {
              writer.discard();
              reload();
            }}
          />
        </View>
      )}
      {!!error && <Text style={{ color: c.statusDanger }}>{error}</Text>}
      {picking && (
        <DirectoryPicker
          key={host}
          host={host}
          selected={cwd}
          c={c}
          compact={compact}
          onSelect={(choice) => {
            change(
              edit({
                cwd: choice,
                repositories: choice === cwd ? repositories : "",
              }),
            );
            showPicker(false);
          }}
          close={() => showPicker(false)}
        />
      )}
    </View>
  );
}
