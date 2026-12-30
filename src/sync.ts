import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { WcClient, pool } from "./client.js";
import { Store, upsertCircle, setMeta, saveJson, getMeta } from "./store.js";

export interface SyncOptions {
  days?: number[];
  circles?: boolean; // 全サークル（配置+詳細JSON経由・トライアル制限後も有効）
  favorites?: boolean;
  maps?: boolean;
  tiles?: boolean;
  cuts?: boolean;
  concurrency?: number;
  log?: (msg: string) => void;
}

const HALLS = ["e123", "e7", "s12", "w12"];

export async function syncMaps(client: WcClient, store: Store, log: (m: string) => void) {
  const pIns = store.db.prepare("INSERT OR REPLACE INTO placements (day,hall,space,wid,circle_id) VALUES (?,?,?,?,?)");
  const cIns = store.db.prepare("INSERT OR REPLACE INTO mapcells (hall,x,y,space,is_label,direction,dirbase) VALUES (?,?,?,?,?,?,?)");
  for (const hall of HALLS) {
    const excel = await client.getMapDataFromExcel(hall);
    saveJson(store.dir, `mapdata/excel_${hall}.json`, excel);
    for (const cell of excel.mapcsv) {
      cIns.run(hall, cell.locate[0], cell.locate[1], cell.space, cell.isLocationLabel ? 1 : 0, cell.direction ?? null, cell.dirbase ?? null);
    }
    for (const day of [1, 2, 3]) {
      const m = await client.getMapping2(`Day${day}`, hall);
      saveJson(store.dir, `mapdata/Day${day}_${hall}.json`, m);
      for (const [space, v] of Object.entries<any>(m)) pIns.run(`Day${day}`, hall, space, v.wid, v.id);
    }
    log(`mapdata ${hall} done`);
  }
  try {
    saveJson(store.dir, "mapdata/genre_position2.json", await client.getGenrePosition2());
  } catch {}
}

/** 配置データから wid を集めて DetailJson で全サークル取得（/Circle/List 不要・制限後も有効） */
export async function syncCircles(client: WcClient, store: Store, days: number[], conc: number, log: (m: string) => void) {
  const wids = new Set<number>();
  const dayFilter = new Set(days.map((d) => `Day${d}`));
  for (const r of store.db.prepare("SELECT DISTINCT wid, day FROM placements").all() as any[]) {
    if (dayFilter.has(r.day)) wids.add(r.wid);
  }
  const have = new Set((store.db.prepare("SELECT id FROM circles").all() as any[]).map((r) => r.id));
  const todo = [...wids].filter((i) => !have.has(i));
  log(`circles: ${todo.length} to fetch (${have.size} already stored)`);
  let done = 0, fail = 0;
  const tx = store.db.transaction((rows: any[]) => {
    for (const c of rows) upsertCircle(store, c);
  });
  const buf: any[] = [];
  await pool(todo, conc, async (wid) => {
    try {
      const d = await client.circleDetail(wid);
      if (d && d.Id) buf.push(d);
      else fail++;
    } catch {
      fail++;
    }
    if (buf.length >= 200) tx(buf.splice(0));
    if (++done % 500 === 0) log(`circles: ${done}/${todo.length} (fail ${fail})`);
  });
  if (buf.length) tx(buf.splice(0));
  log(`circles done: ${wids.size - todo.length + todo.length - fail} stored, ${fail} failed`);
}

export async function syncFavorites(client: WcClient, store: Store, log: (m: string) => void) {
  const ins = store.db.prepare("INSERT OR REPLACE INTO favorites (id,color,memo,raw) VALUES (?,?,?,?)");
  let page = 0;
  const seen = new Set<number>();
  while (page < 50) {
    page++;
    let model: any;
    try {
      model = await client.favoritesPage(page);
    } catch (e) {
      log(`favorites p${page}: ${e}`);
      break;
    }
    const list = model.Circles || model.Favorites || [];
    let added = 0;
    for (const c of list) {
      const id = c.Id ?? c.WebId;
      if (id && !seen.has(id)) {
        seen.add(id);
        ins.run(id, c.Favorite?.Color ?? null, c.Favorite?.Memo ?? null, JSON.stringify(c));
        added++;
      }
    }
    if (added === 0) break; // サーバが同じページを返し続ける場合の停止
  }
  log(`favorites: ${seen.size}`);
  setMeta(store, "favorites_count", String(seen.size));
}

export async function syncTiles(client: WcClient, store: Store, days: number[], conc: number, log: (m: string) => void) {
  const { baseUrl, query } = await client.mapTileSas();
  const jobs: { url: string; path: string }[] = [];
  for (const day of days) {
    for (const hall of HALLS) {
      const excel = JSON.parse(readFileSync(join(store.dir, `mapdata/excel_${hall}.json`), "utf8"));
      const ms = excel.minimapSettings?.[0] ?? excel.minimapSettings;
      const cols = Math.ceil((ms?.BigmapWidth ?? 0) / 512);
      const rows = Math.ceil((ms?.BigmapHeight ?? 0) / 512);
      for (let x = 0; x < cols; x++)
        for (let y = 0; y < rows; y++) {
          const path = join(store.dir, `map/Day${day}_${hall}/${x}-${y}.png`);
          if (!existsSync(path)) jobs.push({ url: `${baseUrl}Day${day}-${hall}/${x}-${y}.png${query}`, path });
        }
    }
  }
  log(`tiles: ${jobs.length} to download`);
  let done = 0;
  const failed: string[] = [];
  await pool(jobs, conc, async (j) => {
    try {
      await writeFile(j.path, await client.download(j.url));
    } catch {
      failed.push(j.url);
    }
    if (++done % 200 === 0) log(`tiles: ${done}/${jobs.length}`);
  });
  if (failed.length) log(`tiles failed: ${failed.length} (例: ${failed[0]})`);
}

export async function syncCuts(client: WcClient, store: Store, conc: number, log: (m: string) => void) {
  const rows = store.db.prepare("SELECT id, web_circle_cut_urls FROM circles").all() as any[];
  const jobs: { url: string; path: string }[] = [];
  for (const r of rows) {
    const urls: (string | null)[] = JSON.parse(r.web_circle_cut_urls || "[]");
    const u = urls.find(Boolean);
    if (u) {
      const path = join(store.dir, `cut/${r.id}.jpg`);
      if (!existsSync(path)) jobs.push({ url: "https://classic-webcatalog.circle.ms" + u, path });
    }
  }
  log(`cuts: ${jobs.length} to download`);
  let done = 0;
  await pool(jobs, conc, async (j) => {
    await writeFile(j.path, await client.download(j.url));
    if (++done % 500 === 0) log(`cuts: ${done}/${jobs.length}`);
  });
}

export async function sync(client: WcClient, store: Store, opt: SyncOptions = {}) {
  const log = opt.log ?? ((m: string) => console.log(m));
  const days = opt.days ?? [1, 2, 3];
  const conc = opt.concurrency ?? 6;
  const doMaps = opt.maps !== false || opt.circles !== false || opt.tiles;

  if (doMaps) await syncMaps(client, store, log);
  if (opt.circles !== false) await syncCircles(client, store, days, conc, log);
  if (opt.favorites) await syncFavorites(client, store, log);
  if (opt.tiles) await syncTiles(client, store, days, conc, log);
  if (opt.cuts) await syncCuts(client, store, conc, log);

  setMeta(store, "last_sync", new Date().toISOString());
}

export function stats(store: Store) {
  const q = (s: string) => (store.db.prepare(s).get() as any)?.n ?? 0;
  return {
    circles: q("SELECT COUNT(*) n FROM circles"),
    favorites: q("SELECT COUNT(*) n FROM favorites"),
    placements: q("SELECT COUNT(*) n FROM placements"),
    mapcells: q("SELECT COUNT(*) n FROM mapcells"),
    last_sync: getMeta(store, "last_sync"),
    by_day: store.db.prepare("SELECT day, COUNT(*) n FROM circles GROUP BY day").all(),
  };
}
