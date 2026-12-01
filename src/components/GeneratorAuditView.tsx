import React from 'react';
import {
  ConflictReport,
  LessonCard,
  ScheduledItem,
  SchoolClass,
  Subject,
  TahapPeriodConfig,
  Teacher,
} from '../types/timetable';
import {
  evaluateTimetableQuality,
  formatDisplayTime,
  getCardClassIds,
  getScheduledItemClassIds,
  getUniqueTeacherSessions,
} from '../utils/timetableEngine';
import {
  convertAscTimetableToAppBundle,
  parseAscPayload,
  runAscTimetableInWorker,
  type AscAppImportBundle,
  type AscGenerationProgress,
  type AscWorkerRunHandle,
  type NormalizedTimetable,
} from '../ascgeneration/index.ts';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cloud,
  Clock,
  Cpu,
  Database,
  ExternalLink,
  FileUp,
  Loader2,
  LogIn,
  LogOut,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Square,
  Upload,
  X,
} from 'lucide-react';
import { PemetaanImportModal } from './PemetaanImportModal';
import type { PemetaanMigratedBundle } from '../utils/pemetaanImporter';

interface GeneratorAuditViewProps {
  scheduledItems: ScheduledItem[];
  lessonCards: LessonCard[];
  teachers: Teacher[];
  classes: SchoolClass[];
  subjects: Subject[];
  tahapConfigs: TahapPeriodConfig[];
  conflicts: ConflictReport[];
  lastGeneratedAt: string;
  userEmail?: string | null;
  workspaceId: string;
  cloudSyncStatus: 'offline' | 'connecting' | 'synced' | 'syncing' | 'error';
  lastCloudSyncedAt?: string | null;
  onChangeWorkspaceId: (newId: string) => void;
  onSignInCloud: () => void;
  onSignOutCloud: () => void;
  onSyncNow: () => void;
  onGenerateNow: () => void;
  onApplyAscItems: (items: ScheduledItem[]) => void;
  onImportAscData: (bundle: AscAppImportBundle) => void;
  onClearAllDataForPemetaan: () => void;
  onImportPemetaanData: (bundle: PemetaanMigratedBundle) => void;
  onSaveAndCommitPemetaanData: (bundle: PemetaanMigratedBundle) => Promise<{
    savedLocally: boolean;
    savedToCloud: boolean;
    cloudAuthenticated: boolean;
  }>;
  onAutoFixOverlaps: () => void;
  onResetDefaults: () => void;
  onSelectTeacher: (teacherId: string) => void;
  onSelectClass: (classId: string) => void;
}

export const GeneratorAuditView: React.FC<GeneratorAuditViewProps> = ({
  scheduledItems,
  lessonCards,
  teachers,
  classes,
  subjects,
  tahapConfigs,
  conflicts,
  lastGeneratedAt,
  userEmail,
  workspaceId,
  cloudSyncStatus,
  lastCloudSyncedAt,
  onChangeWorkspaceId,
  onSignInCloud,
  onSignOutCloud,
  onSyncNow,
  onGenerateNow,
  onApplyAscItems,
  onImportAscData,
  onClearAllDataForPemetaan,
  onImportPemetaanData,
  onSaveAndCommitPemetaanData,
  onAutoFixOverlaps,
  onResetDefaults,
  onSelectTeacher,
  onSelectClass,
}) => {
  const [workspaceInput, setWorkspaceInput] = React.useState(workspaceId);
  const [isPemetaanModalOpen, setIsPemetaanModalOpen] = React.useState(false);
  const [isAscModalOpen, setIsAscModalOpen] = React.useState(false);
  const [ascProgress, setAscProgress] =
    React.useState<AscGenerationProgress | null>(null);
  const [liveElapsedMs, setLiveElapsedMs] = React.useState(0);
  const ascWorkerRef = React.useRef<AscWorkerRunHandle | null>(null);
  const latestBestItemsRef = React.useRef<ScheduledItem[]>([]);
  const runStartMsRef = React.useRef<number>(0);
  const logContainerRef = React.useRef<HTMLDivElement | null>(null);

  const [isImportModalOpen, setIsImportModalOpen] = React.useState(false);
  const [importFileName, setImportFileName] = React.useState<string>('');
  const [importRawText, setImportRawText] = React.useState<string>('');
  const [importError, setImportError] = React.useState<string | null>(null);
  const [useAscPeriodTimes, setUseAscPeriodTimes] = React.useState(false);
  const [parsedAscTimetable, setParsedAscTimetable] =
    React.useState<NormalizedTimetable | null>(null);
  const [importSuccessNotice, setImportSuccessNotice] = React.useState<
    string | null
  >(null);
  const ascFileInputRef = React.useRef<HTMLInputElement | null>(null);

  const importPreviewBundle = React.useMemo(() => {
    if (!parsedAscTimetable) return null;
    return convertAscTimetableToAppBundle(parsedAscTimetable, tahapConfigs, {
      useAscPeriodTimes,
    });
  }, [parsedAscTimetable, tahapConfigs, useAscPeriodTimes]);

  const handleParseAscContent = (rawText: string, label: string) => {
    setImportRawText(rawText);
    setImportError(null);
    setImportSuccessNotice(null);
    if (!rawText.trim()) {
      setParsedAscTimetable(null);
      return;
    }
    try {
      const normalized = parseAscPayload(rawText, label);
      if (
        normalized.classes.length === 0 &&
        normalized.teachers.length === 0 &&
        normalized.lessons.length === 0
      ) {
        setParsedAscTimetable(null);
        setImportError(
          'Fail berjaya dibaca tetapi tiada data Kelas, Guru, atau Pelajaran aSc ditemui.'
        );
        return;
      }
      setParsedAscTimetable(normalized);
    } catch (err) {
      setParsedAscTimetable(null);
      setImportError(
        err instanceof Error
          ? err.message
          : 'Gagal membaca format fail aSc TimeTables.'
      );
    }
  };

  const handleAscFileSelected = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportFileName(file.name);
    try {
      const text = await file.text();
      handleParseAscContent(text, file.name);
    } catch {
      setImportError('Gagal membaca kandungan fail yang dipilih.');
    }
    e.target.value = '';
  };

  const handleConfirmAscImport = () => {
    if (!importPreviewBundle) return;
    onImportAscData(importPreviewBundle);
    setImportSuccessNotice(
      `Berjaya import ${importPreviewBundle.summary.classCount} kelas, ${importPreviewBundle.summary.teacherCount} guru, ${importPreviewBundle.summary.subjectCount} subjek, dan ${importPreviewBundle.summary.scheduledItemCount} slot jadual.`
    );
    setIsImportModalOpen(false);
  };

  React.useEffect(() => {
    setWorkspaceInput(workspaceId);
  }, [workspaceId]);

  // Smooth 50ms live clock tick while the Web Worker solver is running
  React.useEffect(() => {
    if (ascProgress?.status !== 'running') return;
    const timer = window.setInterval(() => {
      if (runStartMsRef.current > 0) {
        setLiveElapsedMs(Date.now() - runStartMsRef.current);
      }
    }, 50);
    return () => window.clearInterval(timer);
  }, [ascProgress?.status]);

  // Auto-scroll live solver log console to newest entry
  React.useEffect(() => {
    const el = logContainerRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [ascProgress?.logs, ascProgress?.stage, ascProgress?.status]);

  // Clean up Web Worker if component unmounts mid-run
  React.useEffect(() => {
    return () => {
      ascWorkerRef.current?.terminate();
      ascWorkerRef.current = null;
    };
  }, []);

  const handleStartAscGeneration = async () => {
    // Terminate any previous worker before starting fresh
    ascWorkerRef.current?.terminate();
    ascWorkerRef.current = null;
    latestBestItemsRef.current = [];

    const totalPeriodsEst = lessonCards.reduce(
      (sum, c) =>
        sum + c.blocks.reduce((a, b) => a + b, 0) * getCardClassIds(c).length,
      0
    );

    runStartMsRef.current = Date.now();
    setLiveElapsedMs(0);
    setAscProgress({
      status: 'running',
      stage: 'init',
      phase: 'Memulakan Enjin Penjadualan Bitmask & MRV (Web Worker)...',
      attempt: 1,
      maxAttempts: 0,
      repeatUntilComplete: true,
      totalCards: lessonCards.length,
      placedCards: 0,
      unplacedCards: lessonCards.length,
      totalPeriods: totalPeriodsEst,
      placedPeriods: 0,
      overlapConflicts: 0,
      unplacedBlockConflicts: lessonCards.length,
      sameClass3Plus: 0,
      diffClass4Plus: 0,
      diffClass3: 0,
      progressPercent: 3,
      elapsedMs: 0,
      unplacedLabels: [],
      ascAudit: {
        lessonsCount: lessonCards.length,
        cardsCount: 0,
        unplacedAscLessons: lessonCards.length,
        bitmaskConflicts: 0,
      },
      logs: [
        `[ KingNothing Engine ] Melancarkan enjin latar belakang bebas sekat untuk ${totalPeriodsEst} waktu pengajaran...`,
      ],
    });
    setIsAscModalOpen(true);

    const handle = runAscTimetableInWorker(
      lessonCards,
      teachers,
      classes,
      subjects,
      tahapConfigs,
      {
        repeatUntilComplete: true,
        onProgress: (prog) => {
          setAscProgress(prog);
          setLiveElapsedMs((prev) =>
            prog.status === 'running' ? Math.max(prev, prog.elapsedMs) : prog.elapsedMs
          );
        },
        onBestItems: (bestItems) => {
          if (bestItems.length > 0) {
            latestBestItemsRef.current = bestItems;
          }
        },
      }
    );

    ascWorkerRef.current = handle;
    const result = await handle.promise;
    ascWorkerRef.current = null;

    const finalItems =
      result.items.length > 0 ? result.items : latestBestItemsRef.current;
    if (finalItems.length > 0) {
      onApplyAscItems(finalItems);
    }
  };

  const handleStopAscGeneration = () => {
    ascWorkerRef.current?.stop();
  };

  const classMap = new Map(classes.map((c) => [c.id, c]));

  const totalRequiredBlocks = lessonCards.reduce(
    (sum, c) =>
      sum + c.blocks.reduce((a, b) => a + b, 0) * getCardClassIds(c).length,
    0
  );
  const totalScheduledPeriods = scheduledItems.reduce(
    (sum, item) => sum + item.duration,
    0
  );

  const overlapConflicts = conflicts.filter(
    (c) => c.type === 'TEACHER_OVERLAP' || c.type === 'CLASS_OVERLAP'
  );

  const quality = evaluateTimetableQuality(
    scheduledItems,
    teachers,
    classes,
    tahapConfigs
  );

  return (
    <div className="space-y-6">
      {/* Multi-Device Cloud Sync Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-wider text-rose-600 dark:text-rose-400">
              <Cloud className="w-4 h-4" />
              <span>Penyegerakan Awan Semua Peranti (Cloud Sync)</span>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Simpan dan segerakkan semua data Guru, Kelas, Subjek, Kad Pengajaran, dan Jadual Waktu secara masa nyata merentasi komputer, tablet, dan telefon pintar menggunakan Kod Workspace Sekolah yang sama.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (workspaceInput.trim()) {
                  onChangeWorkspaceId(workspaceInput.trim());
                }
              }}
              className="flex items-center gap-1.5"
            >
              <label className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                Kod Sync:
              </label>
              <input
                type="text"
                value={workspaceInput}
                onChange={(e) => setWorkspaceInput(e.target.value)}
                placeholder="sk_allsaints_2026"
                className="w-40 px-2.5 py-1.5 text-xs font-mono font-bold rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white"
              />
              {workspaceInput.trim() !== workspaceId && (
                <button
                  type="submit"
                  className="px-2.5 py-1.5 text-xs font-bold text-white bg-slate-900 dark:bg-white dark:text-slate-900 rounded-lg cursor-pointer"
                >
                  Tukar Kod
                </button>
              )}
            </form>

            {userEmail ? (
              <>
                <button
                  type="button"
                  onClick={onSyncNow}
                  className="px-3.5 py-2 text-xs font-bold text-slate-800 dark:text-slate-100 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${
                      cloudSyncStatus === 'syncing' ? 'animate-spin' : ''
                    }`}
                  />
                  <span>
                    {cloudSyncStatus === 'syncing'
                      ? 'Menyegerak...'
                      : 'Segerak Sekarang'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={onSignOutCloud}
                  title={`Log keluar (${userEmail})`}
                  className="px-3 py-2 text-xs font-semibold text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>{userEmail}</span>
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={onSignInCloud}
                className="px-4 py-2 text-xs font-bold text-white bg-slate-900 dark:bg-white dark:text-slate-900 hover:bg-slate-800 rounded-lg inline-flex items-center gap-2 cursor-pointer transition-colors"
              >
                <LogIn className="w-3.5 h-3.5" />
                <span>Log Masuk Google Untuk Sync Semua Peranti</span>
              </button>
            )}
          </div>
        </div>

        {userEmail && (
          <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
            <span>
              Akaun Disambungkan: <strong className="text-slate-800 dark:text-slate-200">{userEmail}</strong> · Kod Workspace Aktif: <strong className="font-mono text-slate-800 dark:text-slate-200">{workspaceId}</strong>
            </span>
            <span className="font-mono tabular-nums">
              {cloudSyncStatus === 'synced'
                ? `Status: Disegerakkan ke semua peranti ${lastCloudSyncedAt ? `(${lastCloudSyncedAt})` : ''}`
                : cloudSyncStatus === 'syncing'
                ? 'Status: Sedang menghantar kemaskini ke awan...'
                : 'Status: Bersambung ke Cloud Firestore'}
            </span>
          </div>
        )}
      </div>

      {/* Hero Generator Control Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-2">
          <div className="text-xs font-bold uppercase tracking-wider text-rose-600 dark:text-rose-400">
            Enjin Penjana Jadual Waktu Berasaskan Kekangan Masa Sebenar
          </div>
          <button
            type="button"
            onClick={() => setIsPemetaanModalOpen(true)}
            disabled={ascProgress?.status === 'running'}
            className="px-3.5 py-2 text-xs font-bold text-indigo-700 dark:text-indigo-200 bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800/80 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 disabled:opacity-60 rounded-lg inline-flex items-center gap-1.5 cursor-pointer transition-colors shadow-2xs shrink-0"
          >
            <Database className="w-3.5 h-3.5" />
            <span>Import Pemetaan</span>
          </button>
        </div>

        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div className="space-y-2 max-w-2xl">
            <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">
              Jana Jadual Kelas &amp; Jadual Guru Tanpa Pertindihan Sesi
            </h1>
            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              Enjin ini mengambil semua input <strong>Guru</strong> (berserta Time Off), <strong>Kelas</strong> (Tahap 1, 2, 3), <strong>Subjek</strong>, <strong>Slot Masa</strong>, dan <strong>Kad Pengajaran</strong> untuk menjana jadual waktu lengkap. Pertindihan masa sebenar (contohnya Waktu 5-2 Tahap 2 <span className="font-mono">09:40-10:10</span> berbanding Waktu 5-1 Tahap 1 <span className="font-mono">10:00-10:30</span>) disekat secara automatik.
            </p>
          </div>

          <div className="flex flex-wrap items-start gap-3 shrink-0">
            <button
              type="button"
              onClick={onResetDefaults}
              className="px-4 py-2.5 text-xs font-semibold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg inline-flex items-center gap-2 cursor-pointer transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Set Semula Data Asal</span>
            </button>

            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={() => void handleStartAscGeneration()}
                disabled={ascProgress?.status === 'running'}
                className="px-5 py-2.5 text-xs font-bold text-white bg-red-600 hover:bg-red-700 disabled:opacity-60 rounded-lg inline-flex items-center justify-center gap-2 cursor-pointer transition-colors shadow-xs"
              >
                {ascProgress?.status === 'running' ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Cpu className="w-4 h-4" />
                )}
                <span>
                  {ascProgress?.status === 'running'
                    ? 'Menjana Jadual Waktu (0 Baki)...'
                    : 'Jana Jadual Waktu'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setImportError(null);
                  setIsImportModalOpen(true);
                }}
                className="hidden px-5 py-2.5 text-xs font-bold text-slate-800 dark:text-slate-100 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 rounded-lg items-center justify-center gap-2 cursor-pointer transition-colors shadow-xs"
              >
                <Upload className="w-4 h-4" />
                <span>Import aSc</span>
              </button>
            </div>
          </div>
        </div>

        {/* Summary Metric Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-3 gap-4 mt-6 pt-6 border-t border-slate-100 dark:border-slate-800">
          <div className="p-4 rounded-lg bg-slate-50/70 dark:bg-slate-800/40 border border-slate-200/70 dark:border-slate-800">
            <div className="text-xs text-slate-500 dark:text-slate-400">
              Pertindihan Masa Guru &amp; Kelas
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <span
                className={`text-2xl font-extrabold font-mono tabular-nums ${
                  overlapConflicts.length === 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600'
                }`}
              >
                {overlapConflicts.length}
              </span>
              <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                {overlapConflicts.length === 0
                  ? 'Sifar Pertindihan (Disahkan)'
                  : 'Perlu Semakan'}
              </span>
            </div>
          </div>

          <div className="p-4 rounded-lg bg-slate-50/70 dark:bg-slate-800/40 border border-slate-200/70 dark:border-slate-800">
            <div className="text-xs text-slate-500 dark:text-slate-400">
              Had Masa Berterusan Guru (Max 4w · Saranan ≤3w)
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <span
                className={`text-2xl font-extrabold font-mono tabular-nums ${
                  quality.teachersWithConsecutive5Plus === 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {quality.teachersWithConsecutive5Plus} Guru
              </span>
              <span
                className={`text-xs font-semibold ${
                  quality.teachersWithConsecutive5Plus === 0
                    ? 'text-emerald-700 dark:text-emerald-300'
                    : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {quality.teachersWithConsecutive5Plus === 0
                  ? `Patuh (≤4w · Rehat ≥1w)`
                  : 'Melebihi 4 waktu'}
              </span>
            </div>
          </div>

          <div className="p-4 rounded-lg bg-slate-50/70 dark:bg-slate-800/40 border border-slate-200/70 dark:border-slate-800">
            <div className="text-xs text-slate-500 dark:text-slate-400">
              Beban Harian Guru (Min 1 · Saranan ≤6 · Max 7w)
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <span
                className={`text-2xl font-extrabold font-mono tabular-nums ${
                  quality.teachersWithZeroLessonDay === 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {quality.teachersWithZeroLessonDay} Hari Kosong
              </span>
              <span
                className={`text-xs font-semibold ${
                  quality.teachersWithZeroLessonDay === 0
                    ? 'text-emerald-700 dark:text-emerald-300'
                    : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {quality.teachersWithZeroLessonDay === 0
                  ? 'Min 1w/hari Dipatuhi'
                  : 'Ada Guru 0 Waktu'}
              </span>
            </div>
          </div>

          <div className="p-4 rounded-lg bg-slate-50/70 dark:bg-slate-800/40 border border-slate-200/70 dark:border-slate-800">
            <div className="text-xs text-slate-500 dark:text-slate-400">
              Kad Pengajaran Dijadualkan
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-2xl font-extrabold text-slate-900 dark:text-white font-mono tabular-nums">
                {totalScheduledPeriods}/{totalRequiredBlocks}
              </span>
              <span className="text-xs text-slate-500">
                waktu ({lessonCards.length} kad)
              </span>
            </div>
          </div>

          <div className="p-4 rounded-lg bg-slate-50/70 dark:bg-slate-800/40 border border-slate-200/70 dark:border-slate-800">
            <div className="text-xs text-slate-500 dark:text-slate-400">
              Kelas &amp; Tahap Aktif
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-2xl font-extrabold text-slate-900 dark:text-white font-mono tabular-nums">
                {classes.length} Kelas
              </span>
              <span className="text-xs text-slate-500">
                Tahap 1, 2 &amp; 3
              </span>
            </div>
          </div>

          <div className="p-4 rounded-lg bg-slate-50/70 dark:bg-slate-800/40 border border-slate-200/70 dark:border-slate-800">
            <div className="text-xs text-slate-500 dark:text-slate-400">
              Masa Penjanaan Terakhir
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-lg font-bold text-slate-900 dark:text-white font-mono tabular-nums">
                {lastGeneratedAt}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Conflict / Verification Status Box */}
      {conflicts.length === 0 ? (
        <div className="bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/60 rounded-xl p-4 flex items-center gap-3 text-emerald-900 dark:text-emerald-200">
          <ShieldCheck className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
          <div className="text-xs leading-relaxed">
            <strong>Semua kekangan masa dipatuhi sepenuhnya:</strong> Tiada guru atau kad pengajaran yang mempunyai sesi pengajaran bertindih masa merentasi kelas Tahap 1, Tahap 2, dan Tahap 3, dan semua tetapan Time Off Guru, Kelas, serta Subjek telah dipatuhi.
          </div>
        </div>
      ) : (
        <div className="bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 rounded-xl p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-rose-800 dark:text-rose-200 font-bold text-sm">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>Laporan Konflik / Amaran Kekangan ({conflicts.length})</span>
            </div>
            <button
              type="button"
              onClick={onAutoFixOverlaps}
              className="hidden px-3.5 py-1.5 text-xs font-bold text-white bg-rose-600 hover:bg-rose-700 rounded-lg items-center gap-1.5 cursor-pointer"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Baiki Pertindihan Masa Automatik</span>
            </button>
          </div>
          <ul className="space-y-1.5 text-xs text-rose-700 dark:text-rose-300">
            {conflicts.map((c) => (
              <li key={c.id} className="flex items-start gap-2">
                <span>•</span>
                <span>{c.message}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Tahap Period Time Comparison & Teacher Workload Table */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left 5 Cols: Tahap Time Slot Comparison */}
        <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
          <div className="flex items-center gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
            <Clock className="w-4 h-4 text-rose-600" />
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              Perbandingan Slot Masa Mengikut Tahap (1, 2, 3)
            </h2>
          </div>

          <div className="space-y-4">
            {tahapConfigs.map((cfg) => {
              const tahapClasses = classes.filter((c) => c.tahap === cfg.tahap);
              return (
                <div
                  key={cfg.tahap}
                  className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30 space-y-2"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-extrabold text-slate-900 dark:text-white">
                      {`Tahap ${cfg.tahap}${
                        tahapClasses.length > 0
                          ? ` | ${tahapClasses.map((c) => c.shortName).join(', ')}`
                          : ''
                      }`}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {cfg.periods.map((p) => (
                      <div
                        key={p.id}
                        className={`px-2 py-1 rounded border text-[10px] font-mono tabular-nums ${
                          p.isBreak
                            ? 'bg-amber-100/80 border-amber-300 text-amber-900 dark:bg-amber-950/60 dark:border-amber-800 dark:text-amber-200 font-bold'
                            : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        <span className="font-bold">{p.code}:</span>{' '}
                        {formatDisplayTime(p.startTime)}-
                        {formatDisplayTime(p.endTime)}
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Right 7 Cols: Teacher Workload & Overlap Audit Table */}
        <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              Ringkasan Beban Waktu Guru, Waktu Berterusan &amp; Status Pertindihan
            </h2>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase">
                  <th className="p-2.5">Guru</th>
                  <th className="p-2.5">Kelas Diajar</th>
                  <th className="p-2.5 text-right">Tahap 1</th>
                  <th className="p-2.5 text-right">Tahap 2/3</th>
                  <th className="p-2.5 text-right">Jumlah Waktu</th>
                  <th className="p-2.5 text-center">
                    Waktu / Hari (Min–Max)
                  </th>
                  <th className="p-2.5 text-center">
                    Max Berterusan (Had 4w)
                  </th>
                  <th className="p-2.5 text-center">Status Masa</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {teachers.map((t) => {
                  const tItems = getUniqueTeacherSessions(scheduledItems, t.id);
                  const tClassIds = Array.from(
                    new Set(
                      tItems.flatMap((i) => getScheduledItemClassIds(i))
                    )
                  );
                  const t1Periods = tItems
                    .filter((i) => classMap.get(i.classId)?.tahap === 1)
                    .reduce((a, b) => a + b.duration, 0);
                  const t23Periods = tItems
                    .filter((i) => (classMap.get(i.classId)?.tahap || 1) >= 2)
                    .reduce((a, b) => a + b.duration, 0);
                  const total = t1Periods + t23Periods;

                  const hasOverlap = overlapConflicts.some(
                    (c) => c.teacherId === t.id
                  );

                  const audit = quality.teacherAudits.get(t.id);
                  const maxConsec = audit?.maxConsecutivePeriods ?? 0;
                  const minDaily = audit?.minDailyPeriods ?? 0;
                  const maxDaily = audit?.maxDailyPeriods ?? 0;
                  const hasZeroDay = (audit?.zeroLessonDays.length ?? 0) > 0;

                  return (
                    <tr
                      key={t.id}
                      className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40"
                    >
                      <td className="p-2.5">
                        <button
                          type="button"
                          onClick={() => onSelectTeacher(t.id)}
                          className="font-bold text-slate-900 dark:text-white hover:text-rose-600 inline-flex items-center gap-1 cursor-pointer"
                        >
                          <span>{t.shortName}</span>
                          <ExternalLink className="w-3 h-3 opacity-50" />
                        </button>
                        <div className="text-[11px] text-slate-400 truncate max-w-[160px]">
                          {t.fullName}
                        </div>
                      </td>
                      <td className="p-2.5">
                        <div className="flex flex-wrap gap-1">
                          {tClassIds.map((cid) => {
                            const cls = classMap.get(cid);
                            return (
                              <button
                                key={cid}
                                type="button"
                                onClick={() => onSelectClass(cid)}
                                className="text-[11px] font-bold text-slate-700 dark:text-slate-300 hover:underline cursor-pointer"
                              >
                                {cls?.shortName}
                              </button>
                            );
                          })}
                        </div>
                      </td>
                      <td className="p-2.5 text-right font-mono tabular-nums">
                        {t1Periods}w
                      </td>
                      <td className="p-2.5 text-right font-mono tabular-nums">
                        {t23Periods}w
                      </td>
                      <td className="p-2.5 text-right font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                        {total}w
                      </td>
                      <td className="p-2.5 text-center">
                        <div className="inline-flex flex-col items-center">
                          <span
                            className={`px-2 py-0.5 rounded font-mono font-bold text-[11px] tabular-nums ${
                              !hasZeroDay && maxDaily <= 6
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800'
                                : !hasZeroDay && maxDaily <= 7
                                ? 'bg-amber-50 text-amber-800 border border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800'
                                : 'bg-rose-50 text-rose-700 border border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800'
                            }`}
                          >
                            {minDaily}–{maxDaily}w
                          </span>
                          <span className="text-[10px] text-slate-400 dark:text-slate-500 mt-0.5 whitespace-nowrap">
                            {hasZeroDay
                              ? `0w: ${audit?.zeroLessonDays.join(', ')}`
                              : maxDaily <= 6
                              ? 'Saranan ≤6w'
                              : maxDaily === 7
                              ? 'Had 7w/hari'
                              : 'Beban Tinggi'}
                          </span>
                        </div>
                      </td>
                      <td className="p-2.5 text-center">
                        <div className="inline-flex flex-col items-center">
                          <span
                            className={`px-2 py-0.5 rounded font-mono font-bold text-[11px] tabular-nums ${
                              maxConsec <= 3
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800'
                                : maxConsec === 4
                                ? 'bg-amber-50 text-amber-800 border border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800'
                                : 'bg-rose-50 text-rose-700 border border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800'
                            }`}
                          >
                            {maxConsec}w
                          </span>
                          <span className="text-[10px] text-slate-400 dark:text-slate-500 mt-0.5 whitespace-nowrap">
                            {audit?.maxConsecutiveDetail
                              ? `${audit.maxConsecutiveDetail.day} · ${audit.maxConsecutiveDetail.classShortNames.join('→')}`
                              : 'Ada Rehat'}
                          </span>
                        </div>
                      </td>
                      <td className="p-2.5 text-center">
                        {!hasOverlap ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Sah</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-600">
                            <AlertTriangle className="w-3.5 h-3.5" />
                            <span>Bertindih</span>
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Centered Pop-up Progress Modal for Jana Jadual Waktu */}
      {isAscModalOpen && ascProgress && (() => {
        const isRunning = ascProgress.status === 'running';
        const displayElapsedSec = (
          (isRunning ? Math.max(liveElapsedMs, ascProgress.elapsedMs) : ascProgress.elapsedMs) / 1000
        ).toFixed(2);
        const stageOrder = ['mrv', 'ejection', 'alns', 'audit'] as const;
        const activeStageIdx =
          ascProgress.status === 'completed'
            ? 4
            : ascProgress.stage === 'mrv'
            ? 0
            : ascProgress.stage === 'ejection'
            ? 1
            : ascProgress.stage === 'alns'
            ? 2
            : ascProgress.stage === 'audit'
            ? 3
            : 0;
        const pipelineSteps = [
          { key: 'mrv', label: '1. MRV Bitmask' },
          { key: 'ejection', label: '2. Penyingkiran' },
          { key: 'alns', label: '3. Baiki ALNS' },
          { key: 'audit', label: '4. Audit & Rehat' },
        ] as const;

        return (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 backdrop-blur-xs p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="asc-generator-modal-title"
          >
            <div className="w-full max-w-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl overflow-hidden">
              {/* Modal Header */}
              <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3 bg-slate-50/70 dark:bg-slate-800/50">
                <div className="flex items-center gap-3 min-w-0">
                  <div
                    className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                      ascProgress.status === 'completed'
                        ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                        : ascProgress.status === 'impossible' ||
                          ascProgress.status === 'stopped'
                        ? 'bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300'
                        : 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300'
                    }`}
                  >
                    {isRunning ? (
                      <Loader2 className="w-5 h-5 animate-spin" />
                    ) : ascProgress.status === 'completed' ? (
                      <CheckCircle2 className="w-5 h-5" />
                    ) : (
                      <AlertTriangle className="w-5 h-5" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h2
                        id="asc-generator-modal-title"
                        className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white truncate"
                      >
                        Penjanaan Jadual Waktu Secara Optimise...
                      </h2>
                      {isRunning && (
                        <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300 text-[10px] font-extrabold uppercase tracking-wide shrink-0">
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-ping" />
                          <span>LIVE</span>
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Penjadualan Bitmask, MRV &amp; Rantaian Penyingkiran Sehingga 0 Kad Tertinggal
                    </p>
                  </div>
                </div>

                {!isRunning && (
                  <button
                    type="button"
                    onClick={() => setIsAscModalOpen(false)}
                    aria-label="Tutup tetingkap"
                    className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>

              {/* Modal Body */}
              <div className="p-6 space-y-4">
                {/* 4-Stage Live Pipeline Stepper */}
                <div className="grid grid-cols-4 gap-1.5">
                  {pipelineSteps.map((step, idx) => {
                    const isDone =
                      ascProgress.status === 'completed' || idx < activeStageIdx;
                    const isActive = isRunning && idx === activeStageIdx;
                    return (
                      <div
                        key={step.key}
                        className={`px-2 py-1.5 rounded-lg border text-[10px] font-bold flex items-center justify-center gap-1 transition-all ${
                          isDone
                            ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                            : isActive
                            ? 'bg-indigo-50 dark:bg-indigo-950/50 border-indigo-300 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300 shadow-2xs'
                            : 'bg-slate-50 dark:bg-slate-800/40 border-slate-200/70 dark:border-slate-800 text-slate-400 dark:text-slate-500'
                        }`}
                      >
                        {isDone ? (
                          <CheckCircle2 className="w-3 h-3 shrink-0" />
                        ) : isActive ? (
                          <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                        ) : null}
                        <span className="truncate">{step.label}</span>
                      </div>
                    );
                  })}
                </div>

                {/* Animated Live Progress Bar */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-bold text-slate-800 dark:text-slate-200 truncate">
                      {ascProgress.phase}
                    </span>
                    <span className="font-mono font-extrabold text-indigo-600 dark:text-indigo-400 tabular-nums shrink-0">
                      {ascProgress.progressPercent}%
                    </span>
                  </div>

                  <div className="relative w-full h-3.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden border border-slate-200/70 dark:border-slate-700/70">
                    <div
                      className={`relative h-full rounded-full transition-all duration-150 overflow-hidden ${
                        ascProgress.status === 'completed'
                          ? 'bg-emerald-500'
                          : ascProgress.status === 'impossible' ||
                            ascProgress.status === 'stopped'
                          ? 'bg-amber-500'
                          : 'bg-gradient-to-r from-indigo-600 via-violet-600 to-indigo-500'
                      }`}
                      style={{ width: `${ascProgress.progressPercent}%` }}
                    >
                      {isRunning && (
                        <div className="absolute inset-0 w-1/2 bg-gradient-to-r from-transparent via-white/35 to-transparent animate-progress-shimmer" />
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                    <span>
                      {ascProgress.repeatUntilComplete || ascProgress.maxAttempts === 0
                        ? `Percubaan #${Math.max(1, ascProgress.attempt)} (Ulang sehingga 0 kad tertinggal)`
                        : `Percubaan #${ascProgress.attempt} / ${ascProgress.maxAttempts}`}
                    </span>
                    <span className="font-bold text-slate-700 dark:text-slate-200">
                      Masa: {displayElapsedSec}s
                    </span>
                  </div>
                </div>

                {/* Live Active Card Ticker while running */}
                {isRunning && (
                  <div className="px-3 py-2 rounded-lg bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200/70 dark:border-indigo-800/60 flex items-center justify-between gap-3 text-[11px]">
                    <div className="flex items-center gap-2 min-w-0 text-indigo-800 dark:text-indigo-200">
                      <Activity className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 animate-pulse shrink-0" />
                      <span className="truncate font-medium">
                        {ascProgress.currentCardLabel
                          ? `Sedang memproses: ${ascProgress.currentCardLabel}`
                          : `Menyusun pas percubaan #${Math.max(1, ascProgress.attempt)}...`}
                      </span>
                    </div>
                    {typeof ascProgress.currentAttemptPlaced === 'number' &&
                      typeof ascProgress.currentAttemptTotal === 'number' &&
                      ascProgress.currentAttemptTotal > 0 && (
                        <span className="font-mono font-bold text-indigo-700 dark:text-indigo-300 tabular-nums shrink-0">
                          Pas Semasa: {ascProgress.currentAttemptPlaced}/{ascProgress.currentAttemptTotal}
                        </span>
                      )}
                  </div>
                )}

                {/* Live Metric Grid */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-800">
                    <div className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400">
                      Kad Ditempatkan
                    </div>
                    <div className="mt-1 text-lg font-extrabold font-mono text-slate-900 dark:text-white tabular-nums">
                      {ascProgress.placedCards}/{ascProgress.totalCards}
                    </div>
                    <div className="text-[10px] text-slate-500 font-mono tabular-nums">
                      {ascProgress.placedPeriods}/{ascProgress.totalPeriods}w
                    </div>
                  </div>

                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-800">
                    <div className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400">
                      Baki Kad Tertinggal
                    </div>
                    <div
                      className={`mt-1 text-lg font-extrabold font-mono tabular-nums ${
                        ascProgress.unplacedCards === 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {ascProgress.unplacedCards}
                    </div>
                    <div className="text-[10px] text-slate-500">
                      {ascProgress.unplacedCards === 0
                        ? 'Semua Selesai'
                        : 'Sedang diselesaikan'}
                    </div>
                  </div>

                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-800">
                    <div className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400">
                      Pertindihan Masa
                    </div>
                    <div
                      className={`mt-1 text-lg font-extrabold font-mono tabular-nums ${
                        ascProgress.overlapConflicts === 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {ascProgress.overlapConflicts}
                    </div>
                    <div className="text-[10px] text-slate-500 font-mono">
                      aSc Bitmask: {ascProgress.ascAudit.bitmaskConflicts}
                    </div>
                  </div>

                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-800">
                    <div className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400">
                      Audit Peraturan Guru
                    </div>
                    <div
                      className={`mt-1 text-sm font-extrabold font-mono tabular-nums ${
                        (ascProgress.consecutive5Plus ?? 0) === 0 &&
                        (ascProgress.zeroLessonDayTeachers ?? 0) === 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {ascProgress.consecutive5Plus ?? 0} /{' '}
                      {ascProgress.zeroLessonDayTeachers ?? 0}
                    </div>
                    <div className="text-[10px] text-slate-500">
                      5+ Berterusan / 0-Hari
                    </div>
                  </div>
                </div>

                {/* Remaining Unplaced Cards List (if any during solving) */}
                {ascProgress.unplacedLabels.length > 0 && (
                  <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/70 space-y-1.5">
                    <div className="text-[11px] font-bold text-amber-800 dark:text-amber-300">
                      Kad Dalam Giliran Rantaian Penyingkiran:
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {ascProgress.unplacedLabels.map((lbl, i) => (
                        <span
                          key={`${lbl}_${i}`}
                          className="px-2 py-0.5 rounded bg-white/80 dark:bg-slate-900/70 border border-amber-300/70 dark:border-amber-700 text-[11px] font-mono text-amber-900 dark:text-amber-200"
                        >
                          {lbl}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {/* Auto-Scrolling Live Solver Log Box */}
                <div
                  ref={logContainerRef}
                  className="rounded-xl bg-slate-950 text-slate-200 p-3.5 font-mono text-[11px] space-y-1 max-h-36 overflow-y-auto border border-slate-800"
                >
                  {ascProgress.logs.map((entry, idx) => {
                    const isSuccess =
                      entry.startsWith('[Berjaya]') ||
                      (entry.includes('Baki: 0') && entry.includes('Pertindihan: 0'));
                    const isEngine = entry.startsWith('[ KingNothing');
                    const isStage =
                      entry.startsWith('[Fasa 2') || entry.startsWith('[Fasa 3');
                    const isStop =
                      entry.startsWith('[Henti]') || entry.startsWith('[Amaran]');
                    const hasOverlap =
                      entry.includes('Pertindihan:') &&
                      !entry.includes('Pertindihan: 0');
                    return (
                      <div
                        key={idx}
                        className={`leading-relaxed ${
                          isSuccess
                            ? 'text-emerald-400 font-semibold'
                            : isEngine
                            ? 'text-cyan-300 font-medium'
                            : isStage
                            ? 'text-indigo-300'
                            : isStop
                            ? 'text-amber-300'
                            : hasOverlap
                            ? 'text-rose-400'
                            : 'text-slate-300'
                        }`}
                      >
                        {entry}
                      </div>
                    );
                  })}
                  {isRunning && (
                    <div className="flex items-center gap-1.5 text-indigo-400 pt-0.5">
                      <span className="inline-block w-2 h-3 bg-indigo-400 animate-pulse" />
                      <span>Menjalankan pengoptimuman latar belakang ({stageOrder[Math.min(activeStageIdx, 3)].toUpperCase()})...</span>
                    </div>
                  )}
                </div>
              </div>

            {/* Modal Footer Actions */}
            <div className="px-6 py-4 border-t border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 flex flex-wrap items-center justify-between gap-3">
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                TimeTables Relational Audit: {ascProgress.ascAudit.cardsCount} kad aktif /{' '}
                {ascProgress.ascAudit.lessonsCount} pelajaran
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {ascProgress.status === 'running' ? (
                  <button
                    type="button"
                    onClick={handleStopAscGeneration}
                    className="px-4 py-2 text-xs font-bold text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 hover:bg-rose-100 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Square className="w-3.5 h-3.5 fill-current" />
                    <span>Henti</span>
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleStartAscGeneration()}
                      className="px-3.5 py-2 text-xs font-bold text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800 hover:bg-indigo-100 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Jana Semula JW</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setIsAscModalOpen(false)}
                      className="px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 rounded-lg cursor-pointer"
                    >
                      Tutup
                    </button>

                    {classes[0] && (
                      <button
                        type="button"
                        onClick={() => {
                          setIsAscModalOpen(false);
                          onSelectClass(classes[0].id);
                        }}
                        className="px-4 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>Lihat Jadual Kelas</span>
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
            </div>
          </div>
        );
      })()}

      {/* Import aSc TimeTables Modal */}
      {isImportModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="import-asc-modal-title"
        >
          <div className="w-full max-w-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl overflow-hidden">
            {/* Modal Header */}
            <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center justify-center shrink-0">
                  <FileUp className="w-5 h-5" />
                </div>
                <div>
                  <h2
                    id="import-asc-modal-title"
                    className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white"
                  >
                    Import aSc TimeTables
                  </h2>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Muat naik fail eksport aSc (.xml), EduPage RPC (.json), .har, atau .html
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setIsImportModalOpen(false)}
                aria-label="Tutup tetingkap"
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-6 space-y-4">
              <input
                ref={ascFileInputRef}
                type="file"
                accept=".xml,.json,.har,.html,.htm,.txt"
                onChange={(e) => void handleAscFileSelected(e)}
                className="hidden"
              />

              <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40">
                <div className="space-y-0.5 min-w-0">
                  <div className="text-xs font-bold text-slate-800 dark:text-slate-200 truncate">
                    {importFileName || 'Pilih fail eksport aSc TimeTables'}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Menyokong fail XML aSc TimeTables, JSON EduPage, HAR, dan HTML
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => ascFileInputRef.current?.click()}
                  className="px-4 py-2 text-xs font-bold text-white bg-slate-900 dark:bg-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 rounded-lg inline-flex items-center gap-2 cursor-pointer shrink-0"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Pilih Fail aSc</span>
                </button>
              </div>

              <div className="space-y-1.5">
                <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                  Atau tampal kandungan XML / JSON aSc terus di sini:
                </label>
                <textarea
                  rows={4}
                  value={importRawText}
                  onChange={(e) =>
                    handleParseAscContent(
                      e.target.value,
                      importFileName || 'Tampalan Manual'
                    )
                  }
                  placeholder='<timetable ascttversion="2024">...</timetable>'
                  className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-slate-400"
                />
              </div>

              {importError && (
                <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{importError}</span>
                </div>
              )}

              {importPreviewBundle && (
                <div className="space-y-3 p-4 rounded-xl bg-emerald-50/60 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-800/70">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-emerald-800 dark:text-emerald-300 inline-flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4" />
                      <span>
                        Pratonton Data aSc ({importPreviewBundle.summary.sourceFormat})
                      </span>
                    </span>
                    {importPreviewBundle.summary.schoolName && (
                      <span className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                        {importPreviewBundle.summary.schoolName}
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-center">
                    <div className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-emerald-100 dark:border-emerald-900/60">
                      <div className="text-sm font-extrabold font-mono text-slate-900 dark:text-white">
                        {importPreviewBundle.summary.classCount}
                      </div>
                      <div className="text-[10px] text-slate-500">Kelas</div>
                    </div>
                    <div className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-emerald-100 dark:border-emerald-900/60">
                      <div className="text-sm font-extrabold font-mono text-slate-900 dark:text-white">
                        {importPreviewBundle.summary.teacherCount}
                      </div>
                      <div className="text-[10px] text-slate-500">Guru</div>
                    </div>
                    <div className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-emerald-100 dark:border-emerald-900/60">
                      <div className="text-sm font-extrabold font-mono text-slate-900 dark:text-white">
                        {importPreviewBundle.summary.subjectCount}
                      </div>
                      <div className="text-[10px] text-slate-500">Subjek</div>
                    </div>
                    <div className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-emerald-100 dark:border-emerald-900/60">
                      <div className="text-sm font-extrabold font-mono text-slate-900 dark:text-white">
                        {importPreviewBundle.summary.lessonCardCount}
                      </div>
                      <div className="text-[10px] text-slate-500">Kad</div>
                    </div>
                    <div className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-emerald-100 dark:border-emerald-900/60">
                      <div className="text-sm font-extrabold font-mono text-slate-900 dark:text-white">
                        {importPreviewBundle.summary.scheduledItemCount}
                      </div>
                      <div className="text-[10px] text-slate-500">Slot Jadual</div>
                    </div>
                  </div>

                  <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer pt-1">
                    <input
                      type="checkbox"
                      checked={useAscPeriodTimes}
                      onChange={(e) => setUseAscPeriodTimes(e.target.checked)}
                      className="rounded border-slate-300"
                    />
                    <span>
                      Gunakan definisi slot masa daripada fail aSc (nyahpilih untuk kekalkan slot masa Tahap 1, 2, 3 sedia ada)
                    </span>
                  </label>
                </div>
              )}

              {importSuccessNotice && (
                <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-800 dark:text-emerald-200">
                  {importSuccessNotice}
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div className="px-6 py-4 border-t border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsImportModalOpen(false)}
                className="px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 rounded-lg cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={!importPreviewBundle}
                onClick={handleConfirmAscImport}
                className="px-4 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Import &amp; Guna Data Ini</span>
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Centered Import Pemetaan Login & Live Migration Modal */}
      <PemetaanImportModal
        isOpen={isPemetaanModalOpen}
        onClose={() => setIsPemetaanModalOpen(false)}
        previousCounts={{
          teachers: teachers.length,
          classes: classes.length,
          subjects: subjects.length,
          lessonCards: lessonCards.length,
          scheduledItems: scheduledItems.length,
        }}
        onDeleteAllPreviousData={onClearAllDataForPemetaan}
        onCommitMigratedData={onImportPemetaanData}
        onSaveAndCommitMigratedData={onSaveAndCommitPemetaanData}
        onLaunchGeneratorAfterImport={() => {
          void handleStartAscGeneration();
        }}
      />
    </div>
  );
};
