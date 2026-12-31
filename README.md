# webcatalog-local

コミケWebカタログ（classic-webcatalog.circle.ms）の**ローカルミラー + MCPツール**。

Bronzeプランの「3分（180秒）トライアル制限」は、一覧・詳細のHTMLページ（`/Circle/List`, `/Circle/{id}` 等）にだけかかる。配置・詳細のJSON API（`/Map/GetMapping2`, `/Circle/{id}/DetailJson` など）は制限後もアクセス可能なので、それらを先に全件取得してローカルSQLiteに保存し、検索・参照は全てローカルで行う = 時間制限を完全回避。

## 構成

```
src/config.ts  設定（config.json の aspxauth / WC_ASPXAUTH 環境変数 / data dir）
src/client.ts  classic-webcatalog HTTPクライアント
src/store.ts   SQLite スキーマ（circles / favorites / placements / mapcells / meta）
src/sync.ts    全データ取得パイプライン
src/server.ts  MCPサーバー（stdio）
src/cli.ts     CLIフロント
data/          生成物（DB・mapdata・タイル・カット画像）
```

## セットアップ

```bash
npm install
# config.json を作成（ブラウザでwebcatalog.circle.msにログインした状態の
# .ASPXAUTH クッキー値を入れる）
cp config.example.json config.json
```

`config.json`:

```json
{ "aspxauth": "…Firefox/ChromeのDevTools→Application→Cookies→.ASPXAUTH の値…" }
```

## 使い方（CLI）

```bash
# 全取得: 配置→全サークル詳細→お気に入り（約3万件。並列8で数十分）
npx tsx src/cli.ts sync --favorites

# 日付限定・タイル・カット画像も
npx tsx src/cli.ts sync --days 2,3 --favorites --tiles --cuts --conc 8

# 状態確認・検索
npx tsx src/cli.ts stats
npx tsx src/cli.ts search --q "男の娘" --limit 20

# カット画像を1件取得（WebId または CircleId）
npx tsx src/cli.ts image 24000002
```

`image` は画像を `data/cut/{WebId}.{拡張子}` に保存し、`wid`・`name`・`path` をJSONで表示する。保存済みなら再取得しない。拡張子は実際の画像形式で決まる（通常は webp）。Webカットがないサークルは冊子用カットを使う。

## MCPツール（`src/server.ts`）

| tool | 内容 |
|---|---|
| `wc_status` | ミラー状態（件数・最終同期） |
| `wc_sync` | Webカタログから差分/全件同期 |
| `wc_search` | 名前・作者・説明文・ジャンル・スペース・日付・ホールで検索 |
| `wc_circle` | WebId/CircleIdで完全レコード取得 |
| `wc_image` | WebId（`wid`）でカット画像を取得・保存し、ファイルパスを返す |
| `wc_space` | `東シ38a` 等のスペース→配置サークル |
| `wc_map_spaces` | 日×ホールの全配置 |
| `wc_favorites` | お気に入り（※Bronzeはサーバ側で20件までしか返さない） |
| `wc_genres` | ジャンル別件数 |

MCPクライアント設定例:

```json
{
  "mcpServers": {
    "webcatalog-local": {
      "command": "npx",
      "args": ["tsx", "/Users/hiro/webcatalog-local/src/server.ts"]
    }
  }
}
```

## エンドポイント調査メモ

| URL | 認証 | 制限後 | 内容 |
|---|---|---|---|
| `GET /Circle/List?day=N&page=M` | .ASPXAUTH | ✕ 302 | 一覧HTML（TheModel JSON埋め込み、64件/頁） |
| `GET /Circle/{wid}` | 同上 | ✕ 302 | 詳細HTML |
| `POST /Circle/{wid}/DetailJson` | 同上 | ○ | **完全レコード**（名前・説明文・SNS・カットURL） |
| `GET /Map/GetMapping2?day=DayN&hall=H` | 同上 | ○ | スペース→`{wid,circleId}` 全配置 |
| `GET /Map/GetMapDataFromExcel?hall=H` | 同上 | ○ | mapcsv(座標→机番号)+minimapSettings |
| `GET /Map/GetGenrePosition2` | 同上 | ○ | ジャンル→ブロック位置 |
| `GET /User/Favorites?page=N` | 同上 | ○ | お気に入り（Bronzeは常に先頭20件のみ） |
| `GET /Map` | 同上 | ○ | 地図HTML（タイルSASを同梱） |
| `GET {blob}/c109map-tiles/{TableSize}/Day{N}-{hall}/{x}-{y}.png{?sas}` | SAS | ○ | 地図タイル 512px（TableSize: 20/40/80/200） |
| `GET /Spa/CachedImage/{wid}/…` | .ASPXAUTH | 未確認 | カット画像（WebP。未認証だと200でログインHTML） |

※ホール: `e123`(東1-3) `e7`(東7) `s12`(南1-2) `w12`(西1-2)。`Day`フィールドは `火/水/木` 表記。
