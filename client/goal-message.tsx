import {
  useAgent,
  type PluginClientContext,
  type PluginTimelineItemProps,
} from "@getpaseo/plugin/client";
import { Icon, StreamedText } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { row } from "./controls.tsx";
import { message, readPrompt, readReply, type Message } from "./timeline.ts";

const icons = {
  coordinator: "GitBranch",
  worker: "FileCheck",
  verifier: "ListChecks",
};

function GoalMessage({
  agentId,
  item: { data },
  theme,
  layout,
}: PluginTimelineItemProps<Message>) {
  const [expanded, expand] = useState(false);
  const [raw, showRaw] = useState(false);
  const managed = useAgent(
    agentId,
    ({ metadata }) =>
      metadata["ompaseo.role"] === data.role &&
      !!metadata["ompaseo.goal"] &&
      (!data.goalId || metadata["ompaseo.goal"] === data.goalId),
  );
  // Only the renderer receives the agent ID. Keep matching JSON from other agents verbatim.
  if (!managed)
    return (
      <StreamedText
        selectable
        phase={data.streaming ? "streaming" : "complete"}
        text={data.original}
      />
    );

  const c = theme.colors;
  const size = theme.fontSize?.content ?? 15;
  const body = {
    fontSize: size,
    lineHeight: Math.round(size * 1.5),
    color: c.foreground,
  };
  const label = {
    color: c.foregroundMuted,
    fontSize: theme.fontSize?.sm ?? 13,
  };
  const color =
    data.verdict === "PASS"
      ? c.statusSuccess
      : data.verdict
        ? c.statusWarning
        : c.foregroundMuted;
  const icon = data.goalId ? "Target" : icons[data.role];
  return (
    <View style={{ paddingVertical: 6 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={data.title}
        accessibilityState={{ expanded }}
        onPress={() => {
          expand(!expanded);
          showRaw(false);
        }}
        style={({ pressed }) => ({
          ...row,
          minHeight: layout.compact ? 44 : 32,
          opacity: pressed ? 0.6 : 1,
        })}
      >
        <Icon name={icon} size={16} color={color} />
        <Text
          numberOfLines={expanded ? undefined : 2}
          style={{ ...body, fontWeight: "600", flexShrink: 1 }}
        >
          {data.title}
        </Text>
        <Icon
          name={expanded ? "ChevronDown" : "ChevronRight"}
          size={15}
          color={c.foregroundMuted}
        />
      </Pressable>
      <View
        style={{
          marginLeft: 8,
          paddingLeft: 15,
          borderLeftWidth: 1,
          borderColor: c.border,
          gap: 12,
        }}
      >
        {!!data.body && (
          <Text
            selectable
            style={body}
            numberOfLines={expanded ? undefined : 4}
          >
            {data.body}
          </Text>
        )}
        {expanded && (
          <>
            {data.details.map(({ label: heading, text }, index) => (
              <View key={index} style={{ gap: 3 }}>
                <Text selectable style={{ ...label, fontWeight: "600" }}>
                  {heading}
                </Text>
                <Text selectable style={body}>
                  {text}
                </Text>
              </View>
            ))}
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: raw }}
              style={{ ...row, minHeight: layout.compact ? 44 : 32 }}
              onPress={() => showRaw(!raw)}
            >
              <Icon name="Code" size={15} color={label.color} />
              <Text style={label}>
                {raw ? "Hide original" : "Show original"}
              </Text>
            </Pressable>
            {raw && (
              <Text selectable style={{ ...label, color: c.foreground }}>
                {data.original}
              </Text>
            )}
          </>
        )}
      </View>
    </View>
  );
}

const kind = "goal-message";
function replacement(data: Message | undefined) {
  if (data)
    return { items: [{ type: "plugin" as const, kind, version: 1, data }] };
}

export function registerTimeline(client: PluginClientContext) {
  client.addTimelineRenderer({
    kind,
    version: 1,
    schema: message,
    Component: GoalMessage,
  });
  client.addTimelineTransformer({
    id: "goal-prompt",
    query: { itemType: "user_message" },
    transform({ item }) {
      if (!item.images?.length) return replacement(readPrompt(item.text));
    },
  });
  client.addTimelineTransformer({
    id: "goal-reply",
    query: { itemType: "assistant_message" },
    transform({ item, phase }) {
      return replacement(readReply(item.text, phase));
    },
  });
}
