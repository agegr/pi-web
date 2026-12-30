"use client";

import { BranchIcon, ChevronIcon, FolderIcon } from "./SidebarIcons";

interface Props {
  cwd: string;
  branch: string | null;
  layout: "inline" | "row" | "stacked";
  label: string;
  onPick: () => void;
}

export function RemoteLocationPicker({ cwd, branch, layout, label, onPick }: Props) {
  const inline = layout === "inline";
  const trimmed = cwd.replace(/\/+$/, "");
  const name = trimmed ? trimmed.split("/").pop() || "/" : "/";
  return (
    <div className={`project-picker is-${layout}`} role="group" aria-label={label}>
      <button
        type="button"
        className="project-picker-button is-project"
        title={cwd}
        onClick={onPick}
      >
        {inline && <FolderIcon size={12} className="project-picker-icon" />}
        {inline ? (
          <span className="project-picker-name">
            <span className="project-picker-leaf">{name}</span>
          </span>
        ) : (
          <span className="project-picker-path"><span>{cwd}</span></span>
        )}
        {inline && <ChevronIcon size={9} className="project-picker-chevron sidebar-icon-down" />}
      </button>
      {branch && (
        <button
          type="button"
          className="project-picker-button"
          title={branch}
          onClick={onPick}
        >
          <BranchIcon size={11} className="project-picker-icon" />
          <span className="project-picker-path"><span>{branch}</span></span>
          <ChevronIcon size={9} className="project-picker-chevron sidebar-icon-down" />
        </button>
      )}
    </div>
  );
}
