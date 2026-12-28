import {
  useRpc,
  useSubscription,
  type PluginClientContext,
  type PluginScreenProps,
  type PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { View, Text, Pressable, TextInput, ScrollView } from "react-native";
import { control, dispatch, inbox, type Board } from "./shared/inbox.ts";

function Item({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return (
    <SidebarRow
      icon="ListChecks"
      label="Goal inbox"
      active={currentScreen?.screenId === "goals"}
      onPress={() => openScreen({ screenId: "goals" })}
    />
  );
}

type Colors = PluginScreenProps["theme"]["colors"];

function Button({
  colors: c,
  label,
  onPress,
  selected,
  danger,
  disabled,
}: {
  colors: Colors;
  label: string;
  onPress: () => void;
  selected?: boolean;
  danger?: boolean;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled, selected }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        justifyContent: "center",
        minHeight: 44,
        borderRadius: 9,
        paddingHorizontal: 14,
        backgroundColor: selected ? c.accent : c.surface2,
        opacity: disabled ? 0.5 : pressed ? 0.72 : 1,
      })}
    >
      <Text
        style={{
          fontWeight: "600",
          color: danger
            ? c.statusDanger
            : selected
              ? c.accentForeground
              : c.foreground,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

const row = {
  flexDirection: "row",
  flexWrap: "wrap",
  gap: 8,
  alignItems: "center",
} as const;
function field(c: Colors) {
  return {
    backgroundColor: c.surface0,
    color: c.foreground,
    borderColor: c.border,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 11,
    borderRadius: 8,
    fontSize: 16,
    minHeight: 46,
  };
}

function Card({ goal: g, c }: { goal: Board["goals"][number]; c: Colors }) {
  const change = useRpc(control);
  const [text, edit] = useState("");
  const [confirm, ask] = useState(false);
  const [error, fail] = useState("");
  const [saving, save] = useState(false);
  const resolved = ["DONE", "CANCELLED"].includes(g.status);
  const question = g.status === "BLOCKED" && !g.permission;
  const paused = g.status === "PAUSED";
  const act = async (action: Parameters<typeof change>[0]["action"]) => {
    fail("");
    save(true);
    try {
      await change({ id: g.id, action });
      edit("");
      ask(false);
    } catch (e) {
      fail(String(e));
    } finally {
      save(false);
    }
  };
  const color =
    g.status === "DONE"
      ? c.statusSuccess
      : question || paused
        ? c.statusWarning
        : c.foreground;
  return (
    <View
      style={{
        backgroundColor: c.surface1,
        padding: 16,
        borderRadius: 12,
        gap: 10,
      }}
    >
      <View style={{ ...row, justifyContent: "space-between" }}>
        <Text style={{ color, fontWeight: "700", letterSpacing: 0.6 }}>
          {g.status}
        </Text>
        <Text style={{ color: c.foregroundMuted }}>
          {g.name} · {g.remaining} turns left
        </Text>
      </View>
      <Text
        selectable
        style={{ color: c.foreground, fontSize: 17, fontWeight: "600" }}
      >
        {g.request}
      </Text>
      <Text selectable style={{ color: c.foregroundMuted }}>
        {g.target}
      </Text>
      <Text selectable style={{ color: c.foreground }}>
        {g.reason}
      </Text>
      {g.active.map((a) => (
        <Text key={a} style={{ color: c.foregroundMuted }}>
          • {a}
        </Text>
      ))}
      <Text style={{ color: c.foreground, fontWeight: "600" }}>
        Review · {g.verdict}
      </Text>
      {g.evidence.map((e, i) => (
        <Text selectable key={i} style={{ color: c.foregroundMuted }}>
          {e}
        </Text>
      ))}
      {!resolved && (
        <>
          <TextInput
            accessibilityLabel={question ? "Answer" : "Amendment"}
            multiline
            style={field(c)}
            value={text}
            onChangeText={edit}
            placeholderTextColor={c.foregroundMuted}
            placeholder={
              question
                ? "Answer the question above"
                : "Add a requirement or correction"
            }
          />
          <View style={row}>
            <Button
              colors={c}
              disabled={!text.trim() || saving}
              label={question ? "Answer" : "Amend"}
              selected={question}
              onPress={() => act({ type: question ? "answer" : "amend", text })}
            />
            <Button
              colors={c}
              disabled={saving}
              label={paused ? "Resume" : "Pause"}
              onPress={() => act({ type: paused ? "resume" : "pause" })}
            />
            <Button
              colors={c}
              disabled={saving}
              label={confirm ? "Confirm cancellation" : "Cancel"}
              danger
              onPress={() => (confirm ? act({ type: "cancel" }) : ask(true))}
            />
            {confirm && (
              <Button colors={c} label="Keep goal" onPress={() => ask(false)} />
            )}
          </View>
        </>
      )}
      {!!error && <Text style={{ color: c.statusDanger }}>{error}</Text>}
    </View>
  );
}

function Screen({ theme: { colors: c }, layout }: PluginScreenProps) {
  const [board, setBoard] = useState<Board>({
    homes: [],
    hosts: [],
    goals: [],
  });
  const subscription = useSubscription(inbox, {}, setBoard);
  const send = useRpc(dispatch);
  const [home, select] = useState("");
  const [host, choose] = useState("local");
  const [cwd, path] = useState("");
  const [request, write] = useState("");
  const [error, fail] = useState("");
  const [saving, save] = useState(false);
  const name = home || board.homes[0];
  async function submit() {
    save(true);
    fail("");
    try {
      await send({ name, request, host, cwd });
      write("");
    } catch (e) {
      fail(String(e));
    } finally {
      save(false);
    }
  }
  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      style={{ flex: 1, backgroundColor: c.surface0 }}
      contentContainerStyle={{
        padding: layout.compact ? 14 : 28,
        width: "100%",
        maxWidth: 850,
        alignSelf: "center",
        gap: 16,
      }}
    >
      <Text style={{ color: c.foreground, fontSize: 26, fontWeight: "700" }}>
        Goal inbox
      </Text>
      {subscription.status !== "live" && (
        <Text style={{ color: c.statusWarning }}>
          {subscription.status === "error"
            ? subscription.error.message
            : subscription.status}
        </Text>
      )}
      <View
        style={{
          backgroundColor: c.surface1,
          padding: 16,
          borderRadius: 12,
          gap: 12,
        }}
      >
        <Text style={{ color: c.foregroundMuted }}>Orchestrator</Text>
        <View style={row}>
          {board.homes.map((h) => (
            <Button
              key={h}
              colors={c}
              label={h}
              selected={name === h}
              onPress={() => select(h)}
            />
          ))}
        </View>
        <Text style={{ color: c.foregroundMuted }}>Target workspace</Text>
        <View style={row}>
          {board.hosts.map((h) => (
            <Button
              key={h.host}
              colors={c}
              label={h.label}
              selected={host === h.host}
              onPress={() => {
                choose(h.host);
                path("");
              }}
            />
          ))}
        </View>
        <TextInput
          accessibilityLabel="Target workspace"
          value={cwd}
          onChangeText={path}
          autoCorrect={false}
          autoCapitalize="none"
          style={field(c)}
          placeholderTextColor={c.foregroundMuted}
          placeholder="Absolute path on target host"
        />
        <TextInput
          accessibilityLabel="Goal"
          value={request}
          onChangeText={write}
          multiline
          style={{ ...field(c), minHeight: 90, textAlignVertical: "top" }}
          placeholderTextColor={c.foregroundMuted}
          placeholder="What should the team accomplish?"
        />
        <View style={row}>
          <Button
            colors={c}
            label={saving ? "Dispatching…" : "Dispatch goal"}
            selected
            disabled={
              saving ||
              !name ||
              !cwd.trim() ||
              !request.trim() ||
              subscription.status !== "live"
            }
            onPress={submit}
          />
        </View>
        {!!error && <Text style={{ color: c.statusDanger }}>{error}</Text>}
      </View>
      {board.goals.map((g) => (
        <Card key={g.id} goal={g} c={c} />
      ))}
      {!board.goals.length && subscription.status === "live" && (
        <Text style={{ color: c.foregroundMuted }}>
          No goals yet. Dispatch a goal to follow its progress here.
        </Text>
      )}
    </ScrollView>
  );
}

export default function contribute(client: PluginClientContext) {
  client.addScreen({ id: "goals", title: "Goal inbox", Component: Screen });
  client.addSidebarHeaderItem({
    id: "goals",
    title: "Goal inbox",
    Component: Item,
  });
  return () => {};
}
