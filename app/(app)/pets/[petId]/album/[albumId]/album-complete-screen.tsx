import { isPrintAvailable } from "@/lib/release-scope";
import Image from "next/image";
import Link from "next/link";
import {
  ArrowRight,
  Calendar,
  ChevronLeft,
  ImageIcon,
  Printer,
  SquarePen,
} from "lucide-react";
import { AlbumCoverBook } from "../_components/album-cover-book";
import { buildCoverTitleLines } from "@/lib/album-cover-title";
import { NewPhotoSuggestionNotice } from "./new-photo-suggestion";

export type AlbumCompleteScreenProps = {
  petId: string;
  albumId: string;
  petName: string;
  albumTitle: string;
  coverSrc: string | null;
  photoCount: number;
  memoryCount: number;
  periodMonthLabel: string;
  coverDateLabel: string;
  backHref: string;
  editHref: string;
  printHref: string | null;
  acceptAction: () => Promise<void>;
  regenerateAction: () => Promise<void>;
  canRegenerate: boolean;
  showRegenerateUpsell: boolean;
  newPhotoSuggestion?: { href: string; count: number } | null;
};

export { buildCoverTitleLines };

export function AlbumCompleteScreen({
  petId,
  albumId,
  petName,
  albumTitle,
  coverSrc,
  photoCount,
  memoryCount,
  periodMonthLabel,
  coverDateLabel,
  backHref,
  editHref,
  printHref,
  acceptAction,
  regenerateAction,
  canRegenerate,
  showRegenerateUpsell,
  newPhotoSuggestion,
}: AlbumCompleteScreenProps) {
  const coverLines = buildCoverTitleLines(petName, albumTitle, periodMonthLabel);

  return (
    <main className="ai-complete-page">
      <header className="ai-complete-header">
        <Link
          href={backHref}
          className="ai-complete-header-side ai-complete-back ds-focus"
          aria-label="アルバム一覧へ戻る"
        >
          <ChevronLeft size={16} strokeWidth={1.8} aria-hidden="true" />
          アルバム一覧へ
        </Link>
        <h1 className="ai-complete-header-title">アルバムの確認</h1>
      </header>

      <div className="ai-complete-body">
        {newPhotoSuggestion ? <NewPhotoSuggestionNotice {...newPhotoSuggestion} /> : null}
        <div className="ai-complete-hero">
          <div className="ai-complete-title-row">
            <Image
              src="/album/heading_lines_left.png"
              alt=""
              width={43}
              height={99}
              className="ai-complete-title-deco"
              unoptimized
            />
            <h2 className="ai-complete-title">
              仕上がりを
              <br />
              確認しましょう
            </h2>
            <Image
              src="/album/heading_lines_right.png"
              alt=""
              width={43}
              height={99}
              className="ai-complete-title-deco"
              unoptimized
            />
          </div>
          <p className="ai-complete-desc">
            写真やページの並びを確認して、
            <br />
            必要なら編集できます。
          </p>
        </div>

        <div className="ai-complete-book-wrap">
          <AlbumCoverBook
            shell="complete"
            coverSrc={coverSrc}
            dateLabel={coverDateLabel}
            titlePrefix={coverLines.prefix}
            titleMain={coverLines.main}
            label={`${petName}のアルバム表紙`}
            showBrand={false}
            priority
            className="ai-complete-cover-book"
          />
        </div>

        <ul className="ai-complete-stats" aria-label="アルバムの概要">
          <li>
            <ImageIcon size={18} strokeWidth={1.8} aria-hidden="true" />
            <span className="ai-complete-stat-value">{photoCount}枚</span>
            <span className="ai-complete-stat-label">の写真</span>
          </li>
          <li>
            <Calendar size={18} strokeWidth={1.8} aria-hidden="true" />
            <span className="ai-complete-stat-value">{memoryCount}つ</span>
            <span className="ai-complete-stat-label">の思い出</span>
          </li>
        </ul>

        <div className="ai-complete-actions">
          <Link href={`/pets/${petId}/album/${albumId}?view=preview`} className="ai-complete-primary ds-focus">仕上がりを確認<ArrowRight size={18} aria-hidden="true" /></Link>
          <Link href={editHref} className="ai-complete-secondary ds-focus">
            <SquarePen size={16} strokeWidth={1.9} aria-hidden="true" />
            編集一覧へ
          </Link>
          {isPrintAvailable() && printHref ? (
            <div className="ai-complete-print-note">
              <p>印刷品質は別の画面で確認します。</p>
              <Link href={printHref} className="ai-complete-print-link ds-focus">
                <Printer size={16} strokeWidth={1.9} aria-hidden="true" />
                印刷品質を確認
              </Link>
            </div>
          ) : null}
          <details className="ai-complete-other-actions">
            <summary className="ds-focus">そのほかの操作</summary>
            <form action={acceptAction}>
              <button type="submit" className="ai-complete-recreate ds-focus w-full">
                この内容で仕上がりを確認
                <ArrowRight size={18} strokeWidth={2} aria-hidden="true" />
              </button>
            </form>
            {canRegenerate ? (
              <form action={regenerateAction}>
                <button type="submit" className="ai-complete-recreate ds-focus w-full">
                  ペットや期間を変えて作る
                </button>
              </form>
            ) : showRegenerateUpsell ? (
              <div className="grid gap-2 border-t pt-4">
                <p className="ai-complete-plan-note">このアルバムの作り直しは、現在のプランでは利用できません。</p>
                <Link className="ds-focus min-h-11 px-3 py-2 text-center text-sm text-muted underline underline-offset-4" href={backHref}>
                  アルバム一覧へ戻る
                </Link>
              </div>
            ) : null}
          </details>
        </div>
      </div>
    </main>
  );
}
