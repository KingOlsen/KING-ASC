import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Building2,
  CheckCircle2,
  Cpu,
  Database,
  Eye,
  EyeOff,
  FileUp,
  GraduationCap,
  Layers,
  Loader2,
  Lock,
  Save,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  PemetaanMigratedBundle,
  PemetaanMigrationMode,
  PemetaanMigrationProgress,
  PemetaanMigrationStage,
  runPemetaanJsonFileMigration,
  runPemetaanMigration,
} from '../utils/pemetaanImporter';

interface PemetaanImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  previousCounts: {
    teachers: number;
    classes: number;
    subjects: number;
    lessonCards: number;
    scheduledItems: number;
  };
  onDeleteAllPreviousData: () => void;
  onCommitMigratedData: (bundle: PemetaanMigratedBundle) => void;
  onSaveAndCommitMigratedData: (bundle: PemetaanMigratedBundle) => Promise<{
    savedLocally: boolean;
    savedToCloud: boolean;
    cloudAuthenticated: boolean;
  }>;
  onLaunchGeneratorAfterImport: () => void;
}

const LOGIN_PIPELINE_STEPS: { key: PemetaanMigrationStage; label: string }[] = [
  { key: 'auth', label: '1. Log Masuk' },
  { key: 'fetch', label: '2. Muat Turun' },
  { key: 'delete', label: '3. Padam Lama' },
  { key: 'migrate', label: '4. Migrasi' },
  { key: 'completed', label: '5. Selesai' },
];

const JSON_PIPELINE_STEPS: { key: PemetaanMigrationStage; label: string }[] = [
  { key: 'auth', label: '1. Baca Fail' },
  { key: 'fetch', label: '2. Sahkan JSON' },
  { key: 'delete', label: '3. Padam Lama' },
  { key: 'migrate', label: '4. Migrasi' },
  { key: 'completed', label: '5. Selesai' },
];

const STAGE_INDEX: Record<PemetaanMigrationStage, number> = {
  idle: -1,
  auth: 0,
  fetch: 1,
  delete: 2,
  migrate: 3,
  completed: 5,
  error: -1,
};

export const PemetaanImportModal: React.FC<PemetaanImportModalProps> = ({
  isOpen,
  onClose,
  previousCounts,
  onDeleteAllPreviousData,
  onCommitMigratedData,
  onSaveAndCommitMigratedData,
  onLaunchGeneratorAfterImport,
}) => {
  const [schoolCode, setSchoolCode] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [progress, setProgress] = useState<PemetaanMigrationProgress | null>(
    null
  );
  const [completedBundle, setCompletedBundle] =
    useState<PemetaanMigratedBundle | null>(null);
  const [isSavingCommit, setIsSavingCommit] = useState(false);
  const [commitStatusMessage, setCommitStatusMessage] = useState<string | null>(
    null
  );
  const [formError, setFormError] = useState<string | null>(null);
  const logContainerRef = useRef<HTMLDivElement | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const jsonFileInputRef = useRef<HTMLInputElement | null>(null);
  const commitCloseTimerRef = useRef<number | null>(null);
  const launchGeneratorRef = useRef(onLaunchGeneratorAfterImport);
  launchGeneratorRef.current = onLaunchGeneratorAfterImport;

  const isRunning =
    progress !== null &&
    progress.stage !== 'idle' &&
    progress.stage !== 'completed' &&
    progress.stage !== 'error';

  const isCompleted = progress?.stage === 'completed' && completedBundle !== null;

  useEffect(() => {
    if (logContainerRef.current) {
      logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight;
    }
  }, [progress?.logs]);

  useEffect(() => {
    if (!isOpen) {
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      if (commitCloseTimerRef.current !== null) {
        window.clearTimeout(commitCloseTimerRef.current);
        commitCloseTimerRef.current = null;
      }
      setFormError(null);
      setProgress(null);
      setCompletedBundle(null);
      setIsSavingCommit(false);
      setCommitStatusMessage(null);
      setPassword('');
      setShowPassword(false);
    }
  }, [isOpen]);

  useEffect(() => {
    return () => {
      if (commitCloseTimerRef.current !== null) {
        window.clearTimeout(commitCloseTimerRef.current);
        commitCloseTimerRef.current = null;
      }
    };
  }, []);

  if (!isOpen) return null;

  const handleSubmitLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCode = schoolCode.trim();
    const cleanPassword = password.trim();

    if (!cleanCode) {
      setFormError('Sila masukkan Kod Sekolah.');
      return;
    }
    if (!cleanPassword) {
      setFormError('Sila masukkan Kata Laluan.');
      return;
    }

    setFormError(null);
    setCompletedBundle(null);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      const bundle = await runPemetaanMigration({
        schoolCode: cleanCode,
        password: cleanPassword,
        previousCounts,
        onProgress: (next) => {
          setProgress(next);
        },
        onDeleteAllPreviousData,
        onCommitMigratedData,
        signal: controller.signal,
      });
      setCompletedBundle(bundle);
      setPassword('');
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Gagal mengimport data dari sistem Pemetaan.';
      setFormError(msg);
    } finally {
      abortControllerRef.current = null;
    }
  };

  const handleJsonFileSelected = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setFormError(null);
    setCompletedBundle(null);

    try {
      const bundle = await runPemetaanJsonFileMigration({
        file,
        preferredSchoolCode: schoolCode.trim() || undefined,
        previousCounts,
        onProgress: (next) => {
          setProgress(next);
        },
        onDeleteAllPreviousData,
        onCommitMigratedData,
      });
      setCompletedBundle(bundle);
      setPassword('');
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Gagal memigrasi fail JSON Pemetaan yang dimuat naik.';
      setFormError(msg);
    }
  };

  const handleSaveAndCommit = async (launchGeneratorAfter = false) => {
    if (!completedBundle || isSavingCommit) return;
    setIsSavingCommit(true);
    setCommitStatusMessage(null);

    const ts = new Date().toLocaleTimeString('ms-MY', {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });

    setProgress((prev) =>
      prev
        ? {
            ...prev,
            phase: 'Menyimpan & mengesahkan data migrasi ke dalam sistem...',
            logs: [
              ...prev.logs,
              `[${ts}] Menyimpan & mengesahkan ${completedBundle.stats.teacherCount} Guru, ${completedBundle.stats.classCount} Kelas, ${completedBundle.stats.subjectCount} Subjek & ${completedBundle.stats.lessonCardCount} Kad Pengajaran ke dalam sistem...`,
            ],
          }
        : prev
    );

    try {
      const res = await onSaveAndCommitMigratedData(completedBundle);
      const doneTs = new Date().toLocaleTimeString('ms-MY', {
        hour12: false,
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
      const targetNote = res.cloudAuthenticated
        ? res.savedToCloud
          ? 'Storan Lokal + Cloud Sync'
          : 'Storan Lokal (Cloud Sync gagal sementara)'
        : 'Storan Lokal Sistem';

      setProgress((prev) =>
        prev
          ? {
              ...prev,
              phase: `Data migrasi berjaya disimpan (${targetNote})!`,
              logs: [
                ...prev.logs,
                `[${doneTs}] DISIMPAN & DISAHKAN: Data baharu telah direkodkan secara kekal (${targetNote}).`,
              ],
            }
          : prev
      );
      setCommitStatusMessage(`Disimpan (${targetNote})`);

      commitCloseTimerRef.current = window.setTimeout(() => {
        commitCloseTimerRef.current = null;
        setIsSavingCommit(false);
        onClose();
        if (launchGeneratorAfter) {
          launchGeneratorRef.current();
        }
      }, 450);
    } catch (err) {
      setIsSavingCommit(false);
      const errMsg =
        err instanceof Error ? err.message : 'Gagal menyimpan data — cuba lagi.';
      setCommitStatusMessage(errMsg);
    }
  };

  const activeStageIdx = progress ? STAGE_INDEX[progress.stage] : -1;
  const activeMode: PemetaanMigrationMode = progress?.mode || 'login';
  const pipelineSteps =
    activeMode === 'json' ? JSON_PIPELINE_STEPS : LOGIN_PIPELINE_STEPS;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pemetaan-import-modal-title"
    >
      <div className="w-full max-w-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl overflow-hidden">
        {/* Modal Header */}
        <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3 bg-slate-50/70 dark:bg-slate-800/50">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                isCompleted
                  ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                  : isRunning
                  ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300'
                  : 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
              }`}
            >
              {isRunning ? (
                <Loader2 className="w-5 h-5 animate-spin" />
              ) : isCompleted ? (
                <CheckCircle2 className="w-5 h-5" />
              ) : (
                <Database className="w-5 h-5" />
              )}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2
                  id="pemetaan-import-modal-title"
                  className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white truncate"
                >
                  Import Data Pemetaan Sekolah
                </h2>
                {isRunning && (
                  <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300 text-[10px] font-extrabold uppercase tracking-wide shrink-0">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-ping" />
                    <span>LIVE</span>
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                Sumber:{' '}
                <span className="font-mono">
                  kingnothing-pemetaan-jw.ai.studio
                </span>
              </p>
            </div>
          </div>

          {!isRunning && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Tutup tetingkap"
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Hidden JSON File Input for Login-Free Migration */}
        <input
          ref={jsonFileInputRef}
          type="file"
          accept=".json,application/json"
          onChange={handleJsonFileSelected}
          className="hidden"
        />

        {/* Modal Body */}
        <div className="p-6 space-y-5">
          {/* Login Form View (shown when idle or error before deletion) */}
          {!isRunning && !isCompleted && (
            <form onSubmit={handleSubmitLogin} className="space-y-4">
              {/* Destructive Data Replacement Warning */}
              <div className="p-3.5 rounded-xl bg-amber-50/90 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800/70 flex items-start gap-2.5 text-xs text-amber-900 dark:text-amber-200">
                <Trash2 className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <div className="leading-relaxed">
                  <strong className="font-bold">
                    Semua data sedia ada akan dipadam sebelum import:
                  </strong>{' '}
                  {previousCounts.teachers} Guru, {previousCounts.classes} Kelas,{' '}
                  {previousCounts.subjects} Subjek, {previousCounts.lessonCards}{' '}
                  Kad Pengajaran &amp; jadual lama akan digantikan sepenuhnya
                  dengan data daripada Kod Sekolah atau fail JSON Pemetaan anda.
                </div>
              </div>

              <div className="space-y-3">
                <div>
                  <label
                    htmlFor="pemetaan-school-code"
                    className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1.5"
                  >
                    Kod Sekolah
                  </label>
                  <div className="relative">
                    <Building2 className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="pemetaan-school-code"
                      type="text"
                      value={schoolCode}
                      onChange={(e) => setSchoolCode(e.target.value)}
                      placeholder="Contoh: ABA1234 / BBA0007"
                      autoComplete="username"
                      autoFocus
                      className="w-full pl-9 pr-3.5 py-2.5 text-sm font-mono font-bold uppercase rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500/40 focus:border-indigo-500"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="pemetaan-password"
                    className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1.5"
                  >
                    Kata Laluan Sekolah
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="pemetaan-password"
                      type={showPassword ? 'text' : 'password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Masukkan kata laluan akaun Pemetaan"
                      autoComplete="current-password"
                      className="w-full pl-9 pr-10 py-2.5 text-sm rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500/40 focus:border-indigo-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={
                        showPassword
                          ? 'Sembunyikan kata laluan'
                          : 'Tunjukkan kata laluan'
                      }
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                    >
                      {showPassword ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>
              </div>

              {formError && (
                <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 flex items-start gap-2 text-xs text-rose-700 dark:text-rose-300">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span className="font-semibold">{formError}</span>
                </div>
              )}

              <div className="pt-3 flex flex-wrap items-center justify-between gap-2.5 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => jsonFileInputRef.current?.click()}
                  title="Muat naik fail JSON eksport dari kingnothing-pemetaan-jw.ai.studio tanpa perlu log masuk"
                  className="px-3.5 py-2.5 text-xs font-bold text-emerald-700 dark:text-emerald-200 bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800/80 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 rounded-xl inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                >
                  <FileUp className="w-4 h-4 shrink-0" />
                  <span>Upload Data Pemetaan</span>
                </button>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-4 py-2.5 text-xs font-bold text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-xl cursor-pointer transition-colors"
                  >
                    Batal
                  </button>
                  <button
                    type="submit"
                    className="px-4 py-2.5 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl inline-flex items-center gap-2 cursor-pointer transition-colors shadow-xs"
                  >
                    <Database className="w-4 h-4" />
                    <span>Log Masuk &amp; Mula Import</span>
                  </button>
                </div>
              </div>
            </form>
          )}

          {/* Live Progression & Completed View */}
          {(isRunning || isCompleted) && progress && (
            <div className="space-y-4">
              {/* Authenticated School / JSON Source Banner */}
              {progress.school && (
                <div className="px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700 flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <Building2 className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                    <span className="font-extrabold text-slate-900 dark:text-white truncate">
                      {progress.school.schoolName}
                    </span>
                  </div>
                  <span className="px-2 py-0.5 rounded-md bg-indigo-100 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 font-mono font-bold text-[11px] shrink-0">
                    {progress.school.schoolCode}
                  </span>
                </div>
              )}

              {/* 5-Stage Live Stepper */}
              <div className="grid grid-cols-5 gap-1.5">
                {pipelineSteps.map((step, idx) => {
                  const isDone = isCompleted || idx < activeStageIdx;
                  const isActive = isRunning && idx === activeStageIdx;
                  return (
                    <div
                      key={step.key}
                      className={`px-1.5 py-1.5 rounded-lg border text-[10px] font-bold flex items-center justify-center gap-1 transition-all ${
                        isDone
                          ? 'bg-emerald-50 dark:bg-emerald-950/35 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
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

              {/* Animated Progress Bar */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-bold text-slate-800 dark:text-slate-200 truncate">
                    {progress.phase}
                  </span>
                  <span className="font-mono font-extrabold text-indigo-600 dark:text-indigo-400 tabular-nums shrink-0">
                    {progress.percent}%
                  </span>
                </div>

                <div className="relative w-full h-3.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden border border-slate-200/70 dark:border-slate-700/70">
                  <div
                    className={`relative h-full rounded-full transition-all duration-300 overflow-hidden ${
                      isCompleted
                        ? 'bg-emerald-500'
                        : 'bg-gradient-to-r from-indigo-600 via-violet-600 to-indigo-500'
                    }`}
                    style={{ width: `${Math.max(4, progress.percent)}%` }}
                  >
                    {isRunning && (
                      <div className="absolute inset-0 bg-gradient-to-r from-transparent via-white/35 to-transparent animate-progress-shimmer" />
                    )}
                  </div>
                </div>
              </div>

              {/* Live Migrated Entity Counters */}
              <div className="grid grid-cols-4 gap-2.5">
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/80">
                  <div className="flex items-center gap-1 text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400">
                    <Users className="w-3 h-3 text-indigo-500" />
                    <span>Guru</span>
                  </div>
                  <div className="mt-1 text-xl font-extrabold font-mono tabular-nums text-slate-900 dark:text-white">
                    {progress.counts.teachers}
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/80">
                  <div className="flex items-center gap-1 text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400">
                    <GraduationCap className="w-3 h-3 text-emerald-500" />
                    <span>Kelas</span>
                  </div>
                  <div className="mt-1 text-xl font-extrabold font-mono tabular-nums text-slate-900 dark:text-white">
                    {progress.counts.classes}
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/80">
                  <div className="flex items-center gap-1 text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400">
                    <BookOpen className="w-3 h-3 text-amber-500" />
                    <span>Subjek</span>
                  </div>
                  <div className="mt-1 text-xl font-extrabold font-mono tabular-nums text-slate-900 dark:text-white">
                    {progress.counts.subjects}
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/80">
                  <div className="flex items-center gap-1 text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400">
                    <Layers className="w-3 h-3 text-rose-500 shrink-0" />
                    <span className="truncate">Kad Pengajaran</span>
                  </div>
                  <div className="mt-1 text-xl font-extrabold font-mono tabular-nums text-slate-900 dark:text-white">
                    {progress.counts.lessonCards}
                  </div>
                </div>
              </div>

              {/* Live Log Console */}
              <div className="rounded-xl bg-slate-950 border border-slate-800 overflow-hidden">
                <div className="px-3 py-1.5 bg-slate-900 border-b border-slate-800 flex items-center justify-between text-[10px] font-mono text-slate-400">
                  <span>LOG MIGRASI LANGSUNG</span>
                  <span>{progress.logs.length} baris</span>
                </div>
                <div
                  ref={logContainerRef}
                  className="p-3 max-h-40 overflow-y-auto space-y-1 font-mono text-[11px] leading-relaxed"
                >
                  {progress.logs.map((line, i) => {
                    const isSuccessLine =
                      line.includes('MIGRASI SELESAI') ||
                      line.includes('disahkan');
                    const isDeleteLine =
                      line.includes('Memadam') || line.includes('Pembersihan');
                    const isErrorLine = line.includes('RALAT:');
                    return (
                      <div
                        key={i}
                        className={
                          isErrorLine
                            ? 'text-rose-400 font-bold'
                            : isSuccessLine
                            ? 'text-emerald-400 font-bold'
                            : isDeleteLine
                            ? 'text-amber-300'
                            : 'text-slate-300'
                        }
                      >
                        {line}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Completion Summary & Actions */}
              {isCompleted && completedBundle && (
                <div className="pt-2 flex flex-wrap items-center justify-between gap-2.5 border-t border-slate-100 dark:border-slate-800">
                  <div className="text-[11px] text-emerald-700 dark:text-emerald-300 font-semibold">
                    {commitStatusMessage ? (
                      <span>{commitStatusMessage}</span>
                    ) : (
                      <>
                        Jumlah{' '}
                        <span className="font-mono font-extrabold">
                          {completedBundle.stats.totalWeeklyPeriods}
                        </span>{' '}
                        waktu/minggu sedia untuk disimpan.
                      </>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={isSavingCommit}
                      onClick={() => void handleSaveAndCommit(false)}
                      className="px-4 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 rounded-xl inline-flex items-center gap-1.5 cursor-pointer transition-colors shadow-xs"
                    >
                      {isSavingCommit ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Save className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {isSavingCommit
                          ? 'Menyimpan Data...'
                          : 'Simpan & Sahkan Data'}
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={isSavingCommit}
                      onClick={() => void handleSaveAndCommit(true)}
                      className="px-4 py-2 text-xs font-bold text-white bg-red-600 hover:bg-red-700 disabled:opacity-60 rounded-xl inline-flex items-center gap-1.5 cursor-pointer transition-colors shadow-xs"
                    >
                      <Cpu className="w-3.5 h-3.5" />
                      <span>Jana Jadual Waktu</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
