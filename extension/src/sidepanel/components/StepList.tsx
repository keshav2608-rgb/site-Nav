import {
  CaretDown,
  CaretRight,
  CheckCircle,
  CircleNotch,
  HandPalm,
  Prohibit,
  WarningCircle,
} from "@phosphor-icons/react";
import { useState } from "react";
import type { StepRecord } from "../../shared/types.ts";

function StepIcon({ status }: { status: StepRecord["status"] }) {
  switch (status) {
    case "done":
      return (
        <CheckCircle size={14} weight="fill" style={{ color: "var(--green)" }} aria-hidden="true" />
      );
    case "running":
      return (
        <CircleNotch
          size={14}
          className="sn-spin"
          style={{ color: "var(--blue)" }}
          aria-hidden="true"
        />
      );
    case "awaiting_approval":
      return (
        <HandPalm size={14} weight="fill" style={{ color: "var(--amber)" }} aria-hidden="true" />
      );
    case "denied":
    case "blocked":
      return (
        <Prohibit size={14} weight="fill" style={{ color: "var(--amber)" }} aria-hidden="true" />
      );
    case "failed":
      return (
        <WarningCircle size={14} weight="fill" style={{ color: "var(--red)" }} aria-hidden="true" />
      );
  }
}

export function StepList({ steps, active }: { steps: StepRecord[]; active: boolean }) {
  const [open, setOpen] = useState(active);
  if (!steps.length) return null;

  const doneCount = steps.filter((s) => s.status === "done").length;
  const summary = active
    ? steps[steps.length - 1]?.label || "Working"
    : `${doneCount} of ${steps.length} actions completed`;

  return (
    <div
      className="rounded-xl border overflow-hidden"
      style={{
        borderColor: "var(--line)",
        background: "var(--base)",
        borderRadius: "var(--r-md)",
      }}
    >
      <button
        type="button"
        className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 text-left cursor-pointer"
        style={{ background: "transparent", border: "none", color: "var(--dim)", fontSize: 12 }}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="flex items-center gap-1.5 min-w-0">
          {open ? (
            <CaretDown size={13} className="shrink-0" aria-hidden="true" />
          ) : (
            <CaretRight size={13} className="shrink-0" aria-hidden="true" />
          )}
          <span className="truncate font-medium" style={{ color: "var(--ink)" }}>
            {summary}
          </span>
        </span>
        <span className="tabular shrink-0">
          {steps.length} {steps.length === 1 ? "step" : "steps"}
        </span>
      </button>

      {open && (
        <ol
          className="m-0 list-none border-t divide-y"
          style={{ borderColor: "var(--line)" }}
          aria-label="Execution steps"
        >
          {steps.map((step) => (
            <li
              key={step.id}
              className="flex items-start gap-2 px-2.5 py-1.5"
              style={{ borderColor: "var(--line)", fontSize: 12 }}
            >
              <span className="mt-0.5 shrink-0">
                <StepIcon status={step.status} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium truncate" style={{ color: "var(--ink)" }}>
                    {step.label}
                  </span>
                  {step.durationMs !== undefined && (
                    <span
                      className="tabular shrink-0"
                      style={{ color: "var(--dim)", fontSize: 11 }}
                    >
                      {step.durationMs < 1000
                        ? `${step.durationMs}ms`
                        : `${(step.durationMs / 1000).toFixed(1)}s`}
                    </span>
                  )}
                </div>
                {step.detail && (
                  <p
                    className="m-0 mt-0.5 break-words"
                    style={{ color: "var(--dim)", fontSize: 11.5 }}
                  >
                    {step.detail}
                  </p>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
