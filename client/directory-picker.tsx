import { useRpc } from "@getpaseo/plugin/client";
import { FlatList, Icon, Modal, TextInput } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { directories } from "../shared/inbox.ts";
import { Button, row, type Colors } from "./controls.tsx";

export function DirectoryPicker({
  c,
  compact,
  host,
  selected,
  onSelect,
  close,
}: {
  c: Colors;
  compact: boolean;
  host: string;
  selected?: string;
  onSelect: (cwd: string) => void;
  close: () => void;
}) {
  const load = useRpc(directories);
  const [cwd, setDirectory] = useState(selected);
  const [draft, edit] = useState<string>();
  const { data, isFetching, error, refetch } = useQuery({
    queryKey: ["ompaseo", "directories", host, cwd],
    queryFn: () => load({ host, cwd }),
    retry: false,
    gcTime: 0,
  });
  function open(path?: string) {
    edit(undefined);
    if (path === cwd) void refetch();
    else setDirectory(path);
  }
  const current = data?.cwd ?? cwd ?? "";
  const input = draft ?? current;
  const changed = input !== current;
  function submit() {
    if (error && !changed) {
      void refetch();
    } else if (changed) {
      if (input.trim()) open(input);
    } else if (data?.cwd && !isFetching && !data.restriction) {
      onSelect(data.cwd);
    }
  }
  return (
    <Modal
      open
      title="Choose project directory"
      onOpenChange={(visible) => {
        if (!visible) close();
      }}
    >
      <Modal.Content
        scrollable={false}
        contentContainerStyle={{ padding: 14, gap: 10, flex: 1, minHeight: 0 }}
      >
        <View style={row}>
          <Button
            compact={compact}
            c={c}
            icon="House"
            iconOnly
            label="Home directory"
            onPress={() => open()}
          />
          <Button
            compact={compact}
            c={c}
            icon="ArrowUp"
            iconOnly
            label="Parent directory"
            disabled={!data?.parent}
            onPress={() => open(data?.parent ?? undefined)}
          />
          <TextInput
            value={input}
            onChangeText={edit}
            onSubmitEditing={submit}
            returnKeyType="go"
            autoCapitalize="none"
            autoCorrect={false}
            selectTextOnFocus
            accessibilityLabel="Project directory path"
            placeholder="Absolute path on this host"
            placeholderTextColor={c.foregroundMuted}
            style={{
              color: c.foreground,
              backgroundColor: c.surface1,
              borderWidth: 1,
              borderColor: c.border,
              borderRadius: 10,
              paddingHorizontal: 10,
              flex: 1,
              minWidth: 0,
              height: 44,
              fontSize: compact ? 16 : 14,
            }}
          />
        </View>
        {isFetching ? (
          <ActivityIndicator style={{ flex: 1 }} color={c.accent} />
        ) : error ? (
          <View style={{ flex: 1, gap: 12, alignItems: "center" }}>
            <Text style={{ color: c.statusDanger }}>{error.message}</Text>
          </View>
        ) : (
          <FlatList
            key={current}
            style={{ flex: 1, minHeight: 0 }}
            keyboardShouldPersistTaps="handled"
            data={data?.children}
            keyExtractor={(path) => path}
            ListEmptyComponent={
              <Text style={{ color: c.foregroundMuted, padding: 12 }}>
                {current
                  ? "No subdirectories"
                  : "Enter an absolute path on the selected host."}
              </Text>
            }
            renderItem={({ item }) => (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={"Open " + item}
                onPress={() => open(item)}
                style={({ pressed }) => ({
                  ...row,
                  paddingHorizontal: 10,
                  paddingVertical: 12,
                  borderRadius: 10,
                  backgroundColor: pressed ? c.surface2 : c.surface0,
                })}
              >
                <Icon name="Folder" size={17} color={c.foregroundMuted} />
                <Text
                  numberOfLines={1}
                  ellipsizeMode="middle"
                  style={{ flex: 1, fontSize: 15, color: c.foreground }}
                >
                  {current ? item.split(/[\\/]/).pop() : item}
                </Text>
                <Icon name="ChevronRight" size={16} color={c.foregroundMuted} />
              </Pressable>
            )}
          />
        )}
        {!changed && data?.restriction && (
          <Text style={{ color: c.foregroundMuted }}>{data.restriction}</Text>
        )}
        <View style={{ ...row, justifyContent: "flex-end" }}>
          <Button c={c} compact={compact} label="Cancel" onPress={close} />
          <Button
            c={c}
            compact={compact}
            variant="primary"
            label={changed ? "Open path" : error ? "Retry" : "Use directory"}
            disabled={
              changed
                ? !input.trim()
                : isFetching || (!error && (!data?.cwd || !!data.restriction))
            }
            onPress={submit}
          />
        </View>
      </Modal.Content>
    </Modal>
  );
}
