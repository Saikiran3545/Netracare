import type { ReactNode } from "react";

import { Header } from "./Header";

interface ShellProps {
  eyebrow: string;
  title: string;
  subtitle?: string;
  children: ReactNode;
}

export function Shell({ eyebrow, title, subtitle, children }: ShellProps) {
  return (
    <div className="app-shell">
      <Header />
      <main className="page">
        <div className="page-head">
          <span className="eyebrow">{eyebrow}</span>
          <h1>{title}</h1>
          {subtitle ? <p className="lede">{subtitle}</p> : null}
        </div>
        {children}
      </main>
      <footer className="footer">
        <span>NetraCare is a fictional clinic. All data is synthetic.</span>
        <span aria-hidden="true">·</span>
        <span>Every booking is checked by the server.</span>
      </footer>
    </div>
  );
}
