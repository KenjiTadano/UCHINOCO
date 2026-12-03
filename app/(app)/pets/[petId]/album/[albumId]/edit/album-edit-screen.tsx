"use client";

import Link from "next/link";
import {
  ArrowRight,
  BookOpen,
  ChevronLeft,
  Image as ImageIcon,
  Plus,
  Type,
} from "lucide-react";
import type { PersistedDraftView, PersistedSpreadView } from "@/lib/album-persistence/view";
import type { CoverEditorModel } from "@/lib/album-persistence/cover";
import { DraftSpreadThumbnail } from "../../_components/draft-spread-thumbnail";
import { AlbumCoverBook } from "../../_components/album-cover-book";


export type AlbumEditPageEntry =
  | {
      kind: "cover";
      id: string;
      label: string;
    }
  | {
      kind: "spread";
      id: string;
      label: string;
      spread: PersistedSpreadView;
    };

export type AlbumEditScreenProps = {
  petName: string;
  coverSrc: string | null;
  dateLabel: string;
  titlePrefix: string;
  titleMain: string;
  pageCount: number;
  pages: AlbumEditPageEntry[];
  draft: PersistedDraftView | null;
  cover?: CoverEditorModel | null;
  loadError?: string | null;
  selectedPageId?: string;
  backHref: string;
  previewHref: string;
  coverChangeHref: string;
  addPhotosHref: string;
  titleEditHref: string;
  doneHref: string;
  pageEditHref: string;
};

const TOOLS = [
  { key: "pages", label: "ページ編集", icon: BookOpen },
  { key: "add", label: "写真を追加", icon: Plus },
  { key: "title", label: "タイトル変更", icon: Type },
] as const;

export function AlbumEditScreen({
  petName,
  coverSrc,
  dateLabel,
  titlePrefix,
  titleMain,
  pageCount,
  pages,
  draft,
  cover,
  loadError,
  selectedPageId = "cover",
  backHref,
  previewHref,
  coverChangeHref,
  addPhotosHref,
  titleEditHref,
  doneHref,
  pageEditHref,
}: AlbumEditScreenProps) {
  const toolHref = (key: typeof TOOLS[number]["key"]) => {
    if (key === "add") return addPhotosHref;
    if (key === "title") return titleEditHref;
    return pageEditHref;
  };

  return (
    <main className="album-edit-page">
      <header className="album-edit-header">
        <Link
          href={backHref}
          className="album-edit-header-side album-edit-back ds-focus"
          aria-label="アルバムの確認へ戻る"
        >
          <ChevronLeft size={18} strokeWidth={1.8} aria-hidden="true" />
          アルバムの確認へ
        </Link>
        <h1 className="album-edit-header-title">アルバムを編集</h1>
        <Link href={previewHref} className="album-edit-header-side album-edit-preview ds-focus">
          仕上がりを確認
        </Link>
      </header>

      <div className="album-edit-body">
        <div className="album-edit-cover-wrap">
          <AlbumCoverBook
            shell="monthly"
            size="full"
            templateId={cover?.templateId}
            colorId={cover?.colorId}
            coverSrc={coverSrc}
            dateLabel={dateLabel}
            titlePrefix={titlePrefix}
            titleMain={titleMain}
            label={`${petName}のアルバム表紙`}
            showBrand
            priority
            className="album-edit-cover-book"
          >
            <Link
              href={coverChangeHref}
              className="album-edit-cover-change ds-focus"
              data-testid="album-edit-cover-change"
            >
              <ImageIcon size={15} strokeWidth={1.9} aria-hidden="true" />
              表紙を編集
            </Link>
          </AlbumCoverBook>
        </div>

        <nav className="album-edit-toolbar" aria-label="編集のショートカット">
          {TOOLS.map((tool) => {
            const Icon = tool.icon;
            return (
              <Link
                key={tool.key}
                href={toolHref(tool.key)}
                className="album-edit-tool ds-focus"
                aria-label={tool.key === "title" ? "アルバム情報でタイトルを変更" : tool.label}
                data-testid={tool.key === "pages" ? "album-edit-tool-pages" : undefined}
              >
                <span className="album-edit-tool-icon" aria-hidden="true">
                  <Icon size={18} strokeWidth={1.8} />
                </span>
                <span className="album-edit-tool-label">{tool.label}</span>
              </Link>
            );
          })}
        </nav>

        <section className="album-edit-pages" aria-labelledby="album-edit-pages-heading">
          <div className="album-edit-pages-head">
            <h2 id="album-edit-pages-heading" className="album-edit-pages-title">
              ページ一覧（全{pageCount}ページ）
            </h2>
            <p className="album-edit-pages-hint">編集するページを選んでください</p>
          </div>
          {loadError ? <p role="alert">{loadError}</p> : null}
          <div className="album-edit-pages-scroll">
            <ul className="album-edit-page-grid">
              {pages.map((page) => {
                const selected = page.id === selectedPageId;
                return (
                  <li key={page.id} className="album-edit-page-item">
                    <Link
                      href={page.kind === "cover" ? coverChangeHref : `${pageEditHref}?spread=${draft?.spreads.findIndex((spread) => spread.id === page.id) ?? 0}`}
                      className="album-edit-page-card ds-focus"
                      prefetch={page.kind === "cover" ? false : undefined}
                      aria-label={page.kind === "cover" ? "表紙を編集" : `${page.label}を編集`}
                    >
                      <div
                        className={`album-edit-page-thumb${selected ? " is-selected" : ""}${
                          page.kind === "cover" ? " is-cover" : " is-spread"
                        }`}
                      >
                        {page.kind === "cover" ? (
                          <AlbumCoverBook
                            shell="monthly"
                            size="thumbnail"
                            templateId={cover?.templateId}
                            colorId={cover?.colorId}
                            coverSrc={coverSrc}
                            dateLabel={dateLabel}
                            titlePrefix={titlePrefix}
                            titleMain={titleMain}
                            label={`${petName}の表紙`}
                            showBrand
                            className="album-edit-page-cover"
                          />
                        ) : (
                          <div className="album-edit-page-spread-link">
                            <DraftSpreadThumbnail spread={page.spread} previewUrls={draft?.previewUrls ?? {}} />
                          </div>
                        )}
                      </div>
                      <p className="album-edit-page-label">{page.label}</p>
                      <span className="album-edit-page-edit-label" aria-hidden="true">編集する</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        </section>

        <div className="album-edit-actions">
          <Link href={doneHref} className="album-edit-primary ds-focus">
            編集を終えてアルバムの確認へ
            <ArrowRight size={18} strokeWidth={2} aria-hidden="true" />
          </Link>
        </div>
      </div>
    </main>
  );
}
