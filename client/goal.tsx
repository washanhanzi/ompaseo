import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import {
  control,
  goalDetails,
  goalEvidence,
  pageSize,
  type Board,
} from "../shared/inbox.ts";
import { Button, row, wrap, type Colors } from "./controls.tsx";

type Goal = Board["goals"][number];

function resolved(g: Goal) {
  return g.status === "DONE" || g.status === "CANCELLED";
}

const statusIcons: Record<string, string> = {
  DONE: "CircleCheck",
  CANCELLED: "CircleX",
  RUNNING: "Play",
  WAITING: "Clock",
  PAUSED: "CirclePause",
  BLOCKED: "CircleAlert",
  VERIFYING: "SearchCheck",
  QUEUED: "ListOrdered",
};

// Include both the scope and the live count in the query key. A late RPC for
// a previous revision or a page displaced by new records cannot replace it.
export function Pages<T>({
  scope,
  count,
  load,
  render,
  c,
  compact,
}: {
  scope: unknown[];
  count: number;
  load: (offset: number) => Promise<T[]>;
  render: (item: T, i: number) => ReactNode;
  c: Colors;
  compact: boolean;
}) {
  const [offset, setOffset] = useState(0);
  const { data, error, refetch } = useQuery({
    queryKey: ["ompaseo", ...scope, count, offset],
    queryFn: () => load(offset),
    retry: false,
    gcTime: 0,
  });
  return (
    <>
      {error ? (
        <View style={wrap}>
          <Text style={{ color: c.statusDanger }}>{error.message}</Text>
          <Button
            c={c}
            compact={compact}
            label="Retry"
            onPress={() => void refetch()}
          />
        </View>
      ) : data ? (
        data.map(render)
      ) : (
        <Text style={{ color: c.foregroundMuted }}>Loading…</Text>
      )}
      {count > pageSize && (
        <View style={wrap}>
          <Button
            c={c}
            compact={compact}
            disabled={!offset}
            label="Previous"
            onPress={() => setOffset(offset - pageSize)}
          />
          <Text style={{ color: c.foregroundMuted }}>
            {offset + 1}–{Math.min(offset + pageSize, count)} of {count}
          </Text>
          <Button
            c={c}
            compact={compact}
            disabled={offset + pageSize >= count}
            label="Next"
            onPress={() => setOffset(offset + pageSize)}
          />
        </View>
      )}
    </>
  );
}

export function GoalRow({
  goal: g,
  hostId,
  c,
  compact,
  navigation,
}: {
  goal: Goal;
  hostId: string;
  navigation: PluginScreenProps["navigation"];
  c: Colors;
  compact: boolean;
}) {
  const change = useRpc(control);
  const loadEvidence = useRpc(goalEvidence);
  const loadDetails = useRpc(goalDetails);
  const [section, reveal] = useState<
    "findings" | "evidence" | "cancellation"
  >();
  const h = g.health;
  const counts = {
    findings: h.findings,
    evidence: g.evidenceCount,
    cancellation: h.cancellation,
  };
  const workspace = g.workspace;
  const [text, edit] = useState("");
  const [expanded, toggle] = useState(!resolved(g));
  const [confirm, ask] = useState(false);
  const [amending, amend] = useState(false);
  const [error, fail] = useState("");
  const [saving, save] = useState(false);
  const blocked = g.status === "BLOCKED";
  const paused = g.status === "PAUSED";
  const color =
    g.status === "DONE"
      ? c.statusSuccess
      : blocked || paused
        ? c.statusWarning
        : g.status === "CANCELLED"
          ? c.foregroundMuted
          : c.accent;
  const status = blocked
    ? "Permission pending"
    : g.status[0] + g.status.slice(1).toLowerCase();
  const act = async (action: Parameters<typeof change>[0]["action"]) => {
    fail("");
    save(true);
    try {
      await change({ id: g.id, action });
      if ("text" in action) {
        edit("");
        amend(false);
      }
      ask(false);
    } catch (e) {
      fail(String(e));
    } finally {
      save(false);
    }
  };
  const button = { compact, c, disabled: saving };
  const secondary = { fontSize: 13, lineHeight: 19, color: c.foregroundMuted };
  return (
    <View
      style={{ borderTopWidth: 1, borderColor: c.border, paddingVertical: 6 }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={(expanded ? "Collapse " : "Expand ") + g.request}
        accessibilityState={{ expanded }}
        onPress={() => {
          toggle(!expanded);
          ask(false);
        }}
        style={({ pressed }) => ({
          gap: 7,
          paddingHorizontal: 6,
          paddingVertical: 12,
          borderRadius: 10,
          backgroundColor: pressed ? c.surface1 : c.surface0,
        })}
      >
        <View style={row}>
          <Icon
            name={statusIcons[g.status] ?? "Circle"}
            color={color}
            size={16}
          />
          <Text style={{ fontSize: 13, fontWeight: "600", color }}>
            {status}
          </Text>
          <Text style={{ ...secondary, flex: 1 }} numberOfLines={1}>
            {g.project}
          </Text>
          <Icon
            name={expanded ? "ChevronUp" : "ChevronDown"}
            color={c.foregroundMuted}
            size={16}
          />
        </View>
        <Text
          numberOfLines={expanded ? undefined : 2}
          style={{
            color: c.foreground,
            fontWeight: "500",
            fontSize: 16,
            lineHeight: 23,
          }}
        >
          {g.request}
        </Text>
        {!expanded && (!resolved(g) || g.status === "DONE") && (
          <Text style={secondary} numberOfLines={2}>
            {g.reason}
          </Text>
        )}
      </Pressable>
      {expanded && (
        <View style={{ paddingHorizontal: 6, paddingBottom: 12, gap: 10 }}>
          <Text
            selectable
            style={{
              color: blocked ? c.statusWarning : c.foreground,
              fontSize: 14,
              lineHeight: 21,
            }}
          >
            {g.reason}
          </Text>
          <View style={{ gap: 5 }}>
            <Text selectable style={secondary}>
              {g.target}
            </Text>
            <Text style={secondary}>
              {g.name} · {g.turns.total} turns scheduled
            </Text>
            <Text style={secondary}>
              Coordinator {g.turns.coordinator} · Workers {g.turns.worker} ·
              Verifiers {g.turns.verifier}
            </Text>
            {h.phase && (
              <Text style={{ color: c.foreground, fontWeight: "600" }}>
                {h.phase}
              </Text>
            )}
            <Text style={secondary}>
              Worker attempts {h.attempts} · Reviews {h.reviews} · Design
              reviews {h.designs}
            </Text>
            {h.repositories > 0 && (
              <Text style={secondary}>
                {h.repositories} Git {h.repositories === 1 ? "root" : "roots"}{" "}
                tracked
              </Text>
            )}
            {h.stopping && (
              <Text style={secondary}>
                Stopping agents and recording changes…
              </Text>
            )}
            {g.active.map((a) => (
              <Text key={a} selectable style={secondary}>
                {a}
              </Text>
            ))}
          </View>
          {(g.verdict !== "Awaiting review" ||
            g.evidenceCount > 0 ||
            h.cancellation > 0) && (
            <View
              style={{
                borderLeftWidth: 2,
                borderColor: c.border,
                paddingLeft: 12,
                gap: 6,
              }}
            >
              <Text style={{ color: c.foreground, fontWeight: "500" }}>
                Review · {g.verdict}
              </Text>
              {(h.findings > 0 || h.stalls > 0) && (
                <Text
                  style={{
                    ...secondary,
                    color:
                      h.open || h.stalls ? c.statusWarning : c.foregroundMuted,
                  }}
                >
                  Open {h.open} · Recurring {h.recurring} · Stalled rounds{" "}
                  {h.stalls}
                </Text>
              )}
              <View style={wrap}>
                {(["findings", "evidence", "cancellation"] as const).map(
                  (key) =>
                    counts[key] > 0 && (
                      <Button
                        key={key}
                        compact={compact}
                        c={c}
                        label={
                          (section === key ? "Hide " : "Show ") +
                          (key === "cancellation"
                            ? "cancellation report"
                            : key) +
                          " (" +
                          counts[key] +
                          ")"
                        }
                        onPress={() =>
                          reveal(section === key ? undefined : key)
                        }
                      />
                    ),
                )}
              </View>
              {section && counts[section] > 0 && (
                <Pages
                  key={section + g.revision}
                  c={c}
                  compact={compact}
                  scope={[
                    section,
                    hostId,
                    g.id,
                    g.revision,
                    g.turns.total,
                    g.status,
                    h.open,
                    g.evidenceCount,
                  ]}
                  count={counts[section]}
                  load={(offset) =>
                    section === "evidence"
                      ? loadEvidence({ id: g.id, revision: g.revision, offset })
                      : loadDetails({
                          id: g.id,
                          revision: g.revision,
                          section,
                          offset,
                        })
                  }
                  render={(line, i) => (
                    <Text key={i} selectable style={secondary}>
                      {line}
                    </Text>
                  )}
                />
              )}
            </View>
          )}
          {workspace && navigation && (
            <View style={row}>
              <Button
                {...button}
                icon="PanelTopOpen"
                label="Open workspace"
                onPress={() => navigation.openWorkspace(workspace)}
              />
            </View>
          )}
          {!resolved(g) && (
            <>
              {amending && (
                <TextInput
                  accessibilityLabel="Amendment"
                  multiline
                  style={{
                    padding: 12,
                    minHeight: 52,
                    borderRadius: 10,
                    fontSize: 16,
                    color: c.foreground,
                    borderWidth: 1,
                    borderColor: c.border,
                  }}
                  value={text}
                  onChangeText={edit}
                  editable={!saving}
                  placeholder="Add a requirement or correction"
                  placeholderTextColor={c.foregroundMuted}
                />
              )}
              <View style={wrap}>
                {confirm ? (
                  <>
                    <Button
                      {...button}
                      label="Confirm cancellation"
                      variant="danger"
                      onPress={() => act({ type: "cancel" })}
                    />
                    <Button
                      {...button}
                      label="Keep goal"
                      onPress={() => ask(false)}
                    />
                  </>
                ) : (
                  <>
                    {amending ? (
                      <Button
                        {...button}
                        disabled={saving || !text.trim()}
                        label="Save amendment"
                        variant="primary"
                        onPress={() => act({ type: "amend", text })}
                      />
                    ) : null}
                    <Button
                      {...button}
                      label={amending ? "Close" : "Amend"}
                      icon={amending ? "X" : "Pencil"}
                      onPress={() => amend(!amending)}
                    />
                    <Button
                      {...button}
                      icon={paused ? "Play" : "Pause"}
                      label={paused ? "Resume" : "Pause"}
                      onPress={() => act({ type: paused ? "resume" : "pause" })}
                    />
                    <Button
                      {...button}
                      variant="danger"
                      label="Cancel"
                      onPress={() => ask(true)}
                    />
                  </>
                )}
              </View>
            </>
          )}
          {!!error && <Text style={{ color: c.statusDanger }}>{error}</Text>}
        </View>
      )}
    </View>
  );
}
