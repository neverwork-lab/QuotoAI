import codex from "../assets/providers/codex.svg";
import antigravity from "../assets/providers/antigravity.svg";
import claude from "../assets/providers/claude-code.svg";
import cursor from "../assets/providers/cursor.svg";
import copilot from "../assets/providers/github-copilot.svg";
import muse from "../assets/providers/meta.svg";
import type { ProviderKind } from "../types/account";
import "./provider-icon.scss";

const LOGOS: Record<ProviderKind, string> = {
  codex,
  antigravity,
  claude,
  cursor,
  copilot,
  muse,
};

export function ProviderIcon({
  provider,
  size = 15,
}: {
  provider: ProviderKind;
  size?: number;
}) {
  const monochrome = ["codex", "cursor", "copilot"].includes(provider);
  return (
    <img
      src={LOGOS[provider]}
      className={`provider-logo${monochrome ? " provider-logo--monochrome" : ""}`}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      draggable={false}
    />
  );
}
