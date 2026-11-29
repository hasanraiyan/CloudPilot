"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { apiFetch } from "@/lib/api";

export type DashboardUser = { id: string; email: string; name: string | null; imageUrl: string | null; createdAt: string; providers: string[] };
export type Workspace = { id: string; name: string; slug: string; role: string };
type ContextValue = { user: DashboardUser | null; workspaces: Workspace[]; activeWorkspace: Workspace | null; loading: boolean; switchingWorkspace: boolean; workspaceVersion: (id: string) => number | undefined; switchWorkspace: (id: string) => Promise<void>; refresh: () => Promise<void> };
const DashboardContext = createContext<ContextValue | null>(null);

export function DashboardProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [user, setUser] = useState<DashboardUser | null>(null);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [switchingWorkspace, setSwitchingWorkspace] = useState(false);
  const workspace = useRef({ id: "", version: 0, switching: false });
  const workspaceVersion = useCallback((id: string) => {
    const current = workspace.current;
    return !current.switching && current.id === id ? current.version : undefined;
  }, []);
  const refresh = useCallback(async () => {
    const version = workspace.current.version;
    try {
      const [profile, result] = await Promise.all([apiFetch<DashboardUser>("/auth/me"), apiFetch<{ workspaces: Workspace[]; activeWorkspaceId: string | null }>("/workspaces")]);
      if (!workspace.current.switching && workspace.current.version === version) {
        const id = result.activeWorkspaceId ?? "";
        if (workspace.current.id !== id) {
          workspace.current.id = id;
          workspace.current.version++;
        }
        setActiveId(result.activeWorkspaceId);
      }
      setUser(profile); setWorkspaces(result.workspaces);
    } catch { router.replace("/login"); }
    finally { setLoading(false); }
  }, [router]);
  useEffect(() => { const timer = window.setTimeout(() => { void refresh(); }, 0); return () => window.clearTimeout(timer); }, [refresh]);
  const switchWorkspace = useCallback(async (id: string) => {
    if (workspace.current.switching || workspace.current.id === id) return;
    workspace.current.switching = true;
    workspace.current.version++;
    setSwitchingWorkspace(true);
    try {
      await apiFetch(`/workspaces/${id}/activate`, { method: "POST", body: "{}" });
      workspace.current.id = id;
      setActiveId(id);
      router.refresh();
    } catch (error) {
      // A dropped response can arrive after the server has changed the active workspace.
      const current = await apiFetch<{ workspaces: Workspace[]; activeWorkspaceId: string | null }>("/workspaces")
        .catch(() => null);
      workspace.current.id = current?.activeWorkspaceId ?? "";
      setActiveId(current?.activeWorkspaceId ?? null);
      if (current) setWorkspaces(current.workspaces);
      throw error;
    } finally {
      workspace.current.switching = false;
      setSwitchingWorkspace(false);
    }
  }, [router]);
  const value = useMemo(() => ({ user, workspaces, activeWorkspace: workspaces.find((workspace) => workspace.id === activeId) ?? null, loading, switchingWorkspace, workspaceVersion, switchWorkspace, refresh }), [user, workspaces, activeId, loading, switchingWorkspace, workspaceVersion, switchWorkspace, refresh]);
  return <DashboardContext.Provider value={value}>{loading || !user ? <div className="min-h-screen animate-pulse bg-zinc-50 dark:bg-zinc-950" aria-label="Loading dashboard" /> : children}</DashboardContext.Provider>;
}
export function useDashboard() {
  const context = useContext(DashboardContext);
  if (!context) throw new Error("useDashboard must be used inside DashboardProvider");
  return context;
}
