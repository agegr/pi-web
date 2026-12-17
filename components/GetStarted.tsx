"use client";

import type { ReactNode } from "react";
import { useI18n } from "@/hooks/useI18n";
import { DEFAULT_CWD_PARENT, STARTER_DIR, localDateStamp } from "@/lib/default-cwd-name";
import type { ModelsSettingsTarget } from "@/lib/settings-navigation";
import { ModelOnboarding } from "./ModelOnboarding";
import { CheckIcon, FolderIcon, FolderPlusIcon } from "./SidebarIcons";

/** The project step: its three choices before a folder is picked, the folder once one is. */
export type GetStartedProjectStep =
  | {
      kind: "choose";
      /** ~/pi-cwd/starter, created with its sample files the first time. */
      onStarterProject: () => void;
      /** Today's ~/pi-cwd folder, as "Use default directory". */
      onEmptyProject: () => void;
      /** The folder picker; focus goes back to `opener` when it closes without a pick. */
      onOpenFolder: (opener: HTMLElement) => void;
    }
  /** `folder`: the new-session bar, which also changes it. */
  | { kind: "done"; folder: ReactNode };

/**
 * The model step: left out while a model is available, a grey title until a
 * folder is picked, then the providers.
 */
export type GetStartedModelStep =
  | "hidden"
  | "pending"
  | { onOpenModelsSettings: (target: ModelsSettingsTarget) => void };

interface Props {
  project: GetStartedProjectStep;
  model: GetStartedModelStep;
}

/**
 * "Get started", what a first session needs, one step open at a time: a folder
 * (AppShell, before one is picked), then a model (ChatWindow's empty new
 * session, while none is available). Each step that is already met is done or
 * left out, so a user with a model sees only the folders, and one whose key
 * stopped working sees only the providers under the folder in use.
 */
export function GetStarted({ project, model }: Props) {
  const { t } = useI18n();
  const numbered = model !== "hidden";
  return (
    <section className="get-started" aria-labelledby="get-started-title">
      <h2 id="get-started-title" className="get-started-title">{t("workspace.getStarted")}</h2>
      <ol className="get-started-steps">
        <Step
          id="get-started-project"
          number={numbered ? 1 : null}
          state={project.kind === "done" ? "done" : "active"}
          title={t("workspace.stepProject")}
        >
          {project.kind === "done" ? project.folder : <ProjectChoices step={project} />}
        </Step>
        {model !== "hidden" && (
          <Step
            id="get-started-model"
            number={2}
            state={model === "pending" ? "pending" : "active"}
            title={t("workspace.stepModel")}
          >
            {model !== "pending" && (
              <ModelOnboarding labelledBy="get-started-model" onOpenModelsSettings={model.onOpenModelsSettings} />
            )}
          </Step>
        )}
      </ol>
    </section>
  );
}

function Step({ id, number, state, title, children }: {
  id: string;
  /** null for the only step. */
  number: number | null;
  state: "active" | "done" | "pending";
  title: string;
  children?: ReactNode;
}) {
  return (
    <li className={`get-started-step is-${state}`} aria-current={state === "active" ? "step" : undefined}>
      <h3 id={id} className="get-started-step-title">
        {number !== null && (
          <span className="get-started-step-marker" aria-hidden="true">
            {state === "done" ? <CheckIcon size={12} /> : number}
          </span>
        )}
        {title}
      </h3>
      {children && <div className="get-started-step-body">{children}</div>}
    </li>
  );
}

function ProjectChoices({ step }: { step: Extract<GetStartedProjectStep, { kind: "choose" }> }) {
  const { t } = useI18n();
  // Where each folder goes, so the user knows before a click writes anything.
  // The date is the page's: the server's "today" differs only across a time zone.
  const starterPath = `~/${DEFAULT_CWD_PARENT}/${STARTER_DIR}`;
  const emptyPath = `~/${DEFAULT_CWD_PARENT}/${localDateStamp()}`;
  return (
    <ul className="project-onboarding-grid" aria-labelledby="get-started-project">
      <Choice
        label={t("workspace.starterProject")}
        hint={t("workspace.starterProjectHint")}
        path={starterPath}
        icon={(
          <svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M11 3l1.9 5.1L18 10l-5.1 1.9L11 17l-1.9-5.1L4 10l5.1-1.9z" />
            <path d="M18.5 15l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z" />
          </svg>
        )}
        onClick={() => step.onStarterProject()}
      />
      <Choice
        label={t("workspace.emptyProject")}
        hint={t("workspace.emptyProjectHint")}
        path={emptyPath}
        icon={<FolderPlusIcon size={20} />}
        onClick={() => step.onEmptyProject()}
      />
      <Choice
        label={t("workspace.openFolder")}
        hint={t("workspace.openFolderHint")}
        icon={<FolderIcon size={20} />}
        onClick={(button) => step.onOpenFolder(button)}
      />
    </ul>
  );
}

interface ChoiceProps {
  label: string;
  hint: string;
  /** The folder the choice creates, when it creates one. */
  path?: string;
  icon: ReactNode;
  onClick: (button: HTMLButtonElement) => void;
}

function Choice({ label, hint, path, icon, onClick }: ChoiceProps) {
  return (
    <li className="project-onboarding-cell">
      <button type="button" className="project-onboarding-option" onClick={(event) => onClick(event.currentTarget)}>
        <span className="project-onboarding-icon">{icon}</span>
        <span className="project-onboarding-text">
          <span className="project-onboarding-name">{label}</span>
          <span className="project-onboarding-hint">{hint}</span>
          {path && <span className="project-onboarding-path">{path}</span>}
        </span>
      </button>
    </li>
  );
}
