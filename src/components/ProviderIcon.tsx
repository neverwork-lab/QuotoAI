import {
  Bot,
  Code2,
  Cpu,
  GitBranch,
  Sparkles,
  TerminalSquare,
} from "lucide-react";
import type { ProviderKind } from "../types/account";

export function ProviderIcon({
  provider,
  size = 15,
}: {
  provider: ProviderKind;
  size?: number;
}) {
  switch (provider) {
    case "codex":
      return <TerminalSquare size={size} />;
    case "antigravity":
      return <Sparkles size={size} />;
    case "claude":
      return <Bot size={size} />;
    case "cursor":
      return <Code2 size={size} />;
    case "copilot":
      return <GitBranch size={size} />;
    case "muse":
      return <Cpu size={size} />;
  }
}
