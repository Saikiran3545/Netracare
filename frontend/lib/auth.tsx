"use client";

import { useRouter } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";

import { api, setUnauthorizedHandler, storeToken } from "./api";
import type { AuthState, LoginResponse, Role } from "./types";

const STORAGE_KEY = "netracare.auth";

interface AuthContextValue {
  auth: AuthState | null;
  ready: boolean;
  signIn: (data: LoginResponse) => void;
  signOut: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function roleHome(role: Role): string {
  if (role === "doctor") return "/doctor";
  if (role === "staff") return "/staff";
  return "/patient";
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as AuthState;
        if (parsed?.token && parsed?.role && parsed?.user) {
          storeToken(parsed.token);
          setAuth(parsed);
        }
      }
    } catch {
      // Ignore malformed storage and start signed out.
    }
    setReady(true);
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      localStorage.removeItem(STORAGE_KEY);
      storeToken(null);
      setAuth(null);
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  const signIn = useCallback((data: LoginResponse) => {
    const state: AuthState = { token: data.token, role: data.role, user: data.user };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    storeToken(data.token);
    setAuth(state);
  }, []);

  const signOut = useCallback(() => {
    api.logout().catch(() => undefined);
    localStorage.removeItem(STORAGE_KEY);
    storeToken(null);
    setAuth(null);
  }, []);

  return (
    <AuthContext.Provider value={{ auth, ready, signIn, signOut }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used inside AuthProvider");
  return context;
}

export function RequireRole({ role, children }: { role: Role; children: ReactNode }) {
  const { auth, ready } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (ready && (!auth || auth.role !== role)) router.replace("/");
  }, [ready, auth, role, router]);

  if (!ready) {
    return (
      <div className="fullscreen-loading">
        <span className="spinner" />
        <span>Loading NetraCare...</span>
      </div>
    );
  }
  if (!auth || auth.role !== role) {
    return (
      <div className="fullscreen-loading">
        <span className="spinner" />
        <span>Redirecting to sign in...</span>
      </div>
    );
  }
  return <>{children}</>;
}
