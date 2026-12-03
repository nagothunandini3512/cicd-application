import React, { useMemo, useState } from 'react';
import { Check, Copy, ExternalLink, Package } from 'lucide-react';
import { ArtifactItem, BranchPublishedArtifact, PipelineExecution } from '../types/cicd';
import { formatRelativeTime } from '../utils/formatters';

interface BranchArtifactsTabProps {
  branchName: string;
  pipelineId: string;
  executions: PipelineExecution[];
  globalArtifacts: ArtifactItem[];
  onNavigateToExecution: (execId: string) => void;
}

export const BranchArtifactsTab: React.FC<BranchArtifactsTabProps> = ({
  branchName,
  pipelineId,
  executions,
  globalArtifacts,
  onNavigateToExecution,
}) => {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const scopedArtifacts = useMemo<BranchPublishedArtifact[]>(() => {
    const map = new Map<string, BranchPublishedArtifact>();

    for (const exec of executions) {
      if (exec.pipelineId !== pipelineId || exec.branch !== branchName) continue;
      for (const art of exec.publishedArtifacts || []) {
        map.set(art.id, art);
      }
    }

    for (const item of globalArtifacts) {
      if (item.pipelineId && item.pipelineId !== pipelineId) continue;
      if (item.branch && item.branch !== branchName) continue;
      if (!item.pipelineId && !item.branch) continue;
      const key = `${item.name}:${item.version}:${item.executionId}`;
      const exists = Array.from(map.values()).some(
        (existing) => `${existing.name}:${existing.version}:${existing.executionId}` === key
      );
      if (!exists) {
        map.set(item.id, {
          id: item.id,
          name: item.name,
          version: item.version,
          type: item.artifactType || item.registryType,
          repository: item.repository || item.registryType,
          buildNumber: item.buildNumber || 0,
          executionId: item.executionId,
          branch: item.branch || branchName,
          size: item.size,
          digest: item.digest,
          pullCommand: item.pullCommand,
          createdAt: item.createdAt,
        });
      }
    }

    return Array.from(map.values()).sort((a, b) => b.buildNumber - a.buildNumber);
  }, [executions, globalArtifacts, pipelineId, branchName]);

  const handleCopy = (id: string, cmd?: string) => {
    if (!cmd) return;
    navigator.clipboard.writeText(cmd);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  if (scopedArtifacts.length === 0) {
    return (
      <div className="flex-1 overflow-y-auto p-6">
        <div className="max-w-3xl mx-auto rounded-xl border border-[#232836] bg-[#121620] p-10 text-center space-y-3">
          <div className="w-11 h-11 rounded-lg bg-[#161D2C] border border-[#263147] flex items-center justify-center mx-auto">
            <Package className="w-5 h-5 text-[#38C6F4]" />
          </div>
          <h3 className="text-sm font-semibold text-white">
            No Artifacts Published Yet for Branch "{branchName}"
          </h3>
          <p className="text-xs text-[#8C96AA] max-w-md mx-auto leading-relaxed">
            This branch workspace displays only artifacts published from builds on{' '}
            <span className="font-mono text-[#38C6F4]">{branchName}</span>. Run a build containing
            a Docker Push, Maven Deploy, Gradle Publish, or package upload step to populate this
            table.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto p-6">
      <div className="max-w-6xl mx-auto space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-white">
              Published Artifacts — {branchName}
            </h3>
            <p className="text-xs text-[#7B859C] mt-0.5">
              {scopedArtifacts.length} artifact{scopedArtifacts.length === 1 ? '' : 's'} produced by
              builds on branch <span className="font-mono text-[#C8D0E0]">{branchName}</span>
            </p>
          </div>
        </div>

        <div className="rounded-xl border border-[#232836] bg-[#121620] overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#1E2332] bg-[#151A26] text-[11px] uppercase tracking-wider text-[#7B859C]">
                <th className="px-4 py-3 font-semibold">Artifact</th>
                <th className="px-4 py-3 font-semibold">Version / Tag</th>
                <th className="px-4 py-3 font-semibold">Type</th>
                <th className="px-4 py-3 font-semibold">Repository</th>
                <th className="px-4 py-3 font-semibold">Build</th>
                <th className="px-4 py-3 font-semibold">Size</th>
                <th className="px-4 py-3 font-semibold">Published</th>
                <th className="px-4 py-3 font-semibold text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1A202D] text-xs">
              {scopedArtifacts.map((art) => (
                <tr key={art.id} className="hover:bg-[#161B28] transition-colors">
                  <td className="px-4 py-3">
                    <div className="font-medium text-white">{art.name}</div>
                    {art.digest && (
                      <div className="text-[11px] font-mono text-[#6B768C] mt-0.5 truncate max-w-[220px]">
                        {art.digest}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3 font-mono text-[#38C6F4] whitespace-nowrap">
                    {art.version}
                  </td>
                  <td className="px-4 py-3 text-[#C8D0E0] whitespace-nowrap">{art.type}</td>
                  <td className="px-4 py-3 font-mono text-[#9BA5BA] whitespace-nowrap">
                    {art.repository}
                  </td>
                  <td className="px-4 py-3 font-mono text-[#C8D0E0] tabular-nums whitespace-nowrap">
                    {art.buildNumber > 0 ? `#${art.buildNumber}` : '—'}
                  </td>
                  <td className="px-4 py-3 font-mono text-[#9BA5BA] tabular-nums whitespace-nowrap">
                    {art.size || '—'}
                  </td>
                  <td className="px-4 py-3 text-[#8C96AA] whitespace-nowrap">
                    {formatRelativeTime(art.createdAt)}
                  </td>
                  <td className="px-4 py-3 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-2">
                      {art.pullCommand && (
                        <button
                          type="button"
                          onClick={() => handleCopy(art.id, art.pullCommand)}
                          title={art.pullCommand}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#283044] bg-[#161B26] hover:bg-[#1E2535] text-[11px] text-[#D5DAE6] cursor-pointer"
                        >
                          {copiedId === art.id ? (
                            <>
                              <Check className="w-3 h-3 text-emerald-400" />
                              <span>Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3" />
                              <span>Copy Pull</span>
                            </>
                          )}
                        </button>
                      )}
                      {art.executionId && (
                        <button
                          type="button"
                          onClick={() => onNavigateToExecution(art.executionId)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#283044] bg-[#161B26] hover:bg-[#1E2535] text-[11px] text-[#38C6F4] cursor-pointer"
                        >
                          <span>Build</span>
                          <ExternalLink className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
