import { LoadingState } from "@/app/_components/ui";

export default function AlbumRouteLoading() {
  return (
    <main className="app-page" aria-busy="true">
      <div className="h-5 w-24 animate-pulse rounded bg-surface-warm" />
      <div className="mt-5 aspect-[4/3] w-full animate-pulse rounded-[20px] bg-surface-warm" />
      <LoadingState label="アルバムを読み込んでいます…" />
    </main>
  );
}
