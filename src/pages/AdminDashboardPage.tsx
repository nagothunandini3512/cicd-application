import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Activity, AlertTriangle, LogOut, RefreshCw, RotateCcw, Server, Shield } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../services/apiClient';

export const AdminDashboardPage: React.FC = () => {
  const { user, logout } = useAuth();
  const [subscriptions, setSubscriptions] = useState<any[]>([]);
  const [toolHealth, setToolHealth] = useState<any[]>([]);
  const [pipelineFailures, setPipelineFailures] = useState<any[]>([]);
  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [selectedLogs, setSelectedLogs] = useState<{ taskId: string; logs: string; error?: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [subs, health, failures, audits] = await Promise.all([
        apiRequest<any[]>('/api/admin/subscriptions'),
        apiRequest<any[]>('/api/admin/tools/health'),
        apiRequest<any[]>('/api/admin/pipeline-failures'),
        apiRequest<any[]>('/api/admin/audit-logs'),
      ]);
      setSubscriptions(subs);
      setToolHealth(health);
      setPipelineFailures(failures);
      setAuditLogs(audits);
    } catch (err: any) {
      setError(err?.detail || err?.message || 'Failed to load admin operations telemetry.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleInspectLogs = async (taskId: string) => {
    try {
      const res = await apiRequest<any>(`/api/admin/provisioning/${taskId}/logs`);
      setSelectedLogs({
        taskId,
        logs: res.sanitized_logs || '',
        error: res.sanitized_error || undefined,
      });
    } catch (err: any) {
      setError(err?.detail || err?.message || 'Unable to fetch logs.');
    }
  };

  const handleRetryProvisioning = async (taskId: string) => {
    try {
      await apiRequest(`/api/admin/provisioning/${taskId}/retry`, { method: 'POST' });
      await loadAll();
    } catch (err: any) {
      setError(err?.detail || err?.message || 'Retry request failed.');
    }
  };

  return (
    <div className="min-h-screen bg-[#0B0D12] text-[#E6ECF5] flex flex-col">
      <header className="h-14 border-b border-[#1E2332] bg-[#10131B] px-6 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Shield className="w-5 h-5 text-[#38C6F4]" />
          <span className="text-sm font-bold text-white">DevForge Platform Operations</span>
        </div>
        <div className="flex items-center gap-3 text-xs">
          <Link to="/pipelines" className="text-[#9BA5BA] hover:text-white">
            Workspace
          </Link>
          <span className="text-[#6B768C]">|</span>
          <span className="text-white font-medium">{user?.username} (Admin)</span>
          <button
            type="button"
            onClick={logout}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#283044] bg-[#141925] hover:bg-[#1C2334] text-[#D5DAE6] cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto p-6 space-y-6">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold text-white tracking-tight">Customer Subscriptions &amp; Infrastructure</h1>
            <p className="text-xs text-[#8C96AA] mt-0.5">
              Inspect Ansible provisioning runs, verify tenant Jenkins/Argo CD health, retry failures, and audit platform actions.
            </p>
          </div>
          <button
            type="button"
            onClick={loadAll}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-[#283044] bg-[#141925] hover:bg-[#1C2334] text-xs font-medium text-white cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        {error && (
          <div className="px-4 py-3 rounded-md bg-rose-950/50 border border-rose-800/60 text-xs text-rose-200">
            {error}
          </div>
        )}

        {/* Subscriptions Table */}
        <section className="rounded-lg border border-[#23293A] bg-[#121620] overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#1E2434] flex items-center gap-2 text-xs font-semibold text-white">
            <Server className="w-4 h-4 text-[#38C6F4]" />
            <span>Tenant Subscriptions ({subscriptions.length})</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#0E1119] text-[#8C96AA] border-b border-[#1E2434]">
                <tr>
                  <th className="px-4 py-2.5">Subscription</th>
                  <th className="px-4 py-2.5">Customer</th>
                  <th className="px-4 py-2.5">Namespace</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Tools</th>
                  <th className="px-4 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1B2030]">
                {subscriptions.map((s) => (
                  <tr key={s.id} className="hover:bg-[#161B28]">
                    <td className="px-4 py-3 font-mono text-white">{s.id}</td>
                    <td className="px-4 py-3">
                      <div className="text-white font-medium">{s.username}</div>
                      <div className="text-[#7B859C]">{s.organization}</div>
                    </td>
                    <td className="px-4 py-3 font-mono text-[#9BA5BA]">{s.namespace}</td>
                    <td className="px-4 py-3 font-mono text-white">{s.status}</td>
                    <td className="px-4 py-3 text-[#9BA5BA]">
                      {(s.tools || []).map((t: any) => `${t.tool_type}:${t.status}`).join(', ') || 'Pending'}
                    </td>
                    <td className="px-4 py-3 text-right space-x-2">
                      {s.latest_task_id && (
                        <button
                          type="button"
                          onClick={() => handleInspectLogs(s.latest_task_id)}
                          className="px-2.5 py-1 rounded border border-[#283044] bg-[#181E2B] hover:bg-[#222B3D] text-[11px] text-white cursor-pointer"
                        >
                          View Logs
                        </button>
                      )}
                      {s.status === 'FAILED' && s.latest_task_id && (
                        <button
                          type="button"
                          onClick={() => handleRetryProvisioning(s.latest_task_id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-500 text-[11px] text-white cursor-pointer"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>Retry</span>
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {subscriptions.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-4 py-6 text-center text-[#7B859C]">
                      No customer subscriptions recorded yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        {selectedLogs && (
          <section className="rounded-lg border border-[#23293A] bg-[#121620] overflow-hidden">
            <div className="px-5 py-3 border-b border-[#1E2434] flex items-center justify-between text-xs">
              <span className="font-semibold text-white">
                Sanitized Ansible Logs ({selectedLogs.taskId})
              </span>
              <button
                type="button"
                onClick={() => setSelectedLogs(null)}
                className="text-[#8C96AA] hover:text-white cursor-pointer"
              >
                Close
              </button>
            </div>
            {selectedLogs.error && (
              <div className="px-4 py-2.5 bg-rose-950/40 text-xs text-rose-200 border-b border-rose-900/50">
                {selectedLogs.error}
              </div>
            )}
            <pre className="p-4 bg-[#090B10] text-[11px] font-mono text-[#B7C0D4] max-h-72 overflow-auto whitespace-pre-wrap">
              {selectedLogs.logs || 'No logs recorded.'}
            </pre>
          </section>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <section className="rounded-lg border border-[#23293A] bg-[#121620] p-5 space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-white">
              <Activity className="w-4 h-4 text-emerald-400" />
              <span>Dedicated Tool Connectivity ({toolHealth.length})</span>
            </div>
            <div className="divide-y divide-[#1C2232]">
              {toolHealth.map((t) => (
                <div key={t.id} className="py-2.5 flex items-center justify-between text-xs">
                  <div>
                    <div className="font-medium text-white">
                      {t.instance_name} ({t.tool_type})
                    </div>
                    <div className="text-[11px] font-mono text-[#7B859C]">{t.namespace}</div>
                  </div>
                  <span className={`font-mono ${t.reachable ? 'text-emerald-400' : 'text-rose-400'}`}>
                    {t.reachable ? 'REACHABLE' : t.status}
                  </span>
                </div>
              ))}
              {toolHealth.length === 0 && (
                <p className="text-xs text-[#7B859C] py-3">No provisioned tool instances yet.</p>
              )}
            </div>
          </section>

          <section className="rounded-lg border border-[#23293A] bg-[#121620] p-5 space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-white">
              <AlertTriangle className="w-4 h-4 text-amber-400" />
              <span>Failed Pipeline Creations ({pipelineFailures.length})</span>
            </div>
            <div className="divide-y divide-[#1C2232]">
              {pipelineFailures.map((f) => (
                <div key={f.task_id} className="py-2.5 text-xs space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-white">{f.pipeline_name || f.pipeline_id}</span>
                    <span className="font-mono text-amber-400">{f.status}</span>
                  </div>
                  <div className="text-[11px] text-[#8C96AA]">{f.error}</div>
                </div>
              ))}
              {pipelineFailures.length === 0 && (
                <p className="text-xs text-[#7B859C] py-3">No failed pipeline creation tasks.</p>
              )}
            </div>
          </section>
        </div>

        <section className="rounded-lg border border-[#23293A] bg-[#121620] p-5 space-y-3">
          <h2 className="text-xs font-semibold text-white">Platform Audit Log ({auditLogs.length})</h2>
          <div className="divide-y divide-[#1C2232] max-h-64 overflow-y-auto">
            {auditLogs.map((a) => (
              <div key={a.id} className="py-2 flex items-center justify-between text-xs gap-4">
                <div className="min-w-0">
                  <span className="font-mono text-[#38C6F4] mr-2">[{a.category}]</span>
                  <span className="text-white">{a.action}</span>
                  <span className="text-[#8C96AA] ml-2">({a.target})</span>
                </div>
                <div className="text-[11px] font-mono text-[#6B768C] shrink-0">
                  {a.actor} · {a.outcome}
                </div>
              </div>
            ))}
          </div>
        </section>
      </main>
    </div>
  );
};
