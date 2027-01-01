import Image from "next/image";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import {
  ArrowRight,
  BookOpen,
  Heart,
  Image as ImageIcon,
  Images,
  Plus,
} from "lucide-react";
import { PetSwitcher } from "@/app/(app)/_components/pet-switcher";
import { loadOwnerPetsForSwitcher } from "@/lib/owner-pets";
import { createListImageUrls, listImagePath } from "@/lib/photo-list-images";
import type { SearchFacets } from "@/lib/search-state";
import { createClient } from "@/lib/supabase/server";
import { getVerifiedRequestUser } from "@/lib/request-auth";
import { traceAlbumLoad } from "@/lib/album-load-trace";
import { AlbumListFilters } from "./_components/album-list-filters";
import { AlbumCoverBook } from "./_components/album-cover-book";
import { mapDraftCoverRow, resolveEffectiveCover } from "@/lib/album-persistence/cover";
import { savedAlbumPresentation } from "@/lib/saved-album-presentation";
import { loadPassiveCandidateSummary } from "@/lib/passive-album-candidate-server";
import { currentTokyoMonth, deriveMonthlyAlbumLifecycle, monthlyStateLabel, previousTokyoMonth } from "@/lib/album-monthly-lifecycle";
import { ANNUAL_ALBUM_VERSION, annualCandidateYear } from "@/lib/annual-album";
import { preparePassiveAnnualCandidate } from "@/lib/passive-annual-candidate-server";

const ICON = { size: 16, strokeWidth: 1.7, "aria-hidden": true as const };

type Props = {
  params: Promise<{ petId: string }>;
};

type AlbumRow = {
  id: string;
  title: string;
  status: string;
  period_from: string | null;
  period_to: string | null;
  cover_photo_id: string | null;
  created_at: string;
};

type PhotoRow = {
  id: string;
  pet_id: string;
  storage_path: string;
  thumbnail_path: string | null;
  taken_at: string | null;
  created_at: string;
  timeline_at?: string;
};

const FILTERS = [
  "すべて",
  "お気に入り",
  "おでかけ",
  "日常",
  "成長記録",
  "家族",
  "季節",
] as const;

function tokyoParts(d = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(d);
  const get = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value ?? 0);
  return { year: get("year"), month: get("month"), day: get("day") };
}

function monthKeyFromIso(iso: string | null | undefined, fallback: string): string {
  const d = new Date(iso ?? fallback);
  return d.toLocaleDateString("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
  });
}

export default async function PetAlbumPage({ params }: Props) {
  const { petId } = await params;
  const supabase = await createClient();
  const user = await getVerifiedRequestUser(supabase);
  if (!user) redirect("/login");

  const { data: pet, error: petError } = await supabase
    .from("pets")
    .select("id, name, owner_user_id, avatar_url")
    .eq("id", petId)
    .maybeSingle();

  if (petError || !pet) notFound();
  const isOwner = pet.owner_user_id === user.id;

  const { year: nowY, month: nowM } = tokyoParts();
  const currentMonth = currentTokyoMonth();
  const previousMonth = previousTokyoMonth();
  const monthStart = `${nowY}-${String(nowM).padStart(2, "0")}-01T00:00:00+09:00`;
  const nextM = nowM === 12 ? 1 : nowM + 1;
  const nextY = nowM === 12 ? nowY + 1 : nowY;
  const monthEnd = `${nextY}-${String(nextM).padStart(2, "0")}-01T00:00:00+09:00`;
  const createHref = isOwner ? `/pets/${pet.id}/album/new` : `/pets/${pet.id}`;

  const [
    ownerPetsResult,
    photoCountResult,
    favoriteCountResult,
    monthCountResult,
    monthPhotosResult,
    albumsResult,
    recentPhotosResult,
    favoritePhotosResult,
    facetResult,
  ] = await traceAlbumLoad("list.initial-queries", () => Promise.all([
    loadOwnerPetsForSwitcher(supabase, user.id),
    supabase
      .from("photos")
      .select("id", { count: "exact", head: true })
      .eq("pet_id", pet.id),
    supabase
      .from("photos")
      .select("id", { count: "exact", head: true })
      .eq("pet_id", pet.id)
      .eq("favorite", true),
    supabase
      .from("photos")
      .select("id", { count: "exact", head: true })
      .eq("pet_id", pet.id)
      .gte("timeline_at", monthStart)
      .lt("timeline_at", monthEnd),
    supabase
      .from("photos")
      .select("id, pet_id, storage_path, thumbnail_path, taken_at, created_at")
      .eq("pet_id", pet.id)
      .gte("timeline_at", monthStart)
      .lt("timeline_at", monthEnd)
      .order("timeline_at", { ascending: false })
      .limit(3),
    supabase
      .from("albums")
      .select("id, title, status, period_from, period_to, cover_photo_id, created_at")
      .eq("pet_id", pet.id)
      .order("created_at", { ascending: false })
      .limit(40),
    supabase
      .from("photos")
      .select("id, pet_id, storage_path, thumbnail_path, taken_at, created_at")
      .eq("pet_id", pet.id)
      .order("timeline_at", { ascending: false })
      .limit(8),
    supabase
      .from("photos")
      .select("id, pet_id, storage_path, thumbnail_path, taken_at, created_at")
      .eq("pet_id", pet.id)
      .eq("favorite", true)
      .order("timeline_at", { ascending: false })
      .limit(1),
    supabase.rpc("get_search_facets", { p_pet_id: pet.id }),
  ]));

  const albumList = (albumsResult.data ?? []) as AlbumRow[];
  const albumIds = albumList.map((a) => a.id);
  const activeDraftResult = albumIds.length
    ? await supabase
        .from("album_draft_versions")
        .select("id, album_id, status, generation_metadata")
        .in("album_id", albumIds)
        .eq("is_active", true)
    : { data: [], error: null };
  const activeDrafts = activeDraftResult.data ?? [];
  const draftByAlbum = new Map(activeDrafts.map((draft) => [draft.album_id, draft]));
  const activeDraftAlbumIds = new Set(activeDrafts.filter((draft) => ["ready", "editing"].includes(draft.status)).map((draft) => draft.album_id));
  const coverResult = activeDrafts.length
    ? await supabase
        .from("album_draft_covers")
        .select("id,draft_version_id,ai_photo_id,user_photo_id,ai_title,user_title,ai_subtitle,user_subtitle,ai_template_id,user_template_id,ai_color_id,user_color_id,revision,client_seq")
        .in("draft_version_id", activeDrafts.map((draft) => draft.id))
        .eq("cover_type", "front")
    : { data: [], error: null };
  const coverByDraft = new Map((coverResult.data ?? []).map((row) => [
    row.draft_version_id,
    resolveEffectiveCover(mapDraftCoverRow(row as unknown as Record<string, unknown>)),
  ]));
  const annualAlbumIds = new Set(activeDrafts.filter((draft) => {
    const metadata = draft.generation_metadata as Record<string, unknown> | null;
    return activeDraftAlbumIds.has(draft.album_id) && metadata?.annual_candidate_version === ANNUAL_ALBUM_VERSION;
  }).map((draft) => draft.album_id));
  const candidateAlbum = albumList.find((album) => activeDraftAlbumIds.has(album.id) && monthKeyFromIso(album.period_from, album.created_at) === currentMonth.key);
  const previousMonthHasAlbum = albumList.some((album) => monthKeyFromIso(album.period_from, album.created_at) === previousMonth.key);
  const visibleAnnualYear = annualCandidateYear();
  const existingAnnualForVisibleYear = visibleAnnualYear
    ? albumList.some((album) => annualAlbumIds.has(album.id) && monthKeyFromIso(album.period_from, album.created_at).startsWith(String(visibleAnnualYear)))
    : false;
  const [passiveCandidate, previousPassiveCandidate, annualCandidate] = await Promise.all([
    isOwner && !candidateAlbum
      ? loadPassiveCandidateSummary({ supabase, userId: user.id, petId: pet.id, petName: pet.name, monthKey: currentMonth.key })
      : Promise.resolve(null),
    isOwner && !previousMonthHasAlbum
      ? loadPassiveCandidateSummary({ supabase, userId: user.id, petId: pet.id, petName: pet.name, monthKey: previousMonth.key })
      : Promise.resolve(null),
    isOwner && visibleAnnualYear && !existingAnnualForVisibleYear
      ? preparePassiveAnnualCandidate({ supabase, userId: user.id, petId: pet.id, petName: pet.name, year: visibleAnnualYear })
      : Promise.resolve(null),
  ]);
  const [acceptedResult, finalizedResult, orderResult] = albumIds.length
    ? await Promise.all([
        supabase.from("album_analytics_events").select("album_id").in("album_id", albumIds).eq("event_type", "album_accepted"),
        supabase.from("album_print_snapshots").select("album_id").in("album_id", albumIds).not("finalized_at", "is", null),
        supabase.from("orders").select("album_id, status").in("album_id", albumIds).in("status", ["pending", "paid"]),
      ])
    : [{ data: [] }, { data: [] }, { data: [] }];
  const acceptedAlbumIds = new Set((acceptedResult.data ?? []).map((row) => row.album_id));
  const finalizedAlbumIds = new Set((finalizedResult.data ?? []).map((row) => row.album_id));
  const orderedAlbumIds = new Set((orderResult.data ?? []).map((row) => row.album_id));
  const albumPhotoRows = albumIds.length
    ? (
        await supabase
          .from("album_photos")
          .select("album_id, photo_id, position")
          .in("album_id", albumIds)
          .order("position", { ascending: true })
      ).data ?? []
    : [];

  const photoCountByAlbum = new Map<string, number>();
  const firstPhotoByAlbum = new Map<string, string>();
  for (const row of albumPhotoRows) {
    photoCountByAlbum.set(
      row.album_id,
      (photoCountByAlbum.get(row.album_id) ?? 0) + 1,
    );
    if (!firstPhotoByAlbum.has(row.album_id)) {
      firstPhotoByAlbum.set(row.album_id, row.photo_id);
    }
  }

  const savedBooks = albumList.map((album) => {
    const draft = draftByAlbum.get(album.id);
    const cover = draft ? coverByDraft.get(draft.id) : undefined;
    return {
      album,
      cover,
      presentation: savedAlbumPresentation(album, cover, firstPhotoByAlbum.get(album.id), draft?.generation_metadata),
    };
  });

  const coverPhotoIds = Array.from(
    new Set(
      savedBooks
        .map((book) => book.presentation.photoId)
        .filter((id): id is string => Boolean(id)),
    ),
  );

  const coverPhotosResult = coverPhotoIds.length
    ? await supabase
        .from("photos")
        .select("id, pet_id, storage_path, thumbnail_path, taken_at, created_at")
        .in("id", coverPhotoIds)
    : { data: [] as PhotoRow[] };

  const monthPhotos = (monthPhotosResult.data ?? []) as PhotoRow[];
  const recentPhotos = (recentPhotosResult.data ?? []) as PhotoRow[];
  const favoritePhotos = (favoritePhotosResult.data ?? []) as PhotoRow[];
  const coverPhotos = (coverPhotosResult.data ?? []) as PhotoRow[];

  const images = await traceAlbumLoad("list.image-urls", () => createListImageUrls(supabase, [
    ...monthPhotos,
    ...recentPhotos,
    ...favoritePhotos,
    ...coverPhotos,
  ]));

  const urlOf = (photo: PhotoRow | null | undefined) =>
    photo ? images.signedUrlByPath.get(listImagePath(photo)) ?? null : null;

  const coverUrlByPhotoId = new Map<string, string>();
  for (const photo of coverPhotos) {
    const url = urlOf(photo);
    if (url) coverUrlByPhotoId.set(photo.id, url);
  }

  const candidateCoverId = candidateAlbum
    ? savedBooks.find((book) => book.album.id === candidateAlbum.id)?.presentation.photoId ?? null
    : null;
  const heroCoverUrl = (candidateCoverId ? coverUrlByPhotoId.get(candidateCoverId) : null) ?? urlOf(monthPhotos[0] ?? recentPhotos[0] ?? null);
  const photoCount = photoCountResult.count ?? 0;
  const favoriteCount = favoriteCountResult.count ?? 0;
  const monthCount = monthCountResult.count ?? 0;
  const candidatePhotoCount = candidateAlbum ? photoCountByAlbum.get(candidateAlbum.id) ?? 0 : 0;
  const heroPhotoCount = candidateAlbum ? candidatePhotoCount : monthCount;
  const ownerPets = ownerPetsResult.pets;

  const facets =
    facetResult.error || !facetResult.data
      ? null
      : (facetResult.data as unknown as SearchFacets);

  type ListCard = {
    key: string;
    label: string;
    count: number;
    href: string;
    src: string | null;
    statusLabel?: string;
    filterKeys: string[];
    monthKey?: string;
  };

  const listCards: ListCard[] = [];
  if (annualCandidate) {
    listCards.push({
      key: `annual:${annualCandidate.fingerprint}`,
      label: `${annualCandidate.year} · YEAR IN REVIEW`,
      count: annualCandidate.selectedPhotoIds.length,
      href: `/pets/${pet.id}/album/year/${annualCandidate.year}`,
      src: null,
      statusLabel: "AIがまとめました · 未確認",
      filterKeys: ["すべて"],
      monthKey: `${annualCandidate.year}-99`,
    });
  }
  if (passiveCandidate) {
    listCards.push({
      key: `passive:${passiveCandidate.fingerprint}`,
      label: passiveCandidate.title,
      count: passiveCandidate.photoCount,
      href: `/pets/${pet.id}/album/candidate?month=${currentMonth.key}`,
      src: urlOf(monthPhotos[0] ?? null),
      statusLabel: "AIがまとめました · 未確認",
      filterKeys: ["すべて"],
      monthKey: currentMonth.key,
    });
  }
  if (previousPassiveCandidate) {
    listCards.push({
      key: `passive:${previousPassiveCandidate.fingerprint}`,
      label: previousPassiveCandidate.title,
      count: previousPassiveCandidate.photoCount,
      href: `/pets/${pet.id}/album/candidate?month=${previousMonth.key}`,
      src: null,
      statusLabel: "AIがまとめました · 未確認",
      filterKeys: ["すべて"],
      monthKey: previousMonth.key,
    });
  }
  if (!candidateAlbum && !passiveCandidate && monthCount > 0) {
    const lifecycle = deriveMonthlyAlbumLifecycle({ photoCount: monthCount });
    listCards.push({
      key: `collecting:${currentMonth.key}`,
      label: `${nowY}年${nowM}月`,
      count: monthCount,
      href: `/pets/${pet.id}/photos/new`,
      src: urlOf(monthPhotos[0] ?? null),
      statusLabel:
        lifecycle.remaining > 0
          ? `あと${lifecycle.remaining}枚`
          : "写真を整理しています",
      filterKeys: ["すべて"],
      monthKey: currentMonth.key,
    });
  }
  if (favoriteCount > 0) {
    listCards.push({
      key: "favorites",
      label: "お気に入り",
      count: favoriteCount,
      href: `/pets/${pet.id}/favorites`,
      src: urlOf(favoritePhotos[0] ?? null),
      filterKeys: ["すべて", "お気に入り"],
    });
  }
  listCards.sort((left, right) => (right.monthKey ?? "0000-00").localeCompare(left.monthKey ?? "0000-00"));
  const facetCards = (facets?.words ?? [])
    .slice()
    .sort((a, b) => b.count - a.count)
    .filter((w) =>
      /おでかけ|日常|成長|家族|季節|散歩|寝る|遊ぶ/.test(w.value),
    )
    .slice(0, 4);
  for (const word of facetCards) {
    if (listCards.length >= 5) break;
    const label =
      /おでかけ|outing/.test(word.value)
        ? "おでかけ"
        : /成長/.test(word.value)
          ? "成長記録"
          : /季節|桜|春|夏|秋|冬/.test(word.value)
            ? "季節の思い出"
            : /家族/.test(word.value)
              ? "家族"
              : /日常|室内|寝る/.test(word.value)
                ? "日常"
                : word.value;
    if (listCards.some((c) => c.label === label)) continue;
    listCards.push({
      key: `facet:${word.kind}:${word.value}`,
      label,
      count: word.count,
      href: `/pets/${pet.id}/search?kind=${encodeURIComponent(word.kind)}&word=${encodeURIComponent(word.value)}`,
      src: urlOf(recentPhotos[listCards.length % Math.max(recentPhotos.length, 1)] ?? null),
      filterKeys: ["すべて", label.replace("の思い出", "")],
    });
  }
  while (listCards.length < 5 && recentPhotos[listCards.length]) {
    const photo = recentPhotos[listCards.length];
    listCards.push({
      key: `photo:${photo.id}`,
      label: "日常",
      count: 1,
      href: `/pets/${pet.id}/photos/${photo.id}`,
      src: urlOf(photo),
      filterKeys: ["すべて", "日常"],
    });
  }

  return (
    <main className="album-page">
      <header className="album-header">
        <div className="min-w-0">
          <h1 className="album-title">アルバム</h1>
          <p className="album-subtitle">大切な思い出を、ずっと一緒に。</p>
        </div>
        {ownerPetsResult.error ? (
          <p role="alert" className="app-error text-[10px]">
            ペット情報を取得できませんでした。
          </p>
        ) : ownerPets.length > 0 ? (
          <PetSwitcher
            layout="header"
            pets={ownerPets}
            activePetId={pet.id}
            hrefForPet={(id) => `/pets/${id}/album`}
          />
        ) : null}
      </header>

      <section aria-labelledby="album-shelf-heading" className="album-section">
        <div className="album-section-head">
          <h2 id="album-shelf-heading" className="album-section-title">
            <span className="album-section-icon"><BookOpen {...ICON} /></span>
            フォトブックコレクション
          </h2>
          {isOwner ? (
            <Link href={createHref} className="album-section-more ds-focus inline-flex items-center gap-1 min-h-11">
              <Plus {...ICON} /> 新規作成
            </Link>
          ) : null}
        </div>
        {albumsResult.error ? (
          <p role="alert" className="app-error">アルバム一覧を取得できませんでした。再読み込みしてください。</p>
        ) : savedBooks.length === 0 ? (
          <p className="album-list-empty">作成したフォトブックがここに並びます。</p>
        ) : (
          <>
            <p className="album-sort-hint">作成日が新しい順{savedBooks.length === 40 ? " · 最新40冊" : ""}</p>
            {coverResult.error || activeDraftResult.error ? <p role="alert" className="app-error text-xs">一部の表紙情報を取得できませんでした。</p> : null}
            <ul className="grid grid-cols-2 gap-3 list-none p-0 m-0">
              {savedBooks.map(({ album, cover, presentation }) => {
                const lifecycle = deriveMonthlyAlbumLifecycle({
                  photoCount: photoCountByAlbum.get(album.id) ?? 0,
                  hasDraft: activeDraftAlbumIds.has(album.id),
                  accepted: acceptedAlbumIds.has(album.id) || album.status === "ready",
                  ordered: orderedAlbumIds.has(album.id) || album.status === "ordered",
                  finalized: finalizedAlbumIds.has(album.id),
                });
                const href = `/pets/${pet.id}/album/${album.id}${activeDraftAlbumIds.has(album.id) ? "?view=preview" : ""}`;
                return (
                  <li key={album.id} className="min-w-0">
                    <Link href={href} prefetch={false} className="ds-focus flex flex-col h-full p-3 gap-2 rounded-xl bg-white text-inherit no-underline shadow-sm" aria-label={`${presentation.title}を開く`}>
                      <div className="flex justify-center items-center rounded-lg bg-[var(--surface-warm)] p-2">
                        <div className="w-full max-w-[132px]">
                          <AlbumCoverBook
                            coverSrc={presentation.photoId ? coverUrlByPhotoId.get(presentation.photoId) ?? null : null}
                            titleMain={presentation.coverTitle}
                            titlePrefix=""
                            dateLabel={presentation.subtitle}
                            label={`${presentation.title}の表紙`}
                            size="thumbnail"
                            templateId={cover?.templateId}
                            colorId={cover?.colorId}
                          />
                        </div>
                      </div>
                      <span className="text-sm font-semibold break-words">{presentation.title}</span>
                      <span className="text-xs text-muted">{presentation.createdLabel}{presentation.bodyPages ? ` · 本文${presentation.bodyPages}P` : ""}</span>
                      <span className="text-xs text-brand-terracotta">{monthlyStateLabel(lifecycle.state)}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </section>

      {photoCount === 0 ? (
        <section className="album-empty" aria-labelledby="album-empty-heading">
          <h2 id="album-empty-heading" className="album-empty-title">
            まだ思い出がありません
          </h2>
          <p className="album-empty-body">
            写真を追加すると、アルバムを作れるようになります。
          </p>
          <Link href={`/pets/${pet.id}/photos/new`} className="album-hero-cta ds-focus">
            写真を追加
          </Link>
        </section>
      ) : (
        <>
          <section aria-labelledby="album-hero-heading" className="album-hero">
            <Image
              src="/album/hero_front_facing_blank_cover.jpg"
              alt=""
              fill
              priority
              sizes="(max-width: 390px) calc(100vw - 24px), 366px"
              className="album-hero-plate"
            />
            {heroCoverUrl ? (
              <div className="album-hero-cover-slot">
                <Image
                  src={heroCoverUrl}
                  alt={`${pet.name}のフォトブック表紙`}
                  fill
                  sizes="120px"
                  unoptimized
                  className="object-cover"
                  priority
                />
              </div>
            ) : null}
            <div className="album-hero-copy">
              <p className="album-hero-brand">UCHINOCO</p>
              <h2 id="album-hero-heading" className="album-hero-title">
                {candidateAlbum ? `${pet.name}のアルバムができました` : passiveCandidate ? "今月のアルバム、できています" : "思い出をAIが一冊にまとめます"}
              </h2>
              <p className="album-hero-text">
                {candidateAlbum
                  ? `AIが${candidatePhotoCount.toLocaleString()}枚を選びました。確認して、そのまま楽しめます。`
                  : passiveCandidate
                    ? `AIが${passiveCandidate.photoCount.toLocaleString()}枚を整理しました。開くまでは正式Draftを作りません。`
                  : `今月は <em>${monthCount.toLocaleString()}枚</em> の写真が集まりました。`}
              </p>
              <ul className="album-hero-stats">
                <li>
                  <ImageIcon {...ICON} />
                  <span>{heroPhotoCount.toLocaleString()}枚{candidateAlbum ? "の写真" : "の今月の写真"}</span>
                </li>
                <li>
                  <Heart {...ICON} />
                  <span>お気に入り {favoriteCount.toLocaleString()}枚</span>
                </li>
              </ul>
              <Link href={candidateAlbum ? `/pets/${pet.id}/album/${candidateAlbum.id}?view=complete` : passiveCandidate ? `/pets/${pet.id}/album/candidate?month=${currentMonth.key}` : createHref} className="album-hero-cta ds-focus">
                <BookOpen {...ICON} />
                {candidateAlbum ? "AIアルバムを確認する" : passiveCandidate ? "アルバムを見る" : "AIにおまかせで作る"}
                <ArrowRight {...ICON} />
              </Link>
            </div>
            <span className="album-hero-badge">
              {candidateAlbum ? "AIの" : passiveCandidate ? "AIが" : "今月の"}
              <br />
              {candidateAlbum ? "初稿" : passiveCandidate ? "まとめました" : "おすすめ"}
            </span>
          </section>

          <section aria-labelledby="album-list-heading" className="album-section">
            <div className="album-section-head">
              <h2 id="album-list-heading" className="album-section-title">
                <span className="album-section-icon">
                  <Images {...ICON} />
                </span>
                アルバム作成候補・写真の分類
              </h2>
            </div>

            <AlbumListFilters filters={[...FILTERS]} cards={listCards} />
          </section>
        </>
      )}
    </main>
  );
}
