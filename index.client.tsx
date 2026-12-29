import {
  useAgent,
  useSubscription,
  useRpc,
  type PluginComposerPillItemProps,
  type PluginClientContext,
  type PluginScreenProps,
  type PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { ComposerPill, Icon, SidebarRow } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { View, Text, ScrollView } from "react-native";
import { Composer } from "./client/composer.tsx";
import { GoalRow, Pages } from "./client/goal.tsx";
import { registerTimeline } from "./client/goal-message.tsx";
import { row } from "./client/controls.tsx";
import { inbox, goalHistory, type Board } from "./shared/inbox.ts";
import { roleLabels } from "./shared/roles.ts";

function GoalIndicator({ agentId, openScreen }: PluginComposerPillItemProps) {
  const label = useAgent(agentId, ({ metadata }) => {
    const goal = metadata["ompaseo.goal"];
    const role = metadata["ompaseo.role"];
    if (typeof goal !== "string" || !goal) return null;
    if (role !== "coordinator" && role !== "worker" && role !== "verifier")
      return null;
    return roleLabels[role];
  });
  if (!label) return null;
  return (
    <ComposerPill
      icon="Target"
      label={`Goal inbox · ${label}`}
      title={`${label} managed by Goal inbox. Open Goal inbox`}
      onPress={() => openScreen({ screenId: "goals" })}
    />
  );
}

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

function Screen({
  host,
  theme: { colors: c },
  layout: { compact },
  navigation,
}: PluginScreenProps) {
  const [board, setBoard] = useState<Board>({
    homes: [],
    hosts: [],
    goals: [],
    historyCount: 0,
  });
  const subscription = useSubscription(inbox, {}, setBoard);
  const live = subscription.status === "live";
  const loadHistory = useRpc(goalHistory);
  const renderGoal = (g: Board["goals"][number]) => (
    <GoalRow
      key={g.id}
      goal={g}
      hostId={host.id}
      c={c}
      compact={compact}
      navigation={navigation}
    />
  );
  const groups = [
    {
      title: "Active goals",
      count: board.goals.length,
      content: board.goals.map(renderGoal),
    },
    {
      title: "History",
      count: board.historyCount,
      content: (
        <Pages
          key={board.historyCount}
          c={c}
          compact={compact}
          scope={["history", host.id, board.hosts, board.historyPending]}
          count={board.historyCount}
          load={(offset) => loadHistory({ offset })}
          render={renderGoal}
        />
      ),
    },
  ];
  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      style={{ flex: 1, backgroundColor: c.surface0 }}
      contentContainerStyle={{
        paddingHorizontal: compact ? 16 : 28,
        paddingVertical: compact ? 16 : 36,
        width: "100%",
        maxWidth: 844,
        alignSelf: "center",
        gap: 32,
      }}
    >
      {!live && (
        <Text style={{ color: c.statusWarning }}>
          {subscription.status === "error"
            ? subscription.error.message
            : "Connecting to the inbox…"}
        </Text>
      )}
      <Composer board={board} c={c} compact={compact} live={live} />
      {groups.map(({ title, count, content }) =>
        count ? (
          <View key={title}>
            <View style={{ ...row, paddingBottom: 14, paddingHorizontal: 6 }}>
              <Text
                style={{ color: c.foreground, fontWeight: "600", fontSize: 17 }}
              >
                {title}
              </Text>
              <Text style={{ color: c.foregroundMuted, fontSize: 14 }}>
                {count}
              </Text>
            </View>
            {content}
          </View>
        ) : null,
      )}
      {!board.goals.length && !board.historyCount && live && (
        <View
          style={{
            alignItems: "center",
            gap: 9,
            paddingVertical: 44,
            paddingHorizontal: 16,
          }}
        >
          <Icon name="Inbox" size={28} color={c.foregroundMuted} />
          <Text
            style={{ fontWeight: "500", fontSize: 16, color: c.foreground }}
          >
            No goals yet
          </Text>
          <Text
            style={{
              textAlign: "center",
              color: c.foregroundMuted,
              fontSize: 14,
              lineHeight: 21,
            }}
          >
            Choose a project directory and dispatch your first goal. You can
            follow its progress here.
          </Text>
        </View>
      )}
    </ScrollView>
  );
}

export default function contribute(client: PluginClientContext) {
  registerTimeline(client);
  client.addScreen({ id: "goals", title: "Goal inbox", Component: Screen });
  client.addSidebarHeaderItem({
    id: "goals",
    title: "Goal inbox",
    Component: Item,
  });
  return client.addComposerPillItem({
    id: "goal-agent",
    title: "Goal inbox",
    Component: GoalIndicator,
  });
}
