import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileArchive,
  GitCommit,
  History,
  Layers,
  Loader2,
  Package,
  RefreshCw,
  Search,
  ServerCrash,
  ShieldAlert,
  X,
  XCircle,
} from 'lucide-react';
import { apiDownload, apiRequest } from '../services/apiClient';
import { ArtifactItem, PipelineExecution } from '../types/cicd';
import { formatRelativeTime } from '../utils/formatters';

interface NexusRepoInfo {
  name: string;
  format?: string;
  type?: string;
}

interface NexusStatusPayload {
  provisioned: boolean;
  available: boolean;
  status: 'ACTIVE' | 'UNAVAILABLE' | 'NOT_PROVISIONED';
  service_url: string;
  ui_url: string;
  error?: string | null;
  repositories?: NexusRepoInfo[];
}

interface JenkinsBuildRef {
  number: number;
  result: string | null;
  building: boolean;
  timestamp: number;
  duration: number;
  commit_sha?: string | null;
}

interface RelatedAssetFile {
  id: string;
  path: string;
  name: string;
  repository: string;
  format: string;
  packaging: string;
  content_type: string;
  file_size_bytes: number;
  download_url: string;
  last_modified?: string | null;
  checksum?: {
    sha1?: string;
    sha256?: string;
    md5?: string;
    sha512?: string;
  };
}

export interface NexusArtifactItem {
  id: string;
  subscription_id: string;
  pipeline_id: string;
  pipeline_name: string;
  branch: string;
  build_number: number;
  commit_sha?: string | null;
  repository: string;
  format: string;
  group_id: string;
  artifact_id: string;
  version: string;
  resolved_version: string;
  is_snapshot: boolean;
  component_id?: string | null;
  primary_asset_id: string;
  artifact_name: string;
  packaging: string;
  file_size_bytes: number;
  download_url?: string | null;
  checksums: {
    sha1?: string;
    sha256?: string;
    md5?: string;
    sha512?: string;
  };
  related_files: RelatedAssetFile[];
  published_at: string;
  in_nexus: boolean;
  nexus_ui_url?: string;
}

interface ArtifactVersionItem {
  version: string;
  base_version: string;
  is_snapshot: boolean;
  repository: string;
  published_at?: string | null;
  build_number?: number | null;
  commit_sha?: string | null;
  primary_asset_id?: string | null;
  artifact_name?: string;
  file_size_bytes?: number;
  download_url?: string;
  nexus_ui_url?: string;
}

type PublishingState =
  | 'ready'
  | 'not_provisioned'
  | 'nexus_unavailable'
  | 'not_configured'
  | 'in_progress'
  | 'failed'
  | 'no_artifacts';

interface PipelineArtifactsApiResponse {
  pipeline_id: string;
  pipeline_name: string;
  pipeline_type: string;
  branch: string;
  publishing_state: PublishingState;
  has_publishing_stage: boolean;
  nexus: NexusStatusPayload;
  builds: JenkinsBuildRef[];
  selected_build: JenkinsBuildRef | null;
  summary: {
    total_artifacts: number;
    release_artifacts: number;
    snapshot_artifacts: number;
    total_size_bytes: number;
    latest_version: string | null;
  };
  artifacts: NexusArtifactItem[];
}

interface BranchArtifactsTabProps {
  branchName: string;
  pipelineId: string;
  backendSynced?: boolean;
  isMultibranch?: boolean;
  refreshSignal?: string;
  executions: PipelineExecution[];
  globalArtifacts: ArtifactItem[];
  onNavigateToExecution: (execId: string) => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 10 || idx === 0 ? val.toFixed(idx === 0 ? 0 : 1) : val.toFixed(2)} ${units[idx]}`;
}

function formatTimestamp(iso?: string | null): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString();
}

function buildMavenDependencyXml(art: NexusArtifactItem): string {
  const pkg = (art.packaging || '').toLowerCase();
  const typeLine = pkg && pkg !== 'jar' ? `\n  <type>${pkg}</type>` : '';
  return `<dependency>\n  <groupId>${art.group_id || 'com.example'}</groupId>\n  <artifactId>${art.artifact_id}</artifactId>\n  <version>${art.version}</version>${typeLine}\n</dependency>`;
}

export const BranchArtifactsTab: React.FC<BranchArtifactsTabProps> = ({
  branchName,
  pipelineId,
  backendSynced = true,
  isMultibranch = true,
  refreshSignal,
}) => {
  const [data, setData] = useState<PipelineArtifactsApiResponse | null>(null);
  const [selectedBuildNum, setSelectedBuildNum] = useState<number | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [repoFilter, setRepoFilter] = useState('ALL');
  const [formatFilter, setFormatFilter] = useState('ALL');

  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const [drawerArtifact, setDrawerArtifact] = useState<NexusArtifactItem | null>(null);
  const [versions, setVersions] = useState<ArtifactVersionItem[]>([]);
  const [loadingVersions, setLoadingVersions] = useState(false);

  const canQuery = Boolean(pipelineId && backendSynced);

  const fetchArtifacts = useCallback(
    async (buildNum?: number | null, silent = false) => {
      if (!canQuery) {
        setLoading(false);
        return;
      }
      if (!silent) setLoading(true);
      setLoadError(null);
      try {
        const params = new URLSearchParams();
        if (branchName) params.set('branch', branchName);
        if (buildNum) params.set('build_number', String(buildNum));
        const res = await apiRequest<PipelineArtifactsApiResponse>(
          `/api/pipelines/${pipelineId}/artifacts?${params.toString()}`
        );
        setData(res);
        if (!buildNum && res.selected_build?.number) {
          setSelectedBuildNum(res.selected_build.number);
        }
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : 'Failed to load Nexus artifacts.');
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [canQuery, pipelineId, branchName]
  );

  useEffect(() => {
    setSelectedBuildNum(null);
    setDrawerArtifact(null);
    void fetchArtifacts(null, false);
  }, [pipelineId, branchName, refreshSignal]);

  useEffect(() => {
    if (!canQuery || data?.publishing_state !== 'in_progress') return;
    const timer = window.setInterval(() => {
      void fetchArtifacts(selectedBuildNum, true);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [canQuery, data?.publishing_state, selectedBuildNum, fetchArtifacts]);

  const openDetailsDrawer = async (art: NexusArtifactItem) => {
    setDrawerArtifact(art);
    setVersions([]);
    setLoadingVersions(true);
    try {
      const [detailRes, verRes] = await Promise.all([
        apiRequest<NexusArtifactItem>(`/api/pipelines/${pipelineId}/artifacts/${art.id}`).catch(
          () => art
        ),
        apiRequest<{ versions?: ArtifactVersionItem[] }>(
          `/api/pipelines/${pipelineId}/artifacts/${art.id}/versions`
        ).catch(() => ({ versions: [] })),
      ]);
      setDrawerArtifact(detailRes);
      setVersions(Array.isArray(verRes.versions) ? verRes.versions : []);
    } finally {
      setLoadingVersions(false);
    }
  };

  const handleCopy = async (key: string, value?: string | null) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
    } catch {
      // Ignore clipboard errors
    }
  };

  const handleDownloadAsset = async (assetId: string, filename: string) => {
    setDownloadError(null);
    setDownloadingId(assetId);
    try {
      await apiDownload(
        `/api/artifacts/nexus/download?asset_id=${encodeURIComponent(
          assetId
        )}&pipeline_id=${encodeURIComponent(pipelineId)}`,
        filename
      );
    } catch (err) {
      setDownloadError(
        err instanceof Error ? err.message : 'Artifact could not be downloaded from Nexus.'
      );
    } finally {
      setDownloadingId(null);
    }
  };

  const artifacts = data?.artifacts || [];

  const availableRepos = useMemo(() => {
    const set = new Set<string>();
    for (const a of artifacts) if (a.repository) set.add(a.repository);
    return Array.from(set);
  }, [artifacts]);

  const availableFormats = useMemo(() => {
    const set = new Set<string>();
    for (const a of artifacts) {
      if (a.packaging) set.add(a.packaging.toUpperCase());
      else if (a.format) set.add(a.format.toUpperCase());
    }
    return Array.from(set);
  }, [artifacts]);

  const filteredArtifacts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return artifacts.filter((a) => {
      const matchesSearch =
        !q ||
        a.artifact_name.toLowerCase().includes(q) ||
        a.artifact_id.toLowerCase().includes(q) ||
        a.group_id.toLowerCase().includes(q) ||
        a.version.toLowerCase().includes(q) ||
        (a.resolved_version || '').toLowerCase().includes(q);
      const matchesRepo =
        repoFilter === 'ALL' ||
        (repoFilter === 'RELEASE' && !a.is_snapshot) ||
        (repoFilter === 'SNAPSHOT' && a.is_snapshot) ||
        a.repository === repoFilter;
      const fmt = (a.packaging || a.format || '').toUpperCase();
      const matchesFormat = formatFilter === 'ALL' || fmt === formatFilter;
      return matchesSearch && matchesRepo && matchesFormat;
    });
  }, [artifacts, searchQuery, repoFilter, formatFilter]);

  const summary = data?.summary || {
    total_artifacts: 0,
    release_artifacts: 0,
    snapshot_artifacts: 0,
    total_size_bytes: 0,
    latest_version: null,
  };

  const nexusUiUrl = data?.nexus?.ui_url || data?.nexus?.service_url || '';

  return (
    <div className="flex-1 overflow-y-auto p-6 space-y-5 bg-[#0E121A]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-white flex items-center gap-2">
            <Package className="w-4 h-4 text-[#38C6F4]" />
            <span>
              Nexus Artifacts
              {isMultibranch ? ` · Branch "${branchName}"` : ''}
            </span>
            {data?.selected_build && (
              <span className="text-xs font-mono px-2 py-0.5 rounded bg-[#181D2B] border border-[#252B3B] text-[#38C6F4]">
                Build #{data.selected_build.number}
              </span>
            )}
          </h2>
          <p className="text-xs text-[#8C96AA] mt-0.5">
            {isMultibranch
              ? `Build-scoped Sonatype Nexus artifacts published for branch "${branchName}".`
              : 'Build-scoped Sonatype Nexus artifacts published for this pipeline execution.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {data?.builds && data.builds.length > 0 && (
            <div className="flex items-center gap-2">
              <label className="text-xs text-[#8C96AA]">Build:</label>
              <select
                value={selectedBuildNum ?? data.selected_build?.number ?? ''}
                onChange={(e) => {
                  const num = Number(e.target.value);
                  if (num) {
                    setSelectedBuildNum(num);
                    void fetchArtifacts(num, false);
                  }
                }}
                className="px-2.5 py-1.5 rounded-md bg-[#121620] border border-[#252B3B] text-xs font-mono text-white focus:border-[#00ADE4] focus:outline-none"
              >
                {data.builds.map((b) => (
                  <option key={b.number} value={b.number}>
                    #{b.number} · {b.building ? 'RUNNING' : b.result || 'UNKNOWN'} ·{' '}
                    {formatRelativeTime(new Date(b.timestamp).toISOString())}
                  </option>
                ))}
              </select>
            </div>
          )}

          {data?.nexus?.provisioned && (
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[11px] font-medium border ${
                data.nexus.available
                  ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/25'
                  : 'bg-amber-500/10 text-amber-300 border-amber-500/25'
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  data.nexus.available ? 'bg-emerald-400' : 'bg-amber-400'
                }`}
              />
              <span>{data.nexus.available ? 'Nexus Connected' : 'Nexus Unavailable'}</span>
            </span>
          )}

          <button
            type="button"
            onClick={() => void fetchArtifacts(selectedBuildNum, false)}
            disabled={loading || !canQuery}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#171C28] hover:bg-[#1E2535] border border-[#252B3B] text-xs font-medium text-[#D5DAE6] transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>

          {nexusUiUrl && (
            <a
              href={nexusUiUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#00ADE4]/15 hover:bg-[#00ADE4]/25 border border-[#00ADE4]/40 text-xs font-semibold text-[#38C6F4] transition-colors"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              Open in Nexus
            </a>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <div className="rounded-xl border border-[#232836] bg-[#121620] p-4">
          <div className="text-[11px] uppercase tracking-wider text-[#7B859C] font-semibold">
            Total Published Artifacts
          </div>
          <div className="text-xl font-bold text-white mt-1.5 font-mono">
            {summary.total_artifacts}
          </div>
        </div>
        <div className="rounded-xl border border-[#232836] bg-[#121620] p-4">
          <div className="text-[11px] uppercase tracking-wider text-[#7B859C] font-semibold">
            Release Artifacts
          </div>
          <div className="text-xl font-bold text-emerald-400 mt-1.5 font-mono">
            {summary.release_artifacts}
          </div>
        </div>
        <div className="rounded-xl border border-[#232836] bg-[#121620] p-4">
          <div className="text-[11px] uppercase tracking-wider text-[#7B859C] font-semibold">
            Snapshot Artifacts
          </div>
          <div className="text-xl font-bold text-amber-400 mt-1.5 font-mono">
            {summary.snapshot_artifacts}
          </div>
        </div>
        <div className="rounded-xl border border-[#232836] bg-[#121620] p-4">
          <div className="text-[11px] uppercase tracking-wider text-[#7B859C] font-semibold">
            Total Artifact Size
          </div>
          <div className="text-xl font-bold text-white mt-1.5 font-mono">
            {formatBytes(summary.total_size_bytes)}
          </div>
        </div>
        <div className="rounded-xl border border-[#232836] bg-[#121620] p-4">
          <div className="text-[11px] uppercase tracking-wider text-[#7B859C] font-semibold">
            Latest Published Version
          </div>
          <div
            className="text-sm font-bold text-[#38C6F4] mt-2 font-mono truncate"
            title={summary.latest_version || '—'}
          >
            {summary.latest_version || '—'}
          </div>
        </div>
      </div>

      {downloadError && (
        <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-300 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{downloadError}</span>
          </div>
          <button
            type="button"
            onClick={() => setDownloadError(null)}
            className="text-rose-300 hover:text-white cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {loading ? (
        <div className="rounded-xl border border-[#232836] bg-[#121620] p-12 text-center space-y-3">
          <Loader2 className="w-6 h-6 text-[#38C6F4] animate-spin mx-auto" />
          <p className="text-xs text-[#8C96AA]">
            Fetching build-specific artifacts from Sonatype Nexus Repository...
          </p>
        </div>
      ) : loadError ? (
        <div className="rounded-xl border border-rose-500/30 bg-[#121620] p-10 text-center space-y-2">
          <AlertTriangle className="w-6 h-6 text-rose-400 mx-auto" />
          <h3 className="text-sm font-semibold text-white">Failed to load Nexus artifacts</h3>
          <p className="text-xs text-[#8C96AA] max-w-md mx-auto">{loadError}</p>
        </div>
      ) : !canQuery ? (
        <div className="rounded-xl border border-[#232836] bg-[#121620] p-10 text-center space-y-2">
          <Package className="w-6 h-6 text-[#38C6F4] mx-auto" />
          <h3 className="text-sm font-semibold text-white">Pipeline not yet provisioned</h3>
          <p className="text-xs text-[#8C96AA] max-w-md mx-auto">
            Save and provision this pipeline to connect it with your tenant Nexus Repository instance.
          </p>
        </div>
      ) : data?.publishing_state === 'not_provisioned' ? (
        <div className="rounded-xl border border-[#232836] bg-[#121620] p-10 text-center space-y-2">
          <ShieldAlert className="w-6 h-6 text-amber-400 mx-auto" />
          <h3 className="text-sm font-semibold text-white">Nexus is not provisioned</h3>
          <p className="text-xs text-[#8C96AA] max-w-md mx-auto">
            No Sonatype Nexus Repository instance is registered for your subscription yet. Provision CI/CD tools in Subscription Setup to enable Nexus artifact tracking.
          </p>
        </div>
      ) : data?.publishing_state === 'nexus_unavailable' ? (
        <div className="rounded-xl border border-amber-500/30 bg-[#121620] p-10 text-center space-y-2">
          <ServerCrash className="w-6 h-6 text-amber-400 mx-auto" />
          <h3 className="text-sm font-semibold text-white">Nexus is unavailable</h3>
          <p className="text-xs text-[#8C96AA] max-w-md mx-auto">
            {data.nexus.error || 'Unable to reach your tenant Nexus Repository API right now. Please verify the Nexus pod/service and click Refresh.'}
          </p>
        </div>
      ) : data?.publishing_state === 'not_configured' ? (
        <div className="rounded-xl border border-[#232836] bg-[#121620] p-10 text-center space-y-2">
          <Layers className="w-6 h-6 text-[#38C6F4] mx-auto" />
          <h3 className="text-sm font-semibold text-white">Artifact publishing stage is not configured</h3>
          <p className="text-xs text-[#8C96AA] max-w-md mx-auto">
            This {isMultibranch ? `branch (${branchName})` : 'pipeline'} does not include a Maven, Gradle, or generic Nexus publishing step.
          </p>
        </div>
      ) : data?.publishing_state === 'in_progress' ? (
        <div className="rounded-xl border border-[#232836] bg-[#121620] p-10 text-center space-y-3">
          <Loader2 className="w-6 h-6 text-[#38C6F4] animate-spin mx-auto" />
          <h3 className="text-sm font-semibold text-white">
            Artifact publishing is in progress (Build #{data.selected_build?.number})
          </h3>
          <p className="text-xs text-[#8C96AA] max-w-md mx-auto">
            Jenkins is currently executing this build. Published Nexus coordinates, checksums, and files will appear here automatically once deployment finishes.
          </p>
        </div>
      ) : data?.publishing_state === 'failed' ? (
        <div className="rounded-xl border border-rose-500/30 bg-[#121620] p-10 text-center space-y-2">
          <XCircle className="w-6 h-6 text-rose-400 mx-auto" />
          <h3 className="text-sm font-semibold text-white">
            Artifact publishing failed (Build #{data.selected_build?.number})
          </h3>
          <p className="text-xs text-[#8C96AA] max-w-md mx-auto">
            Build #{data.selected_build?.number} ended with status {data.selected_build?.result || 'FAILURE'} before publishing artifacts to Nexus. Check the Logs tab for details.
          </p>
        </div>
      ) : artifacts.length === 0 ? (
        <div className="rounded-xl border border-[#232836] bg-[#121620] p-10 text-center space-y-2">
          <Package className="w-6 h-6 text-[#38C6F4] mx-auto" />
          <h3 className="text-sm font-semibold text-white">
            {data?.selected_build
              ? `No artifacts were published for build #${data.selected_build.number}`
              : `No artifacts published yet for ${isMultibranch ? `branch "${branchName}"` : 'this pipeline'}`}
          </h3>
          <p className="text-xs text-[#8C96AA] max-w-md mx-auto">
            Only artifacts explicitly uploaded to Nexus by the selected build execution are mapped here.
          </p>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="relative w-72">
                <Search className="w-3.5 h-3.5 text-[#6B768C] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search name, groupId, artifactId, version..."
                  className="w-full pl-8 pr-3 py-1.5 rounded-md bg-[#121620] border border-[#252B3B] focus:border-[#00ADE4] focus:outline-none text-xs text-white"
                />
              </div>

              <select
                value={repoFilter}
                onChange={(e) => setRepoFilter(e.target.value)}
                className="px-3 py-1.5 rounded-md bg-[#121620] border border-[#252B3B] text-xs text-[#D5DAE6] focus:border-[#00ADE4] focus:outline-none"
              >
                <option value="ALL">All Repositories</option>
                <option value="RELEASE">Release Only</option>
                <option value="SNAPSHOT">Snapshot Only</option>
                {availableRepos.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>

              <select
                value={formatFilter}
                onChange={(e) => setFormatFilter(e.target.value)}
                className="px-3 py-1.5 rounded-md bg-[#121620] border border-[#252B3B] text-xs text-[#D5DAE6] focus:border-[#00ADE4] focus:outline-none"
              >
                <option value="ALL">All Formats</option>
                {availableFormats.map((fmt) => (
                  <option key={fmt} value={fmt}>
                    {fmt}
                  </option>
                ))}
              </select>
            </div>

            <div className="text-xs text-[#8C96AA]">
              Showing <span className="font-mono text-white font-semibold">{filteredArtifacts.length}</span> of{' '}
              <span className="font-mono text-white">{artifacts.length}</span> artifact(s)
            </div>
          </div>

          <div className="rounded-xl border border-[#232836] bg-[#121620] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#1E2332] bg-[#151A26] text-[11px] uppercase tracking-wider text-[#7B859C]">
                    <th className="py-3 px-4 font-semibold">Artifact Name</th>
                    <th className="py-3 px-4 font-semibold">Group ID</th>
                    <th className="py-3 px-4 font-semibold">Artifact ID</th>
                    <th className="py-3 px-4 font-semibold">Version</th>
                    <th className="py-3 px-4 font-semibold">Repository Name</th>
                    <th className="py-3 px-4 font-semibold">Artifact Type</th>
                    <th className="py-3 px-4 font-semibold">File Size</th>
                    <th className="py-3 px-4 font-semibold">Published Date and Time</th>
                    <th className="py-3 px-4 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1A202D] text-xs">
                  {filteredArtifacts.map((art) => (
                    <tr
                      key={art.id}
                      onClick={() => void openDetailsDrawer(art)}
                      className="hover:bg-[#161B28] transition-colors cursor-pointer"
                    >
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-2">
                          <FileArchive className="w-3.5 h-3.5 text-[#38C6F4] shrink-0" />
                          <div className="min-w-0">
                            <div className="font-mono font-semibold text-white truncate max-w-[220px]">
                              {art.artifact_name}
                            </div>
                            {!art.in_nexus && (
                              <span className="inline-block text-[10px] text-amber-300 mt-0.5">
                                Unavailable in Nexus
                              </span>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="py-3.5 px-4 font-mono text-[#A6B1C6]">{art.group_id || '—'}</td>
                      <td className="py-3.5 px-4 font-mono text-white">{art.artifact_id}</td>
                      <td className="py-3.5 px-4">
                        <span className="font-mono text-[#38C6F4]">{art.resolved_version || art.version}</span>
                        {art.resolved_version && art.resolved_version !== art.version && (
                          <div className="text-[10px] font-mono text-[#7B859C]">{art.version}</div>
                        )}
                      </td>
                      <td className="py-3.5 px-4">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-mono border ${
                            art.is_snapshot
                              ? 'bg-amber-500/10 text-amber-300 border-amber-500/25'
                              : 'bg-emerald-500/10 text-emerald-300 border-emerald-500/25'
                          }`}
                        >
                          {art.repository}
                        </span>
                      </td>
                      <td className="py-3.5 px-4">
                        <span className="px-2 py-0.5 rounded bg-[#181D2B] border border-[#252B3B] font-mono text-[11px] text-[#D5DAE6]">
                          {art.packaging}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 font-mono text-[#D5DAE6] whitespace-nowrap">
                        {formatBytes(art.file_size_bytes)}
                      </td>
                      <td className="py-3.5 px-4 text-[#A6B1C6] whitespace-nowrap">
                        {formatTimestamp(art.published_at)}
                      </td>
                      <td
                        className="py-3.5 px-4 text-right whitespace-nowrap"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => void openDetailsDrawer(art)}
                            title="View Details"
                            className="p-1.5 rounded bg-[#181D2B] hover:bg-[#22293C] text-[#D5DAE6] hover:text-white border border-[#252B3B] cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={!art.in_nexus || !art.primary_asset_id || downloadingId === art.primary_asset_id}
                            onClick={() => void handleDownloadAsset(art.primary_asset_id, art.artifact_name)}
                            title={art.in_nexus ? 'Download Artifact' : 'No longer available in Nexus'}
                            className="p-1.5 rounded bg-[#181D2B] hover:bg-[#22293C] text-[#38C6F4] hover:text-white border border-[#252B3B] cursor-pointer disabled:opacity-40"
                          >
                            {downloadingId === art.primary_asset_id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Download className="w-3.5 h-3.5" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleCopy(`url-${art.id}`, art.download_url)}
                            title="Copy Artifact URL"
                            className="p-1.5 rounded bg-[#181D2B] hover:bg-[#22293C] text-[#D5DAE6] hover:text-white border border-[#252B3B] cursor-pointer"
                          >
                            {copiedKey === `url-${art.id}` ? (
                              <Check className="w-3.5 h-3.5 text-emerald-400" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>
                          {art.nexus_ui_url && (
                            <a
                              href={art.nexus_ui_url}
                              target="_blank"
                              rel="noopener noreferrer"
                              title="Open in Nexus"
                              className="p-1.5 rounded bg-[#181D2B] hover:bg-[#22293C] text-[#D5DAE6] hover:text-[#38C6F4] border border-[#252B3B]"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                            </a>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {drawerArtifact && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-[1px]">
          <div className="w-full max-w-2xl bg-[#10141E] border-l border-[#232836] h-full flex flex-col shadow-2xl">
            <div className="px-6 py-4 border-b border-[#232836] flex items-center justify-between bg-[#131825]">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <FileArchive className="w-4 h-4 text-[#38C6F4] shrink-0" />
                  <h3 className="text-sm font-semibold text-white font-mono truncate">
                    {drawerArtifact.artifact_name}
                  </h3>
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-semibold border ${
                      drawerArtifact.is_snapshot
                        ? 'bg-amber-500/10 text-amber-300 border-amber-500/25'
                        : 'bg-emerald-500/10 text-emerald-300 border-emerald-500/25'
                    }`}
                  >
                    {drawerArtifact.is_snapshot ? 'SNAPSHOT' : 'RELEASE'}
                  </span>
                </div>
                <p className="text-[11px] text-[#8C96AA] font-mono mt-0.5">
                  {drawerArtifact.group_id}:{drawerArtifact.artifact_id}:
                  {drawerArtifact.resolved_version || drawerArtifact.version}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDrawerArtifact(null)}
                className="p-1.5 rounded-md text-[#8C96AA] hover:text-white hover:bg-[#1D2333] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-6 space-y-6">
              {!drawerArtifact.in_nexus && (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs text-amber-200 flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-semibold">Artifact no longer available in Nexus</div>
                    <div className="text-amber-200/80 mt-0.5">
                      This artifact record was captured during build #{drawerArtifact.build_number}, but it is currently missing or unreachable in Nexus (deleted or retention-cleaned).
                    </div>
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={!drawerArtifact.in_nexus || !drawerArtifact.primary_asset_id || downloadingId === drawerArtifact.primary_asset_id}
                  onClick={() =>
                    void handleDownloadAsset(drawerArtifact.primary_asset_id, drawerArtifact.artifact_name)
                  }
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-[#00ADE4] hover:bg-[#0099CA] text-xs font-semibold text-[#081018] transition-colors cursor-pointer disabled:opacity-40"
                >
                  {downloadingId === drawerArtifact.primary_asset_id ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Download className="w-3.5 h-3.5" />
                  )}
                  Download Artifact
                </button>
                <button
                  type="button"
                  onClick={() => void handleCopy('drawer-url', drawerArtifact.download_url)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-[#181D2B] hover:bg-[#22293C] border border-[#252B3B] text-xs font-medium text-[#D5DAE6] cursor-pointer"
                >
                  {copiedKey === 'drawer-url' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  Copy Artifact URL
                </button>
                {drawerArtifact.nexus_ui_url && (
                  <a
                    href={drawerArtifact.nexus_ui_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-[#181D2B] hover:bg-[#22293C] border border-[#252B3B] text-xs font-medium text-[#38C6F4]"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    Open in Nexus
                  </a>
                )}
              </div>

              <div className="rounded-xl border border-[#232836] bg-[#121620] p-4 grid grid-cols-2 gap-4 text-xs">
                <div>
                  <div className="text-[#7B859C] text-[11px]">Artifact Name</div>
                  <div className="text-white font-mono mt-0.5 break-all">{drawerArtifact.artifact_name}</div>
                </div>
                <div>
                  <div className="text-[#7B859C] text-[11px]">Repository</div>
                  <div className="text-white font-mono mt-0.5">{drawerArtifact.repository}</div>
                </div>
                <div>
                  <div className="text-[#7B859C] text-[11px]">Group ID</div>
                  <div className="text-white font-mono mt-0.5 break-all">{drawerArtifact.group_id || '—'}</div>
                </div>
                <div>
                  <div className="text-[#7B859C] text-[11px]">Artifact ID</div>
                  <div className="text-white font-mono mt-0.5">{drawerArtifact.artifact_id}</div>
                </div>
                <div>
                  <div className="text-[#7B859C] text-[11px]">Version</div>
                  <div className="text-[#38C6F4] font-mono mt-0.5">
                    {drawerArtifact.resolved_version || drawerArtifact.version}
                  </div>
                </div>
                <div>
                  <div className="text-[#7B859C] text-[11px]">Packaging / Format</div>
                  <div className="text-white font-mono mt-0.5">
                    {drawerArtifact.packaging} ({drawerArtifact.format})
                  </div>
                </div>
                <div>
                  <div className="text-[#7B859C] text-[11px]">File Size</div>
                  <div className="text-white font-mono mt-0.5">
                    {formatBytes(drawerArtifact.file_size_bytes)}
                  </div>
                </div>
                <div>
                  <div className="text-[#7B859C] text-[11px]">Published Timestamp</div>
                  <div className="text-white mt-0.5">{formatTimestamp(drawerArtifact.published_at)}</div>
                </div>
                <div>
                  <div className="text-[#7B859C] text-[11px]">Pipeline / Branch</div>
                  <div className="text-white font-mono mt-0.5">
                    {drawerArtifact.pipeline_name} · {drawerArtifact.branch}
                  </div>
                </div>
                <div>
                  <div className="text-[#7B859C] text-[11px]">Build / Commit</div>
                  <div className="text-white font-mono mt-0.5 flex items-center gap-1.5">
                    <span>#{drawerArtifact.build_number}</span>
                    {drawerArtifact.commit_sha && (
                      <span className="inline-flex items-center gap-1 text-[#8C96AA]">
                        <GitCommit className="w-3 h-3" />
                        {drawerArtifact.commit_sha.slice(0, 8)}
                      </span>
                    )}
                  </div>
                </div>
                <div className="col-span-2">
                  <div className="text-[#7B859C] text-[11px]">Artifact Download URL</div>
                  <div className="text-[#A6B1C6] font-mono text-[11px] mt-0.5 break-all">
                    {drawerArtifact.download_url || '—'}
                  </div>
                </div>
                <div className="col-span-2">
                  <div className="text-[#7B859C] text-[11px]">SHA-1 Checksum</div>
                  <div className="text-[#D5DAE6] font-mono text-[11px] mt-0.5 break-all">
                    {drawerArtifact.checksums?.sha1 || '—'}
                  </div>
                </div>
                <div className="col-span-2">
                  <div className="text-[#7B859C] text-[11px]">SHA-256 Checksum</div>
                  <div className="text-[#D5DAE6] font-mono text-[11px] mt-0.5 break-all">
                    {drawerArtifact.checksums?.sha256 || '—'}
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-[#232836] bg-[#121620] overflow-hidden">
                <div className="px-4 py-2.5 border-b border-[#1E2332] bg-[#151A26] flex items-center justify-between">
                  <span className="text-xs font-semibold text-white">Maven Dependency Snippet</span>
                  <button
                    type="button"
                    onClick={() =>
                      void handleCopy('maven-xml', buildMavenDependencyXml(drawerArtifact))
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#181D2B] hover:bg-[#22293C] border border-[#252B3B] text-[11px] text-[#D5DAE6] cursor-pointer"
                  >
                    {copiedKey === 'maven-xml' ? (
                      <>
                        <Check className="w-3 h-3 text-emerald-400" /> Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" /> Copy Snippet
                      </>
                    )}
                  </button>
                </div>
                <pre className="p-4 text-xs font-mono text-[#38C6F4] overflow-x-auto leading-relaxed">
                  {buildMavenDependencyXml(drawerArtifact)}
                </pre>
              </div>

              <div className="rounded-xl border border-[#232836] bg-[#121620] overflow-hidden">
                <div className="px-4 py-2.5 border-b border-[#1E2332] bg-[#151A26] flex items-center justify-between">
                  <span className="text-xs font-semibold text-white">
                    Related Files ({drawerArtifact.related_files?.length || 0})
                  </span>
                </div>
                <div className="divide-y divide-[#1A202D]">
                  {(drawerArtifact.related_files || []).map((rf) => (
                    <div
                      key={rf.id || rf.path}
                      className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-mono text-white truncate">{rf.name}</div>
                        <div className="text-[11px] text-[#7B859C] font-mono">
                          {rf.packaging} · {formatBytes(rf.file_size_bytes)}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => void handleCopy(`rf-url-${rf.id}`, rf.download_url)}
                          title="Copy file URL"
                          className="p-1.5 rounded bg-[#181D2B] hover:bg-[#22293C] border border-[#252B3B] text-[#D5DAE6] cursor-pointer"
                        >
                          {copiedKey === `rf-url-${rf.id}` ? (
                            <Check className="w-3 h-3 text-emerald-400" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={!drawerArtifact.in_nexus || !rf.id || downloadingId === rf.id}
                          onClick={() => void handleDownloadAsset(rf.id, rf.name)}
                          title="Download file"
                          className="p-1.5 rounded bg-[#181D2B] hover:bg-[#22293C] border border-[#252B3B] text-[#38C6F4] cursor-pointer disabled:opacity-40"
                        >
                          {downloadingId === rf.id ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <Download className="w-3 h-3" />
                          )}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="rounded-xl border border-[#232836] bg-[#121620] overflow-hidden">
                <div className="px-4 py-2.5 border-b border-[#1E2332] bg-[#151A26] flex items-center gap-2">
                  <History className="w-3.5 h-3.5 text-[#38C6F4]" />
                  <span className="text-xs font-semibold text-white">Artifact Version History</span>
                </div>
                {loadingVersions ? (
                  <div className="p-6 text-center text-xs text-[#8C96AA] flex items-center justify-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin text-[#38C6F4]" />
                    Loading version history from Nexus...
                  </div>
                ) : versions.length === 0 ? (
                  <div className="p-6 text-center text-xs text-[#8C96AA]">
                    No historical versions found in Nexus for this coordinate.
                  </div>
                ) : (
                  <div className="divide-y divide-[#1A202D]">
                    {versions.map((ver) => (
                      <div
                        key={`${ver.repository}-${ver.version}`}
                        className="px-4 py-3 flex items-center justify-between gap-3 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-mono font-semibold text-white">{ver.version}</span>
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border ${
                                ver.is_snapshot
                                  ? 'bg-amber-500/10 text-amber-300 border-amber-500/25'
                                  : 'bg-emerald-500/10 text-emerald-300 border-emerald-500/25'
                              }`}
                            >
                              {ver.is_snapshot ? 'Snapshot' : 'Release'}
                            </span>
                            {ver.build_number && (
                              <span className="text-[11px] font-mono text-[#38C6F4]">
                                Build #{ver.build_number}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-[#7B859C] mt-0.5">
                            {ver.repository} · {formatTimestamp(ver.published_at)}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {ver.primary_asset_id && (
                            <button
                              type="button"
                              disabled={downloadingId === ver.primary_asset_id}
                              onClick={() =>
                                void handleDownloadAsset(
                                  ver.primary_asset_id!,
                                  ver.artifact_name || `${drawerArtifact.artifact_id}-${ver.version}`
                                )
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#181D2B] hover:bg-[#22293C] border border-[#252B3B] text-[11px] text-[#38C6F4] cursor-pointer"
                            >
                              <Download className="w-3 h-3" />
                              Download
                            </button>
                          )}
                          {ver.nexus_ui_url && (
                            <a
                              href={ver.nexus_ui_url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="p-1.5 rounded bg-[#181D2B] hover:bg-[#22293C] border border-[#252B3B] text-[#D5DAE6]"
                              title="Open version in Nexus"
                            >
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
