"use client";

import { isPrintAvailable } from "@/lib/release-scope";
import Link from "next/link";
import { useState } from "react";
import { ArrowRight, BookOpen, ChevronLeft, ChevronRight, SquarePen } from "lucide-react";
import type { PreviewPhoto, PreviewSpread } from "@/lib/album-preview-spreads";
import { draftSpreadRenderProps, toAlbumEditorSpread } from "@/lib/album-persistence/editor";
import type { PersistedDraftView, PersistedSpreadView } from "@/lib/album-persistence/view";
import type { AlbumCompositionItem } from "@/lib/album-draft/composition";
import { BookSpread } from "../_components/book-spread";
import { DraftSpreadThumbnail } from "../_components/draft-spread-thumbnail";
import { DraftSpreadView } from "../_components/draft-spread-view";
import { AlbumCoverBook } from "../_components/album-cover-book";
import type { CoverEditorModel } from "@/lib/album-persistence/cover";
import { AlbumCompositionPage } from "../_components/album-composition-page";

type PreviewSequenceItem = {kind:"front-cover" | "back-cover"} | { kind: "title"; item: Extract<AlbumCompositionItem, { kind: "title" }> } | { kind: "event"; item: Extract<AlbumCompositionItem, { kind: "event" }> } | { kind: "draft-spread"; item: PersistedSpreadView; role: string; density: string } | { kind: "legacy-spread"; item: PreviewSpread };

function previewSequence(draft: PersistedDraftView | null, spreads: PreviewSpread[]): PreviewSequenceItem[] {
  if (!draft) return spreads.map((item) => ({ kind: "legacy-spread", item }));
  if (!draft.compositionPlan) return draft.spreads.map((item) => ({ kind: "draft-spread", item, role: "STORY", density: "MEDIUM" }));
  const byStoryId = new Map(draft.spreads.map((spread) => [spread.storySpreadId, spread]));
  const seen = new Set<string>();
  const items = draft.compositionPlan.items.flatMap((item): PreviewSequenceItem[] => {
    if (item.kind === "title") return [{ kind: "title", item }];
    if (item.kind === "event") return [{ kind: "event", item }];
    const spread = byStoryId.get(item.storySpreadId);
    if (!spread) return [];
    seen.add(item.storySpreadId);
    return [{ kind: "draft-spread", item: spread, role: item.role, density: item.density }];
  });
  return [...items, ...draft.spreads.filter((spread) => !seen.has(spread.storySpreadId)).map((item) => ({ kind: "draft-spread" as const, item, role: "STORY", density: "MEDIUM" }))];
}

/** Resolve the Page Editor's array index by saved spread identity, never Preview position. */
export function previewSpreadEditHref(draft: PersistedDraftView, spread: PersistedSpreadView, editHref: string): string | null {
  if (!draft.versionId || !Array.isArray(draft.spreads) || !spread.id || !spread.storySpreadId || spread.source?.draftVersionId !== draft.versionId) return null;
  const matches = draft.spreads.map((candidate, index) => ({ candidate, index })).filter(({ candidate }) => candidate?.id === spread.id);
  if (matches.length !== 1 || matches[0].candidate.storySpreadId !== spread.storySpreadId || matches[0].candidate.source?.draftVersionId !== draft.versionId) return null;

  const hashAt = editHref.indexOf("#");
  const fragment = hashAt >= 0 ? editHref.slice(hashAt) : "";
  const route = hashAt >= 0 ? editHref.slice(0, hashAt) : editHref;
  const queryAt = route.indexOf("?");
  const pathname = queryAt >= 0 ? route.slice(0, queryAt) : route;
  if (!pathname.startsWith("/") || pathname.startsWith("//") || !/\/pages\/edit\/?$/.test(pathname)) return null;
  const query = new URLSearchParams(queryAt >= 0 ? route.slice(queryAt + 1) : "");
  query.set("spread", String(matches[0].index));
  return `${pathname}?${query.toString()}${fragment}`;
}

export type AlbumPreviewScreenProps = {
  spreads: PreviewSpread[];
  draft?: PersistedDraftView | null;
  cover?: CoverEditorModel | null;
  backHref: string;
  editHref: string;
  orderHref: string;
  printHref: string;
};

function thumbPhotos(spread: PreviewSpread): PreviewPhoto[] {
  switch (spread.layout) {
    case "B":
      return [spread.leftTop, spread.rightTop];
    case "D":
      return spread.leftPhoto ? [spread.rightPhoto, spread.leftPhoto] : [spread.rightPhoto];
    case "E":
      return spread.rightSmall ? [spread.leftPhoto, spread.rightLarge] : [spread.leftPhoto, spread.rightLarge];
    case "F":
      return [spread.rightTop, spread.rightBottom[0]];
    case "G":
      return [spread.leftPhoto, spread.rightTop];
    default:
      return [spread.rightPhoto];
  }
}

/** Compact strip thumbs under the main stage (06.3). */
function ThumbPreview({ spread }: { spread: PreviewSpread }) {
  const photos = thumbPhotos(spread);
  return (
    <span className="album-preview-thumb-inner">
      {photos.slice(0, 2).map((photo, i) => (
        // eslint-disable-next-line @next/next/no-img-element
        <img key={`${photo.src}-${i}`} src={photo.src} alt="" />
      ))}
    </span>
  );
}

export function AlbumPreviewScreen({ spreads, draft = null, cover = null, backHref, editHref, orderHref, printHref }: AlbumPreviewScreenProps) {
  const [index, setIndex] = useState(0);
  const savedDraft = draft;
  const body = previewSequence(savedDraft, spreads);
  const hasBackCover = Boolean(cover && savedDraft?.spreads.some(spread => spread.effectiveLayoutId.startsWith("E_")));
  const sequence: PreviewSequenceItem[] = cover ? [{kind:"front-cover"},...body,...(hasBackCover ? [{kind:"back-cover" as const}] : [])] : body;
  const currentItem = sequence[index] ?? null;
  const totalPages = body.reduce((sum, item) => sum + (item.kind === "draft-spread" || item.kind === "legacy-spread" ? 2 : 1), 0);
  const itemLabel = (itemIndex: number) => {
    const item = sequence[itemIndex];
    if (!item) return "表示できるページがありません";
    if (item.kind === "front-cover") return "表紙";
    if (item.kind === "back-cover") return "裏表紙";
    const start = sequence.slice(0, itemIndex).reduce((sum, previous) => sum + (previous.kind === "front-cover" || previous.kind === "back-cover" ? 0 : previous.kind === "draft-spread" || previous.kind === "legacy-spread" ? 2 : 1), 0) + 1;
    const end = start + (item.kind === "draft-spread" || item.kind === "legacy-spread" ? 1 : 0);
    return `本文 ${start === end ? start : `${start}–${end}`}ページ / 全${totalPages}ページ`;
  };
  const pageLabel = itemLabel(index);
  // Keep new spread-query targets out of speculative prefetch as the viewer selection changes.
  const bodyEditHref = currentItem?.kind === "draft-spread" && savedDraft ? previewSpreadEditHref(savedDraft, currentItem.item, editHref) : null;
  const currentEditHref = bodyEditHref ?? editHref;
  const editAccessibleName = bodyEditHref ? `編集に戻る（${pageLabel}）` : undefined;
  const thumbsCentered = sequence.length <= 3;
  const draftSpread = currentItem?.kind === "draft-spread" ? currentItem.item : null;
  const editorSpread = draftSpread && savedDraft ? toAlbumEditorSpread(draftSpread, savedDraft.previewUrls) : null;

  const go = (next: number) => {
    if (sequence.length === 0) return;
    setIndex(Math.max(0, Math.min(next, sequence.length - 1)));
  };

  return (
    <main className="album-preview-page-root">
      <header className="album-preview-header">
        <Link href={backHref} className="album-preview-header-side album-preview-back ds-focus" aria-label="アルバムの確認へ戻る">
          <ChevronLeft size={16} strokeWidth={1.8} aria-hidden="true" />
          <span>アルバムの<br />確認へ</span>
        </Link>
        <h1 className="album-preview-header-title">仕上がり確認</h1>
        <Link href={currentEditHref} prefetch={bodyEditHref ? false : undefined} aria-label={editAccessibleName} className="album-preview-header-side album-preview-edit ds-focus">
          編集に戻る
        </Link>
      </header>

      <p className="album-preview-intro">写真やページの並びを確認できます。</p>
      <div className="album-preview-body">
        {currentItem?.kind === "front-cover" || currentItem?.kind === "back-cover" ? (
          <>
            <p className="album-preview-page-num" aria-live="polite">{pageLabel}</p>
            <div className="album-preview-stage album-preview-stage--single" data-page-kind={currentItem.kind}>
              <button type="button" className="album-preview-arrow album-preview-arrow-left ds-focus" aria-label="前のページ" onClick={()=>go(index-1)} disabled={index === 0}><ChevronLeft size={20} aria-hidden="true" /></button>
              {currentItem.kind === "front-cover" && cover ? <AlbumCoverBook coverSrc={cover.previewUrl} dateLabel={cover.subtitle} titlePrefix="" titleMain={cover.title} label="表紙" templateId={cover.templateId} colorId={cover.colorId} /> : <div className="album-editorial-back-cover" aria-label="裏表紙"><p>UCHINOCO</p><p>うちの子との、大切な日々。</p></div>}
              <button type="button" className="album-preview-arrow album-preview-arrow-right ds-focus" aria-label="次のページ" onClick={()=>go(index+1)} disabled={index >= sequence.length - 1}><ChevronRight size={20} aria-hidden="true" /></button>
            </div>
          </>
        ) : currentItem?.kind === "title" || currentItem?.kind === "event" ? (
          <>
            <p className="album-preview-page-num" aria-live="polite">
              {pageLabel}
            </p>
            <div className="album-preview-stage album-preview-stage--single">
              <button type="button" className="album-preview-arrow album-preview-arrow-left ds-focus" aria-label="前のページ" onClick={() => go(index - 1)} disabled={index === 0}>
                <ChevronLeft size={20} strokeWidth={1.8} aria-hidden="true" />
              </button>
              <AlbumCompositionPage item={currentItem.item} />
              <button type="button" className="album-preview-arrow album-preview-arrow-right ds-focus" aria-label="次のページ" onClick={() => go(index + 1)} disabled={index >= sequence.length - 1}>
                <ChevronRight size={20} strokeWidth={1.8} aria-hidden="true" />
              </button>
            </div>
          </>
        ) : draftSpread && editorSpread && savedDraft ? (
          <>
            <p className="album-preview-page-num" aria-live="polite">
              {pageLabel}
            </p>

            <div className="album-preview-stage">
              <button type="button" className="album-preview-arrow album-preview-arrow-left ds-focus" aria-label="前の見開き" onClick={() => go(index - 1)} disabled={index === 0}>
                <ChevronLeft size={20} strokeWidth={1.8} aria-hidden="true" />
              </button>
              <div className="album-preview-main-canvas" data-page-role={currentItem?.kind === "draft-spread" ? currentItem.role : undefined} data-page-density={currentItem?.kind === "draft-spread" ? currentItem.density : undefined}>
                <DraftSpreadView {...draftSpreadRenderProps(draftSpread, savedDraft.previewUrls)} />
              </div>
              <button type="button" className="album-preview-arrow album-preview-arrow-right ds-focus" aria-label="次の見開き" onClick={() => go(index + 1)} disabled={index >= sequence.length - 1}>
                <ChevronRight size={20} strokeWidth={1.8} aria-hidden="true" />
              </button>
            </div>

            <div className={`album-preview-thumbs${thumbsCentered ? " is-centered" : ""}`} role="group" aria-label="表示するページを選ぶ">
              {sequence.map((item, itemIndex) => {
                if (item.kind === "front-cover" || item.kind === "back-cover") return <button key={item.kind} type="button" aria-label={itemLabel(itemIndex)} aria-pressed={itemIndex===index} className={`album-preview-thumb ds-focus album-preview-thumb--text${itemIndex===index?" is-selected":""}`} onClick={()=>setIndex(itemIndex)}>{item.kind==="front-cover"?"表紙":"裏表紙"}</button>;
                if (item.kind === "title" || item.kind === "event") {
                  return (
                    <button key={`${item.kind}-${itemIndex}`} type="button" aria-label={itemLabel(itemIndex)} aria-pressed={itemIndex === index} className={`album-preview-thumb ds-focus album-preview-thumb--text${itemIndex === index ? " is-selected" : ""}`} onClick={() => setIndex(itemIndex)}>
                      {item.kind === "title" ? item.item.title : item.item.title}
                    </button>
                  );
                }
                if (item.kind !== "draft-spread") return null;
                return (
                  <button key={item.item.id} type="button" aria-label={itemLabel(itemIndex)} aria-pressed={itemIndex === index} className={`album-preview-thumb ds-focus${itemIndex === index ? " is-selected" : ""}`} onClick={() => setIndex(itemIndex)}>
                    <DraftSpreadThumbnail spread={item.item} previewUrls={savedDraft.previewUrls} />
                  </button>
                );
              })}
            </div>
          </>
        ) : currentItem?.kind === "legacy-spread" ? (
          <>
            <p className="album-preview-page-num" aria-live="polite">
              {pageLabel}
            </p>

            <div className="album-preview-stage">
              <button type="button" className="album-preview-arrow album-preview-arrow-left ds-focus" aria-label="前の見開き" onClick={() => go(index - 1)} disabled={index === 0}>
                <ChevronLeft size={20} strokeWidth={1.8} aria-hidden="true" />
              </button>

              <BookSpread spread={currentItem.item} variant="full" priority />

              <button type="button" className="album-preview-arrow album-preview-arrow-right ds-focus" aria-label="次の見開き" onClick={() => go(index + 1)} disabled={index >= sequence.length - 1}>
                <ChevronRight size={20} strokeWidth={1.8} aria-hidden="true" />
              </button>
            </div>

            <div className={`album-preview-thumbs${thumbsCentered ? " is-centered" : ""}`} role="group" aria-label="表示するページを選ぶ">
              {sequence
                .filter((item) => item.kind === "legacy-spread")
                .slice(0, 6)
                .map((item, i) => (
                  <button key={i} type="button" aria-label={itemLabel(i)} aria-pressed={i === index} className={`album-preview-thumb ds-focus${i === index ? " is-selected" : ""}`} onClick={() => setIndex(i)}>
                    <ThumbPreview spread={item.item} />
                  </button>
                ))}
            </div>
          </>
        ) : (
          <p className="album-preview-empty">表示できるページがありません。編集画面で内容を確認してください。</p>
        )}

        {cover && currentItem?.kind === "front-cover" ? <Link href={editHref.replace(/\/pages\/edit$/, "/cover/edit")} className="album-preview-secondary ds-focus">表紙を編集</Link> : null}
        <div className="album-preview-section-nav" aria-label="アルバムの表示箇所">
          {cover ? <button type="button" className="app-button-secondary ds-focus" aria-pressed={currentItem?.kind === "front-cover"} onClick={()=>setIndex(0)}>表紙</button> : null}
          <button type="button" className="app-button-secondary ds-focus" disabled={body.length === 0} aria-pressed={Boolean(currentItem && currentItem.kind !== "front-cover" && currentItem.kind !== "back-cover")} onClick={()=>go(cover?1:0)}>本文</button>
          {hasBackCover ? <button type="button" className="app-button-secondary ds-focus" aria-pressed={currentItem?.kind === "back-cover"} onClick={()=>setIndex(sequence.length-1)}>裏表紙</button> : null}
        </div>

        <div className="album-preview-actions">
          <Link href={draft || !isPrintAvailable() ? backHref : orderHref} className="album-preview-primary ds-focus">
            <BookOpen size={18} strokeWidth={1.9} aria-hidden="true" />
            {draft || !isPrintAvailable() ? "確認を終えてアルバムの確認へ" : "商品を確認する"}
            <ArrowRight size={18} strokeWidth={2} aria-hidden="true" />
          </Link>
          <Link href={currentEditHref} prefetch={bodyEditHref ? false : undefined} aria-label={editAccessibleName} className="album-preview-secondary ds-focus">
            <SquarePen size={16} strokeWidth={1.9} aria-hidden="true" />
            編集に戻る
          </Link>
        </div>
        {draft && isPrintAvailable() ? <div className="album-preview-print-note"><p>印刷品質は別の画面で確認します。</p><Link href={printHref} className="ds-focus">印刷品質を確認</Link></div> : null}
      </div>
    </main>
  );
}
