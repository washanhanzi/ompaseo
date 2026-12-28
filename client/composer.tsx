import { useRpc } from "@getpaseo/plugin/client";
import { useState } from "react";
import { Text, TextInput, View } from "react-native";
import { dispatch, type Board } from "../shared/inbox.ts";
import { Button, Setting, row, wrap, type Colors } from "./controls.tsx";
import { DirectoryPicker } from "./directory-picker.tsx";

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
  const [picking, showPicker] = useState(false);
  const [request, write] = useState("");
  const [error, fail] = useState("");
  const [saving, save] = useState(false);
  const [focused, focus] = useState(false);
  const name = home || board.homes[0];
  const available = board.hosts.some((h) => h.host === host);
  async function submit() {
    if (!cwd || !available || saving) return;
    save(true);
    fail("");
    try {
      await send({
        name,
        request,
        host,
        cwd,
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
            options={board.homes.map((h) => ({ id: h, label: h }))}
            onSelect={select}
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
