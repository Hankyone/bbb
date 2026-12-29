import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { sdk } from "@/lib/sdk";
import { useSetRootComposeProjectId } from "@/lib/root-compose-selection";
import { getRootComposeRoutePath } from "@/lib/route-paths";
import { privateUpdateDraftSearch } from "@/lib/private-update-draft";

export function usePrivateBuildUpdateDraft(onNavigate?: () => void) {
  const navigate = useNavigate();
  const setProjectId = useSetRootComposeProjectId();
  return useMutation({
    meta: { showErrorToast: false },
    mutationFn: (version: string) =>
      sdk.system.experimental_privateBuildUpdateDraft({ version }),
    onSuccess: (draft) => {
      setProjectId(draft.projectId);
      void navigate(
        getRootComposeRoutePath() +
          privateUpdateDraftSearch(draft.projectId, draft.version),
        { state: { initialPrompt: draft.prompt, focusPrompt: true } },
      );
      onNavigate?.();
    },
    onError: (error) =>
      toast.error("Could not prepare the update draft", {
        description: error.message,
      }),
  });
}
