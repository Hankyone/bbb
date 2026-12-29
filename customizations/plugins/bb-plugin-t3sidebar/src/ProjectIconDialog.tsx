import { useState } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import { useRpc, type PluginSidebarProject } from "@get-bb/plugin-sdk/app";
import { Dialog, DialogContent, DialogTitle } from "@bb/shared-ui/dialog";
import { Button } from "@bb/shared-ui/button";
import { Input } from "@bb/shared-ui/input";
import { Tooltip, TooltipTrigger, TooltipContent } from "@bb/shared-ui/tooltip";
import { toast } from "sonner";
import type { t3sidebarRpcContract } from "./contract";
import { projectIconQueue } from "./projectIconQueue";
import {
  PROJECT_ICON_NAMES,
  PROJECT_ICON_GLYPHS,
  projectIconChoiceSchema,
  type ProjectIconChoice,
} from "./projectIconChoice";

const EMOJIS = [
  "📁",
  "🚀",
  "🤖",
  "🧠",
  "🛠️",
  "💻",
  "🌐",
  "📱",
  "🎨",
  "🎬",
  "🎵",
  "📷",
  "🔬",
  "🧪",
  "📚",
  "📝",
  "💡",
  "⚡",
  "🔥",
  "🌱",
  "🏠",
  "🛡️",
  "🎯",
  "⭐",
];

export function ProjectIconDialog({
  project,
  open,
  onOpenChange,
}: {
  project: PluginSidebarProject;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const rpc = useRpc<typeof t3sidebarRpcContract>();
  const [tab, setTab] = useState<"emoji" | "icon">("emoji");
  const [emoji, setEmoji] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (icon: ProjectIconChoice | null) => {
    setPending(true);
    setError(null);
    try {
      await rpc.call("setProjectIcon", { projectId: project.id, icon });
      projectIconQueue.invalidate();
      onOpenChange(false);
    } catch {
      toast.error("Couldn't save the project icon. Try again.");
    } finally {
      setPending(false);
    }
  };
  return (
    <Dialog modal={false} open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm" aria-describedby={undefined}>
        <DialogTitle>{project.name} icon</DialogTitle>
        <div className="flex gap-1" role="group" aria-label="Icon type">
          <Button
            variant={tab === "emoji" ? "secondary" : "ghost"}
            size="sm"
            aria-pressed={tab === "emoji"}
            onClick={() => setTab("emoji")}
          >
            Emoji
          </Button>
          <Button
            variant={tab === "icon" ? "secondary" : "ghost"}
            size="sm"
            aria-pressed={tab === "icon"}
            onClick={() => setTab("icon")}
          >
            Icons
          </Button>
        </div>
        {tab === "emoji" ? (
          <>
            <div className="grid grid-cols-6 gap-1">
              {EMOJIS.map((value) => (
                <Button
                  key={value}
                  variant="ghost"
                  size="icon"
                  disabled={pending}
                  aria-label={`Use ${value}`}
                  onClick={() => void save({ type: "emoji", value })}
                >
                  <span className="text-xl">{value}</span>
                </Button>
              ))}
            </div>
            <form
              className="flex gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                const result = projectIconChoiceSchema.safeParse({
                  type: "emoji",
                  value: emoji,
                });
                if (!result.success) {
                  setError("Enter one emoji.");
                  return;
                }
                void save(result.data);
              }}
            >
              <Input
                value={emoji}
                onChange={(event) => {
                  setEmoji(event.target.value);
                  setError(null);
                }}
                aria-label="Custom emoji"
                placeholder="Paste an emoji"
                maxLength={64}
                disabled={pending}
                aria-invalid={error !== null}
              />
              <Button
                type="submit"
                size="sm"
                disabled={pending || !emoji.trim()}
              >
                Use
              </Button>
            </form>
            {error ? (
              <p role="alert" className="text-sm text-destructive-text">
                {error}
              </p>
            ) : null}
          </>
        ) : (
          <div className="grid grid-cols-6 gap-1">
            {PROJECT_ICON_NAMES.map((name) => (
              <Tooltip key={name} delayDuration={0}>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    disabled={pending}
                    aria-label={`Use ${name} icon`}
                    onClick={() => void save({ type: "icon", name })}
                  >
                    <HugeiconsIcon
                      icon={PROJECT_ICON_GLYPHS[name]}
                      className="size-5"
                    />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{name}</TooltipContent>
              </Tooltip>
            ))}
          </div>
        )}
        <Button
          variant="ghost"
          size="sm"
          disabled={pending}
          onClick={() => void save(null)}
        >
          {project.isPersonal ? "Use default icon" : "Use automatic icon"}
        </Button>
      </DialogContent>
    </Dialog>
  );
}
