#!/usr/bin/env node
// MCP server: コミケWebカタログのローカルDBを検索するツール群
// 3分トライアル制限はローカルSQLite参照のため無関係。
// データ更新は wc_sync ツール or `npm run sync` で行う。
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { loadConfig } from "./config.js";
import { openStore } from "./store.js";
import { WcClient } from "./client.js";
import { sync, stats, saveCut, findCut } from "./sync.js";

const cfg = loadConfig();
const store = openStore(cfg.dataDir);

const server = new McpServer({
  name: "webcatalog-local",
  version: "0.1.0",
});

const J = (x: any) => ({ content: [{ type: "text" as const, text: JSON.stringify(x, null, 2) }] });

server.tool(
  "wc_status",
  "ローカルミラーの状態（件数・最終同期時刻）を返す",
  {},
  async () => J(stats(store)),
);

server.tool(
  "wc_search",
  "サークルを検索。名前・作者・説明文・ジャンル・スペースで絞り込み",
  {
    q: z.string().optional().describe("検索語（名前/作者/説明文の部分一致）"),
    day: z.enum(["1", "2", "3"]).optional().describe("日付 1|2|3"),
    hall: z.string().optional().describe("ホール e123|e7|s12|w12 または 東|南|西"),
    genre: z.string().optional().describe("ジャンル部分一致"),
    space: z.string().optional().describe("スペース部分一致（例: シ38）"),
    limit: z.number().default(50),
    offset: z.number().default(0),
  },
  async ({ q, day, hall, genre, space, limit, offset }) => {
    const cond: string[] = [];
    const args: any[] = [];
    if (q) {
      cond.push("(name LIKE ? OR author LIKE ? OR description LIKE ?)");
      args.push(`%${q}%`, `%${q}%`, `%${q}%`);
    }
    if (day) {
      const dname = { "1": "火", "2": "水", "3": "木" }[day]!;
      cond.push("(day = ? OR day = ?)");
      args.push(dname, `Day${day}`);
    }
    if (hall) {
      const hmap: Record<string, string> = { e123: "東", e7: "東", s12: "南", w12: "西" };
      const h = hmap[hall] ?? hall;
      cond.push("hall LIKE ?");
      args.push(`%${h}%`);
    }
    if (genre) {
      cond.push("genre LIKE ?");
      args.push(`%${genre}%`);
    }
    if (space) {
      cond.push("(space LIKE ? OR haichi LIKE ? OR block LIKE ?)");
      args.push(`%${space}%`, `%${space}%`, `%${space}%`);
    }
    const rows = store.db
      .prepare(
        `SELECT id,circle_id,name,author,day,hall,block,space,haichi,genre,
                substr(description,1,200) description,twitter,website,pixiv,is_new
         FROM circles ${cond.length ? "WHERE " + cond.join(" AND ") : ""}
         ORDER BY day,hall,block,space LIMIT ? OFFSET ?`,
      )
      .all(...args, limit, offset);
    const total = (store.db
      .prepare(`SELECT COUNT(*) n FROM circles ${cond.length ? "WHERE " + cond.join(" AND ") : ""}`)
      .get(...args) as any).n;
    return J({ total, rows });
  },
);

server.tool(
  "wc_circle",
  "WebIdまたはCircleIdでサークル詳細を取得（説明文・SNS・カット画像URL・詳細JSON）",
  {
    id: z.number().optional().describe("WebId"),
    circle_id: z.number().optional().describe("CircleId"),
  },
  async ({ id, circle_id }) => {
    const row = store.db
      .prepare("SELECT * FROM circles WHERE id=? OR circle_id=?")
      .get(id ?? -1, circle_id ?? -1) as any;
    if (!row) return J({ error: "not found" });
    const detail = store.db.prepare("SELECT raw FROM details WHERE id=?").get(row.id) as any;
    return J({ circle: JSON.parse(row.raw), detail: detail ? JSON.parse(detail.raw) : null });
  },
);

server.tool(
  "wc_image",
  "サークルカット画像を取得・保存してファイルパスを返す（保存済みなら再取得しない）",
  { wid: z.number().describe("WebId") },
  async ({ wid }) => {
    const row = store.db.prepare("SELECT * FROM circles WHERE id=?").get(wid) as any;
    if (!row) return J({ error: "not found" });
    if (!cfg.aspxauth && !findCut(store, wid)) return J({ error: "aspxauth cookie未設定 (config.json or WC_ASPXAUTH)" });
    try {
      return J({ wid, name: row.name, path: await saveCut(new WcClient(cfg), store, row) });
    } catch (e) {
      return J({ error: String(e) });
    }
  },
);

server.tool(
  "wc_space",
  "スペース番号から配置サークルを引く（例: day=2, hall=e123, space=シ38a）",
  {
    day: z.enum(["1", "2", "3"]),
    hall: z.string(),
    space: z.string().describe("例: シ38a / シ38ab / 38a"),
  },
  async ({ day, hall, space }) => {
    const rows = store.db
      .prepare("SELECT * FROM placements WHERE day=? AND hall=? AND space LIKE ?")
      .all(`Day${day}`, hall, `%${space}%`) as any[];
    const out = rows.map((p) => {
      const c = store.db.prepare("SELECT * FROM circles WHERE id=?").get(p.wid) as any;
      return { space: p.space, wid: p.wid, circle_id: p.circle_id, circle: c ? JSON.parse(c.raw) : null };
    });
    return J(out);
  },
);

server.tool(
  "wc_favorites",
  "保存済みお気に入り一覧（Bronzeはサーバ側20件までしか返さない制限あり）",
  { limit: z.number().default(100) },
  async ({ limit }) =>
    J(store.db.prepare("SELECT raw FROM favorites LIMIT ?").all(limit).map((r: any) => JSON.parse(r.raw))),
);

server.tool(
  "wc_map_spaces",
  "ある日・ホールの全スペース配置（space→wid/circle_id）を返す",
  { day: z.enum(["1", "2", "3"]), hall: z.string() },
  async ({ day, hall }) =>
    J(
      store.db
        .prepare("SELECT space,wid,circle_id FROM placements WHERE day=? AND hall=? ORDER BY space")
        .all(`Day${day}`, hall),
    ),
);

server.tool(
  "wc_sync",
  "Webカタログから最新データを取得してローカルDBを更新。クッキー認証（config.json の aspxauth）。",
  {
    days: z.array(z.number()).optional().describe("対象日 [1,2,3]"),
    circles: z.boolean().default(true).describe("全サークル取得（配置+DetailJson経由・制限後も有効・約3万件）"),
    favorites: z.boolean().default(false),
    tiles: z.boolean().default(false).describe("地図タイルPNGを全ダウンロード"),
    cuts: z.boolean().default(false).describe("サークルカット画像を全ダウンロード"),
    concurrency: z.number().default(6),
  },
  async ({ days, circles, favorites, tiles, cuts, concurrency }) => {
    if (!cfg.aspxauth) return J({ error: "aspxauth cookie未設定 (config.json or WC_ASPXAUTH)" });
    const logs: string[] = [];
    const client = new WcClient(cfg);
    await sync(client, store, {
      days, circles, favorites, tiles, cuts, concurrency,
      log: (m) => logs.push(m),
    });
    return J({ logs, stats: stats(store) });
  },
);

server.tool(
  "wc_genres",
  "ジャンル一覧と件数",
  { day: z.enum(["1", "2", "3"]).optional() },
  async ({ day }) => {
    const dname = day ? { "1": "火", "2": "水", "3": "木" }[day] : null;
    return J(
      store.db
        .prepare(`SELECT genre, COUNT(*) n FROM circles ${dname ? "WHERE day=?" : ""} GROUP BY genre ORDER BY n DESC`)
        .all(...(dname ? [dname] : [])),
    );
  },
);

await server.connect(new StdioServerTransport());
