import { useEffect, useState, type MouseEvent } from "react";
import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { dispatchNativeDrop, readClipboardAttachment } from "./src/clipboard";

function ClipboardAttachAction() {
  const [status, setStatus] = useState<"idle" | "busy" | "attached">("idle");
  const busy = status === "busy";

  useEffect(() => {
    if (status !== "attached") return;
    const timer = window.setTimeout(() => setStatus("idle"), 1200);
    return () => window.clearTimeout(timer);
  }, [status]);

  async function attach(event: MouseEvent<HTMLButtonElement>) {
    const promptbox = event.currentTarget.closest<HTMLElement>("[data-promptbox]");
    if (!promptbox) {
      toast.error("Could not find this composer.");
      return;
    }

    setStatus("busy");
    try {
      const payload = await readClipboardAttachment(navigator.clipboard);
      if (!payload) {
        setStatus("idle");
        toast("Clipboard is empty.");
        return;
      }
      dispatchNativeDrop(promptbox, payload);
      setStatus("attached");
    } catch (error) {
      setStatus("idle");
      const message = error instanceof DOMException && error.name === "NotAllowedError"
        ? "Tap Paste when your device asks, then try again."
        : "Could not read the clipboard.";
      toast.error(message);
    }
  }

  const iconName = status === "busy" ? "Loading" : status === "attached" ? "Check" : "Paperclip";

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="h-7 w-7 text-muted-foreground hover:text-foreground"
      aria-label="Attach clipboard as a file"
      disabled={busy}
      onClick={(event) => void attach(event)}
    >
      <Icon
        name={iconName}
        className={busy ? "animate-spin" : undefined}
        aria-hidden="true"
      />
    </Button>
  );
}

export default definePluginApp((app) => {
  app.composer.customize({
    id: "clipboard-attach",
    actions: [{ id: "attach-clipboard", component: ClipboardAttachAction }],
  });
});
