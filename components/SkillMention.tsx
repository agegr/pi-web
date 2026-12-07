import { createContext, useContext } from "react";

export const LoadedSkillContext = createContext<{
  name: string;
  expanded: boolean;
  toggle: () => void;
} | null>(null);

export function SkillMention({ name }: { name: string }) {
  const loaded = useContext(LoadedSkillContext);
  const title = `/skill:${name}`;
  if (loaded?.name === name) {
    return <button type="button" className="skill-mention" title={title} aria-expanded={loaded.expanded} onClick={loaded.toggle}>{name}</button>;
  }
  return <span className="skill-mention" title={title}>{name}</span>;
}
