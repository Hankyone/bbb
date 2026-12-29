import { ResourceOverflowMenu } from "@/components/ui/resource-list";

export function AutomationActionsMenu({
  name,
  pending,
  runDisabledReason,
  onRunNow,
  onDismissFailure,
  onDelete,
}: {
  name: string;
  pending: boolean;
  runDisabledReason?: string;
  onRunNow: () => void;
  onDismissFailure?: () => void;
  onDelete: () => void;
}) {
  return (
    <ResourceOverflowMenu
      label={`${name} actions`}
      disabled={pending}
      items={[
        {
          label: "Run now",
          icon: "Play",
          disabled: runDisabledReason !== undefined,
          disabledReason: runDisabledReason,
          onSelect: onRunNow,
        },
        ...(onDismissFailure === undefined
          ? []
          : [
              {
                label: "Dismiss failure",
                icon: "Check" as const,
                onSelect: onDismissFailure,
              },
            ]),
        { kind: "separator" },
        {
          label: "Delete",
          icon: "Trash2",
          tone: "destructive",
          onSelect: onDelete,
        },
      ]}
    />
  );
}
