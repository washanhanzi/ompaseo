import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, Modal } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text } from "react-native";

export type Colors = PluginScreenProps["theme"]["colors"];
export const row = {
  flexDirection: "row",
  alignItems: "center",
  gap: 8,
} as const;
export const wrap = { ...row, flexWrap: "wrap" } as const;

export function Button({
  c,
  label,
  icon,
  onPress,
  disabled,
  variant = "normal",
  hint,
  iconOnly,
  compact,
}: {
  c: Colors;
  label: string;
  icon?: string;
  onPress: () => void;
  disabled?: boolean;
  variant?: "normal" | "primary" | "danger" | "picker";
  hint?: string;
  iconOnly?: boolean;
  compact: boolean;
}) {
  const primary = variant === "primary";
  const picker = variant === "picker";
  const color = primary
    ? c.accentForeground
    : variant === "danger"
      ? c.statusDanger
      : c.foreground;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={hint ?? label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        ...row,
        justifyContent: "center",
        maxWidth: "100%",
        minHeight: compact ? 44 : 34,
        paddingHorizontal: iconOnly ? 0 : primary ? 16 : 12,
        width: iconOnly ? 44 : undefined,
        borderRadius: 24,
        borderWidth: 1,
        borderColor: primary ? c.accent : c.border,
        backgroundColor: primary ? c.accent : pressed ? c.surface2 : c.surface0,
        opacity: disabled ? 0.5 : pressed ? 0.78 : 1,
      })}
    >
      {icon && <Icon name={icon} color={color} size={iconOnly ? 20 : 15} />}
      {!iconOnly && (
        <Text
          numberOfLines={1}
          style={{
            fontSize: 14,
            flexShrink: 1,
            fontWeight: primary ? "600" : "500",
            color,
          }}
        >
          {label}
        </Text>
      )}
      {picker && (
        <Icon name="ChevronDown" size={14} color={c.foregroundMuted} />
      )}
    </Pressable>
  );
}

export function Setting({
  c,
  title,
  icon,
  value,
  options,
  onSelect,
  compact,
  disabled,
}: {
  c: Colors;
  title: string;
  icon: string;
  value: string;
  options: { id: string; label: string }[];
  onSelect: (id: string) => void;
  compact: boolean;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const name = options.find((o) => o.id === value)?.label ?? "Unavailable";
  const canPick = options.length > 1 || !options.some((o) => o.id === value);
  return (
    <>
      <Pressable
        disabled={!canPick || disabled}
        onPress={() => setOpen(true)}
        accessibilityLabel={title + ", " + name}
        accessibilityRole={canPick ? "button" : "text"}
        style={({ pressed }) => ({
          ...row,
          gap: 6,
          flexShrink: 1,
          minHeight: compact ? 44 : 32,
          opacity: pressed ? 0.65 : 1,
        })}
      >
        <Icon name={icon} size={15} color={c.foregroundMuted} />
        <Text
          numberOfLines={1}
          style={{ color: c.foregroundMuted, fontSize: 14, flexShrink: 1 }}
        >
          {name}
        </Text>
        {canPick && (
          <Icon name="ChevronDown" size={14} color={c.foregroundMuted} />
        )}
      </Pressable>
      {open && (
        <Modal
          open
          title={"Choose " + title.toLowerCase()}
          onOpenChange={setOpen}
        >
          <Modal.Content contentContainerStyle={{ padding: 12, gap: 2 }}>
            {options.map((o) => (
              <Pressable
                key={o.id}
                accessibilityRole="button"
                accessibilityState={{ selected: o.id === value }}
                onPress={() => {
                  onSelect(o.id);
                  setOpen(false);
                }}
                style={({ pressed }) => ({
                  ...row,
                  paddingHorizontal: 12,
                  minHeight: 46,
                  borderRadius: 10,
                  backgroundColor:
                    pressed || o.id === value ? c.surface1 : c.surface0,
                })}
              >
                <Icon name={icon} size={16} color={c.foregroundMuted} />
                <Text style={{ flex: 1, color: c.foreground }}>{o.label}</Text>
                {o.id === value && (
                  <Icon name="Check" size={16} color={c.accent} />
                )}
              </Pressable>
            ))}
          </Modal.Content>
        </Modal>
      )}
    </>
  );
}
