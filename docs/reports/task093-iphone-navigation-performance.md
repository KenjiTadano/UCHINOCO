# Task093 — iPhone画面遷移高速化

実施日: 2026-12-12

対象ブランチ: `codex/task093-iphone-navigation-performance`

基準: `origin/main` (`fcebf26524e6a3d4813a8c59680acbdee13a1a6c`)

## 結論

全画面で繰り返されていた認証確認、ペット文脈を失うBottom Navigation、Home/Album一覧での重い候補アルバム生成、バックグラウンド解析後の全RSC refreshを主要因として特定した。

今回の変更で、認証済みの読み取り画面はProxyで検証済みのユーザーIDを同一リクエスト内で再利用する。RLS、pet/photoの所有条件、Server Action内の `auth.getUser()` は維持した。Homeの独立DB処理は並列化し、候補表示ではStory/Layout/Cropを生成しない。ペット配下のBottom Navigationは対象ペットへ直接遷移する。

## 原因と変更

### 1. 認証ラウンドトリップ

変更前はProxyの `getClaims()` に加え、App Layout、Pet Layout、各Pageがそれぞれ `auth.getUser()` を呼んでいた。

変更後はProxyがブラウザ由来の内部ヘッダーを必ず削除し、Supabaseが検証したJWT claimの `sub` だけを内部リクエストヘッダーへ設定する。読み取りServer Componentはこれを再利用する。内部ヘッダーが利用できない例外経路では従来の `auth.getUser()` へfail-closedでフォールバックする。

| ルート例 | 変更前のremote `getUser()` | 変更後の通常経路 |
| --- | ---: | ---: |
| `/home` | 2 | 0 |
| `/pets/[petId]` | 3 | 0 |
| `/pets/[petId]/album` | 3 | 0 |
| `/pets/[petId]/album/[albumId]` | 3 | 0 |
| Editor系 | 3以上 | Page側0。既存mutation/read serviceの信頼境界は維持 |

Proxyの検証は各リクエストで1回維持する。認証・認可・RLSを省略していない。

### 2. Bottom Navigationの余分な遷移

ペット配下でも `/memories`、`/search`、`/album`、`/photos/new` を経由していたため、対象ペット選択とredirectを伴うケースがあった。現在のpathnameからpet IDを安全に読み、次へ直接遷移する。

- 思い出: `/pets/{petId}`
- 探す: `/pets/{petId}/search`
- アルバム: `/pets/{petId}/album`
- 写真追加: `/pets/{petId}/photos/new`

ペット文脈がない画面では既存の総合routeを維持する。Linkには `useLinkStatus()` によるpending表示とタップ時の視覚フィードバックを追加した。

### 3. Homeのwaterfallと候補生成

最近の写真、今日の写真、記念日、月内件数、アルバム、家族activityを順番ではなく並列に開始する。候補アルバムはHome/Album一覧で `preparePassiveCandidate()` を実行せず、軽量summaryだけを読む。Story/Layout/Cropを含む正式準備はユーザーが候補を開いた時まで遅延する。

### 4. バックグラウンドAI解析

解析1件ごとの `router.refresh()` を廃止した。これは画面遷移中にもRSC tree全体と画像表示を再取得し、iPhoneのmain thread・通信・画像decodeと競合していた。解析は通常5秒後、Data Saver/2Gでは30秒後に開始し、次回遷移で最新値を読む。

### 5. Loading / Streaming

既存のApp/Pet loading boundaryを維持し、Album routeにも専用の軽量loading boundaryを追加した。タップ直後の反応を改善するが、これだけを高速化とは扱っていない。

## Before / After（コード経路計測）

| 指標 | Before | After |
| --- | ---: | ---: |
| `/home` のremote Auth `getUser()` | 2 | 0 |
| pet主要routeのremote Auth `getUser()` | 3 | 0 |
| pet文脈Bottom NavのRSC遷移 | selector/redirect時 2 | 1 |
| 解析完了1件あたりの全RSC refresh | 1 | 0 |
| Home表示時の月次full candidate build | 最大2 | 0 |
| Album一覧表示時の月次full candidate build | 最大2 | 0 |
| signed URL | 表示対象をbatch発行 | 維持 |

DB/Auth/Storageの正確な実通信回数、TTFB/FCP/LCP、転送量は、認証済み計測アカウントと実iPhoneが必要なため、この作業環境では推測値を記載していない。

ローカルproduction buildの未認証probe:

- `/home`: 307 `/login`、cold TTFB 81ms
- spoofした `x-uchinoco-verified-user` 付き `/home`: 307 `/login`、warm TTFB 11ms
- `/login`: 200、warm TTFB 9ms、12,697 bytes

上記はMac上のlocalhost値であり、iPhone実測ではない。

## セキュリティ

- ブラウザが同名内部ヘッダーを送ってもProxyで削除する。
- UUID形式を検証し、Supabase `getClaims()` 成功時のみ内部ヘッダーを付与する。
- Server Actionの `auth.getUser()` は変更していない。
- pet/photoの所有条件、RLS、private Storage、signed URL方式は変更していない。
- ユーザー間共有キャッシュは追加していない。

## 検証

- `npx tsc --noEmit`: PASS
- `npm run lint -- --quiet`: PASS
- `npm run build`: PASS（arm64 Node 22.23.2 / Next.js 16.4.5）
- `git diff --check`: PASS
- Task093追加テスト: 4/4 PASS
- 全suite: 1,226件中1,220 PASS、6 FAIL
- clean `origin/main` baseline: 1,222件中1,216 PASS、同じ6 FAIL

既知の6件は今回差分ではなく、base branchに欠けている `.env.example`、fixture、operator scriptsによるもの。Task093由来の追加失敗は0件。

`npm audit --audit-level=high` は既存依存関係について13件（moderate 7 / high 5 / critical 1）を報告した。Task093では依存更新をしていない。breaking changeを伴う自動修正は実施していない。

## 実iPhone受入手順

同じアカウント・同じ写真データで、Previewと現行Productionを別々に計測する。

1. iPhone Safariで各環境へログインする。
2. Wi-Fiと4G/5Gを分け、Safariを終了したcoldと、2往復目のwarmを各3回測る。
3. Home ↔ ペット詳細、Home ↔ 思い出、Home ↔ Album、Album一覧 ↔ 詳細、詳細 ↔ Preview、Preview ↔ 編集、編集 ↔ Cover/Page Editorを往復する。
4. タップ反応、主要コンテンツ、操作可能、画像完了を画面収録またはSafari Web Inspectorで記録する。
5. Request count、RSC request、TTFB/FCP/LCP、transfer size、Auth/DB/Storage/signed URL回数を比較する。
6. Bottom Navigationが1回の遷移で対象ペットへ到達し、解析完了時に画面全体が勝手にrefreshしないことを確認する。
7. ホーム画面追加（standalone対応時）でも同じ往復を確認する。

Production DBを使うPreviewでは読み取り遷移だけを確認し、写真追加・編集・削除・注文などの書き込みは別承認後に行う。

## 未解決事項

- 実iPhone Safariのcold/warm実測とProduction比較は人間の認証済み受入が必要。
- 全suiteのbase既知6失敗は別タスクで不足fixture/scriptsを復旧する必要がある。
- 既存npm audit指摘は依存更新の影響範囲を分離して対応する必要がある。
- Album EditorのDOM/画像仮想化は今回の共通遷移改善には含めていない。実機計測でEditor固有のdecode/memoryが支配的なら次の最適化候補。
