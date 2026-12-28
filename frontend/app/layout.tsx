import type { Metadata } from "next";
import "@fontsource-variable/geist/index.css";
import "./globals.css";
export const metadata: Metadata = {
  title: "SiteNav | Browser workspace",
  description: "Give instructions, review actions, and follow your personal browser agent.",
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
