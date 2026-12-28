"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";

import { roleHome, useAuth } from "@/lib/auth";

import { ThemeToggle } from "./ThemeToggle";

export function Logo() {
  return (
    <svg
      className="logo"
      width="36"
      height="36"
      viewBox="0 0 36 36"
      role="img"
      aria-label="NetraCare eye mark"
    >
      <rect width="36" height="36" rx="11" fill="var(--accent)" />
      <path
        d="M6.5 18c3.4-5.3 7-8 11.5-8s8.1 2.7 11.5 8c-3.4 5.3-7 8-11.5 8S9.9 23.3 6.5 18Z"
        fill="none"
        stroke="var(--accent-contrast)"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
      <circle cx="18" cy="18" r="3.4" fill="var(--accent-contrast)" />
      <circle cx="18" cy="18" r="1.4" fill="var(--accent)" />
    </svg>
  );
}

export function Header() {
  const { auth, signOut } = useAuth();
  const router = useRouter();

  if (!auth) return null;

  const handleSignOut = () => {
    signOut();
    router.replace("/");
  };

  return (
    <header className="topbar">
      <div className="topbar-inner">
        <Link href={roleHome(auth.role)} className="brand">
          <Logo />
          <span className="brand-text">
            <strong>NetraCare</strong>
            <span>Eye clinic</span>
          </span>
        </Link>

        <div className="topbar-right">
          <span className={`role-pill role-${auth.role}`}>{auth.role}</span>
          <span className="whoami">{auth.user.name}</span>
          <ThemeToggle />
          <button type="button" className="btn btn-ghost btn-sm" onClick={handleSignOut}>
            Sign out
          </button>
        </div>
      </div>
    </header>
  );
}
