import { NavigationArrow } from "@phosphor-icons/react";
import { readable } from "../lib/data";
export function Logo() {
  return (
    <div className="brand">
      <NavigationArrow weight="fill" size={26} />
      SiteNav
    </div>
  );
}
export function Problem({ error }: { error?: Error | null }) {
  return error ? <p role="alert">{error.message}</p> : null;
}
export function Status({ status }: { status: string }) {
  return <span className={`status ${status}`}>{readable(status)}</span>;
}
export function Loading() {
  return (
    <p role="status" className="p-6 muted">
      Loading…
    </p>
  );
}
