import { Check, HandPalm, X } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import type { ApprovalRequest } from "../../shared/types.ts";

interface ApprovalCardProps {
  approval: ApprovalRequest;
  onDecide: (approvalId: string, approved: boolean) => void;
}

export function ApprovalCard({ approval, onDecide }: ApprovalCardProps) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const remainingSec = Math.max(0, Math.ceil((approval.expiresAt - now) / 1000));
  const expired = remainingSec === 0;
  const fields = Object.entries(approval.formFields);

  return (
    <section
      className="sn-msg-enter rounded-xl border p-3 flex flex-col gap-2.5"
      aria-label="Approval required"
      style={{
        borderColor: "var(--amber)",
        background: "var(--amber-wash)",
        borderRadius: "var(--r-md)",
      }}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <HandPalm
            size={16}
            weight="fill"
            style={{ color: "var(--amber)" }}
            className="shrink-0"
            aria-hidden="true"
          />
          <h3 className="m-0 font-semibold text-sm" style={{ color: "var(--ink)" }}>
            Approval required
          </h3>
        </div>
        <span className="tabular text-xs font-medium shrink-0" style={{ color: "var(--amber)" }}>
          {expired ? "Expired" : `${remainingSec}s`}
        </span>
      </div>

      <p className="m-0 text-xs" style={{ color: "var(--ink)" }}>
        {approval.reason}
      </p>

      <dl
        className="m-0 rounded-lg border p-2 flex flex-col gap-1.5 text-xs"
        style={{
          background: "var(--bg)",
          borderColor: "var(--line)",
          borderRadius: "var(--r-sm)",
        }}
      >
        <div>
          <dt className="font-medium" style={{ color: "var(--dim)" }}>
            Action
          </dt>
          <dd className="m-0 font-semibold" style={{ color: "var(--ink)" }}>
            {approval.targetLabel} ({approval.action.name.replace(/_/g, " ")})
          </dd>
        </div>
        <div>
          <dt className="font-medium" style={{ color: "var(--dim)" }}>
            Destination
          </dt>
          <dd
            className="m-0 break-all"
            style={{ color: "var(--ink)", unicodeBidi: "isolate", direction: "ltr" }}
          >
            {approval.destination}
          </dd>
        </div>
        {fields.length > 0 && (
          <div>
            <dt className="font-medium mb-1" style={{ color: "var(--dim)" }}>
              Current form fields
            </dt>
            <dd className="m-0 flex flex-col gap-1">
              {fields.map(([key, value]) => (
                <div key={key} className="flex justify-between gap-2">
                  <span style={{ color: "var(--dim)" }} className="truncate">
                    {key}
                  </span>
                  <span
                    className="font-medium text-right break-words max-w-[60%]"
                    style={{ color: "var(--ink)", unicodeBidi: "isolate" }}
                  >
                    {value}
                  </span>
                </div>
              ))}
            </dd>
          </div>
        )}
      </dl>

      <div className="flex items-center justify-end gap-2">
        <button
          type="button"
          className="sn-btn sn-btn-danger"
          onClick={() => onDecide(approval.id, false)}
        >
          <X size={14} aria-hidden="true" />
          Deny
        </button>
        <button
          type="button"
          className="sn-btn sn-btn-primary"
          disabled={expired}
          onClick={() => onDecide(approval.id, true)}
        >
          <Check size={14} aria-hidden="true" />
          Approve
        </button>
      </div>
    </section>
  );
}
