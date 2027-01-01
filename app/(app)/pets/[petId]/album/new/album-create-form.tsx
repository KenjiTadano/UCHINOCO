"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { startTransition, useActionState, useEffect, useEffectEvent, useRef, useState } from "react";
import { ChevronLeft } from "lucide-react";
import { createAlbumDraft, type CreateAlbumState } from "./actions";
import { AlbumGeneratingScreen, useGeneratingStep } from "./album-generating-screen";
import { checkAlbumReadiness } from "./readiness-actions";
import { RecoveryState } from "./recovery-state";
import { ALBUM_PREPARE_MAX_POLLS, ALBUM_RECOVERY_MAX_RETRIES, albumIntentMatchesSetup, albumLayoutReservePending, boundedAlbumRecovery, intentFormData, nextAlbumIntentStep, shouldAutoResumeAlbum, validAlbumIntent, type AlbumIntent, type AlbumReadiness } from "@/lib/album-readiness";
import { ALBUM_CAPACITIES, ALBUM_PAGE_COUNTS, initialAlbumPageCount, type AlbumPageCount } from "@/lib/album-capacity";

const PERIOD_OPTIONS = [
  { value: "3months", label: "最近3か月" },
  { value: "6months", label: "最近半年" },
  { value: "1year", label: "最近1年" },
  { value: "all", label: "すべて" },
  { value: "custom", label: "期間を指定" },
] as const;

const initialState: CreateAlbumState = { error: null };

export function AlbumCreateForm({ petId, petName, petOptions, backHref, services }: { petId: string; petName: string; petOptions: Array<{ id: string; name: string; photoCount: number }>; backHref: string; services?: { create: typeof createAlbumDraft; readiness: typeof checkAlbumReadiness } }) {
  const boundAction = async (previous: CreateAlbumState, data: FormData): Promise<CreateAlbumState> => {
    try {
      return await (services?.create ?? createAlbumDraft)(petId, previous, data);
    } catch {
      return { error: null, status: "retryable" };
    }
  };
  const router = useRouter();
  const [actionResult, formAction, pending] = useActionState(boundAction, initialState);
  // A dismissed terminal result must not permanently block a new intent.
  const [dismissedResult, setDismissedResult] = useState<CreateAlbumState | null>(null);
  const state = actionResult === dismissedResult ? initialState : actionResult;
  const [selected, setSelected] = useState<string>("3months");
  const [petSelection, setPetSelection] = useState("all");
  const [petIds, setPetIds] = useState(petOptions.map((pet) => pet.id));
  const [pageCount, setPageCount] = useState<AlbumPageCount>(24);
  const [periodFrom, setPeriodFrom] = useState("");
  const [periodTo, setPeriodTo] = useState("");
  const [intent, setIntent] = useState<AlbumIntent | null>(null);
  const [readiness, setReadiness] = useState<AlbumReadiness | null>(null);
  const [recovery, setRecovery] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const executing = useRef(false);
  const polls = useRef(0);
  const generationRetries = useRef(0);
  const manualPageSelection = useRef(false);
  const initialRecommendationApplied = useRef(false);
  const mounted = useRef(false);
  const storageKey = `uchinoco:album-intent:${petId}`;
  const ownedPetKey = petOptions.map((pet) => pet.id).join(",");
  const generatingStep = useGeneratingStep(pending);
  const selectedPets = petSelection === "all" ? petOptions : petOptions.filter((pet) => petIds.includes(pet.id));
  const selectedPhotoCount = selectedPets.reduce((sum, pet) => sum + pet.photoCount, 0);
  const selectedPetLabel = petSelection === "all" ? "すべてのペット" : selectedPets.map((pet) => pet.name).join("・") || petName;
  const selectedPeriodLabel = PERIOD_OPTIONS.find((option) => option.value === selected)?.label ?? PERIOD_OPTIONS[0].label;

  const selectedIds = selectedPets.map((pet) => pet.id);
  const settingsKey = JSON.stringify({ selectedIds, selected, pageCount, periodFrom, periodTo });

  function saveIntent(next: AlbumIntent | null) {
    try {
      if (next) sessionStorage.setItem(storageKey, JSON.stringify(next));
      else sessionStorage.removeItem(storageKey);
    } catch {
      /* State still works when browser storage is unavailable. */
    }
    setIntent(next);
  }

  function cancelIntent() {
    if (executing.current) return;
    setDismissedResult(actionResult);
    saveIntent(null);
    polls.current = 0;
    generationRetries.current = 0;
    setRecovery(null);
    setRefreshKey((value) => value + 1);
  }

  function logAutoResume(current: AlbumIntent | null, currentReadiness: AlbumReadiness | null, values: { autoResumeTriggered: boolean; generationStarted: boolean; generationCompleted: boolean; duplicateSuppressed: boolean }) {
    console.info("albumAutoResume", {
      intentPresent: Boolean(current),
      readinessStatus: currentReadiness?.state ?? null,
      eligibleReady: currentReadiness?.eligibleReady ?? 0,
      requiredEligible: currentReadiness?.required ?? 0,
      ...values,
    });
  }

  function beginGeneration(current: AlbumIntent, autoResumeTriggered = true) {
    if (state.status === "action_required") return;
    const valid = validAlbumIntent(current, petId, ownedPetKey.split(","));
    const matchesSetup = albumIntentMatchesSetup(current, { petId, petIds: selectedIds, period: selected, pageCount, periodFrom, periodTo });
    if (!valid || !matchesSetup) {
      logAutoResume(current, readiness, { autoResumeTriggered, generationStarted: false, generationCompleted: false, duplicateSuppressed: false });
      setRecovery("作成条件が変わりました。条件を確認して続けられます。");
      return;
    }
    if (executing.current || pending || !mounted.current) {
      logAutoResume(current, readiness, { autoResumeTriggered, generationStarted: false, generationCompleted: false, duplicateSuppressed: true });
      return;
    }
    if (autoResumeTriggered && !shouldAutoResumeAlbum({ intentPresent: true, intentValid: valid, readiness, generationRunning: false })) return;
    executing.current = true;
    setRecovery(null);
    saveIntent({ ...current, phase: "generating" });
    const form = intentFormData(current);
    form.set("autoResumeTriggered", String(autoResumeTriggered));
    logAutoResume(current, readiness, { autoResumeTriggered, generationStarted: true, generationCompleted: false, duplicateSuppressed: false });
    startTransition(() => formAction(form));
  }

  const restoreIntent = useEffectEvent(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? "null");
      if (validAlbumIntent(saved, petId, ownedPetKey.split(","))) {
        setPetSelection("selected");
        setPetIds(saved.petIds);
        setSelected(saved.period);
        setPageCount(saved.pageCount);
        setPeriodFrom(saved.periodFrom);
        setPeriodTo(saved.periodTo);
        setIntent(saved);
      } else sessionStorage.removeItem(storageKey);
    } catch {
      /* Corrupt browser state is discarded rather than submitted. */
    }
  });
  useEffect(() => {
    mounted.current = true;
    const timer = setTimeout(() => restoreIntent(), 0);
    return () => {
      mounted.current = false;
      clearTimeout(timer);
    };
  }, [storageKey, petId, ownedPetKey]);

  const handleResult = useEffectEvent(() => {
    if (!mounted.current) return;
    if (!state.status && !state.error) return;
    executing.current = false;
    if (state.status === "complete" && state.previewHref) {
      logAutoResume(intent, readiness, { autoResumeTriggered: true, generationStarted: true, generationCompleted: true, duplicateSuppressed: false });
      saveIntent(null);
      setRecovery(null);
      router.replace(state.previewHref);
      return;
    }
    if (state.status === "preparing") {
      if (intent) saveIntent({ ...intent, phase: "preparing" });
      setReadiness(null);
      setRefreshKey((value) => value + 1);
      return;
    }
    if ((state.status === "retryable" || state.status === "in_progress") && intent && generationRetries.current < ALBUM_RECOVERY_MAX_RETRIES) {
      const delay = state.status === "in_progress" ? 60_000 : 2000 * (generationRetries.current + 1);
      generationRetries.current++;
      const timer = setTimeout(() => beginGeneration(intent), delay);
      return () => clearTimeout(timer);
    }
    if (state.status === "action_required") {
      saveIntent(null);
      polls.current = 0;
      generationRetries.current = 0;
      setRecovery(state.error ?? "作成条件を確認できます。");
      return;
    }
    saveIntent(null);
    polls.current = 0;
    generationRetries.current = 0;
    setRecovery("作成を完了できませんでした。作成状況をもう一度確認できます。");
  });
  useEffect(() => {
    let cleanup: (() => void) | undefined;
    const timer = setTimeout(() => {
      cleanup = handleResult();
    }, 0);
    return () => {
      clearTimeout(timer);
      cleanup?.();
    };
  }, [state]);

  const checkReadiness = useEffectEvent((data: FormData) => (services?.readiness ?? checkAlbumReadiness)(petId, data));
  const observeReadyIntent = useEffectEvent((current: AlbumIntent | null, currentReadiness: AlbumReadiness) => {
    if (state.status === "action_required" || state.status === "failed") return;
    const valid = Boolean(current && validAlbumIntent(current, petId, ownedPetKey.split(",")));
    const matchesSetup = Boolean(current && albumIntentMatchesSetup(current, { petId, petIds: selectedIds, period: selected, pageCount, periodFrom, periodTo }));
    const canResume = !albumLayoutReservePending(current, currentReadiness) && shouldAutoResumeAlbum({ intentPresent: Boolean(current), intentValid: valid && matchesSetup, readiness: currentReadiness, generationRunning: pending || executing.current });
    logAutoResume(current, currentReadiness, {
      autoResumeTriggered: canResume,
      generationStarted: false,
      generationCompleted: false,
      duplicateSuppressed: Boolean(current && currentReadiness.state === "ready" && (pending || executing.current)),
    });
    if (canResume && current) beginGeneration(current);
  });
  useEffect(() => {
    if (readiness?.state !== "ready") return;
    observeReadyIntent(intent, readiness);
  }, [intent, readiness, pending, recovery, settingsKey, petId, ownedPetKey]);
  useEffect(() => {
    if (pending || executing.current || recovery) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const settings = JSON.parse(settingsKey) as { selectedIds: string[]; selected: string; pageCount: AlbumPageCount; periodFrom: string; periodTo: string };
    const currentSettings = intent ?? { id: crypto.randomUUID(), petId, petIds: settings.selectedIds, period: settings.selected, pageCount: settings.pageCount, periodFrom: settings.periodFrom, periodTo: settings.periodTo, requestedAt: new Date().toISOString(), phase: "preparing" as const };
    async function check() {
      try {
        const result = await boundedAlbumRecovery(
          async () => {
            const checked = await checkReadiness(intentFormData(currentSettings));
            if (checked.state === "unavailable") throw new Error("temporarily_unavailable");
            return checked;
          },
          (attempt) =>
            new Promise((resolve) => {
              timer = setTimeout(resolve, attempt * 2000);
            }),
        );
        if (disposed) return;
        setReadiness(result);
        if (!intent && !manualPageSelection.current && !initialRecommendationApplied.current && result.recommendedPageCount) {
          initialRecommendationApplied.current = true;
          setPageCount((current) => initialAlbumPageCount(current, result.recommendedPageCount, manualPageSelection.current));
        }
        if (intent) {
          if (!validAlbumIntent(intent, petId, ownedPetKey.split(","))) {
            setRecovery("準備の有効期限が過ぎました。作成条件を確認して続けられます。");
            return;
          }
          const next = albumLayoutReservePending(intent, result) ? "wait" : nextAlbumIntentStep(intent, result, executing.current);
          if (next === "generate") {
            polls.current = 0;
            return;
          }
          if (next === "recover") {
            setRecovery(null);
            return;
          }
          if (++polls.current >= ALBUM_PREPARE_MAX_POLLS) {
            setRecovery("準備に時間がかかっています。写真は保存されています。ここで準備を続けるか、条件を変更できます。");
            return;
          }
          timer = setTimeout(check, 5000);
        }
      } catch {
        if (disposed) return;
        setRecovery("写真の確認を完了できませんでした。もう一度確認できます。");
      }
    }
    timer = setTimeout(() => {
      setReadiness(null);
      void check();
    }, 300);
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [settingsKey, intent, refreshKey, pending, recovery, petId, ownedPetKey]);

  function requestCreation(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (executing.current || pending || intent) return;
    setRecovery(null);
    const current: AlbumIntent = { id: crypto.randomUUID(), petId, petIds: selectedIds, period: selected, pageCount, periodFrom, periodTo, requestedAt: new Date().toISOString(), phase: "preparing" };
    polls.current = 0;
    generationRetries.current = 0;
    saveIntent(current);
  }

  function rememberForPhotoAdd() {
    if (intent) {
      saveIntent({ ...intent, phase: "preparing" });
      return;
    }
    saveIntent({ id: crypto.randomUUID(), petId, petIds: selectedIds, period: selected, pageCount, periodFrom, periodTo, requestedAt: new Date().toISOString(), phase: "preparing" });
  }

  function selectSmallerPages(pages: 24 | 48 | 72) {
    setRecovery(null);
    if (intent) saveIntent({ ...intent, pageCount: pages, phase: "preparing" });
    else cancelIntent();
    setPageCount(pages);
  }

  const shortage = readiness?.state === "shortage";
  // Task093 no longer refreshes the entire RSC tree after each background item.
  // Refresh this count only; the active intent already has its own bounded poll.
  useEffect(() => {
    if (intent || pending || recovery) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onAnalysis = () => {
      clearTimeout(timer);
      timer = setTimeout(() => setRefreshKey((current) => current + 1), 1200);
    };
    window.addEventListener("uchinoco:analysis-updated", onAnalysis);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("uchinoco:analysis-updated", onAnalysis);
    };
  }, [intent, pending, recovery]);

  const locked = Boolean(intent);
  const blocked = !readiness || shortage || readiness.state === "action_required";
  const activeRecovery = recovery ?? (state.status === "action_required" || state.status === "failed" ? (state.error ?? "作成条件を確認できます。") : null);

  const reservePending = albumLayoutReservePending(intent, readiness);
  const showGenerating = (pending && state.status !== "action_required") || (state.status === "complete" && Boolean(state.previewHref)) || (!activeRecovery && !state.error && state.status !== "action_required" && state.status !== "failed" && (intent?.phase === "generating" || (intent && readiness?.state === "ready" && !reservePending)));

  if (showGenerating) {
    return (
      <div role="status" aria-live="polite">
        <AlbumGeneratingScreen petName={selectedPetLabel} photoCount={readiness?.total ?? selectedPhotoCount} backHref={backHref} activeStep={generatingStep} />
      </div>
    );
  }

  return (
    <main className="ai-gen-page ai-gen-page--form" data-album-preparing={Boolean(intent?.phase === "preparing" && !recovery)}>
      <header className="ai-gen-header">
        <Link href={backHref} className="ai-gen-header-side ai-gen-back ds-focus" aria-label="戻る">
          <ChevronLeft size={22} strokeWidth={1.8} aria-hidden="true" />
        </Link>
        <h1 className="ai-gen-header-title">AIアルバムを作る</h1>
        <Link href={backHref} onClick={cancelIntent} className="ai-gen-header-side ai-gen-cancel ds-focus">
          キャンセル
        </Link>
      </header>

      <form onSubmit={requestCreation} className="ai-gen-form">
        <h2 className="ai-gen-form-title">AIが{selectedPetLabel}のアルバムをまとめます</h2>
        {selectedPhotoCount > 0 ? <p className="ai-gen-form-desc">{selectedPeriodLabel}の思い出から、写真選びとページ構成をAIに任せて一冊にまとめます。</p> : <p className="ai-gen-form-desc">写真を追加するか、対象を変更するとアルバムを作れます。</p>}

        <fieldset disabled={locked} className="ai-gen-options min-w-0" aria-label="アルバムの作成条件">
          <input type="hidden" name="petSelection" value={petSelection} />
          <fieldset className="ai-gen-period">
            <legend>アルバムに含めるペット</legend>
            <div className="ai-gen-period-grid">
              {petOptions.length > 1 ? (
                <label className={`ai-gen-period-option ds-focus${petSelection === "all" ? " is-selected" : ""}`}>
                  <input
                    type="checkbox"
                    checked={petSelection === "all"}
                    onChange={(event) => {
                      setPetSelection(event.target.checked ? "all" : "selected");
                      setPetIds(event.target.checked ? petOptions.map((pet) => pet.id) : []);
                    }}
                  />
                  すべて
                </label>
              ) : null}
              {petOptions.map((pet) => (
                <label key={pet.id} className={`ai-gen-period-option ds-focus${petIds.includes(pet.id) ? " is-selected" : ""}`}>
                  <input
                    type="checkbox"
                    name="petIds"
                    value={pet.id}
                    checked={petIds.includes(pet.id)}
                    onChange={(event) => {
                      setPetSelection("selected");
                      setPetIds((ids) => (event.target.checked ? [...ids, pet.id] : ids.filter((id) => id !== pet.id)));
                    }}
                  />
                  {pet.name}
                </label>
              ))}
            </div>
          </fieldset>

          <fieldset className="ai-gen-period">
            <legend>対象期間</legend>
            <div className="ai-gen-period-grid">
              {PERIOD_OPTIONS.map((opt) => (
                <label key={opt.value} className={`ai-gen-period-option ds-focus${selected === opt.value ? " is-selected" : ""}`}>
                  <input type="radio" name="period" value={opt.value} checked={selected === opt.value} onChange={() => setSelected(opt.value)} className="sr-only" />
                  {opt.label}
                </label>
              ))}
            </div>
          </fieldset>
          {selected === "custom" ? (
            <div className="grid grid-cols-2 gap-3">
              <label className="min-w-0">
                開始日
                <input type="date" name="periodFrom" required className="app-input w-full" value={periodFrom} onChange={(event) => setPeriodFrom(event.target.value)} />
              </label>
              <label className="min-w-0">
                終了日
                <input type="date" name="periodTo" required className="app-input w-full" value={periodTo} onChange={(event) => setPeriodTo(event.target.value)} />
              </label>
            </div>
          ) : null}
          <fieldset className="ai-gen-period">
            <legend>本文のページ数（表紙・裏表紙は別）</legend>
            <div className="ai-gen-capacity-grid" role="radiogroup" aria-label="アルバムのページ数と作成可否">
              {ALBUM_PAGE_COUNTS.map((count) => {
                const capacity = readiness?.capacities.find((item) => item.pageCount === count);
                const available = capacity?.available ?? false;
                const description = ALBUM_CAPACITIES[count].description;
                const availability = available ? "今の写真で作れます" : capacity ? (readiness && readiness.total >= capacity.requiredEligible && readiness.pending > 0 ? `解析準備中（あと${capacity.shortage}枚必要）` : `あと${capacity.shortage}枚の利用可能な写真が必要`) : "写真を確認しています";
                return (
                  <label key={count} className={`ai-gen-capacity-card${pageCount === count ? " is-selected" : ""}${available ? "" : " is-unavailable"}`}>
                    <input
                      type="radio"
                      name="pageCount"
                      value={count}
                      checked={pageCount === count}
                      disabled={locked}
                      aria-label={`${count}ページ、${description}${capacity?.recommended ? "、おすすめ" : ""}、${availability}`}
                      onChange={() => {
                        manualPageSelection.current = true;
                        initialRecommendationApplied.current = true;
                        setPageCount(count);
                        setReadiness(null);
                      }}
                    />
                    <span className="ai-gen-capacity-title">{count}ページ</span>
                    {capacity?.recommended ? <span className="ai-gen-capacity-badge">おすすめ</span> : null}
                    <span className="ai-gen-capacity-description">{description}</span>
                    <span className="ai-gen-capacity-status">{availability}</span>
                  </label>
                );
              })}
            </div>
            {readiness ? (
              <p className="app-help" aria-live="polite">
                対象期間の写真：{readiness.total}枚 ／ アルバムに使える写真：{readiness.eligibleReady}枚
                {readiness.pending > 0 ? ` ／ 解析準備中：${readiness.pending}枚` : ""}
              </p>
            ) : null}
            <p className="app-help">似た写真や画質の低い写真は自動で整理されます。</p>
          </fieldset>
        </fieldset>

        {activeRecovery ? (
          <RecoveryState
            title={state.recoveryReason === "layout" ? "別の写真でアルバムを完成できます" : "ここから続けられます"}
            description={activeRecovery}
            primaryAction={
              state.recoveryReason === "layout"
                ? { label: "別の写真を見直す", href: `/pets/${petId}`, onClick: cancelIntent }
                : state.recoveryHref
                  ? { label: "ログインして続ける", href: state.recoveryHref }
                  : state.status === "failed" || state.status === "action_required"
                    ? { label: "作成条件を変更", onClick: cancelIntent }
                    : {
                        label: "もう一度確認する",
                        onClick: () => {
                          polls.current = 0;
                          generationRetries.current = 0;
                          setRecovery(null);
                          setRefreshKey((value) => value + 1);
                        },
                      }
            }
            secondaryAction={state.recoveryReason === "layout" ? { label: "写真を追加", href: `/pets/${petId}/photos/new?returnTo=${encodeURIComponent(`/pets/${petId}/album/new`)}`, onClick: rememberForPhotoAdd } : { label: "アルバム一覧へ戻る", href: backHref }}
            tertiaryAction={state.recoveryReason === "layout" ? { label: "作成条件を変更", onClick: cancelIntent } : undefined}
          />
        ) : shortage && readiness ? (
          <RecoveryState
            title="写真を追加すると作成できます"
            description={`${pageCount}ページのアルバムには、あと${readiness.missingPhotos}枚の写真が必要です。`}
            primaryAction={{ label: "写真を追加", href: `/pets/${petId}/photos/new?returnTo=${encodeURIComponent(`/pets/${petId}/album/new`)}`, onClick: rememberForPhotoAdd }}
            secondaryAction={readiness.suggestedPages ? { label: `${readiness.suggestedPages}ページに変更`, onClick: () => selectSmallerPages(readiness.suggestedPages!) } : { label: "対象期間を変更", onClick: cancelIntent }}
          />
        ) : readiness?.state === "action_required" ? (
          <RecoveryState
            title="作成条件を確認できます"
            description="ペット・対象期間を選び直すか、別の写真を追加できます。"
            primaryAction={readiness.action === "login" ? { label: "ログインして続ける", href: `/login?next=${encodeURIComponent(`/pets/${petId}/album/new`)}` } : { label: "条件を変更", onClick: cancelIntent }}
            secondaryAction={{ label: "アルバム一覧へ戻る", href: backHref }}
          />
        ) : readiness && (readiness.state === "preparing" || reservePending) ? (
          <RecoveryState
            title={intent ? "アルバムを準備しています" : "写真を確認しています"}
            description={reservePending ? "より安全な写真配置のため、追加の写真を確認しています。準備ができたら自動で作成します。" : intent ? "写真を確認して、ベストショットを選ぶ準備をしています。準備ができたら、そのままアルバムを作ります。" : "準備を始めると、写真を確認してそのままアルバムを作ります。"}
            progress={{ ready: readiness.ready, total: readiness.total }}
            secondaryAction={intent ? { label: "作成を中止して条件を変更", onClick: cancelIntent } : undefined}
          />
        ) : !readiness ? (
          <p role="status" aria-live="polite" className="text-sm text-muted">
            写真を確認しています…
          </p>
        ) : null}

        {!intent && !activeRecovery ? (
          <button type="submit" disabled={blocked} className="app-button-primary min-h-11">
            {readiness?.state === "preparing" ? "準備してアルバムを作る" : "アルバムを作る"}
          </button>
        ) : null}

        <p className="app-help text-center">完成したら、まずアルバムをプレビュー。写真やレイアウトは必要なときだけ編集できます。</p>
      </form>
    </main>
  );
}
