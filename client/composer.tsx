import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { dispatch, type Board } from "../shared/inbox.ts";
import { Button, Setting, row, wrap, type Colors } from "./controls.tsx";
import { AgentSettings, useAgentSettings } from "./agent-settings.tsx";
import { DirectoryPicker } from "./directory-picker.tsx";

const locations = [
  { mode: "directory", label: "Existing folder", icon: "FolderOpen" },
  { mode: "worktree", label: "New worktree", icon: "GitBranch" },
] as const;

export function Composer({
  board,
  c,
  compact,
  live,
}: {
  board: Board;
  c: Colors;
  compact: boolean;
  live: boolean;
}) {
  const send = useRpc(dispatch);
  const [home, select] = useState("");
  const [host, choose] = useState("local");
  const [cwd, setDirectory] = useState<string>();
  const [mode, setMode] = useState<"directory" | "worktree">("directory");
  const [picking, showPicker] = useState(false);
  const [request, write] = useState("");
  const [error, fail] = useState("");
  const [saving, save] = useState(false);
  const [focused, focus] = useState(false);
  const profile = home
    ? board.homes.find((h) => h.name === home)
    : board.homes[0];
  const name = profile?.name ?? "";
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
        agents: settings.agents,
      });
      write("");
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
                select(next);
                fail("");
              }
            }}
          />
          <Setting
            c={c}
            compact={compact}
            title="Host"
            icon="Monitor"
            disabled={saving}
            value={host}
            options={board.hosts.map((h) => ({ id: h.host, label: h.label }))}
            onSelect={(next) => {
              if (next !== host) {
                choose(next);
                setDirectory(undefined);
                setMode("directory");
                fail("");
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
          editable={!saving}
          onFocus={() => focus(true)}
          onBlur={() => focus(false)}
          value={request}
          onChangeText={write}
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
                    setMode(location.mode);
                    fail("");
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
              disabled={!live || !available || saving}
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
      {!!error && <Text style={{ color: c.statusDanger }}>{error}</Text>}
      {picking && (
        <DirectoryPicker
          key={host}
          host={host}
          selected={cwd}
          c={c}
          compact={compact}
          onSelect={(choice) => {
            setDirectory(choice);
            showPicker(false);
            fail("");
          }}
          close={() => showPicker(false)}
        />
      )}
    </View>
  );
}
