import { z } from "zod";
import type { IconSvgElement } from "@hugeicons/react";
import FolderIcon from "@hugeicons/core-free-icons/Folder01Icon";
import ComputerTerminal01Icon from "@hugeicons/core-free-icons/ComputerTerminal01Icon";
import SourceCodeIcon from "@hugeicons/core-free-icons/SourceCodeIcon";
import BotIcon from "@hugeicons/core-free-icons/BotIcon";
import WorkflowCircle03Icon from "@hugeicons/core-free-icons/WorkflowCircle03Icon";
import Target02Icon from "@hugeicons/core-free-icons/Target02Icon";
import Bug01Icon from "@hugeicons/core-free-icons/Bug01Icon";
import ToolboxIcon from "@hugeicons/core-free-icons/ToolboxIcon";
import AiBrain01Icon from "@hugeicons/core-free-icons/AiBrain01Icon";
import InternetIcon from "@hugeicons/core-free-icons/InternetIcon";
import CloudIcon from "@hugeicons/core-free-icons/CloudIcon";
import Book02Icon from "@hugeicons/core-free-icons/Book02Icon";
import ChartColumnIcon from "@hugeicons/core-free-icons/ChartColumnIcon";
import Coffee02Icon from "@hugeicons/core-free-icons/Coffee02Icon";
import Layers01Icon from "@hugeicons/core-free-icons/Layers01Icon";
import StarIcon from "@hugeicons/core-free-icons/StarIcon";
import SecurityCheckIcon from "@hugeicons/core-free-icons/SecurityCheckIcon";
import SmartPhone01Icon from "@hugeicons/core-free-icons/SmartPhone01Icon";

export const PROJECT_ICON_NAMES = [
  "Folder",
  "Terminal",
  "Code",
  "Bot",
  "Workflow",
  "Target",
  "Bug",
  "Tools",
  "Brain",
  "Globe",
  "Cloud",
  "Book",
  "Chart",
  "Coffee",
  "Layers",
  "Star",
  "Security",
  "Phone",
] as const;

export const PROJECT_ICON_GLYPHS: Record<
  (typeof PROJECT_ICON_NAMES)[number],
  IconSvgElement
> = {
  Folder: FolderIcon,
  Terminal: ComputerTerminal01Icon,
  Code: SourceCodeIcon,
  Bot: BotIcon,
  Workflow: WorkflowCircle03Icon,
  Target: Target02Icon,
  Bug: Bug01Icon,
  Tools: ToolboxIcon,
  Brain: AiBrain01Icon,
  Globe: InternetIcon,
  Cloud: CloudIcon,
  Book: Book02Icon,
  Chart: ChartColumnIcon,
  Coffee: Coffee02Icon,
  Layers: Layers01Icon,
  Star: StarIcon,
  Security: SecurityCheckIcon,
  Phone: SmartPhone01Icon,
};

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
export const projectIconChoiceSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("emoji"),
      value: z
        .string()
        .trim()
        .min(1)
        .max(64)
        .refine(
          (value) =>
            [...segmenter.segment(value)].length === 1 &&
            /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20e3]/u.test(
              value,
            ),
          "Enter one emoji",
        ),
    })
    .strict(),
  z
    .object({ type: z.literal("icon"), name: z.enum(PROJECT_ICON_NAMES) })
    .strict(),
]);
export type ProjectIconChoice = z.infer<typeof projectIconChoiceSchema>;
export const PROJECT_ICONS_CHANNEL = "project-icons";

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;")
    .replaceAll(">", "&gt;");
}

export function renderProjectIcon(choice: ProjectIconChoice) {
  const body =
    choice.type === "emoji"
      ? `<text x="16" y="27" fill="currentColor" stroke="none" text-anchor="middle" font-size="28" font-family="Apple Color Emoji, Segoe UI Emoji, Noto Color Emoji">${escapeXml(choice.value)}</text>`
      : PROJECT_ICON_GLYPHS[choice.name]
          .map(([tag, attributes]) => {
            const attrs = Object.entries(attributes)
              .filter(([key]) => key !== "key")
              .map(
                ([key, value]) =>
                  `${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}="${escapeXml(String(value))}"`,
              )
              .join(" ");
            return `<${tag} ${attrs}/>`;
          })
          .join("");
  const size = choice.type === "emoji" ? 32 : 24;
  const svgData = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" fill="none" stroke="currentColor" stroke-width="1.5">${body}</svg>`;
  return {
    dataUri: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgData)}`,
    svgData,
    kind: "custom",
  };
}
